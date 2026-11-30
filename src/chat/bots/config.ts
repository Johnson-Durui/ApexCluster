import { isIP } from 'node:net';
import { z } from 'zod/v4';

export const BOT_IDS = ['grokbot', 'muse'] as const;
export const botIdSchema = z.enum(BOT_IDS);
export type BotId = z.infer<typeof botIdSchema>;

export const botDeployModeSchema = z.enum(['auto', 'docker', 'local']);
export type BotDeployMode = z.infer<typeof botDeployModeSchema>;

const envNameSchema = z.string().regex(/^[A-Z_][A-Z0-9_]*$/);
const modelIdSchema = z.string().min(1).max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]+$/);

function stripBrackets(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isPrivateIpv6(raw: string): boolean {
  const ip = raw.toLowerCase().split('%')[0] ?? '';
  if (ip.startsWith('::ffff:')) return isPrivateIpv4(ip.slice(7));
  if (
    ip === '::' ||
    ip === '::1' ||
    /^f[cd]/.test(ip) ||
    /^fe[89a-f]/.test(ip) ||
    /^ff/.test(ip) ||
    ip.startsWith('2001:db8:') ||
    ip.startsWith('2001:0:') ||
    ip.startsWith('2001:2:') ||
    ip.startsWith('2001:10:') ||
    ip.startsWith('2001:20:') ||
    ip.startsWith('2002:')
  ) {
    return true;
  }
  const first = Number.parseInt(ip.split(':')[0] || '0', 16);
  return !Number.isFinite(first) || first < 0x2000 || first > 0x3fff;
}

export function isLoopbackHost(hostname: string): boolean {
  const host = stripBrackets(hostname);
  if (host === 'localhost' || host === '::1') return true;
  if (isIP(host) === 4) {
    const parts = host.split('.').map(Number);
    return parts.length === 4 && parts[0] === 127 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
  }
  return false;
}

export function isPrivateNonLoopbackIp(hostname: string): boolean {
  const host = stripBrackets(hostname);
  if (isLoopbackHost(host)) return false;
  const family = isIP(host);
  if (family === 4) return isPrivateIpv4(host);
  if (family === 6) return isPrivateIpv6(host);
  return false;
}

/**
 * SSRF-safe endpoint validator mirroring `assertEndpoint`:
 * permits HTTPS (rejecting private non-loopback IP literals) or loopback HTTP only.
 */
export function assertBotEndpoint(raw: string, label = 'Bot endpoint'): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} must be a valid absolute URL`);
  }
  if (url.username || url.password || url.hash) {
    throw new Error(`${label} must not contain credentials or fragments`);
  }
  const host = stripBrackets(url.hostname);
  const local = isLoopbackHost(host);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error(`${label} only allows HTTPS or loopback HTTP (127.0.0.1 / localhost / [::1])`);
  }
  if (isPrivateNonLoopbackIp(host)) {
    throw new Error(`${label} must not target private non-loopback IP addresses`);
  }
  return url;
}

export const botServiceConfigSchema = z.object({
  id: botIdSchema,
  name: z.string().min(1).max(80),
  enabled: z.boolean().default(true),
  mode: botDeployModeSchema.default('auto'),
  host: z.string().refine(isLoopbackHost, 'Bot bind host must be a loopback address').default('127.0.0.1'),
  port: z.number().int().min(0).max(65535),
  endpoint: z.string().url().max(500).optional(),
  model: modelIdSchema,
  upstreamBaseUrl: z.string().url().max(2_000),
  apiKeyEnv: envNameSchema,
  fallbackApiKeyEnvs: z.array(envNameSchema).max(5).default([]),
  autoDeployIfStopped: z.boolean().default(false),
  mockMode: z.boolean().default(false),
  timeoutMs: z.number().int().min(1_000).max(300_000).default(60_000),
}).strict().superRefine((value, ctx) => {
  try {
    assertBotEndpoint(value.upstreamBaseUrl, 'upstreamBaseUrl');
  } catch (error) {
    ctx.addIssue({
      code: 'custom',
      path: ['upstreamBaseUrl'],
      message: error instanceof Error ? error.message : 'Invalid upstreamBaseUrl',
    });
  }
  if (value.endpoint !== undefined) {
    try {
      assertBotEndpoint(value.endpoint, 'endpoint');
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['endpoint'],
        message: error instanceof Error ? error.message : 'Invalid endpoint',
      });
    }
  }
});

export type BotServiceConfig = z.infer<typeof botServiceConfigSchema>;

const DEFAULT_BOT_CONFIGS: Record<BotId, BotServiceConfig> = {
  grokbot: {
    id: 'grokbot',
    name: 'Grok Bot',
    enabled: true,
    mode: 'auto',
    host: '127.0.0.1',
    port: 18782,
    model: 'grok-4.7',
    upstreamBaseUrl: 'https://api.x.ai/v1',
    apiKeyEnv: 'XAI_API_KEY',
    fallbackApiKeyEnvs: ['GROKBOT_API_KEY'],
    autoDeployIfStopped: false,
    mockMode: false,
    timeoutMs: 60_000,
  },
  muse: {
    id: 'muse',
    name: 'Muse',
    enabled: true,
    mode: 'auto',
    host: '127.0.0.1',
    port: 18783,
    model: 'muse-spark-1.3',
    upstreamBaseUrl: 'https://api.meta.ai/v1',
    apiKeyEnv: 'META_MODEL_API_KEY',
    fallbackApiKeyEnvs: ['MODEL_API_KEY', 'MUSE_API_KEY'],
    autoDeployIfStopped: false,
    mockMode: false,
    timeoutMs: 60_000,
  },
};

export function defaultBotServiceConfig(botId: BotId): BotServiceConfig {
  const base = DEFAULT_BOT_CONFIGS[botId];
  return { ...base, fallbackApiKeyEnvs: [...base.fallbackApiKeyEnvs] };
}

export const botsConfigSchema = z.object({
  grokbot: botServiceConfigSchema.default(() => defaultBotServiceConfig('grokbot')),
  muse: botServiceConfigSchema.default(() => defaultBotServiceConfig('muse')),
}).strict().superRefine((value, ctx) => {
  if (value.grokbot.id !== 'grokbot') {
    ctx.addIssue({ code: 'custom', path: ['grokbot', 'id'], message: 'grokbot config id must be "grokbot"' });
  }
  if (value.muse.id !== 'muse') {
    ctx.addIssue({ code: 'custom', path: ['muse', 'id'], message: 'muse config id must be "muse"' });
  }
});

export type BotsConfig = z.infer<typeof botsConfigSchema>;

export function defaultBotsConfig(): BotsConfig {
  return {
    grokbot: defaultBotServiceConfig('grokbot'),
    muse: defaultBotServiceConfig('muse'),
  };
}

export function parseBotsConfig(raw: unknown = {}): BotsConfig {
  if (raw === undefined || raw === null) return defaultBotsConfig();
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Bots configuration must be a plain object');
  }
  const input = raw as Partial<Record<BotId, Partial<BotServiceConfig>>>;
  return botsConfigSchema.parse({
    grokbot: { ...defaultBotServiceConfig('grokbot'), ...(input.grokbot ?? {}), id: 'grokbot' },
    muse: { ...defaultBotServiceConfig('muse'), ...(input.muse ?? {}), id: 'muse' },
  });
}

export function formatLoopbackEndpoint(host: string, port: number): string {
  const cleanHost = stripBrackets(host);
  const formattedHost = cleanHost === '::1' ? '[::1]' : cleanHost;
  return `http://${formattedHost}:${port}`;
}

export function resolveBotEndpoint(config: BotServiceConfig): string {
  if (config.endpoint) {
    return assertBotEndpoint(config.endpoint, `${config.id}.endpoint`).toString().replace(/\/+$/, '');
  }
  return formatLoopbackEndpoint(config.host, config.port);
}

export function botKeyEnvNames(config: BotServiceConfig): string[] {
  return [...new Set([config.apiKeyEnv, ...config.fallbackApiKeyEnvs])];
}

export function hasConfiguredBotApiKey(config: BotServiceConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  return botKeyEnvNames(config).some(name => {
    const value = env[name];
    return typeof value === 'string' && value.trim().length > 0;
  });
}
