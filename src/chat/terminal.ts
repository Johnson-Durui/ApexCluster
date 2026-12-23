import { randomUUID } from 'node:crypto';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { HttpError } from '../orchestrator/errors.js';
import type { WorkspaceRegistry } from './workspace.js';

export type OscState = 'working' | 'needs-you' | 'idle';

export interface TerminalOscStatus {
  state: OscState;
  message?: string;
  updatedAt: string;
}

export interface TerminalSummary {
  id: string;
  label: string;
  cwd: string;
  workspaceId?: string;
  shell: string;
  status: 'running' | 'exited';
  exitCode: number | null;
  createdAt: string;
  updatedAt: string;
  oscState: OscState;
  oscMessage?: string;
  oscStatus: TerminalOscStatus;
}

export type TerminalStreamEvent =
  | { type: 'chunk'; seq: number; data: string; at: string }
  | { type: 'status'; seq: number; oscState: OscState; oscMessage?: string; oscStatus: TerminalOscStatus; at: string }
  | { type: 'exit'; seq: number; status: 'exited'; exitCode: number | null; at: string };

interface TerminalSession {
  id: string;
  label: string;
  cwd: string;
  workspaceId?: string;
  shell: string;
  status: 'running' | 'exited';
  exitCode: number | null;
  createdAt: string;
  updatedAt: string;
  oscStatus: TerminalOscStatus;
  child: ChildProcessWithoutNullStreams;
  buffer: string;
  seq: number;
  listeners: Set<(ev: TerminalStreamEvent) => void>;
}

const MAX_TERMINALS = 16;
const MAX_BUFFER_CHARS = 256 * 1024;
const OSC_7501_RE = /\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const SCRUB_KEY_RE = /(?:_API_KEY|_AUTH_TOKEN|_SECRET|_ACCESS_KEY|^(?:ANTHROPIC|OPENAI|CODEX|CURSOR|GEMINI|XAI|DEEPSEEK|META_MODEL)_)/i;

export function parseOsc7501Chunks(raw: string): { cleanText: string; statuses: TerminalOscStatus[] } {
  const statuses: TerminalOscStatus[] = [];
  const cleanText = raw.replace(OSC_7501_RE, (_match, payloadRaw: string) => {
    const payload = payloadRaw.trim();
    const updatedAt = new Date().toISOString();
    let state: OscState = 'idle';
    let message: string | undefined;
    if (payload.startsWith('{')) {
      try {
        const parsed = JSON.parse(payload) as { state?: unknown; status?: unknown; message?: unknown };
        const rawState = String(parsed.state ?? parsed.status ?? '').toLowerCase();
        state = normalizeOscState(rawState);
        if (typeof parsed.message === 'string' && parsed.message.trim()) message = parsed.message.trim().slice(0, 240);
      } catch {
        state = 'idle';
      }
    } else {
      const sep = payload.indexOf(';');
      const head = (sep >= 0 ? payload.slice(0, sep) : payload).trim().toLowerCase();
      const rest = sep >= 0 ? payload.slice(sep + 1).trim() : '';
      state = normalizeOscState(head);
      if (rest) message = rest.slice(0, 240);
    }
    statuses.push({ state, ...(message ? { message } : {}), updatedAt });
    return '';
  });
  return { cleanText, statuses };
}

function normalizeOscState(raw: string): OscState {
  if (raw === 'working' || raw === 'running' || raw === 'busy') return 'working';
  if (raw === 'needs-you' || raw === 'needs_you' || raw === 'waiting' || raw === 'question' || raw === 'approval') return 'needs-you';
  return 'idle';
}

function scrubbedTerminalEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (SCRUB_KEY_RE.test(key)) continue;
    env[key] = value;
  }
  env.TERM = env.TERM || 'xterm-256color';
  env.APEX_TERMINAL = '1';
  return env;
}

function defaultShellSpec(): { file: string; args: string[]; label: string } {
  if (process.platform === 'win32') {
    // 终端在用户的文件夹里启动；只写名字，Windows 会先运行那个文件夹里的 powershell.exe。
    const file = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { file, args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', '-'], label: 'powershell' };
  }
  const file = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  return { file, args: [], label: path.basename(file) };
}

function isInsideDir(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
}

function terminateTree(child: ChildProcessWithoutNullStreams): void {
  if (child.killed || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5_000 });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try { child.kill(); } catch { /* already gone */ }
  }
}

export class TerminalManager {
  private readonly sessions = new Map<string, TerminalSession>();

  constructor(
    private readonly registry?: WorkspaceRegistry,
    private readonly defaultCwd: string = process.cwd(),
  ) {}

  list(): TerminalSummary[] {
    return [...this.sessions.values()].map((s) => this.summarize(s));
  }

  create(input: { workspaceId?: string; cwd?: string; label?: string; initialCommand?: string } = {}): TerminalSummary {
    if (this.sessions.size >= MAX_TERMINALS) {
      throw new Error(`最多同时运行 ${MAX_TERMINALS} 个终端会话，请先关闭闲置终端`);
    }
    const resolvedCwd = this.resolveAllowedCwd(input.workspaceId, input.cwd);
    const shell = defaultShellSpec();
    const id = `term-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const child = spawn(shell.file, shell.args, {
      cwd: resolvedCwd,
      env: scrubbedTerminalEnv(),
      windowsHide: true,
      stdio: 'pipe',
    });

    const session: TerminalSession = {
      id,
      label: input.label?.trim().slice(0, 80) || `${path.basename(resolvedCwd) || 'workspace'} (${shell.label})`,
      cwd: resolvedCwd,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      shell: shell.label,
      status: 'running',
      exitCode: null,
      createdAt: now,
      updatedAt: now,
      oscStatus: { state: 'idle', updatedAt: now },
      child,
      buffer: '',
      seq: 0,
      listeners: new Set(),
    };

    const handleOutput = (chunk: Buffer) => {
      const raw = chunk.toString('utf8');
      const { cleanText, statuses } = parseOsc7501Chunks(raw);
      const at = new Date().toISOString();
      session.updatedAt = at;
      if (cleanText.length > 0) {
        session.buffer += cleanText;
        if (session.buffer.length > MAX_BUFFER_CHARS) {
          session.buffer = session.buffer.slice(session.buffer.length - MAX_BUFFER_CHARS);
        }
        session.seq += 1;
        this.emit(session, { type: 'chunk', seq: session.seq, data: cleanText, at });
      }
      for (const st of statuses) {
        session.oscStatus = st;
        session.seq += 1;
        this.emit(session, { type: 'status', seq: session.seq, oscState: st.state, ...(st.message ? { oscMessage: st.message } : {}), oscStatus: st, at });
      }
    };

    child.stdout.on('data', handleOutput);
    child.stderr.on('data', handleOutput);
    // 输入 exit 之后再按回车，写到的是一个已经关上的管道。没人接的 'error' 会结束整个服务；终端结束了没有，看 close。
    child.stdin.on('error', () => undefined);
    child.on('error', (err) => {
      handleOutput(Buffer.from(`\r\n[terminal error] ${err.message}\r\n`, 'utf8'));
    });
    child.on('close', (code) => {
      const at = new Date().toISOString();
      session.status = 'exited';
      session.exitCode = code;
      session.updatedAt = at;
      session.oscStatus = { state: 'idle', updatedAt: at };
      session.seq += 1;
      this.emit(session, { type: 'exit', seq: session.seq, status: 'exited', exitCode: code, at });
    });

    this.sessions.set(id, session);
    if (input.initialCommand?.trim()) {
      this.sendInput(id, `${input.initialCommand.trimEnd()}\n`);
    }
    return this.summarize(session);
  }

  sendInput(id: string, data: string): void {
    const session = this.requireSession(id);
    if (session.status !== 'running' || session.child.exitCode !== null || !session.child.stdin.writable) {
      throw new HttpError(409, '这个终端已经结束，不能再输入。请新开一个终端。');
    }
    const normalized = process.platform === 'win32' ? data.replace(/\r?\n/g, '\r\n') : data;
    session.child.stdin.write(normalized, 'utf8');
    session.updatedAt = new Date().toISOString();
  }

  stop(id: string): TerminalSummary {
    const session = this.requireSession(id);
    terminateTree(session.child);
    if (session.status === 'running') {
      const at = new Date().toISOString();
      session.status = 'exited';
      session.exitCode = session.child.exitCode ?? -1;
      session.updatedAt = at;
      session.oscStatus = { state: 'idle', updatedAt: at };
      session.seq += 1;
      this.emit(session, { type: 'exit', seq: session.seq, status: 'exited', exitCode: session.exitCode, at });
    }
    return this.summarize(session);
  }

  delete(id: string): { deleted: boolean } {
    const session = this.requireSession(id);
    terminateTree(session.child);
    session.listeners.clear();
    this.sessions.delete(id);
    return { deleted: true };
  }

  snapshot(id: string): TerminalSummary & { terminal: TerminalSummary; output: string; data: string; seq: number; oscStatus: TerminalOscStatus } {
    const session = this.requireSession(id);
    const summary = this.summarize(session);
    return {
      ...summary,
      terminal: summary,
      output: session.buffer,
      data: session.buffer,
      seq: session.seq,
      oscStatus: session.oscStatus,
    };
  }

  subscribe(id: string, listener: (ev: TerminalStreamEvent) => void): () => void {
    const session = this.requireSession(id);
    session.listeners.add(listener);
    return () => { session.listeners.delete(listener); };
  }

  async dispose(): Promise<void> {
    for (const session of this.sessions.values()) {
      terminateTree(session.child);
      session.listeners.clear();
    }
    this.sessions.clear();
  }

  private resolveAllowedCwd(workspaceId?: string, requestedCwd?: string): string {
    if (workspaceId) {
      if (!this.registry) throw new Error('工作区注册表不可用');
      const ws = this.registry.assert(workspaceId);
      const root = realpathSync.native(ws.path);
      if (!requestedCwd?.trim()) return root;
      const target = path.isAbsolute(requestedCwd) ? path.resolve(requestedCwd) : path.resolve(root, requestedCwd);
      if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error('指定终端目录不存在');
      const actual = realpathSync.native(target);
      if (!isInsideDir(actual, root)) throw new Error('终端目录必须位于已授权工作区内');
      return actual;
    }
    const fallbackRoot = realpathSync.native(this.defaultCwd);
    if (!requestedCwd?.trim()) return fallbackRoot;
    const candidate = path.resolve(requestedCwd);
    if (!existsSync(candidate) || !statSync(candidate).isDirectory()) throw new Error('指定终端目录不存在');
    const actual = realpathSync.native(candidate);
    if (isInsideDir(actual, fallbackRoot)) return actual;
    if (this.registry) {
      const allowed = this.registry.list().filter((g) => g.active).some((g) => {
        try { return isInsideDir(actual, realpathSync.native(g.path)); } catch { return false; }
      });
      if (allowed) return actual;
    }
    throw new Error('终端工作目录必须位于已授权工作区或当前项目目录内');
  }

  private requireSession(id: string): TerminalSession {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`终端不存在：${id}`);
    return session;
  }

  private emit(session: TerminalSession, event: TerminalStreamEvent): void {
    for (const listener of session.listeners) {
      try { listener(event); } catch { /* isolate subscriber errors */ }
    }
  }

  private summarize(session: TerminalSession): TerminalSummary {
    return {
      id: session.id,
      label: session.label,
      cwd: session.cwd,
      ...(session.workspaceId ? { workspaceId: session.workspaceId } : {}),
      shell: session.shell,
      status: session.status,
      exitCode: session.exitCode,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      oscState: session.oscStatus.state,
      ...(session.oscStatus.message ? { oscMessage: session.oscStatus.message } : {}),
      oscStatus: { ...session.oscStatus },
    };
  }
}
