import { z } from 'zod/v4';
import { VIDEO_PROVIDER_IDS, type GptImageMode } from './types.js';

const optionalSecretEnv = z
  .union([z.literal(''), z.string().regex(/^[A-Z_][A-Z0-9_]*$/, '环境变量名必须是合法的大写标识符')])
  .default('');

const optionalUrl = z.union([z.literal(''), z.string().url().max(2_000)]);

const noEmbeddedSecret = (value: string) =>
  !/(?:api[-_]?key|token|secret|password|bearer|cookie)\s*[=:]/i.test(value) &&
  !/:\/\/[^/@\s]+:[^/@\s]+@/.test(value);

const cliArgsSchema = z
  .array(z.string().max(2_000).refine(noEmbeddedSecret, '命令行参数不能内嵌凭据'))
  .max(32)
  .default([]);

export const gptImageMediaSchema = z
  .object({
    enabled: z.boolean().default(true),
    mode: z.enum(['local-http', 'local-cli', 'openai-api']).default('local-http'),
    model: z.string().trim().min(1).max(200).default('gpt-image-2.6-sunburst'),
    endpoint: optionalUrl.default('http://127.0.0.1:8045/v1/images/generations'),
    editEndpoint: optionalUrl.default('http://127.0.0.1:8045/v1/images/edits'),
    apiKeyEnv: optionalSecretEnv,
    allowPaidCalls: z.boolean().default(false),
    command: z.string().max(2_000).default(''),
    args: cliArgsSchema,
    quality: z.enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max']).default('high'),
    complexity: z.enum(['auto', 'low', 'medium', 'high']).default('medium'),
    outputFormat: z.enum(['png', 'jpeg', 'webp']).default('png'),
    timeoutMs: z.number().int().min(1_000).max(300_000).default(180_000),
    maxOutputBytes: z.number().int().min(1_024).max(67_108_864).default(33_554_432),
  })
  .strict();

export type GptImageMediaConfig = z.infer<typeof gptImageMediaSchema>;

export function defaultGptImageMediaConfig(mode: GptImageMode = 'local-http'): GptImageMediaConfig {
  if (mode === 'openai-api') {
    return gptImageMediaSchema.parse({
      enabled: true,
      mode: 'openai-api',
      model: 'gpt-image-2.6-sunburst',
      endpoint: 'https://api.openai.com/v1/images/generations',
      editEndpoint: 'https://api.openai.com/v1/images/edits',
      apiKeyEnv: 'OPENAI_API_KEY',
      allowPaidCalls: false,
    });
  }
  if (mode === 'local-cli') {
    return gptImageMediaSchema.parse({
      enabled: true,
      mode: 'local-cli',
      model: 'gpt-image-2.6-sunburst',
      endpoint: '',
      editEndpoint: '',
      apiKeyEnv: '',
      allowPaidCalls: false,
      command: '',
      args: [],
    });
  }
  return gptImageMediaSchema.parse({});
}

const builtinVideoSchema = z
  .object({
    ffmpegPath: z.string().max(2_000).default(''),
    ffprobePath: z.string().max(2_000).default(''),
    defaultFps: z.number().int().min(1).max(60).default(24),
    defaultDurationSec: z.number().min(1).max(120).default(5),
    defaultWidth: z.number().int().min(64).max(3_840).default(1_280),
    defaultHeight: z.number().int().min(64).max(2_160).default(720),
    motionEffect: z.enum(['ken-burns', 'zoom-in', 'pan-left', 'static']).default('ken-burns'),
  })
  .strict();

const minimaxVideoSchema = z
  .object({
    endpoint: z.string().url().max(2_000).default('http://127.0.0.1:8188'),
    installDir: z.string().max(2_000).default(''),
    autoStart: z.boolean().default(false),
    startupTimeoutMs: z.number().int().min(5_000).max(600_000).default(120_000),
    pollIntervalMs: z.number().int().min(200).max(30_000).default(2_000),
    defaultWidth: z.number().int().min(32).max(2_048).default(864),
    defaultHeight: z.number().int().min(32).max(2_048).default(480),
    defaultDurationSec: z.number().min(1).max(30).default(5),
    steps: z.number().int().min(1).max(50).default(8),
    enableAudio: z.boolean().default(true),
    unetModel: z.string().min(1).max(300).default('minimax_h3_fl2va_pruned_int8_convrot.safetensors'),
    loraModel: z.string().max(300).default('minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors'),
    clipModel: z.string().min(1).max(300).default('qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'),
    videoVaeModel: z.string().min(1).max(300).default('minimax_h3_video_vae_int8_convrot.safetensors'),
    audioVaeModel: z.string().max(300).default('minimax_h3_audio_vae_fp32.safetensors'),
  })
  .strict();

const seedanceVideoSchema = z
  .object({
    transport: z.enum(['mcp-http', 'local-http', 'local-cli']).default('mcp-http'),
    endpoint: optionalUrl.default('http://127.0.0.1:19876/mcp'),
    statusEndpoint: optionalUrl.default(''),
    mcpToolName: z.string().max(200).default(''),
    jianyingKind: z.enum(['hub', 'editor']).default('hub'),
    apiKeyEnv: optionalSecretEnv,
    tokenFilePath: z.string().max(2_000).default(''),
    command: z.string().max(2_000).default(''),
    args: cliArgsSchema,
    pollIntervalMs: z.number().int().min(200).max(60_000).default(3_000),
  })
  .strict();

const flowVideoSchema = z
  .object({
    transport: z.enum(['local-http', 'local-cli']).default('local-http'),
    endpoint: optionalUrl.default('http://127.0.0.1:18792/v1/videos/generations'),
    statusEndpoint: optionalUrl.default(''),
    model: z.string().min(1).max(200).default('veo-3.1-lite'),
    apiKeyEnv: optionalSecretEnv,
    allowPaidCalls: z.boolean().default(false),
    command: z.string().max(2_000).default(''),
    args: cliArgsSchema,
    pollIntervalMs: z.number().int().min(200).max(60_000).default(3_000),
  })
  .strict();

export const videoMediaSchema = z
  .object({
    enabled: z.boolean().default(false),
    provider: z.enum(VIDEO_PROVIDER_IDS).default('builtin-ffmpeg'),
    timeoutMs: z.number().int().min(5_000).max(1_800_000).default(600_000),
    maxOutputBytes: z.number().int().min(1_024).max(209_715_200).default(104_857_600),
    builtin: builtinVideoSchema.default(() => builtinVideoSchema.parse({})),
    minimax: minimaxVideoSchema.default(() => minimaxVideoSchema.parse({})),
    seedance: seedanceVideoSchema.default(() => seedanceVideoSchema.parse({})),
    flow: flowVideoSchema.default(() => flowVideoSchema.parse({})),
  })
  .strict();

export type VideoMediaConfig = z.infer<typeof videoMediaSchema>;

export function defaultVideoMediaConfig(): VideoMediaConfig {
  return videoMediaSchema.parse({});
}
