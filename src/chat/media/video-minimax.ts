import { spawn, type ChildProcess } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { killTree } from '../../adapters/process.js';
import { assertEndpoint, requestPinned } from '../extensions/mcp-client.js';
import type { VideoMediaConfig } from './config.js';
import {
  assertVideoBytes,
  buildMultipartFormData,
  isLoopbackUrl,
  resolveAspectDimensions,
  sleepAbortable,
} from './helpers.js';
import type {
  StagedMediaFile,
  VideoEngineOutput,
  VideoGenerateInput,
  VideoProviderRuntimeStatus,
} from './types.js';
import {
  buildMinimaxComfyGraph,
  defaultMinimaxSpawnSpec,
  extractComfyVideoOutput,
  resolveMinimaxInstallDir,
  snapMinimaxDim,
  snapMinimaxLength,
  type ComfyNodeSpec,
  type ComfyOutputFileRef,
  type MinimaxGraphParams,
  type MinimaxSpawnResolver,
  type MinimaxSpawnSpec,
} from './video-minimax-graph.js';

export {
  buildMinimaxComfyGraph,
  extractComfyVideoOutput,
  resolveMinimaxInstallDir,
  snapMinimaxDim,
  snapMinimaxLength,
  type ComfyNodeSpec,
  type ComfyOutputFileRef,
  type MinimaxGraphParams,
  type MinimaxSpawnResolver,
  type MinimaxSpawnSpec,
};

interface ManagedProcess {
  child: ChildProcess;
  pid: number;
  endpoint: string;
  logTail: string;
}

export class MinimaxVideoEngine {
  private managed?: ManagedProcess;
  private starting?: Promise<VideoProviderRuntimeStatus>;

  constructor(
    private readonly options: {
      spawnResolver?: MinimaxSpawnResolver;
      env?: NodeJS.ProcessEnv;
      searchDrives?: readonly string[];
    } = {},
  ) {}

  private endpointUrl(config: VideoMediaConfig['minimax']): URL {
    return assertEndpoint(config.endpoint.trim());
  }

  private async getJson(base: URL, route: string, timeoutMs: number, signal: AbortSignal): Promise<unknown> {
    const res = await requestPinned(new URL(route, base), {
      method: 'GET',
      headers: { accept: 'application/json' },
      maxBytes: 4 * 1024 * 1024,
      timeoutMs,
      signal,
    });
    if (res.status < 200 || res.status >= 300) throw new Error(`ComfyUI ${route} HTTP ${res.status}`);
    return JSON.parse(res.body.toString('utf8')) as unknown;
  }

  async probe(config: VideoMediaConfig['minimax'], signal?: AbortSignal): Promise<VideoProviderRuntimeStatus> {
    const endpoint = config.endpoint.trim();
    const resolvedDir = resolveMinimaxInstallDir(config.installDir, this.options.env, this.options.searchDrives);
    const installDirExists = Boolean(resolvedDir && existsSync(resolvedDir));
    const isManaged = Boolean(this.managed && this.managed.child.exitCode === null && this.managed.endpoint === endpoint);

    let url: URL;
    try {
      url = this.endpointUrl(config);
    } catch (error) {
      return {
        provider: 'minimax',
        ready: false,
        running: false,
        managedByWorkbench: false,
        endpoint,
        installDirExists,
        detail: error instanceof Error ? error.message : 'MiniMax 端点无效',
      };
    }

    const probeSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(2_500)]) : AbortSignal.timeout(2_500);
    try {
      await this.getJson(url, '/system_stats', 2_500, probeSignal);
      let queueRunning: number | undefined;
      let queuePending: number | undefined;
      try {
        const queue = (await this.getJson(url, '/queue', 2_500, probeSignal)) as { queue_running?: unknown; queue_pending?: unknown };
        if (Array.isArray(queue.queue_running)) queueRunning = queue.queue_running.length;
        if (Array.isArray(queue.queue_pending)) queuePending = queue.queue_pending.length;
      } catch {
        /* queue stats optional */
      }
      return {
        provider: 'minimax',
        ready: true,
        running: true,
        managedByWorkbench: isManaged,
        ...(isManaged && this.managed ? { pid: this.managed.pid } : {}),
        endpoint,
        installDirExists,
        ...(queueRunning !== undefined ? { queueRunning } : {}),
        ...(queuePending !== undefined ? { queuePending } : {}),
        detail: isManaged ? `MiniMax-H3 ComfyUI 运行中（工作台托管 PID ${this.managed!.pid}）` : 'MiniMax-H3 ComfyUI 运行中（外部进程）',
      };
    } catch {
      return {
        provider: 'minimax',
        ready: false,
        running: false,
        managedByWorkbench: isManaged,
        ...(isManaged && this.managed ? { pid: this.managed.pid } : {}),
        endpoint,
        installDirExists,
        detail: installDirExists
          ? `MiniMax-H3 ComfyUI 未运行（可在环境设置中启动 ${endpoint}）`
          : `MiniMax-H3 未运行且未找到安装目录（请在设置中配置 installDir 或设置 MINIMAX_H3_DIR${config.installDir.trim() ? `: ${config.installDir}` : ''}）`,
      };
    }
  }

  async start(config: VideoMediaConfig['minimax'], signal?: AbortSignal): Promise<VideoProviderRuntimeStatus> {
    if (this.starting) return this.starting;
    this.starting = this.startInternal(config, signal).finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async startInternal(config: VideoMediaConfig['minimax'], signal?: AbortSignal): Promise<VideoProviderRuntimeStatus> {
    const url = this.endpointUrl(config);
    if (!isLoopbackUrl(url)) throw new Error('仅允许启动本机 loopback 地址的 MiniMax-H3 ComfyUI 服务');

    const existing = await this.probe(config, signal);
    if (existing.running) return existing;
    if (this.managed) await this.stop(config);

    const spec = this.options.spawnResolver
      ? this.options.spawnResolver(config, url)
      : defaultMinimaxSpawnSpec(config, url, this.options.env, this.options.searchDrives);
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const managed: ManagedProcess = { child, pid: child.pid ?? 0, endpoint: config.endpoint.trim(), logTail: '' };
    const appendLog = (chunk: Buffer) => {
      managed.logTail = (managed.logTail + chunk.toString('utf8')).slice(-8_192);
    };
    child.stdout?.on('data', appendLog);
    child.stderr?.on('data', appendLog);

    let spawnError: Error | undefined;
    let exitedCode: number | null | undefined;
    child.once('error', err => { spawnError = err; });
    child.once('exit', code => {
      exitedCode = code;
      if (this.managed === managed) this.managed = undefined;
    });

    await new Promise<void>((resolve, reject) => {
      if (child.pid) { managed.pid = child.pid; return resolve(); }
      child.once('spawn', () => { managed.pid = child.pid ?? 0; resolve(); });
      child.once('error', err => reject(new Error(`MiniMax-H3 启动失败: ${err.message}`)));
    });

    this.managed = managed;
    const deadline = Date.now() + config.startupTimeoutMs;
    const waitSignal = signal ?? new AbortController().signal;
    try {
      while (Date.now() < deadline) {
        waitSignal.throwIfAborted();
        if (spawnError) throw new Error(`MiniMax-H3 启动异常: ${spawnError.message}`);
        if (exitedCode !== undefined) {
          throw new Error(`MiniMax-H3 进程提前退出 (${exitedCode}): ${managed.logTail.trim().slice(-400)}`);
        }
        const status = await this.probe(config, waitSignal);
        if (status.running) return status;
        await sleepAbortable(Math.min(500, config.pollIntervalMs), waitSignal);
      }
      throw new Error(`MiniMax-H3 启动等待超时 (${config.startupTimeoutMs}ms): ${managed.logTail.trim().slice(-300)}`);
    } catch (error) {
      if (this.managed === managed) {
        const pid = managed.pid;
        this.managed = undefined;
        if (pid > 0 && child.exitCode === null) await killTree(pid);
      }
      throw error;
    }
  }

  async stop(config?: VideoMediaConfig['minimax']): Promise<VideoProviderRuntimeStatus> {
    const owned = this.managed;
    if (!owned) {
      if (config) {
        const current = await this.probe(config);
        return {
          ...current,
          detail: current.running ? 'MiniMax-H3 由外部进程运行，工作台不会强杀非托管进程' : 'MiniMax-H3 未运行',
        };
      }
      return { provider: 'minimax', ready: false, running: false, managedByWorkbench: false, detail: 'MiniMax-H3 未由工作台托管' };
    }

    this.managed = undefined;
    if (owned.pid > 0 && owned.child.exitCode === null) {
      await killTree(owned.pid);
      await new Promise<void>(resolve => {
        if (owned.child.exitCode !== null) return resolve();
        const timer = setTimeout(resolve, 2_000);
        owned.child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    if (config) return this.probe(config);
    return {
      provider: 'minimax',
      ready: false,
      running: false,
      managedByWorkbench: false,
      endpoint: owned.endpoint,
      detail: '已停止工作台托管的 MiniMax-H3 进程',
    };
  }

  async dispose(): Promise<void> {
    if (this.managed) await this.stop();
  }

  private async uploadImage(base: URL, image: StagedMediaFile, timeoutMs: number, signal: AbortSignal): Promise<string> {
    const ext = image.mime === 'image/png' ? 'png' : image.mime === 'image/webp' ? 'webp' : 'jpg';
    const { body, contentType } = buildMultipartFormData([
      { name: 'type', value: 'input' },
      { name: 'subfolder', value: 'dmw' },
      { name: 'overwrite', value: 'true' },
      { name: 'image', filename: `dmw-${randomUUID().slice(0, 12)}.${ext}`, contentType: image.mime, data: image.bytes },
    ]);
    const res = await requestPinned(new URL('/upload/image', base), {
      method: 'POST',
      headers: { 'content-type': contentType, accept: 'application/json' },
      body,
      maxBytes: 2 * 1024 * 1024,
      timeoutMs,
      signal,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`MiniMax-H3 上传关键帧失败 HTTP ${res.status}: ${res.body.toString('utf8').slice(0, 200)}`);
    }
    const parsed = JSON.parse(res.body.toString('utf8')) as { name?: unknown; subfolder?: unknown };
    if (typeof parsed.name !== 'string' || !parsed.name) throw new Error('MiniMax-H3 /upload/image 未返回文件名');
    const subfolder = typeof parsed.subfolder === 'string' && parsed.subfolder ? `${parsed.subfolder}/` : '';
    return `${subfolder}${parsed.name}`;
  }

  private async bestEffortInterrupt(base: URL): Promise<void> {
    try {
      await requestPinned(new URL('/interrupt', base), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: Buffer.from('{}', 'utf8'),
        maxBytes: 64 * 1024,
        timeoutMs: 3_000,
        signal: AbortSignal.timeout(3_000),
      });
    } catch {
      /* best-effort cancel */
    }
  }

  async generate(
    input: VideoGenerateInput,
    videoConfig: VideoMediaConfig,
    staged: { firstFrame?: StagedMediaFile; lastFrame?: StagedMediaFile },
    signal: AbortSignal,
  ): Promise<VideoEngineOutput> {
    const cfg = videoConfig.minimax;
    const base = this.endpointUrl(cfg);
    const startedAt = Date.now();
    const remainingMs = () => Math.max(1_000, videoConfig.timeoutMs - (Date.now() - startedAt));

    const current = await this.probe(cfg, signal);
    if (!current.running) {
      if (cfg.autoStart) await this.start(cfg, signal);
      else throw new Error(`MiniMax-H3 ComfyUI 服务未运行 (${cfg.endpoint})，请在环境设置中启动服务或开启 autoStart`);
    }

    const aspectDims = resolveAspectDimensions(input.aspectRatio, cfg.defaultWidth, cfg.defaultHeight, 'minimax');
    const width = snapMinimaxDim(input.width ?? aspectDims.width);
    const height = snapMinimaxDim(input.height ?? aspectDims.height);
    const length = snapMinimaxLength(input.durationSec ?? cfg.defaultDurationSec);
    const steps = input.steps ?? cfg.steps;
    const enableAudio = input.enableAudio ?? cfg.enableAudio;
    const seed = input.seed ?? randomInt(1, 2_147_483_647);

    const inputHashes: string[] = [];
    let firstFrameRef: string | undefined;
    let lastFrameRef: string | undefined;
    if (staged.firstFrame) {
      firstFrameRef = await this.uploadImage(base, staged.firstFrame, Math.min(30_000, remainingMs()), signal);
      inputHashes.push(staged.firstFrame.hash);
    }
    if (staged.lastFrame) {
      if (staged.firstFrame && staged.lastFrame.fileId === staged.firstFrame.fileId) {
        lastFrameRef = firstFrameRef;
      } else {
        lastFrameRef = await this.uploadImage(base, staged.lastFrame, Math.min(30_000, remainingMs()), signal);
        inputHashes.push(staged.lastFrame.hash);
      }
    }

    const jobId = randomUUID().slice(0, 12);
    const graph = buildMinimaxComfyGraph({
      prompt: input.prompt, width, height, length, steps, seed, enableAudio,
      filenamePrefix: `DMW/${jobId}`, unetModel: cfg.unetModel, loraModel: cfg.loraModel,
      clipModel: cfg.clipModel, videoVaeModel: cfg.videoVaeModel, audioVaeModel: cfg.audioVaeModel,
      firstFrameRef, lastFrameRef,
    });

    const submitRes = await requestPinned(new URL('/prompt', base), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: Buffer.from(JSON.stringify({ prompt: graph, client_id: `dmw-${jobId}` }), 'utf8'),
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: Math.min(30_000, remainingMs()),
      signal,
    });
    if (submitRes.status < 200 || submitRes.status >= 300) {
      throw new Error(`MiniMax-H3 提交任务失败 HTTP ${submitRes.status}: ${submitRes.body.toString('utf8').slice(0, 300)}`);
    }
    const submitJson = JSON.parse(submitRes.body.toString('utf8')) as { prompt_id?: unknown; error?: unknown; node_errors?: Record<string, unknown> };
    if (typeof submitJson.prompt_id !== 'string' || !submitJson.prompt_id) {
      throw new Error(`MiniMax-H3 未返回 prompt_id: ${JSON.stringify(submitJson.error ?? submitJson.node_errors ?? submitJson).slice(0, 300)}`);
    }
    const promptId = submitJson.prompt_id;

    let interrupted = false;
    const onAbort = () => { if (!interrupted) { interrupted = true; void this.bestEffortInterrupt(base); } };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      let outputRef: ComfyOutputFileRef | null = null;
      while (!outputRef) {
        if (Date.now() - startedAt > videoConfig.timeoutMs) {
          void this.bestEffortInterrupt(base);
          throw new Error(`MiniMax-H3 视频生成超时 (${videoConfig.timeoutMs}ms)`);
        }
        await sleepAbortable(cfg.pollIntervalMs, signal);
        const history = (await this.getJson(base, `/history/${encodeURIComponent(promptId)}`, Math.min(15_000, remainingMs()), signal)) as Record<string, unknown>;
        const entry = history?.[promptId] as { status?: { status_str?: unknown; messages?: unknown; completed?: unknown }; outputs?: unknown } | undefined;
        if (!entry) continue;

        const statusStr = String(entry.status?.status_str ?? '').toLowerCase();
        if (statusStr === 'error') {
          throw new Error(`MiniMax-H3 ComfyUI 执行失败: ${JSON.stringify(entry.status?.messages ?? 'execution error').slice(0, 400)}`);
        }
        const found = extractComfyVideoOutput(entry);
        if (found) { outputRef = found; break; }
        if (statusStr === 'success' || entry.status?.completed === true) {
          throw new Error('MiniMax-H3 任务已完成但 ComfyUI 输出中未找到视频文件 (.mp4/.webm/.mkv)');
        }
      }

      const viewUrl = new URL('/view', base);
      viewUrl.searchParams.set('filename', outputRef.filename);
      if (outputRef.subfolder) viewUrl.searchParams.set('subfolder', outputRef.subfolder);
      viewUrl.searchParams.set('type', outputRef.type);

      const downloadRes = await requestPinned(viewUrl, { method: 'GET', maxBytes: videoConfig.maxOutputBytes, timeoutMs: remainingMs(), signal });
      if (downloadRes.status < 200 || downloadRes.status >= 300) {
        throw new Error(`MiniMax-H3 下载视频失败 HTTP ${downloadRes.status}`);
      }
      const checked = assertVideoBytes(downloadRes.body, outputRef.filename, videoConfig.maxOutputBytes);
      return {
        bytes: downloadRes.body,
        mime: checked.mime,
        extension: checked.extension,
        width,
        height,
        durationSec: Number((length / 24).toFixed(2)),
        fps: 24,
        inputHashes: [...new Set(inputHashes)],
        summary: `MiniMax-H3 已生成视频 (${width}x${height}, ${length} 帧 @ 24fps, ${firstFrameRef ? (lastFrameRef ? 'FL2V' : 'I2V') : 'T2V'})`,
        metadata: { promptId, seed, steps, length, enableAudio, filename: outputRef.filename },
      };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
