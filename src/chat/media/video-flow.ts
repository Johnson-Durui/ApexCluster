import { assertEndpoint, requestPinned } from '../extensions/mcp-client.js';
import type { VideoMediaConfig } from './config.js';
import {
  assertVideoBytes,
  isLoopbackUrl,
  resolveAspectDimensions,
  resolveBearerToken,
  resolveCliExecutable,
  runLocalCliMediaJob,
  runRestVideoRequest,
} from './helpers.js';
import type {
  StagedMediaFile,
  VideoEngineOutput,
  VideoGenerateInput,
  VideoProviderRuntimeStatus,
} from './types.js';

export class FlowVideoEngine {
  constructor(private readonly options: { workRoot: string; env?: NodeJS.ProcessEnv }) {}

  private requiresPaidGate(url: URL): boolean {
    return !isLoopbackUrl(url);
  }

  async probe(cfg: VideoMediaConfig['flow'], signal?: AbortSignal): Promise<VideoProviderRuntimeStatus> {
    if (cfg.transport === 'local-cli') {
      if (!cfg.command.trim()) {
        return { provider: 'flow', ready: false, detail: 'Flow local-cli 模式未配置 command' };
      }
      const resolved = resolveCliExecutable(cfg.command, this.options.env);
      return resolved
        ? { provider: 'flow', ready: true, binaryPath: resolved.file, detail: `Flow CLI 已定位 (${resolved.file})` }
        : { provider: 'flow', ready: false, detail: `未找到 Flow CLI 命令: ${cfg.command}` };
    }

    const endpoint = cfg.endpoint.trim();
    if (!endpoint) return { provider: 'flow', ready: false, detail: 'Flow endpoint 未配置' };
    let url: URL;
    try {
      url = assertEndpoint(endpoint);
    } catch (error) {
      return { provider: 'flow', ready: false, endpoint, detail: error instanceof Error ? error.message : '端点无效' };
    }

    if (this.requiresPaidGate(url) && !cfg.allowPaidCalls) {
      return {
        provider: 'flow',
        ready: false,
        endpoint,
        detail: 'Flow 非本机 HTTPS 端点需要显式开启 allowPaidCalls',
      };
    }

    let token: string | undefined;
    try {
      token = resolveBearerToken({ apiKeyEnv: cfg.apiKeyEnv, env: this.options.env }).token;
    } catch (error) {
      return { provider: 'flow', ready: false, endpoint, detail: error instanceof Error ? error.message : '认证环境变量缺失' };
    }

    if (this.requiresPaidGate(url)) {
      return {
        provider: 'flow',
        ready: true,
        endpoint,
        detail: `Flow 远程端点已配置 (${cfg.model}，调用时验证)`,
      };
    }

    const probeSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(2_500)]) : AbortSignal.timeout(2_500);
    try {
      const target = cfg.statusEndpoint.trim() ? assertEndpoint(cfg.statusEndpoint.trim()) : url;
      const res = await requestPinned(target, {
        method: 'GET',
        headers: token ? { authorization: `Bearer ${token}` } : {},
        maxBytes: 256 * 1024,
        timeoutMs: 2_500,
        signal: probeSignal,
      });
      const ok = cfg.statusEndpoint.trim() ? res.status >= 200 && res.status < 300 : res.status < 500;
      return {
        provider: 'flow',
        ready: ok,
        running: ok,
        endpoint,
        detail: ok ? `Flow 本机网关已就绪 (${endpoint}, ${cfg.model})` : `Flow 本机网关返回 HTTP ${res.status}`,
      };
    } catch {
      return { provider: 'flow', ready: false, running: false, endpoint, detail: `Flow 本机网关未监听 (${endpoint})` };
    }
  }

  async generate(
    input: VideoGenerateInput,
    videoConfig: VideoMediaConfig,
    staged: { images: StagedMediaFile[]; firstFrame?: StagedMediaFile; lastFrame?: StagedMediaFile },
    signal: AbortSignal,
  ): Promise<VideoEngineOutput> {
    const cfg = videoConfig.flow;
    const aspectDims = resolveAspectDimensions(input.aspectRatio, 1_280, 720, 'hd');
    const width = input.width ?? aspectDims.width;
    const height = input.height ?? aspectDims.height;
    const durationSec = input.durationSec ?? 5;
    const inputHashes = [...new Set(staged.images.map(item => item.hash))];

    if (cfg.transport === 'local-http') {
      if (!cfg.endpoint.trim()) throw new Error('Flow local-http 模式未配置 endpoint');
      const url = assertEndpoint(cfg.endpoint.trim());
      if (this.requiresPaidGate(url) && !cfg.allowPaidCalls) {
        throw new Error('Flow 非本机 HTTPS 端点需要显式开启 allowPaidCalls');
      }
      const { token } = resolveBearerToken({ apiKeyEnv: cfg.apiKeyEnv, env: this.options.env });
      const res = await runRestVideoRequest({
        endpoint: cfg.endpoint.trim(),
        statusEndpoint: cfg.statusEndpoint.trim() || undefined,
        payload: {
          model: cfg.model,
          prompt: input.prompt,
          durationSec,
          width,
          height,
          ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
          ...(staged.firstFrame ? { firstFrameBase64: staged.firstFrame.bytes.toString('base64') } : {}),
          ...(staged.lastFrame ? { lastFrameBase64: staged.lastFrame.bytes.toString('base64') } : {}),
        },
        authToken: token,
        timeoutMs: videoConfig.timeoutMs,
        pollIntervalMs: cfg.pollIntervalMs,
        maxOutputBytes: videoConfig.maxOutputBytes,
        signal,
      });
      const checked = assertVideoBytes(res.bytes, res.filename, videoConfig.maxOutputBytes);
      return {
        bytes: res.bytes,
        mime: checked.mime,
        extension: checked.extension,
        width,
        height,
        durationSec,
        inputHashes,
        summary: `Flow (${cfg.model} / local-http) 已生成视频 (${width}x${height})`,
        metadata: { transport: 'local-http', model: cfg.model, endpoint: cfg.endpoint },
      };
    }

    // local-cli
    const stagedFiles = staged.images.map((img, i) => ({
      key: `image_${i}`,
      name: `frame-${i}.${img.mime === 'image/png' ? 'png' : img.mime === 'image/webp' ? 'webp' : 'jpg'}`,
      bytes: img.bytes,
    }));
    const res = await runLocalCliMediaJob({
      workRoot: this.options.workRoot,
      subdir: 'video-tmp',
      command: cfg.command,
      args: cfg.args,
      outputFilename: 'flow-output.mp4',
      stagedFiles,
      buildRequest: ({ stagedPaths }) => {
        const imagePaths = stagedFiles.map(f => stagedPaths[f.key]!);
        return {
          payload: {
            provider: 'flow',
            model: cfg.model,
            prompt: input.prompt,
            durationSec,
            width,
            height,
            ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
            ...(input.seed !== undefined ? { seed: input.seed } : {}),
            ...(imagePaths.length ? { imagePaths, firstFramePath: imagePaths[0] } : {}),
            ...(imagePaths.length >= 2 ? { lastFramePath: imagePaths[imagePaths.length - 1] } : {}),
          },
          placeholders: {
            model: cfg.model,
            width: String(width),
            height: String(height),
            duration: String(durationSec),
            first_frame: imagePaths[0] ?? '',
            last_frame: imagePaths.length >= 2 ? imagePaths[imagePaths.length - 1]! : '',
          },
        };
      },
      timeoutMs: videoConfig.timeoutMs,
      maxOutputBytes: videoConfig.maxOutputBytes,
      signal,
      env: this.options.env,
    });
    const checked = assertVideoBytes(res.bytes, res.filename, videoConfig.maxOutputBytes);
    return {
      bytes: res.bytes,
      mime: checked.mime,
      extension: checked.extension,
      width,
      height,
      durationSec,
      inputHashes,
      summary: `Flow (${cfg.model} / local-cli) 已生成视频 (${width}x${height})`,
      metadata: { transport: 'local-cli', model: cfg.model, command: cfg.command },
    };
  }
}
