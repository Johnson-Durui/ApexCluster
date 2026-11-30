import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';
import {
  assertBotEndpoint,
  botIdSchema,
  botServiceConfigSchema,
  defaultBotServiceConfig,
  isLoopbackHost,
  resolveBotEndpoint,
  type BotId,
  type BotServiceConfig,
} from './config.js';
import type { BotDeployManager, BotStatusSnapshot } from './deployer.js';

export type BotClientErrorCode =
  | 'invalid_input'
  | 'invalid_endpoint'
  | 'bot_not_deployed'
  | 'missing_api_key'
  | 'upstream_error'
  | 'timeout'
  | 'invalid_response';

export class BotClientError extends Error {
  readonly code: BotClientErrorCode;
  readonly statusCode: number;
  readonly botId: BotId;
  readonly details?: Record<string, unknown>;

  constructor(
    code: BotClientErrorCode,
    statusCode: number,
    botId: BotId,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'BotClientError';
    this.code = code;
    this.statusCode = statusCode;
    this.botId = botId;
    this.details = details;
  }
}

export const botChatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string().max(200_000),
}).strict();

export type BotChatMessage = z.infer<typeof botChatMessageSchema>;

const directInputSchema = z.object({
  botId: botIdSchema,
  message: z.string().trim().min(1).max(200_000),
  sessionId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(),
  history: z.array(botChatMessageSchema).max(100).optional(),
  model: z.string().min(1).max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]+$/).optional(),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
});

export interface BotDirectMessageInput {
  botId: BotId;
  message: string;
  sessionId?: string;
  history?: readonly BotChatMessage[];
  model?: string;
  config?: Partial<BotServiceConfig> | BotServiceConfig;
  deployer?: Pick<BotDeployManager, 'status' | 'deploy' | 'getConfig'>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BotUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface BotDirectMessageResult {
  botId: BotId;
  model: string;
  content: string;
  sessionId: string;
  latencyMs: number;
  usage?: BotUsage;
  mode: 'mock' | 'upstream';
  endpoint: string;
}

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('Bot response exceeded byte limit');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > maxBytes) throw new Error('Bot response exceeded byte limit');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function mergeEffectiveConfig(
  botId: BotId,
  deployer?: Pick<BotDeployManager, 'getConfig'>,
  override?: Partial<BotServiceConfig>,
): BotServiceConfig {
  const base = deployer ? deployer.getConfig(botId) : defaultBotServiceConfig(botId);
  const rawEndpoint = override?.endpoint;
  if (rawEndpoint !== undefined) {
    try {
      assertBotEndpoint(rawEndpoint, `${botId}.endpoint`);
    } catch (error) {
      throw new BotClientError(
        'invalid_endpoint',
        400,
        botId,
        error instanceof Error ? error.message : 'Invalid bot endpoint URL',
      );
    }
  }
  const rawUpstream = override?.upstreamBaseUrl;
  if (rawUpstream !== undefined) {
    try {
      assertBotEndpoint(rawUpstream, `${botId}.upstreamBaseUrl`);
    } catch (error) {
      throw new BotClientError(
        'invalid_endpoint',
        400,
        botId,
        error instanceof Error ? error.message : 'Invalid bot upstream URL',
      );
    }
  }
  const parsed = botServiceConfigSchema.safeParse({ ...base, ...(override ?? {}), id: botId });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BotClientError(
      'invalid_input',
      400,
      botId,
      issue ? `Invalid bot config (${issue.path.join('.') || 'config'}): ${issue.message}` : 'Invalid bot config',
    );
  }
  return parsed.data;
}

function extractMessageContent(payload: Record<string, unknown>): string | null {
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = first?.message as Record<string, unknown> | undefined;
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((part): part is { text: string } => Boolean(part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'))
      .map(part => part.text)
      .join('\n');
  }
  return null;
}

function parseUsage(raw: unknown): BotUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const usage = raw as Record<string, unknown>;
  const promptTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : undefined;
  const completionTokens = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined;
  const totalTokens = typeof usage.total_tokens === 'number' ? usage.total_tokens : undefined;
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) return undefined;
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

export async function sendBotDirectMessage(input: BotDirectMessageInput): Promise<BotDirectMessageResult> {
  const parsedInput = directInputSchema.safeParse({
    botId: input.botId,
    message: input.message,
    sessionId: input.sessionId,
    history: input.history,
    model: input.model,
    timeoutMs: input.timeoutMs,
  });
  if (!parsedInput.success) {
    const issue = parsedInput.error.issues[0];
    throw new BotClientError(
      'invalid_input',
      400,
      botIdSchema.safeParse(input.botId).success ? input.botId : 'grokbot',
      issue ? `Invalid direct chat input (${issue.path.join('.') || 'input'}): ${issue.message}` : 'Invalid direct chat input',
    );
  }

  const { botId, message, history, model: modelOverride } = parsedInput.data;
  const effectiveConfig = mergeEffectiveConfig(botId, input.deployer, input.config);
  const timeoutMs = parsedInput.data.timeoutMs ?? effectiveConfig.timeoutMs;
  const sessionId = parsedInput.data.sessionId ?? randomUUID();

  let targetEndpoint: string;
  if (input.config?.endpoint) {
    targetEndpoint = assertBotEndpoint(input.config.endpoint, `${botId}.endpoint`).toString().replace(/\/+$/, '');
  } else if (input.deployer) {
    let snapshot: BotStatusSnapshot = await input.deployer.status(botId);
    if (!snapshot.healthy) {
      if (effectiveConfig.autoDeployIfStopped) {
        snapshot = await input.deployer.deploy(botId, {
          mode: effectiveConfig.mode,
          port: effectiveConfig.port,
          model: effectiveConfig.model,
          upstreamBaseUrl: effectiveConfig.upstreamBaseUrl,
          mockMode: effectiveConfig.mockMode,
        });
      } else {
        throw new BotClientError(
          'bot_not_deployed',
          503,
          botId,
          `${effectiveConfig.name} (${botId}) is not running at ${snapshot.endpoint}. Deploy or start it first, or enable autoDeployIfStopped.`,
          { endpoint: snapshot.endpoint, mode: snapshot.mode },
        );
      }
    }
    targetEndpoint = assertBotEndpoint(snapshot.endpoint, `${botId}.endpoint`).toString().replace(/\/+$/, '');
  } else {
    targetEndpoint = assertBotEndpoint(resolveBotEndpoint(effectiveConfig), `${botId}.endpoint`)
      .toString()
      .replace(/\/+$/, '');
  }

  const endpointUrl = assertBotEndpoint(targetEndpoint, `${botId}.endpoint`);
  const completionsUrl = new URL('/v1/chat/completions', `${endpointUrl.toString().replace(/\/+$/, '')}/`);
  const requestedModel = modelOverride ?? effectiveConfig.model;
  const messages: BotChatMessage[] = [...(history ?? []), { role: 'user', content: message }];

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;
  const startedAt = Date.now();

  let response: Response;
  try {
    response = await fetch(completionsUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: requestedModel,
        messages,
        session_id: sessionId,
        stream: false,
      }),
      redirect: 'error',
      signal: combinedSignal,
    });
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new BotClientError('timeout', 504, botId, `${effectiveConfig.name} request timed out after ${timeoutMs}ms`);
    }
    const localTarget = isLoopbackHost(endpointUrl.hostname);
    throw new BotClientError(
      localTarget ? 'bot_not_deployed' : 'upstream_error',
      503,
      botId,
      localTarget
        ? `${effectiveConfig.name} (${botId}) is unreachable at ${targetEndpoint}. Deploy or start it first.`
        : `Failed to reach ${effectiveConfig.name} endpoint ${targetEndpoint}`,
    );
  }

  const rawText = await readBoundedText(response, MAX_RESPONSE_BYTES);
  let parsedBody: Record<string, unknown> | null = null;
  try {
    const value = rawText ? JSON.parse(rawText) : null;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      parsedBody = value as Record<string, unknown>;
    }
  } catch {
    parsedBody = null;
  }

  if (!response.ok) {
    const errObj =
      parsedBody?.error && typeof parsedBody.error === 'object' && !Array.isArray(parsedBody.error)
        ? (parsedBody.error as Record<string, unknown>)
        : undefined;
    const errCode = typeof errObj?.code === 'string' ? errObj.code : undefined;
    const errMessage =
      typeof errObj?.message === 'string'
        ? errObj.message.slice(0, 600)
        : `${effectiveConfig.name} returned HTTP ${response.status}`;
    if (errCode === 'missing_api_key' || response.status === 503) {
      throw new BotClientError(
        errCode === 'missing_api_key' ? 'missing_api_key' : 'upstream_error',
        response.status,
        botId,
        errMessage,
        errObj,
      );
    }
    throw new BotClientError('upstream_error', response.status, botId, errMessage, errObj);
  }

  if (!parsedBody) {
    throw new BotClientError('invalid_response', 502, botId, `${effectiveConfig.name} returned invalid JSON`);
  }

  const content = extractMessageContent(parsedBody);
  if (content === null) {
    throw new BotClientError('invalid_response', 502, botId, `${effectiveConfig.name} response missing choices[0].message.content`);
  }

  const resolvedModel = typeof parsedBody.model === 'string' && parsedBody.model ? parsedBody.model : requestedModel;
  const resolvedSessionId =
    typeof parsedBody.session_id === 'string' && parsedBody.session_id ? parsedBody.session_id : sessionId;
  const mode = parsedBody.mode === 'mock' ? 'mock' : 'upstream';
  const usage = parseUsage(parsedBody.usage);

  return {
    botId,
    model: resolvedModel,
    content,
    sessionId: resolvedSessionId,
    latencyMs: Math.max(0, Date.now() - startedAt),
    ...(usage ? { usage } : {}),
    mode,
    endpoint: targetEndpoint,
  };
}

export async function listBotModels(endpoint: string, timeoutMs = 5_000): Promise<string[]> {
  const safeUrl = assertBotEndpoint(endpoint, 'bot.endpoint');
  const modelsUrl = new URL('/v1/models', `${safeUrl.toString().replace(/\/+$/, '')}/`);
  const response = await fetch(modelsUrl, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`GET ${modelsUrl.pathname} returned HTTP ${response.status}`);
  }
  const text = await readBoundedText(response, 512 * 1024);
  const parsed = JSON.parse(text) as { data?: Array<{ id?: unknown }> };
  if (!Array.isArray(parsed?.data)) return [];
  return parsed.data.map(item => item?.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
}
