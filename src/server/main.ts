/**
 * 启动：npm start（或双击 scripts/start.cmd）。只监听 127.0.0.1。
 */
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeCodeAdapter } from '../adapters/claude-code.js';
import { CodexAdapter } from '../adapters/codex.js';
import { CursorAdapter } from '../adapters/cursor.js';
import { CursorWslWriterAdapter } from '../adapters/cursor-writer.js';
import { MockAdapter } from '../adapters/mock.js';
import type { ModelAdapter } from '../adapters/types.js';
import { loadConfig, type WorkbenchConfig } from '../config.js';
import type { ModelRole, Run } from '../core/types.js';
import { randomToken } from '../core/util.js';
import { EventBus } from '../orchestrator/events.js';
import { Orchestrator } from '../orchestrator/orchestrator.js';
import { pruneUnusedReferenceArchives } from '../orchestrator/reference-store.js';
import { RunStore } from '../orchestrator/store.js';
import { claimDataFolder } from './data-folder.js';
import { startProblem } from './start-problem.js';
import { createApp } from './app.js';
import { bootstrapChats, type BootstrapChatOverrides } from '../chat/bootstrap.js';
import type { BotDeployManager } from '../chat/bots/index.js';
import type { ChatRuntime } from '../chat/runtime.js';
import type { NativeDirectorySelector } from '../chat/http.js';
import type { TerminalManager } from '../chat/terminal.js';
import type { WorkspaceRegistry } from '../chat/workspace.js';
import type { ReceiptDesk } from '../receipts/desk.js';
import type { FleetService } from '../fleet/service.js';

export interface WorkbenchRuntime {
  server: Server;
  orchestrator: Pick<Orchestrator, 'shutdown'>;
  chats?: ChatRuntime;
  bots?: Pick<BotDeployManager, 'dispose'>;
  terminals?: Pick<TerminalManager, 'dispose'>;
  receipts?: Pick<ReceiptDesk, 'dispose'>;
  fleet?: Pick<FleetService, 'shutdown' | 'activeCount'>;
  /** 占住数据文件夹的标记；一切都写完以后才放开。 */
  claim?: { close(): unknown } | null;
  directoryPicker?: NativeDirectorySelector;
  workspaces?: WorkspaceRegistry;
}

/** `npm start` 不传任何选项；演示和测试用自己的目录、端口和模型。 */
export interface WorkbenchOptions { config?: WorkbenchConfig; cwd?: string; staticDir?: string; chats?: BootstrapChatOverrides; onListening?(): void }

interface ShutdownHooks {
  log: (message: string) => void;
  error: (message: string, error: unknown) => void;
  setExitCode: (code: number) => void;
}

const defaultShutdownHooks: ShutdownHooks = {
  log: (message) => console.log(message),
  error: (message, error) => console.error(message, error),
  setExitCode: (code) => { process.exitCode = code; },
};

/** 停止接入新连接，取消全部模型任务，再断开长连接并等待监听端口释放。 */
export async function stopWorkbench(runtime: WorkbenchRuntime, timeoutMs = 8000): Promise<void> {
  const closed = new Promise<void>((resolve, reject) => {
    runtime.server.close((error) => error ? reject(error) : resolve());
  });
  let shutdownError: unknown;
  try {
    const results = await Promise.allSettled([runtime.orchestrator.shutdown(timeoutMs), runtime.fleet?.shutdown(timeoutMs), runtime.chats?.shutdown(timeoutMs), runtime.bots?.dispose(), runtime.terminals?.dispose(), runtime.receipts?.dispose()]);
    const failed = results.find(r => r.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  } catch (error) {
    shutdownError = error;
  } finally {
    // SSE/keep-alive 连接会阻止 server.close() 完成；模型进程结束后再统一断开。
    runtime.server.closeAllConnections();
  }
  await closed;
  // 可能还有程序没有结束时不放开：标记会随进程一起消失。
  if (shutdownError) throw shutdownError;
  runtime.claim?.close();
}

/** 返回可重复调用的信号处理器；第二次调用复用同一个关闭过程。 */
export function createShutdownHandler(runtime: WorkbenchRuntime, hooks: ShutdownHooks = defaultShutdownHooks): () => Promise<void> {
  let stopping: Promise<void> | null = null;
  return () => {
    if (stopping) return stopping;
    hooks.log('正在停止：取消进行中的模型调用并结束其进程树……');
    stopping = stopWorkbench(runtime).then(
      () => {
        hooks.log('工作台已停止，监听端口已释放。');
        hooks.setExitCode(0);
      },
      (error) => {
        hooks.error('工作台停止时发生错误：', error);
        hooks.setExitCode(1);
        throw error;
      },
    );
    return stopping;
  };
}

export function startWorkbench(options: WorkbenchOptions = {}): WorkbenchRuntime {
  const cwd = options.cwd ?? process.cwd();
  const config = options.config ?? loadConfig();
  const store = new RunStore(config.dataDir);
  // 只有完整读取所有运行后才清理过期的未引用上传；保留所有历史快照的原件。
  try {
    const retained = new Set(store.listIds().flatMap(id => {
      const run = store.load(id);
      if (!run) throw new Error(`无法读取运行 ${id}`);
      return run.snapshots.flatMap(snapshot => snapshot.project.referenceArchives?.map(archive => archive.id) ?? []);
    }));
    const removed = pruneUnusedReferenceArchives(config.dataDir, retained);
    if (removed) console.log(`已清理 ${removed} 个超过 7 天未引用的临时 ZIP 上传。`);
  } catch (error) {
    console.warn('跳过参考附件清理：', error instanceof Error ? error.message : String(error));
  }
  const bus = new EventBus(store);
  const mock = new MockAdapter({ delayMs: config.adapters.mock.delayMs });
  const claude = new ClaudeCodeAdapter(config.adapters.claude);
  const codex = new CodexAdapter(config.adapters.codex);
  const cursor = new CursorAdapter(config.adapters.cursor);
  const cursorWriter = new CursorWslWriterAdapter(config.adapters.cursorWriter);
  const cursorRouter: ModelAdapter = { kind: 'cursor', run: (spec, progress, signal) =>
    (spec.phase === 'build' ? cursorWriter : cursor).run(spec, progress, signal) };

  function adapterFor(role: ModelRole, run: Run): ModelAdapter {
    if (run.mode === 'mock') return mock;
    const kind = run.models[role]?.adapter;
    if (!kind) throw new Error(`运行未冻结 ${role} 的执行端，不能补默认`);
    if (kind === 'claude-code') return claude;
    if (kind === 'codex') return codex;
    if (kind === 'cursor') return cursorRouter;
    return mock;
  }

  const orchestrator = new Orchestrator({ config, store, bus, adapterFor });
  const token = randomToken();
  const chats = bootstrapChats(config, randomToken(), cwd, undefined, options.chats);
  const handler = createApp({ config, orchestrator, bus, token, chatHttp: chats.http, fleetHttp: chats.fleetHttp, staticDir: options.staticDir ?? path.join(cwd, 'web', 'dist') });
  const server = createServer((req, res) => void handler(req, res));
  server.listen(config.port, config.host, () => {
    // 之后的错误只关系到某一个新连接（例如打开的文件太多），不该结束服务。
    server.on('error', (error) => console.warn('没能接受一个新连接：', error.message));
    // 取得监听端口后才恢复任务；重复启动失败时不得改动正在运行的任务状态。
    orchestrator.recover();
    chats.registry?.settleIntegrations();
    chats.runtime?.recover();
    void chats.fleet?.recover();
    if (options.onListening) { options.onListening(); return; }
    console.log(`\n  ApexCluster  http://${config.host}:${config.port}\n\n  数据保存在 ${config.dataDir}\n  按 Ctrl-C 结束\n`);
  });

  const runtime = { server, orchestrator, chats: chats.runtime, bots: chats.bots, terminals: chats.terminals, receipts: chats.receipts, fleet: chats.fleet, directoryPicker: chats.picker, workspaces: chats.registry };
  const shutdown = createShutdownHandler(runtime);
  // createShutdownHandler 已记录失败并设置非零退出码；信号回调必须消费 rejection，
  // 否则 Node 会把优雅关闭失败升级成未处理 Promise rejection。
  process.once('SIGINT', () => { void shutdown().catch(() => undefined); });
  process.once('SIGTERM', () => { void shutdown().catch(() => undefined); });
  // 关掉终端窗口也算停止；不接这个信号，服务当场消失，它启动的模型却继续运行、继续花钱。
  // 用 nohup 启动时输出不是终端，那时就是要它留下。
  if (process.stdout.isTTY) process.once('SIGHUP', () => { void shutdown().catch(() => undefined); });
  // 窗口或管道已经关上时写不出日志，不该打断停止的过程。
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined);
  return runtime;
}

/** 正常的启动：先占住数据文件夹，再读写里面的东西；全部停好以后放开。 */
export async function openWorkbench(config = loadConfig()): Promise<WorkbenchRuntime> {
  const claim = await claimDataFolder(config.dataDir, `http://${config.host}:${config.port}`);
  // 不能在监听端口关上时就放开：那以后任务还会写几秒钟，另一个工作台会读到写了一半的记录。
  return Object.assign(startWorkbench({ config }), { claim });
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (entryPath === fileURLToPath(import.meta.url)) {
  const refuse = async (error: unknown) => {
    const text = await startProblem(error) ?? (error instanceof Error ? error.stack : String(error));
    process.stderr.write(`\n${text}\n\n`, () => process.exit(1));
  };
  openWorkbench().then(({ server }) => { server.once('error', refuse).once('listening', () => server.off('error', refuse)); }).catch(refuse);
}
