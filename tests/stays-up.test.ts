/**
 * 事件、微任务和没人等的 promise 里，一个没接住的错误会结束整个 Node 进程：所有聊天、所有正在跑的模型一起没了。
 * 每个用例弄出一次这样的失败。没接住时，出错的就是这个测试进程本身。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { MockAdapter } from '../src/adapters/mock.js';
import type { ModelAdapter } from '../src/adapters/types.js';
import { BotDeployManager } from '../src/chat/bots/index.js';
import { loadWslTestRunner } from '../src/chat/runner-wsl.js';
import { ChatRuntime } from '../src/chat/runtime.js';
import { ChatStore } from '../src/chat/store.js';
import type { ChatDriver, ChatRole } from '../src/chat/types.js';
import { notices } from '../src/core/files.js';
import { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { makeHarness, runInput, tempDir } from './helpers.js';

const diskFull = (): never => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };

test('审查运行的进度写不进磁盘：模型照常跑完，只留下一句说明', async () => {
  const h = makeHarness(); const publish = h.bus.publish.bind(h.bus);
  h.bus.publish = (runId, type, payload) => type === 'task.progress' ? diskFull() : publish(runId, type, payload);
  const run = h.orch.createRun(runInput('preference'));
  await h.orch.idle();
  assert.equal(h.orch.getRun(run.id).phase, 'answering');
  assert.deepEqual([...new Set(h.orch.getRun(run.id).tasks.map(task => task.status))], ['succeeded']);
  assert.ok(notices.includes('任务进度没有记下来：ENOSPC: no space left on device'));
});

test('审查运行的状态写不进磁盘：不悄悄过去，也不结束服务', async () => {
  const told = () => notices.some(text => text.startsWith('审查运行停在半路：ENOSPC'));
  const h = makeHarness({}, config => { config.build.autoRework = false; }); const mock = new MockAdapter({ delayMs: 0 });
  const adapter: ModelAdapter = { kind: 'mock', async run(spec, progress, signal) {
    const result = await mock.run(spec, progress, signal);
    if (spec.phase === 'build') Object.assign(result.meta, { reportedModelSource: 'server_usage', reportedModels: ['another-model'] });
    return result;
  } };
  const orch = new Orchestrator({ config: h.config, store: h.store, bus: h.bus, adapterFor: () => adapter }); const save = h.store.save.bind(h.store);
  const { id } = orch.createRun(runInput('preference', { clarifyWith: 'skip', build: { autoRework: false } })); await orch.idle();
  const winner = orch.getRun(id).decision!.winnerId!;
  const { spec } = orch.frameworkGateDefaults(id).find(item => item.candidateId === winner)!;
  orch.resolveGate(id, { gate: 'G2_framework', action: 'validate', candidateIds: [winner], specs: [spec], efforts: {}, recheckItemIds: [], reason: null });
  await orch.idle();
  // 接受型号不符之后，核对在后台继续；没有谁在等它。
  orch.acceptMismatch(id, orch.getRun(id).tasks.find(task => task.phase === 'build')!.id);
  h.store.save = diskFull;
  await orch.idle();
  assert.ok(told());

  notices.length = 0; h.store.save = save;
  h.orch.createRun(runInput('preference'));
  h.store.save = diskFull;
  await h.orch.idle();
  assert.ok(told());
});

function chats(root: string, invoke: ChatDriver['invoke'] = async () => ({ text: '好了', exitConfirmed: true })) {
  const store = new ChatStore(root), roles: ChatRole[] = ['claude', 'astra', 'sol', 'grok'];
  const drivers = Object.fromEntries(roles.map(role => [role, { capability: { role, available: true, isolationVerified: true }, invoke } satisfies ChatDriver])) as Record<ChatRole, ChatDriver>;
  const runtime = new ChatRuntime({ store, drivers, handoffMs: 5 });
  return { store, runtime, ask: (title: string) => { const chat = runtime.create({ title }); runtime.send(chat.id, { text: title, clientMessageId: title }); return chat.id; } };
}

test('磁盘写满时：停止一个聊天、关闭工作台，都先让模型停下', async t => {
  let running = 0;
  const { store, runtime, ask } = chats(tempDir('stays-up-stop-'), ({ signal }) => new Promise(resolve => {
    running++; signal.addEventListener('abort', () => { running--; resolve({ text: '', exitConfirmed: true, finishReason: 'cancelled' }); }, { once: true });
  }));
  const [first] = ['一', '二', '三'].map(ask);
  while (running < 3) await delay(5);
  const save = store.save.bind(store); store.save = diskFull;
  t.after(() => { store.save = save; return runtime.shutdown(); }); // 没停下的模型会让测试进程一直等着
  assert.throws(() => runtime.cancel(first!), /ENOSPC/);
  assert.equal(running, 2);
  await assert.rejects(runtime.shutdown(), /ENOSPC/);
  assert.deepEqual([running, runtime.activeCount], [0, 0]);
});

test('聊天任务开始时状态存不下来：只停这个聊天并说明原因，重新启动后接着处理', async () => {
  const root = tempDir('stays-up-chat-');
  const { store, runtime, ask } = chats(root); const save = store.save.bind(store);
  const waiting = ask('等着'), stopped = ask('停掉');
  store.save = diskFull; // 消息已经收下，派发在下一个微任务里。
  await runtime.idle();
  store.save = save;
  for (const id of [waiting, stopped]) assert.match(runtime.get(id).blockedReason!, /^调用状态无法保存：ENOSPC.*重新启动工作台/);
  runtime.cancel(stopped);
  const other = ask('别的聊天'); await runtime.idle();
  assert.equal(runtime.get(other).turns[0]!.status, 'completed');

  const again = chats(root).runtime; again.recover(); await again.idle();
  assert.deepEqual([waiting, stopped].map(id => [again.get(id).blockedReason, again.get(id).turns[0]!.status]), [[undefined, 'completed'], [undefined, 'cancelled']]);
  assert.deepEqual(again.store.messages(waiting).items.map(item => item.text), ['等着', '好了']);
  await again.shutdown();
});

test('机器人服务的程序启动不了：说明原因，服务继续', async () => {
  const manager = new BotDeployManager({ env: {}, nodePath: path.join(tempDir('stays-up-bot-'), 'node-is-gone'), config: { muse: { mode: 'local', port: 0, mockMode: true } } });
  await assert.rejects(manager.deploy('muse'), /Failed to start the local muse process: .*ENOENT/);
  await manager.dispose();
});

test('WSL 没读完输入就退出：只有这次运行失败，服务继续', async () => {
  const root = tempDir('stays-up-wsl-'); const copy = path.join(root, 'copy'); mkdirSync(copy);
  writeFileSync(path.join(copy, 'large.bin'), Buffer.alloc(4 * 1024 * 1024, 7));
  const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
  const source = (name: string) => readFileSync(new URL(`../src/chat/${name}`, import.meta.url));
  const tool = sha256('tool'), node = '/opt/node';
  const checks = ['verified', 'positiveWrite', 'outsideReadDenied', 'outsideWriteDenied', 'fakeCredentialReadDenied', 'networkDenied', 'subprocessEscapeDenied', 'outsideSampleHostReadable',
    'outsideSampleHostWritable', 'fakeCredentialSampleHostReadable', 'networkControlReachable', 'childProcessWorks', 'childOutsideReadDenied', 'childFakeCredentialReadDenied', 'childOutsideWriteDenied',
    'childNetworkDenied', 'normalTreeTerminationConfirmed', 'earlyParentTreeTerminationConfirmed', 'cancelTreeTerminationConfirmed'];
  const proof = path.join(root, 'proof.json');
  writeFileSync(proof, JSON.stringify({ version: 1, platform: 'linux', distro: 'gone', verifiedAt: new Date().toISOString(), nodePath: node, nodeSha256: tool,
    bwrapPath: '/usr/bin/bwrap', bwrapSha256: tool, setsidPath: '/usr/bin/setsid', setsidSha256: tool, unsharePath: '/usr/bin/unshare', unshareSha256: tool,
    runtimeSha256: sha256(source('wsl-test-runtime.mjs').toString('utf8')), hostRunnerSha256: sha256(source('runner-wsl.ts')),
    policySha256: sha256(JSON.stringify({ version: 1, network: 'none', writableScope: 'derived-test-copy', executable: node, allowedEnv: ['CI'] })), ...Object.fromEntries(checks.map(name => [name, true])) }));
  // Node 不认识 wsl.exe 的参数，马上退出，就像发行版已经不在了的 wsl.exe。
  const { runner, availability } = loadWslTestRunner(proof, { workRootWindows: root, wslExecutable: process.execPath, linuxNode: node, distro: 'gone', allowedEnv: ['CI'] });
  assert.ok(runner, availability.reason);
  const ticket = runner.issueTicket('call', { executable: node, args: ['test.mjs'], cwd: copy, timeoutMs: 30_000, network: 'none', platform: 'linux' }, copy);
  const result = await runner.run(ticket, 'call');
  assert.equal(result.timedOut, false);
  assert.match(result.terminationWarning ?? '', /无法确认/);
  assert.match(result.stderrTail, /bad option/);
});
