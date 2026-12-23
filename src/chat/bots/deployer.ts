import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { killTree } from '../../adapters/process.js';
import {
  BOT_IDS,
  assertBotEndpoint,
  botKeyEnvNames,
  botServiceConfigSchema,
  defaultBotServiceConfig,
  formatLoopbackEndpoint,
  hasConfiguredBotApiKey,
  parseBotsConfig,
  resolveBotEndpoint,
  type BotDeployMode,
  type BotId,
  type BotServiceConfig,
  type BotsConfig,
} from './config.js';

export type BotRuntimeMode = 'docker' | 'local' | 'external' | 'stopped';

export interface BotStatusSnapshot {
  id: BotId;
  name: string;
  running: boolean;
  healthy: boolean;
  mode: BotRuntimeMode;
  endpoint: string;
  model: string;
  upstreamConfigured: boolean;
  upstreamBaseUrl: string;
  serviceMode?: 'mock' | 'upstream';
  pid?: number;
  uptimeSec?: number;
  lastError?: string;
  updatedAt: string;
}

export interface BotDeployOverrides {
  mode?: BotDeployMode;
  port?: number;
  model?: string;
  upstreamBaseUrl?: string;
  mockMode?: boolean;
  env?: Record<string, string>;
  readyTimeoutMs?: number;
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
) => Promise<CommandResult>;

export type DockerDetector = () => Promise<boolean>;

export interface BotDeployManagerOptions {
  projectRoot?: string;
  composeFile?: string;
  pidDir?: string;
  nodePath?: string;
  config?: Partial<Record<BotId, Partial<BotServiceConfig>>> | BotsConfig;
  env?: NodeJS.ProcessEnv;
  commandRunner?: CommandRunner;
  dockerDetector?: DockerDetector;
  healthTimeoutMs?: number;
  readyTimeoutMs?: number;
}

interface ManagedLocalProcess {
  child: ChildProcess;
  pid: number;
  endpoint: string;
  port: number;
  exitPromise: Promise<void>;
  stderrTail: string;
  exited: boolean;
}

interface HealthPayload {
  ok: boolean;
  bot: string;
  version?: string;
  model?: string;
  mode?: 'mock' | 'upstream';
  upstreamConfigured?: boolean;
  uptimeSec?: number;
}

const SYSTEM_ENV_KEYS = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC', 'WINDIR', 'TMP', 'TEMP', 'TMPDIR', 'HOME'];
const MAX_HEALTH_BYTES = 64 * 1024;
const MAX_TAIL_CHARS = 8_192;

function defaultProjectRoot(): string {
  return fileURLToPath(new URL('../../../', import.meta.url));
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('Health response exceeded byte limit');
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > maxBytes) throw new Error('Health response exceeded byte limit');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export async function defaultCommandRunner(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<CommandResult> {
  return await new Promise<CommandResult>(resolve => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    child.stdout?.on('data', chunk => {
      stdout = (stdout + String(chunk)).slice(-MAX_TAIL_CHARS);
    });
    child.stderr?.on('data', chunk => {
      stderr = (stderr + String(chunk)).slice(-MAX_TAIL_CHARS);
    });
    child.once('error', error => {
      finish({ exitCode: null, stdout, stderr, error: error.message });
    });
    child.once('close', code => {
      finish({ exitCode: code, stdout, stderr });
    });
    const timer = setTimeout(() => {
      if (child.pid) {
        void killTree(child.pid).finally(() => {
          finish({ exitCode: null, stdout, stderr, error: `Command timed out after ${options.timeoutMs}ms` });
        });
      } else {
        finish({ exitCode: null, stdout, stderr, error: `Command timed out after ${options.timeoutMs}ms` });
      }
    }, options.timeoutMs);
  });
}

function buildMinimalSystemEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SYSTEM_ENV_KEYS) {
    const value = source[key] ?? process.env[key];
    if (typeof value === 'string') env[key] = value;
  }
  return env;
}

function buildBotProcessEnv(
  config: BotServiceConfig,
  baseEnv: NodeJS.ProcessEnv,
  overrideEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env = buildMinimalSystemEnv(baseEnv);
  env.NODE_ENV = 'production';
  const prefix = config.id === 'grokbot' ? 'GROKBOT' : 'MUSE';
  env[`${prefix}_HOST`] = config.host;
  env[`${prefix}_PORT`] = String(config.port);
  env[`${prefix}_MODEL`] = config.model;
  env[`${prefix}_UPSTREAM_URL`] = config.upstreamBaseUrl;
  env[`${prefix}_TIMEOUT_MS`] = String(config.timeoutMs);
  env.BOT_MOCK_MODE = config.mockMode ? '1' : '0';

  const allowedKeys = new Set(botKeyEnvNames(config));
  for (const keyName of allowedKeys) {
    const value = overrideEnv?.[keyName] ?? baseEnv[keyName];
    if (typeof value === 'string' && value.trim().length > 0) {
      env[keyName] = value.trim();
    }
  }
  return env;
}

function isHealthPayload(value: unknown): value is HealthPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.ok === 'boolean' && typeof candidate.bot === 'string';
}

export class BotDeployManager {
  private readonly projectRoot: string;
  private readonly composeFile: string;
  private readonly pidDir?: string;
  private readonly nodePath: string;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly commandRunner: CommandRunner;
  private readonly dockerDetector: DockerDetector;
  private readonly healthTimeoutMs: number;
  private readonly readyTimeoutMs: number;
  private readonly configs: Record<BotId, BotServiceConfig>;
  private readonly managedLocal = new Map<BotId, ManagedLocalProcess>();
  private readonly managedDocker = new Set<BotId>();
  private readonly lastErrors = new Map<BotId, string>();
  private readonly activeEndpoints = new Map<BotId, string>();
  private readonly inflight = new Map<BotId, Promise<BotStatusSnapshot>>();

  constructor(options: BotDeployManagerOptions = {}) {
    this.projectRoot = path.resolve(options.projectRoot ?? defaultProjectRoot());
    this.composeFile = path.resolve(options.composeFile ?? path.join(this.projectRoot, 'compose.bots.yaml'));
    this.pidDir = options.pidDir ? path.resolve(options.pidDir) : undefined;
    this.nodePath = options.nodePath ?? process.execPath;
    this.baseEnv = options.env ?? process.env;
    this.commandRunner = options.commandRunner ?? defaultCommandRunner;
    this.dockerDetector =
      options.dockerDetector ??
      (async () => {
        const result = await this.commandRunner('docker', ['info'], {
          cwd: this.projectRoot,
          env: buildMinimalSystemEnv(this.baseEnv),
          timeoutMs: 5_000,
        });
        return result.exitCode === 0 && !result.error;
      });
    this.healthTimeoutMs = options.healthTimeoutMs ?? 2_000;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 15_000;
    const parsed = parseBotsConfig(options.config);
    this.configs = { grokbot: parsed.grokbot, muse: parsed.muse };
  }

  getConfig(botId: BotId): BotServiceConfig {
    const config = this.configs[botId];
    return { ...config, fallbackApiKeyEnvs: [...config.fallbackApiKeyEnvs] };
  }

  updateConfig(botId: BotId, patch: Partial<BotServiceConfig>): BotServiceConfig {
    const merged = botServiceConfigSchema.parse({
      ...this.configs[botId],
      ...patch,
      id: botId,
    });
    this.configs[botId] = merged;
    return this.getConfig(botId);
  }

  private serviceScriptPath(botId: BotId): string {
    return path.join(this.projectRoot, 'services', botId, 'server.mjs');
  }

  private pidFilePath(botId: BotId): string | undefined {
    return this.pidDir ? path.join(this.pidDir, `${botId}.pid`) : undefined;
  }

  private writePidFile(botId: BotId, pid: number): void {
    const file = this.pidFilePath(botId);
    if (!file) return;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${pid}\n`, 'ascii');
  }

  private removePidFile(botId: BotId): void {
    const file = this.pidFilePath(botId);
    if (!file) return;
    try {
      rmSync(file, { force: true });
    } catch {
      /* ignore cleanup errors */
    }
  }

  private currentEndpoint(botId: BotId): string {
    const local = this.managedLocal.get(botId);
    if (local && !local.exited) return local.endpoint;
    return this.activeEndpoints.get(botId) ?? resolveBotEndpoint(this.configs[botId]);
  }

  private async probeHealth(botId: BotId, endpoint: string, timeoutMs = this.healthTimeoutMs): Promise<HealthPayload | null> {
    const safeUrl = assertBotEndpoint(endpoint, `${botId}.endpoint`);
    const healthUrl = new URL('/health', `${safeUrl.toString().replace(/\/+$/, '')}/`);
    try {
      const response = await fetch(healthUrl, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return null;
      const body = await readBoundedJson(response, MAX_HEALTH_BYTES);
      if (!isHealthPayload(body) || !body.ok || body.bot !== botId) return null;
      return body;
    } catch {
      return null;
    }
  }

  async status(botId: BotId): Promise<BotStatusSnapshot> {
    const config = this.configs[botId];
    const endpoint = this.currentEndpoint(botId);
    const local = this.managedLocal.get(botId);
    const localAlive = Boolean(local && !local.exited && local.child.exitCode === null);
    const health = endpoint.endsWith(':0') ? null : await this.probeHealth(botId, endpoint);
    const healthy = health !== null;
    const running = healthy || localAlive;

    let mode: BotRuntimeMode = 'stopped';
    if (localAlive) {
      mode = 'local';
    } else if (this.managedDocker.has(botId) && healthy) {
      mode = 'docker';
    } else if (healthy) {
      mode = 'external';
    }

    const lastError = this.lastErrors.get(botId);
    return {
      id: botId,
      name: config.name,
      running,
      healthy,
      mode,
      endpoint,
      model: health?.model ?? config.model,
      upstreamConfigured: health?.upstreamConfigured ?? hasConfiguredBotApiKey(config, this.baseEnv),
      upstreamBaseUrl: config.upstreamBaseUrl,
      ...(health?.mode ? { serviceMode: health.mode } : {}),
      ...(localAlive && local ? { pid: local.pid } : {}),
      ...(typeof health?.uptimeSec === 'number' ? { uptimeSec: health.uptimeSec } : {}),
      ...(lastError ? { lastError } : {}),
      updatedAt: new Date().toISOString(),
    };
  }

  async statusAll(): Promise<BotStatusSnapshot[]> {
    return await Promise.all(BOT_IDS.map(botId => this.status(botId)));
  }

  async deploy(botId: BotId, overrides: BotDeployOverrides = {}): Promise<BotStatusSnapshot> {
    const pending = this.inflight.get(botId);
    if (pending) return await pending;
    const operation = this.deployInternal(botId, overrides).finally(() => {
      this.inflight.delete(botId);
    });
    this.inflight.set(botId, operation);
    return await operation;
  }

  private async deployInternal(botId: BotId, overrides: BotDeployOverrides): Promise<BotStatusSnapshot> {
    const effective = botServiceConfigSchema.parse({
      ...this.configs[botId],
      ...(overrides.mode !== undefined ? { mode: overrides.mode } : {}),
      ...(overrides.port !== undefined ? { port: overrides.port } : {}),
      ...(overrides.model !== undefined ? { model: overrides.model } : {}),
      ...(overrides.upstreamBaseUrl !== undefined ? { upstreamBaseUrl: overrides.upstreamBaseUrl } : {}),
      ...(overrides.mockMode !== undefined ? { mockMode: overrides.mockMode } : {}),
      id: botId,
    });
    this.configs[botId] = effective;
    this.lastErrors.delete(botId);

    const readyTimeoutMs = overrides.readyTimeoutMs ?? this.readyTimeoutMs;
    const resolvedMode = await this.resolveDeployMode(effective.mode);

    if (resolvedMode === 'docker') {
      return await this.deployDocker(botId, effective, overrides.env, readyTimeoutMs);
    }
    return await this.deployLocal(botId, effective, overrides.env, readyTimeoutMs);
  }

  private async resolveDeployMode(requested: BotDeployMode): Promise<'docker' | 'local'> {
    if (requested === 'local') return 'local';
    const dockerOk = await this.dockerDetector();
    if (requested === 'docker' && !dockerOk) {
      throw new Error('Docker daemon is unavailable. Start Docker or deploy with mode "local".');
    }
    return dockerOk ? 'docker' : 'local';
  }

  private async deployDocker(
    botId: BotId,
    config: BotServiceConfig,
    overrideEnv: Record<string, string> | undefined,
    readyTimeoutMs: number,
  ): Promise<BotStatusSnapshot> {
    await this.stopLocalProcess(botId);
    const port = config.port > 0 ? config.port : defaultBotServiceConfig(botId).port;
    const effectiveConfig = port === config.port ? config : { ...config, port };
    this.configs[botId] = effectiveConfig;
    const endpoint = formatLoopbackEndpoint('127.0.0.1', port);
    this.activeEndpoints.set(botId, endpoint);

    const dockerEnv = buildBotProcessEnv(effectiveConfig, this.baseEnv, overrideEnv);
    const result = await this.commandRunner(
      'docker',
      ['compose', '-f', this.composeFile, '--profile', botId, 'up', '-d', '--build'],
      { cwd: this.projectRoot, env: dockerEnv, timeoutMs: Math.max(readyTimeoutMs, 120_000) },
    );
    if (result.error || result.exitCode !== 0) {
      const detail = (result.error || result.stderr || result.stdout || 'docker compose up failed').trim().slice(-400);
      this.lastErrors.set(botId, detail);
      throw new Error(`Failed to deploy ${botId} via Docker Compose: ${detail}`);
    }

    this.managedDocker.add(botId);
    await this.waitForHealth(botId, endpoint, readyTimeoutMs);
    return await this.status(botId);
  }

  private async deployLocal(
    botId: BotId,
    config: BotServiceConfig,
    overrideEnv: Record<string, string> | undefined,
    readyTimeoutMs: number,
  ): Promise<BotStatusSnapshot> {
    await this.stopLocalProcess(botId);
    this.managedDocker.delete(botId);

    const scriptPath = this.serviceScriptPath(botId);
    if (!existsSync(scriptPath)) {
      const message = `Local bot server script not found: ${scriptPath}`;
      this.lastErrors.set(botId, message);
      throw new Error(message);
    }

    const childEnv = buildBotProcessEnv(config, this.baseEnv, overrideEnv);
    const child = spawn(this.nodePath, [scriptPath], {
      cwd: this.projectRoot,
      env: childEnv,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    if (!child.pid) {
      // The reason arrives as an 'error' event, and one that nobody listens to would end the server.
      const [reason] = await once(child, 'error') as [Error];
      const message = `Failed to start the local ${botId} process: ${reason.message}`;
      this.lastErrors.set(botId, message);
      throw new Error(message);
    }

    const managed: ManagedLocalProcess = {
      child,
      pid: child.pid,
      endpoint: formatLoopbackEndpoint(config.host, config.port),
      port: config.port,
      exitPromise: new Promise<void>(resolve => {
        child.once('close', () => {
          managed.exited = true;
          this.removePidFile(botId);
          resolve();
        });
      }),
      stderrTail: '',
      exited: false,
    };

    const listeningPromise = new Promise<number>((resolve, reject) => {
      const decoder = new StringDecoder('utf8');
      let lineBuf = '';
      let done = false;
      const succeed = (port: number) => {
        if (done) return;
        done = true;
        resolve(port);
      };
      const fail = (error: Error) => {
        if (done) return;
        done = true;
        reject(error);
      };
      child.stdout?.on('data', chunk => {
        lineBuf += decoder.write(chunk);
        for (;;) {
          const newline = lineBuf.indexOf('\n');
          if (newline < 0) break;
          const line = lineBuf.slice(0, newline).trim();
          lineBuf = lineBuf.slice(newline + 1);
          if (!line) continue;
          try {
            const parsed = JSON.parse(line) as { event?: unknown; bot?: unknown; port?: unknown };
            if (parsed.event === 'listening' && parsed.bot === botId && typeof parsed.port === 'number' && parsed.port > 0) {
              succeed(parsed.port);
            }
          } catch {
            /* ignore non-JSON log lines */
          }
        }
      });
      child.stderr?.on('data', chunk => {
        managed.stderrTail = (managed.stderrTail + String(chunk)).slice(-MAX_TAIL_CHARS);
      });
      child.on('error', error => fail(error));
      child.once('close', code => {
        fail(new Error(`Local ${botId} process exited early (${code ?? 'null'}): ${managed.stderrTail.trim() || 'no stderr'}`));
      });
    });

    // Nobody waits for it when the next step already fails.
    listeningPromise.catch(() => undefined);
    this.managedLocal.set(botId, managed);

    try {
      this.writePidFile(botId, managed.pid);
      const boundPort = await Promise.race([
        listeningPromise,
        delay(readyTimeoutMs).then(() => {
          throw new Error(`Timed out waiting for local ${botId} to start listening`);
        }),
      ]);
      managed.port = boundPort;
      managed.endpoint = formatLoopbackEndpoint(config.host, boundPort);
      this.activeEndpoints.set(botId, managed.endpoint);
      await this.waitForHealth(botId, managed.endpoint, readyTimeoutMs, managed);
      return await this.status(botId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.lastErrors.set(botId, detail);
      await this.stopLocalProcess(botId);
      throw error;
    }
  }

  private async waitForHealth(
    botId: BotId,
    endpoint: string,
    timeoutMs: number,
    local?: ManagedLocalProcess,
  ): Promise<HealthPayload> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (local?.exited) {
        throw new Error(`Local ${botId} process exited before becoming healthy: ${local.stderrTail.trim() || 'unknown error'}`);
      }
      const remaining = Math.max(250, Math.min(this.healthTimeoutMs, deadline - Date.now()));
      const health = await this.probeHealth(botId, endpoint, remaining);
      if (health) return health;
      await delay(150);
    }
    throw new Error(`Timed out waiting for ${botId} health check at ${endpoint}/health`);
  }

  private async stopLocalProcess(botId: BotId): Promise<void> {
    const managed = this.managedLocal.get(botId);
    if (!managed) return;
    this.managedLocal.delete(botId);
    if (!managed.exited && managed.child.exitCode === null) {
      const killed = await killTree(managed.pid);
      if (!killed && managed.child.exitCode === null) {
        try {
          managed.child.kill('SIGKILL');
        } catch {
          /* already terminated */
        }
      }
      await Promise.race([managed.exitPromise, delay(3_000)]);
    }
    this.removePidFile(botId);
  }

  async stop(botId: BotId): Promise<BotStatusSnapshot> {
    const hadLocal = this.managedLocal.has(botId);
    await this.stopLocalProcess(botId);

    const shouldStopDocker =
      this.managedDocker.has(botId) ||
      (!hadLocal && (this.configs[botId].mode === 'docker' || (this.configs[botId].mode === 'auto' && await this.dockerDetector())));

    if (shouldStopDocker) {
      const result = await this.commandRunner(
        'docker',
        ['compose', '-f', this.composeFile, '--profile', botId, 'stop', botId],
        { cwd: this.projectRoot, env: buildMinimalSystemEnv(this.baseEnv), timeoutMs: 30_000 },
      );
      this.managedDocker.delete(botId);
      if (result.error || result.exitCode !== 0) {
        const detail = (result.error || result.stderr || result.stdout || 'docker compose stop failed').trim().slice(-400);
        this.lastErrors.set(botId, detail);
        throw new Error(`Failed to stop ${botId} via Docker Compose: ${detail}`);
      }
    }

    this.activeEndpoints.delete(botId);
    return await this.status(botId);
  }

  async dispose(): Promise<void> {
    const activeIds = [...this.managedLocal.keys()];
    await Promise.allSettled(activeIds.map(botId => this.stopLocalProcess(botId)));
  }
}
