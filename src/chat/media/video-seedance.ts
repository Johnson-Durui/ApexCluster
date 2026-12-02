import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertEndpoint, requestPinned } from '../extensions/mcp-client.js';
import type { VideoMediaConfig } from './config.js';
import {
  assertVideoBytes,
  extractVideoBytesFromRecord,
  isLoopbackUrl,
  resolveAspectDimensions,
  resolveBearerToken,
  resolveCliExecutable,
  runLocalCliMediaJob,
  runRestVideoRequest,
  sleepAbortable,
} from './helpers.js';
import { filterArgsBySchema, formatGuidanceIfBlocked, StreamableMcpClient } from './seedance-mcp-client.js';
import type {
  StagedMediaFile,
  VideoEngineOutput,
  VideoGenerateInput,
  VideoProviderRuntimeStatus,
} from './types.js';

export class SeedanceVideoEngine {
  constructor(private readonly options: { workRoot: string; env?: NodeJS.ProcessEnv }) {}

  private defaultTokenPath(): string | undefined {
    const env = this.options.env ?? process.env;
    return env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'JianyingHubMCP', 'http-device-token') : undefined;
  }

  private resolveToken(cfg: VideoMediaConfig['seedance']): string | undefined {
    return resolveBearerToken({
      apiKeyEnv: cfg.apiKeyEnv,
      tokenFilePath: cfg.tokenFilePath,
      defaultTokenFilePath: this.defaultTokenPath(),
      env: this.options.env,
    }).token;
  }

  async probe(cfg: VideoMediaConfig['seedance'], signal?: AbortSignal): Promise<VideoProviderRuntimeStatus> {
    if (cfg.transport === 'local-cli') {
      if (!cfg.command.trim()) return { provider: 'seedance', ready: false, detail: 'Seedance local-cli 模式未配置 command' };
      const resolved = resolveCliExecutable(cfg.command, this.options.env);
      return resolved
        ? { provider: 'seedance', ready: true, binaryPath: resolved.file, detail: `Seedance CLI 已定位 (${resolved.file})` }
        : { provider: 'seedance', ready: false, detail: `未找到 Seedance CLI 命令: ${cfg.command}` };
    }

    const endpoint = cfg.endpoint.trim();
    if (!endpoint) return { provider: 'seedance', ready: false, detail: 'Seedance endpoint 未配置' };
    let url: URL;
    try {
      url = assertEndpoint(endpoint);
    } catch (error) {
      return { provider: 'seedance', ready: false, endpoint, detail: error instanceof Error ? error.message : '端点无效' };
    }

    let token: string | undefined;
    try {
      token = this.resolveToken(cfg);
    } catch (error) {
      return { provider: 'seedance', ready: false, endpoint, detail: error instanceof Error ? error.message : '令牌读取失败' };
    }

    const probeSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(3_000)]) : AbortSignal.timeout(3_000);
    if (cfg.transport === 'mcp-http') {
      const client = new StreamableMcpClient(url, { token, timeoutMs: 3_000, maxBytes: 2 * 1024 * 1024, signal: probeSignal });
      try {
        await client.initialize(3_000);
        const tools = await client.listTools(3_000);
        const names = tools.map(t => t.name);
        const isJianying = names.includes('get_jianying_state') && names.includes('get_task');
        return {
          provider: 'seedance',
          ready: true,
          running: true,
          endpoint,
          detail: isJianying
            ? `Seedance JianyingHubMCP 已就绪 (${tools.length} 个工具, kind=${cfg.jianyingKind})`
            : `Seedance MCP 已就绪 (${tools.length} 个工具${cfg.mcpToolName ? `, tool=${cfg.mcpToolName}` : ''})`,
        };
      } catch (error) {
        return {
          provider: 'seedance',
          ready: false,
          running: false,
          endpoint,
          detail: error instanceof Error ? error.message : 'Seedance MCP 探测失败',
        };
      } finally {
        await client.close();
      }
    }

    if (!isLoopbackUrl(url)) {
      return { provider: 'seedance', ready: true, endpoint, detail: 'Seedance 远程 HTTP 端点已配置（调用时验证）' };
    }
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
        provider: 'seedance',
        ready: ok,
        running: ok,
        endpoint,
        detail: ok ? `Seedance local-http 已就绪 (${endpoint})` : `Seedance local-http 返回 HTTP ${res.status}`,
      };
    } catch {
      return { provider: 'seedance', ready: false, running: false, endpoint, detail: `Seedance local-http 未监听 (${endpoint})` };
    }
  }

  private async runMcpHttp(
    input: VideoGenerateInput,
    videoConfig: VideoMediaConfig,
    staged: { images: StagedMediaFile[] },
    signal: AbortSignal,
  ): Promise<VideoEngineOutput> {
    const cfg = videoConfig.seedance;
    const url = assertEndpoint(cfg.endpoint.trim());
    const token = this.resolveToken(cfg);
    const startedAt = Date.now();
    const remainingMs = () => Math.max(1_000, videoConfig.timeoutMs - (Date.now() - startedAt));
    const perCallMs = () => Math.min(28_000, remainingMs());

    const aspectDims = resolveAspectDimensions(input.aspectRatio, 1_280, 720, 'hd');
    const width = input.width ?? aspectDims.width;
    const height = input.height ?? aspectDims.height;
    const durationSec = input.durationSec ?? 5;

    const jobDir = path.join(this.options.workRoot, 'video-tmp', `seedance-${randomUUID()}`);
    mkdirSync(jobDir, { recursive: true });
    const client = new StreamableMcpClient(url, {
      token,
      timeoutMs: Math.min(28_000, videoConfig.timeoutMs),
      maxBytes: Math.min(videoConfig.maxOutputBytes, 32 * 1024 * 1024),
      signal,
    });

    try {
      const stagedPaths: string[] = [];
      const inputHashes: string[] = [];
      for (let i = 0; i < staged.images.length; i++) {
        const img = staged.images[i]!;
        const ext = img.mime === 'image/png' ? 'png' : img.mime === 'image/webp' ? 'webp' : 'jpg';
        const filePath = path.join(jobDir, `ref-${i}.${ext}`);
        writeFileSync(filePath, img.bytes);
        stagedPaths.push(filePath);
        inputHashes.push(img.hash);
      }

      await client.initialize(perCallMs());
      const tools = await client.listTools(perCallMs());
      const byName = new Map(tools.map(t => [t.name, t]));
      const explicitTool = cfg.mcpToolName.trim();

      const extractOutput = async (payload: Record<string, unknown> | undefined, summary: string) => {
        const extracted = await extractVideoBytesFromRecord(payload, {
          maxBytes: videoConfig.maxOutputBytes,
          timeoutMs: remainingMs(),
          signal,
          authOrigin: url.origin,
          authToken: token,
          allowLocalPath: isLoopbackUrl(url),
        });
        if (!extracted) return null;
        const checked = assertVideoBytes(extracted.bytes, extracted.filename, videoConfig.maxOutputBytes);
        return {
          bytes: extracted.bytes,
          mime: checked.mime,
          extension: checked.extension,
          width,
          height,
          durationSec,
          inputHashes: [...new Set(inputHashes)],
          summary,
          metadata: { transport: 'mcp-http', endpoint: cfg.endpoint },
        } satisfies VideoEngineOutput;
      };

      const isJianying =
        !explicitTool &&
        byName.has('get_jianying_state') &&
        byName.has('get_task') &&
        (byName.has('create_and_submit_task') || byName.has('submit_task'));

      if (isJianying) {
        const kind = cfg.jianyingKind;
        const stateRes = await client.callTool('get_jianying_state', { kind }, perCallMs());
        if (stateRes.isError) throw new Error(`JianyingHub 状态查询失败: ${stateRes.text.slice(0, 300)}`);
        const stateBlocked = formatGuidanceIfBlocked(stateRes.payload, stateRes.text);
        if (stateBlocked) throw new Error(stateBlocked);

        const requestId = `dmw-${randomUUID()}`;
        const hostConversationId =
          typeof stateRes.payload?.hostConversationId === 'string'
            ? stateRes.payload.hostConversationId
            : `dmw-conv-${randomUUID().slice(0, 8)}`;
        const attachments = stagedPaths.length ? stagedPaths.map(p => ({ path: p })) : undefined;

        const hasBoundSession =
          byName.has('submit_task') &&
          typeof stateRes.payload?.workspaceId === 'string' &&
          typeof stateRes.payload?.agentSessionId === 'string' &&
          stateRes.payload?.contextVersion !== undefined;

        const submitRes = hasBoundSession
          ? await client.callTool(
              'submit_task',
              {
                kind, prompt: input.prompt, requestId, workspaceId: stateRes.payload!.workspaceId,
                hostConversationId, agentSessionId: stateRes.payload!.agentSessionId,
                contextVersion: stateRes.payload!.contextVersion, ...(attachments ? { attachments } : {}),
              },
              perCallMs(),
            )
          : await client.callTool(
              'create_and_submit_task',
              { kind, requestId, hostConversationId, prompt: input.prompt, ...(attachments ? { attachments } : {}) },
              perCallMs(),
            );

        if (submitRes.isError) throw new Error(`JianyingHub 任务提交失败: ${submitRes.text.slice(0, 300)}`);
        const submitBlocked = formatGuidanceIfBlocked(submitRes.payload, submitRes.text);
        if (submitBlocked) throw new Error(submitBlocked);

        const direct = await extractOutput(submitRes.payload, `Seedance (JianyingHubMCP/${kind}) 已生成视频`);
        if (direct) return direct;

        const taskId = [submitRes.payload?.taskId, submitRes.payload?.id].find((v): v is string => typeof v === 'string' && v.length > 0);
        if (!taskId) throw new Error(`JianyingHub 未返回 taskId: ${submitRes.text.slice(0, 300)}`);

        const workspaceId =
          typeof submitRes.payload?.workspaceId === 'string'
            ? submitRes.payload.workspaceId
            : typeof stateRes.payload?.workspaceId === 'string'
              ? stateRes.payload.workspaceId
              : undefined;

        const onAbort = () => {
          if (byName.has('cancel_task')) void client.callTool('cancel_task', { kind, taskId, confirmed: true }, 3_000).catch(() => undefined);
        };
        signal.addEventListener('abort', onAbort, { once: true });

        try {
          for (;;) {
            if (Date.now() - startedAt > videoConfig.timeoutMs) throw new Error('Seedance JianyingHub 任务轮询超时');
            await sleepAbortable(cfg.pollIntervalMs, signal);
            const pollRes = await client.callTool(
              'get_task',
              { kind, taskId, waitSeconds: Math.min(20, Math.max(1, Math.round(cfg.pollIntervalMs / 1000))) },
              perCallMs(),
            );
            if (pollRes.isError) throw new Error(`JianyingHub 任务轮询失败: ${pollRes.text.slice(0, 300)}`);
            const blockedMsg = formatGuidanceIfBlocked(pollRes.payload, pollRes.text);
            if (blockedMsg) throw new Error(blockedMsg);

            const status = String(pollRes.payload?.status ?? pollRes.payload?.state ?? '').toLowerCase();
            if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
              throw new Error(`JianyingHub 视频任务失败 (${status}): ${pollRes.text.slice(0, 300)}`);
            }
            const done = await extractOutput(pollRes.payload, `Seedance (JianyingHubMCP/${kind}) 已生成视频`);
            if (done) return done;

            if (['completed', 'succeeded', 'success', 'done'].includes(status)) {
              if (byName.has('export_video')) {
                const expRes = await client.callTool(
                  'export_video',
                  { taskId, ...(workspaceId ? { workspaceId } : {}), requestId: `exp-${randomUUID()}`, confirmed: true },
                  perCallMs(),
                );
                if (expRes.isError) throw new Error(`JianyingHub 导出视频失败: ${expRes.text.slice(0, 300)}`);
                const exported = await extractOutput(expRes.payload, `Seedance (JianyingHubMCP/${kind}) 已导出视频`);
                if (exported) return exported;
              }
              throw new Error('JianyingHub 任务完成但未返回可读取的视频路径或链接');
            }
          }
        } finally {
          signal.removeEventListener('abort', onAbort);
        }
      }

      const toolName =
        explicitTool ||
        ['generate_video', 'seedance_generate', 'video_generate', 'create_video'].find(candidate => byName.has(candidate)) ||
        '';
      if (!toolName || !byName.has(toolName)) {
        throw new Error(`Seedance MCP 未找到目标工具 "${toolName || '(未指定)'}"，服务端声明工具: ${tools.map(t => t.name).join(', ') || '(无)'}`);
      }
      const rawArgs: Record<string, unknown> = {
        prompt: input.prompt, durationSec, width, height,
        ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
        ...(stagedPaths.length ? { imagePaths: stagedPaths, firstFramePath: stagedPaths[0] } : {}),
        ...(stagedPaths.length >= 2 ? { lastFramePath: stagedPaths[stagedPaths.length - 1] } : {}),
      };
      const callRes = await client.callTool(toolName, filterArgsBySchema(rawArgs, byName.get(toolName)!.inputSchema), remainingMs());
      if (callRes.isError) throw new Error(`Seedance MCP 工具 ${toolName} 失败: ${callRes.text.slice(0, 300)}`);
      const blockedMsg = formatGuidanceIfBlocked(callRes.payload, callRes.text);
      if (blockedMsg) throw new Error(blockedMsg);

      const direct = await extractOutput(callRes.payload, `Seedance MCP (${toolName}) 已生成视频`);
      if (direct) return direct;

      const taskId = [callRes.payload?.taskId, callRes.payload?.jobId, callRes.payload?.id].find((v): v is string => typeof v === 'string' && v.length > 0);
      const statusTool = ['get_task', 'get_video_status', 'poll_task'].find(name => byName.has(name));
      if (taskId && statusTool) {
        for (;;) {
          if (Date.now() - startedAt > videoConfig.timeoutMs) throw new Error('Seedance MCP 异步轮询超时');
          await sleepAbortable(cfg.pollIntervalMs, signal);
          const poll = await client.callTool(statusTool, { taskId }, perCallMs());
          if (poll.isError) throw new Error(`Seedance MCP 轮询失败: ${poll.text.slice(0, 300)}`);
          const pollBlocked = formatGuidanceIfBlocked(poll.payload, poll.text);
          if (pollBlocked) throw new Error(pollBlocked);
          const st = String(poll.payload?.status ?? poll.payload?.state ?? '').toLowerCase();
          if (['failed', 'error', 'cancelled'].includes(st)) throw new Error(`Seedance MCP 任务失败 (${st}): ${poll.text.slice(0, 300)}`);
          const done = await extractOutput(poll.payload, `Seedance MCP (${toolName}) 已生成视频`);
          if (done) return done;
        }
      }
      throw new Error(`Seedance MCP 工具 ${toolName} 未返回视频字节、本地路径或下载链接`);
    } finally {
      await client.close();
      rmSync(jobDir, { recursive: true, force: true });
    }
  }

  async generate(
    input: VideoGenerateInput,
    videoConfig: VideoMediaConfig,
    staged: { images: StagedMediaFile[]; firstFrame?: StagedMediaFile; lastFrame?: StagedMediaFile },
    signal: AbortSignal,
  ): Promise<VideoEngineOutput> {
    const cfg = videoConfig.seedance;
    if (cfg.transport === 'mcp-http') return this.runMcpHttp(input, videoConfig, staged, signal);

    const aspectDims = resolveAspectDimensions(input.aspectRatio, 1_280, 720, 'hd');
    const width = input.width ?? aspectDims.width;
    const height = input.height ?? aspectDims.height;
    const durationSec = input.durationSec ?? 5;
    const inputHashes = [...new Set(staged.images.map(item => item.hash))];

    if (cfg.transport === 'local-http') {
      if (!cfg.endpoint.trim()) throw new Error('Seedance local-http 模式未配置 endpoint');
      const res = await runRestVideoRequest({
        endpoint: cfg.endpoint.trim(),
        statusEndpoint: cfg.statusEndpoint.trim() || undefined,
        payload: {
          provider: 'seedance', prompt: input.prompt, durationSec, width, height,
          ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
          ...(staged.firstFrame ? { firstFrameBase64: staged.firstFrame.bytes.toString('base64') } : {}),
          ...(staged.lastFrame ? { lastFrameBase64: staged.lastFrame.bytes.toString('base64') } : {}),
        },
        authToken: this.resolveToken(cfg),
        timeoutMs: videoConfig.timeoutMs,
        pollIntervalMs: cfg.pollIntervalMs,
        maxOutputBytes: videoConfig.maxOutputBytes,
        signal,
      });
      const checked = assertVideoBytes(res.bytes, res.filename, videoConfig.maxOutputBytes);
      return {
        bytes: res.bytes, mime: checked.mime, extension: checked.extension, width, height, durationSec, inputHashes,
        summary: `Seedance (local-http) 已生成视频 (${width}x${height})`,
        metadata: { transport: 'local-http', endpoint: cfg.endpoint },
      };
    }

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
      outputFilename: 'seedance-output.mp4',
      stagedFiles,
      buildRequest: ({ stagedPaths }) => {
        const imagePaths = stagedFiles.map(f => stagedPaths[f.key]!);
        return {
          payload: {
            provider: 'seedance', prompt: input.prompt, durationSec, width, height,
            ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
            ...(input.seed !== undefined ? { seed: input.seed } : {}),
            ...(imagePaths.length ? { imagePaths, firstFramePath: imagePaths[0] } : {}),
            ...(imagePaths.length >= 2 ? { lastFramePath: imagePaths[imagePaths.length - 1] } : {}),
          },
          placeholders: {
            width: String(width), height: String(height), duration: String(durationSec),
            first_frame: imagePaths[0] ?? '', last_frame: imagePaths.length >= 2 ? imagePaths[imagePaths.length - 1]! : '',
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
      bytes: res.bytes, mime: checked.mime, extension: checked.extension, width, height, durationSec, inputHashes,
      summary: `Seedance (local-cli) 已生成视频 (${width}x${height})`,
      metadata: { transport: 'local-cli', command: cfg.command },
    };
  }
}
