import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';
import type { CapabilityCall, CapabilityReply, CapabilityStatus, ProducedFile } from '../capability-contract.js';
import { assertEndpoint } from '../extensions/mcp-client.js';
import type { ChatRecord, ToolDefinition } from '../types.js';
import { defaultVideoMediaConfig, type VideoMediaConfig } from './config.js';
import { sha256 } from './helpers.js';
import { createResilientImageInspector } from './image-inspect.js';
import {
  VIDEO_PROVIDER_IDS,
  type ImageInspector,
  type MediaReadFile,
  type StagedMediaFile,
  type VideoEngineOutput,
  type VideoMediaStatusResponse,
  type VideoProviderId,
  type VideoProviderRuntimeStatus,
} from './types.js';
import { FfmpegVideoEngine } from './video-ffmpeg.js';
import { FlowVideoEngine } from './video-flow.js';
import { MinimaxVideoEngine, type MinimaxSpawnResolver } from './video-minimax.js';
import { SeedanceVideoEngine } from './video-seedance.js';

const videoGenerateInputSchema = z
  .object({
    prompt: z.string().min(1).max(10_000),
    provider: z.enum(VIDEO_PROVIDER_IDS).optional(),
    durationSec: z.number().min(1).max(120).optional(),
    width: z.number().int().min(64).max(3_840).optional(),
    height: z.number().int().min(64).max(2_160).optional(),
    fps: z.number().int().min(1).max(60).optional(),
    aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4']).optional(),
    imageFileIds: z.array(z.string().min(1).max(100)).max(20).optional(),
    firstFrameFileId: z.string().min(1).max(100).optional(),
    lastFrameFileId: z.string().min(1).max(100).optional(),
    audioFileId: z.string().min(1).max(100).optional(),
    motionEffect: z.enum(['ken-burns', 'zoom-in', 'pan-left', 'static']).optional(),
    seed: z.number().int().min(0).max(2_147_483_647).optional(),
    enableAudio: z.boolean().optional(),
    steps: z.number().int().min(1).max(50).optional(),
  })
  .strict();

const VIDEO_GENERATE_TOOL: ToolDefinition = {
  name: 'video_generate',
  description:
    '根据提示词或已绑定分镜/首尾帧图片生成真实视频附件（MP4/WebM）。严格路由到 provider 或配置中的默认视频引擎（builtin-ffmpeg / minimax / seedance / flow），不做跨引擎静默回退。',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: '视频内容、镜头运动与画面风格描述' },
      provider: {
        type: 'string',
        enum: [...VIDEO_PROVIDER_IDS],
        description: '可选覆盖目标视频引擎；默认使用设置中启用的 provider',
      },
      durationSec: { type: 'number', minimum: 1, maximum: 120, description: '目标时长（秒）' },
      width: { type: 'integer', minimum: 64, maximum: 3840 },
      height: { type: 'integer', minimum: 64, maximum: 2160 },
      fps: { type: 'integer', minimum: 1, maximum: 60 },
      aspectRatio: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:3', '3:4'] },
      imageFileIds: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 20,
        description: '可选分镜图片附件 ID 列表（用于内置 FFmpeg 分镜合成或参考帧）',
      },
      firstFrameFileId: { type: 'string', description: '可选首帧图片附件 ID（I2V / FL2V）' },
      lastFrameFileId: { type: 'string', description: '可选尾帧图片附件 ID（FL2V）' },
      audioFileId: { type: 'string', description: '可选配音/背景音乐附件 ID（内置 FFmpeg 混音）' },
      motionEffect: { type: 'string', enum: ['ken-burns', 'zoom-in', 'pan-left', 'static'] },
      seed: { type: 'integer', minimum: 0, maximum: 2147483647 },
      enableAudio: { type: 'boolean', description: 'MiniMax-H3 是否同时生成音频轨' },
      steps: { type: 'integer', minimum: 1, maximum: 50, description: '采样步数（MiniMax-H3 默认 8）' },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
};

export interface VideoServiceManagerOptions {
  workRoot: string;
  readFile: MediaReadFile;
  inspectImage?: ImageInspector;
  ffmpegSearchRoots?: readonly string[];
  minimaxSpawnResolver?: MinimaxSpawnResolver;
  env?: NodeJS.ProcessEnv;
}

function extractMinimaxConfig(
  config: VideoMediaConfig | VideoMediaConfig['minimax'],
): VideoMediaConfig['minimax'] {
  return 'minimax' in config ? config.minimax : config;
}

export class VideoServiceManager {
  private readonly inspector: ImageInspector;
  private readonly ffmpeg: FfmpegVideoEngine;
  private readonly minimax: MinimaxVideoEngine;
  private readonly seedance: SeedanceVideoEngine;
  private readonly flow: FlowVideoEngine;

  constructor(private readonly options: VideoServiceManagerOptions) {
    this.inspector = options.inspectImage ?? createResilientImageInspector();
    this.ffmpeg = new FfmpegVideoEngine({
      workRoot: options.workRoot,
      searchRoots: options.ffmpegSearchRoots,
      env: options.env,
    });
    this.minimax = new MinimaxVideoEngine({
      spawnResolver: options.minimaxSpawnResolver,
      env: options.env,
    });
    this.seedance = new SeedanceVideoEngine({
      workRoot: options.workRoot,
      env: options.env,
    });
    this.flow = new FlowVideoEngine({
      workRoot: options.workRoot,
      env: options.env,
    });
  }

  validate(config?: VideoMediaConfig, validateOptionalFiles = true): void {
    if (!config) return;
    if (config.minimax.endpoint.trim()) assertEndpoint(config.minimax.endpoint.trim());
    if (config.seedance.endpoint.trim()) assertEndpoint(config.seedance.endpoint.trim());
    if (config.seedance.statusEndpoint.trim()) assertEndpoint(config.seedance.statusEndpoint.trim());
    if (config.flow.endpoint.trim()) assertEndpoint(config.flow.endpoint.trim());
    if (config.flow.statusEndpoint.trim()) assertEndpoint(config.flow.statusEndpoint.trim());

    if (validateOptionalFiles && config.enabled) {
      if (config.provider === 'seedance') {
        if (config.seedance.transport === 'local-cli' && !config.seedance.command.trim()) {
          throw new Error('Seedance local-cli 模式必须配置 command');
        }
        if (config.seedance.transport !== 'local-cli' && !config.seedance.endpoint.trim()) {
          throw new Error('Seedance HTTP/MCP 模式必须配置 endpoint');
        }
      }
      if (config.provider === 'flow') {
        if (config.flow.transport === 'local-cli' && !config.flow.command.trim()) {
          throw new Error('Flow local-cli 模式必须配置 command');
        }
        if (config.flow.transport !== 'local-cli' && !config.flow.endpoint.trim()) {
          throw new Error('Flow HTTP 模式必须配置 endpoint');
        }
      }
    }
  }

  tools(config?: VideoMediaConfig): ToolDefinition[] {
    return config?.enabled ? [VIDEO_GENERATE_TOOL] : [];
  }

  private async probeProvider(
    provider: VideoProviderId,
    config: VideoMediaConfig,
    signal?: AbortSignal,
  ): Promise<VideoProviderRuntimeStatus> {
    switch (provider) {
      case 'builtin-ffmpeg':
        return this.ffmpeg.probe(config.builtin);
      case 'minimax':
        return this.minimax.probe(config.minimax, signal);
      case 'seedance':
        return this.seedance.probe(config.seedance, signal);
      case 'flow':
        return this.flow.probe(config.flow, signal);
    }
  }

  async probeAll(config?: VideoMediaConfig, signal?: AbortSignal): Promise<VideoMediaStatusResponse> {
    const effective = config ?? defaultVideoMediaConfig();
    const [builtinStatus, minimaxStatus, seedanceStatus, flowStatus] = await Promise.all([
      this.probeProvider('builtin-ffmpeg', effective, signal),
      this.probeProvider('minimax', effective, signal),
      this.probeProvider('seedance', effective, signal),
      this.probeProvider('flow', effective, signal),
    ]);
    return {
      enabled: effective.enabled,
      activeProvider: effective.provider,
      providers: {
        'builtin-ffmpeg': builtinStatus,
        minimax: minimaxStatus,
        seedance: seedanceStatus,
        flow: flowStatus,
      },
    };
  }

  async status(config?: VideoMediaConfig, signal?: AbortSignal): Promise<CapabilityStatus> {
    const base = {
      id: 'media:video',
      name: '视频生成',
      tools: ['video_generate'],
      ...(config ? { fingerprint: sha256(JSON.stringify(config)) } : {}),
    };
    if (!config) return { ...base, state: 'unconfigured', reason: '未配置视频生成服务' };
    if (!config.enabled) return { ...base, state: 'disabled', reason: '视频生成服务已停用' };

    const active = await this.probeProvider(config.provider, config, signal);
    if (active.ready) {
      return { ...base, state: 'ready', reason: active.detail };
    }
    if (config.provider === 'minimax' && config.minimax.autoStart && active.installDirExists) {
      return {
        ...base,
        state: 'degraded',
        reason: 'MiniMax-H3 未运行（已开启 autoStart，首次调用时自动启动）',
      };
    }
    return { ...base, state: 'unavailable', reason: active.detail };
  }

  async startMinimax(
    config: VideoMediaConfig | VideoMediaConfig['minimax'],
    signal?: AbortSignal,
  ): Promise<VideoProviderRuntimeStatus> {
    return this.minimax.start(extractMinimaxConfig(config), signal);
  }

  async stopMinimax(
    config?: VideoMediaConfig | VideoMediaConfig['minimax'],
  ): Promise<VideoProviderRuntimeStatus> {
    return this.minimax.stop(config ? extractMinimaxConfig(config) : undefined);
  }

  async dispose(): Promise<void> {
    await this.minimax.dispose();
  }

  private async loadImageFile(chat: ChatRecord, fileId: string, signal: AbortSignal): Promise<StagedMediaFile> {
    const loaded = this.options.readFile(chat, fileId);
    if (!/^image\/(png|jpeg|webp)$/.test(loaded.metadata.mime) || loaded.bytes.length > 20 * 1024 * 1024) {
      throw new Error(`输入图片 ${fileId} 必须是 20 MiB 以内的 PNG/JPEG/WebP`);
    }
    const decoded = await this.inspector(
      { name: loaded.metadata.name, mime: loaded.metadata.mime, bytes: loaded.bytes },
      signal,
    );
    if (decoded.mime !== loaded.metadata.mime) {
      throw new Error(`输入图片 ${fileId} 实际解码格式与元数据不一致`);
    }
    return {
      fileId,
      name: loaded.metadata.name,
      mime: decoded.mime,
      hash: loaded.metadata.hash,
      bytes: loaded.bytes,
    };
  }

  private loadAudioFile(chat: ChatRecord, fileId: string): StagedMediaFile {
    const loaded = this.options.readFile(chat, fileId);
    if (loaded.bytes.length <= 0 || loaded.bytes.length > 20 * 1024 * 1024) {
      throw new Error(`音频附件 ${fileId} 为空或超过 20 MiB`);
    }
    return {
      fileId,
      name: loaded.metadata.name,
      mime: loaded.metadata.mime,
      hash: loaded.metadata.hash,
      bytes: loaded.bytes,
    };
  }

  async call(
    toolName: string,
    rawArgs: unknown,
    ctx: CapabilityCall,
    config?: VideoMediaConfig,
  ): Promise<CapabilityReply> {
    if (toolName !== 'video_generate') throw new Error(`视频服务不支持工具: ${toolName}`);
    if (!config?.enabled) throw new Error('视频生成服务未启用');

    const input = videoGenerateInputSchema.parse(rawArgs);
    const provider: VideoProviderId = input.provider ?? config.provider;

    const loadedImages = new Map<string, StagedMediaFile>();
    const getImg = async (fileId: string): Promise<StagedMediaFile> => {
      const cached = loadedImages.get(fileId);
      if (cached) return cached;
      const loaded = await this.loadImageFile(ctx.chat, fileId, ctx.signal);
      loadedImages.set(fileId, loaded);
      return loaded;
    };

    const images: StagedMediaFile[] = [];
    for (const id of input.imageFileIds ?? []) {
      images.push(await getImg(id));
    }
    const firstFrame = input.firstFrameFileId
      ? await getImg(input.firstFrameFileId)
      : images[0];
    const lastFrame = input.lastFrameFileId
      ? await getImg(input.lastFrameFileId)
      : images.length >= 2
        ? images[images.length - 1]
        : undefined;

    if (!images.length) {
      if (firstFrame) images.push(firstFrame);
      if (lastFrame && lastFrame.fileId !== firstFrame?.fileId) images.push(lastFrame);
    }
    const audio = input.audioFileId ? this.loadAudioFile(ctx.chat, input.audioFileId) : undefined;

    // Strictly route to the chosen provider with ZERO silent cross-provider fallback.
    let output: VideoEngineOutput;
    switch (provider) {
      case 'builtin-ffmpeg':
        output = await this.ffmpeg.generate(input, config, { images, audio }, ctx.signal);
        break;
      case 'minimax':
        output = await this.minimax.generate(input, config, { firstFrame, lastFrame }, ctx.signal);
        break;
      case 'seedance':
        output = await this.seedance.generate(input, config, { images, firstFrame, lastFrame }, ctx.signal);
        break;
      case 'flow':
        output = await this.flow.generate(input, config, { images, firstFrame, lastFrame }, ctx.signal);
        break;
    }

    const filename = `video-${provider}-${randomUUID().slice(0, 8)}.${output.extension}`;
    const files: ProducedFile[] = [
      {
        name: filename,
        bytes: output.bytes,
        mime: output.mime,
        ...(output.inputHashes.length ? { inputHashes: output.inputHashes } : {}),
      },
    ];

    return {
      text: output.summary,
      files,
      data: {
        provider,
        filename,
        mime: output.mime,
        bytes: output.bytes.length,
        hash: sha256(output.bytes),
        ...(output.width ? { width: output.width } : {}),
        ...(output.height ? { height: output.height } : {}),
        ...(output.durationSec ? { durationSec: output.durationSec } : {}),
        ...(output.fps ? { fps: output.fps } : {}),
        ...(output.inputHashes.length ? { inputHashes: output.inputHashes } : {}),
        ...(output.metadata ? { metadata: output.metadata } : {}),
      },
    };
  }
}
