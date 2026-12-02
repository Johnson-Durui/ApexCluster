import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';
import type { CapabilityCall, CapabilityReply, CapabilityStatus, ProducedFile } from '../capability-contract.js';
import { assertEndpoint, requestPinned } from '../extensions/mcp-client.js';
import type { ToolDefinition } from '../types.js';
import type { GptImageMediaConfig } from './config.js';
import {
  buildMultipartFormData,
  decodeStrictBase64,
  downloadPinnedBinary,
  isLoopbackUrl,
  resolveCliExecutable,
  runLocalCliMediaJob,
  sha256,
} from './helpers.js';
import { createResilientImageInspector } from './image-inspect.js';
import type { ImageInspector, MediaReadFile } from './types.js';

export const isGptImageModel = (model: string): boolean => /^gpt-image(?:-|$)/iu.test(model.trim());

const imageGenerateInputSchema = z
  .object({
    prompt: z.string().min(1).max(10_000),
    size: z.enum(['1024x1024', '1536x1024', '1024x1536', 'auto']).default('1024x1024'),
    referenceFileId: z.string().min(1).max(100).optional(),
    quality: z.enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
    complexity: z.enum(['auto', 'low', 'medium', 'high']).optional(),
    outputFormat: z.enum(['png', 'jpeg', 'webp']).optional(),
  })
  .strict();

const IMAGE_GENERATE_TOOL: ToolDefinition = {
  name: 'image_generate',
  description:
    '使用 GPT Image 2.6（本机网关、本机 CLI 或显式授权的 OpenAI API）生成或参考编辑真实图片，返回经过像素/结构校验的图片附件。',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: '图像生成或编辑提示词' },
      size: { type: 'string', enum: ['1024x1024', '1536x1024', '1024x1536', 'auto'] },
      referenceFileId: { type: 'string', description: '可选参考图片附件 ID（用于图像编辑）' },
      quality: { type: 'string', enum: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] },
      complexity: { type: 'string', enum: ['auto', 'low', 'medium', 'high'] },
      outputFormat: { type: 'string', enum: ['png', 'jpeg', 'webp'] },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
};

export interface GptImageProviderOptions {
  workRoot: string;
  readFile: MediaReadFile;
  inspectImage?: ImageInspector;
  env?: NodeJS.ProcessEnv;
}

export class GptImageProvider {
  private readonly inspector: ImageInspector;
  private readonly env: NodeJS.ProcessEnv;
  private health?: { ok: boolean; reason?: string };

  constructor(private readonly options: GptImageProviderOptions) {
    this.inspector = options.inspectImage ?? createResilientImageInspector();
    this.env = options.env ?? process.env;
  }

  resetHealth(): void {
    this.health = undefined;
  }

  private requiresPaidGate(config: GptImageMediaConfig, endpointRaw?: string): boolean {
    if (config.mode === 'openai-api') return true;
    if (config.mode === 'local-cli') return false;
    const raw = (endpointRaw ?? config.endpoint).trim();
    if (!raw) return false;
    try {
      return !isLoopbackUrl(new URL(raw));
    } catch {
      return true;
    }
  }

  private effectiveApiKeyEnv(config: GptImageMediaConfig): string {
    const configured = config.apiKeyEnv.trim();
    if (configured) return configured;
    return config.mode === 'openai-api' ? 'OPENAI_API_KEY' : '';
  }

  validate(config: GptImageMediaConfig, validateOptionalFiles = true): void {
    if (config.endpoint.trim()) assertEndpoint(config.endpoint.trim());
    if (config.editEndpoint.trim()) assertEndpoint(config.editEndpoint.trim());
    if (config.enabled) {
      if (config.mode === 'local-cli') {
        if (!config.command.trim()) throw new Error('GPT Image local-cli 模式必须配置 command');
        if (validateOptionalFiles && !resolveCliExecutable(config.command, this.env)) {
          throw new Error(`GPT Image CLI 可执行文件未找到: ${config.command}`);
        }
      } else if (!config.endpoint.trim()) {
        throw new Error(`GPT Image ${config.mode} 模式必须配置 endpoint`);
      }
    }
  }

  isCallable(config?: GptImageMediaConfig): boolean {
    if (!config?.enabled) return false;
    if (this.requiresPaidGate(config) && !config.allowPaidCalls) return false;
    if (config.mode === 'local-cli') return Boolean(config.command.trim());
    return Boolean(config.endpoint.trim());
  }

  definitions(config?: GptImageMediaConfig): ToolDefinition[] {
    return this.isCallable(config) ? [IMAGE_GENERATE_TOOL] : [];
  }

  status(config?: GptImageMediaConfig): CapabilityStatus {
    const base = {
      id: 'media:gpt-image',
      name: 'GPT Image 2.6',
      tools: ['image_generate'],
      ...(config ? { fingerprint: sha256(JSON.stringify(config)) } : {}),
    };
    if (!config) return { ...base, state: 'unconfigured', reason: '未配置 GPT Image 2.6' };
    if (!config.enabled) return { ...base, state: 'disabled', reason: 'GPT Image 2.6 已停用' };
    if (this.requiresPaidGate(config) && !config.allowPaidCalls) {
      return { ...base, state: 'disabled', reason: '当前端点或 OpenAI API 模式需要显式允许计费调用 (allowPaidCalls)' };
    }
    if (config.mode === 'local-cli') {
      if (!config.command.trim()) return { ...base, state: 'unconfigured', reason: '未配置本机 CLI 命令' };
      const resolved = resolveCliExecutable(config.command, this.env);
      if (!resolved) return { ...base, state: 'unavailable', reason: `未找到 CLI 命令: ${config.command}` };
      return {
        ...base,
        state: this.health?.ok ? 'ready' : this.health ? 'unhealthy' : 'degraded',
        reason: this.health?.reason ?? `本机 CLI 已定位 (${resolved.file})，首次调用时验证`,
      };
    }
    if (!config.endpoint.trim()) return { ...base, state: 'unconfigured', reason: '未配置图像生成端点' };
    const envName = this.effectiveApiKeyEnv(config);
    if (envName && !this.env[envName]?.trim()) {
      return { ...base, state: 'unconfigured', reason: `环境变量 ${envName} 未设置` };
    }
    return {
      ...base,
      state: this.health?.ok ? 'ready' : this.health ? 'unhealthy' : 'degraded',
      reason: this.health?.reason ?? `已配置 (${config.mode} / ${config.model})，首次调用时验证`,
    };
  }

  private async readReference(
    chat: CapabilityCall['chat'],
    fileId: string,
    signal: AbortSignal,
  ): Promise<{ bytes: Buffer; mime: 'image/png' | 'image/jpeg' | 'image/webp'; hash: string; name: string }> {
    const file = this.options.readFile(chat, fileId);
    if (!/^image\/(png|jpeg|webp)$/.test(file.metadata.mime) || file.bytes.length > 20 * 1024 * 1024) {
      throw new Error('参考图仅支持 20 MiB 以内的 PNG/JPEG/WebP 图片');
    }
    const decoded = await this.inspector({ name: file.metadata.name, mime: file.metadata.mime, bytes: file.bytes }, signal);
    if (decoded.mime !== file.metadata.mime) {
      throw new Error('参考图实际解码格式与元数据不一致');
    }
    return { bytes: file.bytes, mime: decoded.mime, hash: file.metadata.hash, name: file.metadata.name };
  }

  private resolveAuthHeader(config: GptImageMediaConfig): string | undefined {
    const envName = this.effectiveApiKeyEnv(config);
    if (!envName) return undefined;
    const key = this.env[envName]?.trim();
    if (!key) throw new Error(`环境变量 ${envName} 未设置`);
    return `Bearer ${key}`;
  }

  private async callHttp(
    input: z.infer<typeof imageGenerateInputSchema>,
    config: GptImageMediaConfig,
    reference: Awaited<ReturnType<GptImageProvider['readReference']>> | undefined,
    signal: AbortSignal,
  ): Promise<Buffer> {
    const targetEndpoint = reference ? config.editEndpoint.trim() : config.endpoint.trim();
    if (!targetEndpoint) {
      throw new Error(reference ? 'GPT Image 图像编辑端点 (editEndpoint) 未配置' : 'GPT Image 图像生成端点 (endpoint) 未配置');
    }
    const url = assertEndpoint(targetEndpoint);
    if (this.requiresPaidGate(config, targetEndpoint) && !config.allowPaidCalls) {
      throw new Error('未明确允许 GPT Image 计费调用 (allowPaidCalls)');
    }
    const authorization = this.resolveAuthHeader(config);
    const quality = input.quality ?? config.quality;
    const complexity = input.complexity ?? config.complexity;
    const outputFormat = input.outputFormat ?? config.outputFormat;
    const gptModel = isGptImageModel(config.model);

    let body: Buffer;
    let contentType: string;
    if (reference) {
      const ext = reference.mime === 'image/png' ? 'png' : reference.mime === 'image/webp' ? 'webp' : 'jpg';
      const parts: Parameters<typeof buildMultipartFormData>[0] = [
        { name: 'model', value: config.model },
        { name: 'prompt', value: input.prompt },
        { name: 'size', value: input.size },
      ];
      if (!gptModel) parts.push({ name: 'response_format', value: 'b64_json' });
      if (quality !== 'auto') parts.push({ name: 'quality', value: quality });
      if (complexity !== 'auto') parts.push({ name: 'complexity', value: complexity });
      if (outputFormat) parts.push({ name: 'output_format', value: outputFormat });
      parts.push({ name: 'image', filename: `reference.${ext}`, contentType: reference.mime, data: reference.bytes });
      const built = buildMultipartFormData(parts);
      body = built.body;
      contentType = built.contentType;
    } else {
      const payload: Record<string, unknown> = {
        model: config.model,
        prompt: input.prompt,
        size: input.size,
      };
      if (!gptModel) payload.response_format = 'b64_json';
      if (quality !== 'auto') payload.quality = quality;
      if (complexity !== 'auto') payload.complexity = complexity;
      if (outputFormat) payload.output_format = outputFormat;
      body = Buffer.from(JSON.stringify(payload), 'utf8');
      contentType = 'application/json';
    }

    const headers: Record<string, string> = { 'content-type': contentType, accept: 'application/json' };
    if (authorization) headers.authorization = authorization;

    const response = await requestPinned(url, {
      method: 'POST',
      headers,
      body,
      maxBytes: config.maxOutputBytes,
      timeoutMs: config.timeoutMs,
      signal,
    });
    if (response.status >= 300 && response.status < 400) throw new Error('GPT Image 端点禁止重定向');
    if (response.status < 200 || response.status >= 300) {
      const detail = response.body.toString('utf8').slice(0, 300).trim();
      throw new Error(`GPT Image HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
    }

    let parsed: { data?: Array<{ b64_json?: unknown; url?: unknown }> };
    try {
      parsed = JSON.parse(response.body.toString('utf8')) as typeof parsed;
    } catch {
      throw new Error('GPT Image 服务未返回合法 JSON');
    }

    const first = parsed?.data?.[0];
    if (typeof first?.b64_json === 'string' && first.b64_json.trim()) {
      return decodeStrictBase64(first.b64_json, config.maxOutputBytes);
    }
    if (typeof first?.url === 'string' && first.url.trim()) {
      return downloadPinnedBinary(first.url.trim(), {
        maxBytes: config.maxOutputBytes,
        timeoutMs: config.timeoutMs,
        signal,
        authOrigin: url.origin,
        authToken: authorization?.replace(/^Bearer\s+/i, ''),
      });
    }
    throw new Error('GPT Image 服务未返回 b64_json 或 url 图片数据');
  }

  private async callCli(
    input: z.infer<typeof imageGenerateInputSchema>,
    config: GptImageMediaConfig,
    reference: Awaited<ReturnType<GptImageProvider['readReference']>> | undefined,
    signal: AbortSignal,
  ): Promise<Buffer> {
    if (!config.command.trim()) throw new Error('GPT Image local-cli 模式未配置 command');
    const quality = input.quality ?? config.quality;
    const complexity = input.complexity ?? config.complexity;
    const outputFormat = input.outputFormat ?? config.outputFormat;
    const ext = outputFormat === 'jpeg' ? 'jpg' : outputFormat;
    const refExt = reference ? (reference.mime === 'image/png' ? 'png' : reference.mime === 'image/webp' ? 'webp' : 'jpg') : '';

    const result = await runLocalCliMediaJob({
      workRoot: this.options.workRoot,
      subdir: 'gpt-image-tmp',
      command: config.command,
      args: config.args,
      outputFilename: `output.${ext}`,
      stagedFiles: reference ? [{ key: 'reference', name: `reference.${refExt}`, bytes: reference.bytes }] : [],
      buildRequest: ({ stagedPaths }) => ({
        payload: {
          model: config.model,
          prompt: input.prompt,
          size: input.size,
          ...(quality !== 'auto' ? { quality } : {}),
          ...(complexity !== 'auto' ? { complexity } : {}),
          output_format: outputFormat,
          ...(stagedPaths.reference ? { referencePath: stagedPaths.reference } : {}),
        },
        placeholders: {
          model: config.model,
          size: input.size,
          quality,
          complexity,
          format: outputFormat,
          reference: stagedPaths.reference ?? '',
        },
        extraEnv: {
          DMW_IMAGE_MODEL: config.model,
          DMW_IMAGE_SIZE: input.size,
          DMW_IMAGE_FORMAT: outputFormat,
          ...(stagedPaths.reference ? { DMW_IMAGE_REFERENCE_PATH: stagedPaths.reference } : {}),
        },
      }),
      timeoutMs: config.timeoutMs,
      maxOutputBytes: config.maxOutputBytes,
      signal,
      env: this.env,
    });
    return result.bytes;
  }

  async call(
    name: string,
    rawInput: unknown,
    context: CapabilityCall,
    config?: GptImageMediaConfig,
  ): Promise<CapabilityReply> {
    if (name !== 'image_generate') throw new Error(`GPT Image 提供器不支持工具: ${name}`);
    if (!config?.enabled) throw new Error('GPT Image 2.6 服务未启用');

    const input = imageGenerateInputSchema.parse(rawInput);
    try {
      const reference = input.referenceFileId
        ? await this.readReference(context.chat, input.referenceFileId, context.signal)
        : undefined;
      const bytes =
        config.mode === 'local-cli'
          ? await this.callCli(input, config, reference, context.signal)
          : await this.callHttp(input, config, reference, context.signal);

      if (!bytes.length || bytes.length > config.maxOutputBytes || bytes.length > 20 * 1024 * 1024) {
        throw new Error('生成图片为空或超过允许字节上限');
      }
      const decoded = await this.inspector(
        { name: 'gpt-image-output', mime: 'application/octet-stream', bytes },
        context.signal,
      );
      const ext = decoded.mime === 'image/png' ? 'png' : decoded.mime === 'image/webp' ? 'webp' : 'jpg';
      const files: ProducedFile[] = [
        {
          name: `gpt-image-${randomUUID()}.${ext}`,
          bytes,
          mime: decoded.mime,
          ...(reference ? { inputHashes: [reference.hash] } : {}),
        },
      ];
      this.health = { ok: true };
      return {
        text: `GPT Image (${config.model} / ${config.mode}) 已生成图片并通过解码校验 (${decoded.width}x${decoded.height})。`,
        files,
        data: {
          provider: 'gpt-image',
          mode: config.mode,
          model: config.model,
          size: input.size,
          quality: input.quality ?? config.quality,
          complexity: input.complexity ?? config.complexity,
          width: decoded.width,
          height: decoded.height,
          bytes: bytes.length,
          hash: sha256(bytes),
          sourceHash: reference?.hash,
        },
      };
    } catch (error) {
      this.health = { ok: false, reason: error instanceof Error ? error.message : String(error) };
      throw error;
    }
  }
}
