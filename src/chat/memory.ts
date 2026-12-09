import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface SharedMemorySnapshot {
  scope: string;
  soul: string;
  memory: string;
  updatedAt: string | null;
}

const SCOPE_SAFE_RE = /^[A-Za-z0-9._-]{1,100}$/;
const MAX_MEMORY_BYTES = 128 * 1024;

function normalizeScope(workspaceId?: string): string {
  const trimmed = workspaceId?.trim();
  if (!trimmed) return 'global';
  if (!SCOPE_SAFE_RE.test(trimmed) || trimmed === '.' || trimmed === '..' || trimmed.includes('..')) {
    throw new Error('无效的记忆作用域 ID');
  }
  return `ws-${trimmed}`;
}

function memoryDir(dataRoot: string, scope: string): string {
  return path.join(path.resolve(dataRoot), 'memory', scope);
}

function atomicWrite(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  try {
    renameSync(tmp, file);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function readSharedMemory(dataRoot: string, workspaceId?: string): SharedMemorySnapshot {
  const scope = normalizeScope(workspaceId);
  const dir = memoryDir(dataRoot, scope);
  const soulFile = path.join(dir, 'SOUL.md');
  const memFile = path.join(dir, 'MEMORY.md');
  const metaFile = path.join(dir, 'meta.json');

  const soul = existsSync(soulFile) ? readFileSync(soulFile, 'utf8') : '';
  const memory = existsSync(memFile) ? readFileSync(memFile, 'utf8') : '';
  let updatedAt: string | null = null;
  if (existsSync(metaFile)) {
    try {
      const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as { updatedAt?: unknown };
      if (typeof meta.updatedAt === 'string') updatedAt = meta.updatedAt;
    } catch { /* ignore malformed meta */ }
  }
  return { scope, soul, memory, updatedAt };
}

export function writeSharedMemory(
  dataRoot: string,
  input: { workspaceId?: string; soul: string; memory: string },
): { saved: true; updatedAt: string; scope: string } {
  if (Buffer.byteLength(input.soul, 'utf8') > MAX_MEMORY_BYTES || Buffer.byteLength(input.memory, 'utf8') > MAX_MEMORY_BYTES) {
    throw new Error('SOUL.md 与 MEMORY.md 单文件上限为 128 KB');
  }
  const scope = normalizeScope(input.workspaceId);
  const dir = memoryDir(dataRoot, scope);
  const updatedAt = new Date().toISOString();
  atomicWrite(path.join(dir, 'SOUL.md'), input.soul);
  atomicWrite(path.join(dir, 'MEMORY.md'), input.memory);
  atomicWrite(path.join(dir, 'meta.json'), `${JSON.stringify({ scope, updatedAt }, null, 2)}\n`);
  return { saved: true, updatedAt, scope };
}

/** Formats concise SOUL.md + MEMORY.md context shared across all 6 labs, GrokBot, and Muse. */
export function formatSharedMemoryContext(dataRoot: string, workspaceId?: string, maxChars = 4_000): string | undefined {
  const parts: string[] = [];
  const globalMem = readSharedMemory(dataRoot);
  const wsMem = workspaceId ? readSharedMemory(dataRoot, workspaceId) : null;
  const soul = (wsMem?.soul.trim() || globalMem.soul.trim());
  const memory = [globalMem.memory.trim(), wsMem?.memory.trim()].filter(Boolean).join('\n\n');
  if (soul) parts.push(`## Shared Persona & Principles (SOUL.md)\n${soul}`);
  if (memory) parts.push(`## Shared Cross-Lab Memory (MEMORY.md)\n${memory}`);
  if (!parts.length) return undefined;
  const combined = parts.join('\n\n');
  return combined.length > maxChars ? `${combined.slice(0, maxChars)}\n…(truncated)` : combined;
}
