import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import { copyFileFlushedSync, notice, setAside, writeFileAtomicSync } from '../core/files.js';
import { PROJECT_OUTPUT_DIRECTORY } from '../artifacts/project-output.js';
import { editableText, editText, type FileChange, type FileChangeResult } from './file-changes.js';
import { buildWorkspaceDiff, type WorkspaceDiffReport } from './changes.js';
import { sameName, sensitivePath, unsafeWindowsSegment } from './private-paths.js';

const REPARSE_POINT = 0x400;
const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const SKIP_COPY = new Set(['node_modules', 'dist', 'build', '.cache', '__pycache__']);

export interface WorkspaceGrant {
  id: string;
  path: string;
  name: string;
  version: number;
  active: boolean;
  grantedAt: string;
  revokedAt?: string;
}

export interface WorkspaceSnapshot {
  id: string;
  workspaceId: string;
  taskId: string;
  kind: 'baseline' | 'edit' | 'test';
  path: string;
  createdAt: string;
  files: Record<string, string>;
  sourceSnapshotId?: string;
  /** Program-managed pipeline metadata was intentionally omitted from this source snapshot. */
  excludesPipelineMetadata?: true;
}

export interface IntegrationResult {
  journalId: string;
  changed: string[];
  created: string[];
  deleted: string[];
}

export interface WorkspaceChanges {
  modified: string[];
  created: string[];
  deleted: string[];
}

interface StateFile { version: 1; workspaces: WorkspaceGrant[] }
interface IntegrationJournal {
  version: 1;
  id: string;
  workspaceId: string;
  baselineSnapshotId: string;
  editedSnapshotId: string;
  state: 'pending' | 'applied' | 'rolled_back' | 'rollback_uncertain';
  changed: string[];
  created: string[];
  /** Missing in journals of versions that could not delete. */
  deleted?: string[];
  /** Deletions come first and have no hash afterwards. */
  entries: { path: string; beforeHash: string | null; afterHash: string | null; backup?: string }[];
  createdAt: string;
  appliedAt?: string;
  error?: string;
}

const REGISTRY_LOCK_WAIT = new Int32Array(new SharedArrayBuffer(4));
const REGISTRY_LOCK_TIMEOUT_MS = 10_000;
/** 进程号会被重新使用：崩溃留下的锁，看上去可能还有主人。锁只在同步代码里拿着，不会这么久。 */
const REGISTRY_LOCK_ABANDONED_MS = 10 * 60_000;
interface RegistryLockCandidate { directory: string; marker: string }
interface RegistryLockOwner { marker: string; pid: number; since: number }

function waitForRegistryLock(): void {
  Atomics.wait(REGISTRY_LOCK_WAIT, 0, 0, 10);
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function lockOwner(file: string): RegistryLockOwner | undefined {
  try {
    const entries = readdirSync(file);
    if (entries.length !== 1) return undefined;
    const marker = entries[0]!;
    const match = /^owner-(\d+)-([0-9a-f-]+)\.json$/iu.exec(marker);
    if (!match) return undefined;
    const info = lstatSync(path.join(file, marker));
    if (!info.isFile() || isReparse(info)) return undefined;
    // 名字里已经有全部信息；断电后内容可能是空的。
    return { marker, pid: Number(match[1]), since: info.mtimeMs };
  } catch {
    return undefined;
  }
}

function removeLockMarker(file: string, marker: string, strict = false): boolean {
  try {
    unlinkSync(path.join(file, marker));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return false;
    if (!strict && ['EACCES', 'EBUSY', 'EPERM'].includes(code ?? '')) return false;
    throw error;
  }
  try {
    rmdirSync(file);
  } catch (error) {
    if (!['EACCES', 'EBUSY', 'ENOENT', 'EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  return true;
}

function recoverAbandonedRegistryLock(file: string): boolean {
  const owner = lockOwner(file);
  if (!owner) return false;
  // 自己正拿着锁时走不到这里，所以写着自己进程号的锁是上一个同号进程留下的。
  if (owner.pid !== process.pid && Date.now() - owner.since < REGISTRY_LOCK_ABANDONED_MS && processExists(owner.pid)) return false;
  return removeLockMarker(file, owner.marker);
}

function recoverEmptyRegistryLock(file: string): boolean {
  try {
    const info = lstatSync(file);
    if (!info.isDirectory() || isReparse(info) || readdirSync(file).length !== 0) return false;
    rmdirSync(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    if (['EACCES', 'EBUSY', 'EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

function createRegistryLockCandidate(file: string): RegistryLockCandidate {
  const token = process.pid + '-' + randomUUID();
  const directory = file + '.candidate-' + token;
  const marker = 'owner-' + token + '.json';
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(path.join(directory, marker), JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() }) + '\n',
    { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return { directory, marker };
}

function discardRegistryLockCandidate(candidate: RegistryLockCandidate): void {
  try { unlinkSync(path.join(candidate.directory, candidate.marker)); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  try { rmdirSync(candidate.directory); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function acquireRegistryLock(file: string, busy: string): string {
  const started = Date.now();
  const candidate = createRegistryLockCandidate(file);
  for (;;) {
    try {
      renameSync(candidate.directory, file);
      return candidate.marker;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!['EACCES', 'EEXIST', 'ENOTEMPTY', 'EPERM'].includes(code ?? '')) {
        discardRegistryLockCandidate(candidate);
        throw error;
      }
      if (!existsSync(file)) continue;
      if (recoverAbandonedRegistryLock(file)) continue;
      if (recoverEmptyRegistryLock(file)) continue;
      if (Date.now() - started >= REGISTRY_LOCK_TIMEOUT_MS) {
        discardRegistryLockCandidate(candidate);
        throw new Error(busy);
      }
      waitForRegistryLock();
    }
  }
}

function withRegistryLock<T>(file: string, action: () => T, busy = '工作区授权注册表正被其他进程占用。'): T {
  const marker = acquireRegistryLock(file, busy);
  try {
    return action();
  } finally {
    if (!removeLockMarker(file, marker, true)) throw new Error('工作区授权注册表锁所有权已丢失。');
  }
}

function hash(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function atomicJson(file: string, value: unknown): void {
  writeFileAtomicSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * 名单只写了一半时还认得出的文件夹。最后一个没写完的留着身份，但不算授权：
 * 重新选择同一个文件夹，原来的聊天就能接上。
 */
function salvageGrants(raw: string): WorkspaceGrant[] {
  for (let end = raw.length - 1; end > 0; end -= 1) {
    if (raw[end] !== ',' && raw[end] !== '}') continue;
    let state: StateFile;
    try { state = JSON.parse(raw[end] === ',' ? `${raw.slice(0, end)}}]}` : `${raw.slice(0, end + 1)}]}`) as StateFile; }
    catch { continue; }
    if (state?.version !== 1 || !Array.isArray(state.workspaces)) return [];
    return state.workspaces.filter((item) => typeof item?.id === 'string' && typeof item.path === 'string').map((item) => ({
      ...item,
      name: item.name ?? path.basename(item.path),
      version: item.version ?? 1,
      active: item.active === true,
      grantedAt: item.grantedAt ?? new Date().toISOString(),
    }));
  }
  return [];
}

/** 读不出来的记录算没有收口：不知道写到了哪里。 */
function readJournal(file: string): IntegrationJournal | undefined {
  try { return JSON.parse(readFileSync(file, 'utf8')) as IntegrationJournal; } catch { return undefined; }
}

function isReparse(stats: Stats): boolean {
  const attributes = (stats as unknown as { fileAttributes?: number }).fileAttributes ?? 0;
  return stats.isSymbolicLink() || Boolean(attributes & REPARSE_POINT);
}

function inside(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function sameWorkspacePath(left: string, right: string): boolean {
  const normalizedLeft = path.normalize(left);
  const normalizedRight = path.normalize(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

/** A rejected path has performed no file operation and can be corrected by the caller. */
export class WorkspacePathError extends Error {
  constructor(message: string) { super(message); this.name = 'WorkspacePathError'; }
}

/** The path names credentials or version-control data. No task gets access, however the path is written. */
export class WorkspaceRefusedError extends WorkspacePathError {}

export class WorkspaceFileMissingError extends Error {
  constructor(readonly relativePath: string, private readonly root?: string) { super('文件路径不存在：' + relativePath); }

  /** The closest folder that does exist and what the file tools would show in it. */
  nearby(limit = 30): { folder: string; entries: string[]; omitted: number } | undefined {
    if (!this.root) return undefined;
    const parts = this.relativePath.replaceAll('\\', '/').split('/').slice(0, -1);
    while (parts.length && !statSync(path.join(this.root, ...parts), { throwIfNoEntry: false })?.isDirectory()) parts.pop();
    const names = readdirSync(path.join(this.root, ...parts), { withFileTypes: true })
      .filter(entry => (entry.isDirectory() || entry.isFile()) && !SKIP_COPY.has(entry.name) && !sensitivePath([...parts, entry.name])
        && (parts.length || !['.agent', PROJECT_OUTPUT_DIRECTORY].includes(entry.name.toLowerCase())))
      .map(entry => entry.isDirectory() ? `${entry.name}/` : entry.name).sort();
    return { folder: parts.join('/'), entries: names.slice(0, limit), omitted: Math.max(0, names.length - limit) };
  }
}

const readAgain = '请重新用 file_read 读取，再用读到的 hash 作 expectedHash。';
const newFileHash = '文件不存在，不能使用已有文件哈希。新文件的 expectedHash 写 null。';
const staleHash = (expectedHash: string | null) => `${expectedHash ? '文件已被其他操作修改' : '文件已经存在'}，拒绝覆盖。${readAgain}`;

function assertSafeWindowsSegment(segment: string): void {
  const reason = unsafeWindowsSegment(segment);
  if (reason) throw new WorkspacePathError(reason);
}

function absoluteSegments(absolute: string): string[] {
  return absolute.split(/[\\/]+/).filter((segment) => segment && !/^[a-z]:$/iu.test(segment));
}

function safeRelative(relative: string): string {
  if (!relative || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) throw new WorkspacePathError('文件路径必须是工作区内的相对路径。');
  const normalized = relative.replaceAll('\\', '/');
  const parts = normalized.split('/');
  parts.forEach(assertSafeWindowsSegment);
  if (parts[0]!.toLowerCase() === PROJECT_OUTPUT_DIRECTORY) throw new WorkspacePathError('agent-outputs 是受管产物目录，请使用会话文件工具访问正式产物。');
  if (sensitivePath(parts)) {
    throw new WorkspaceRefusedError('文件路径指向凭证、认证或版本控制元数据。');
  }
  return parts.join(path.sep);
}

function canonicalRoot(input: string): string {
  if (!path.isAbsolute(input)) throw new Error('授权目录必须是绝对路径。');
  const resolved = path.resolve(input);
  const rootParts = absoluteSegments(resolved);
  rootParts.forEach(assertSafeWindowsSegment);
  if (sensitivePath(rootParts)) throw new Error('不能授权凭证或认证目录。');
  const info = lstatSync(resolved);
  if (!info.isDirectory() || isReparse(info)) throw new Error('授权目录必须是真实目录，不能是链接或 junction。');
  const actual = realpathSync.native(resolved);
  if (!sameWorkspacePath(actual, resolved)) {
    throw new Error('授权目录的规范路径与所选路径不一致。');
  }
  return actual;
}

/** Checks every part of the path that exists. With allowMissing the rest may still have to be created. */
function resolveSafe(root: string, relative: string, allowMissing = false): string {
  const safe = safeRelative(relative);
  const candidate = path.resolve(root, safe);
  if (!inside(candidate, root)) throw new Error('文件路径越过授权目录。');
  const parts = safe.split(path.sep);
  let cursor = root;
  for (let index = 0; index < parts.length; index += 1) {
    cursor = path.join(cursor, parts[index]!);
    if (!existsSync(cursor)) {
      if (allowMissing) return candidate;
      throw new WorkspaceFileMissingError(relative, root);
    }
    const info = lstatSync(cursor);
    if (info.isFile() && index < parts.length - 1) {
      throw new WorkspacePathError(`${parts.slice(0, index + 1).join('/')} 是文件，不是文件夹。`);
    }
    if (isReparse(info)) throw new Error(`文件路径包含链接或 junction：${relative}`);
    if (info.isFile() && info.nlink > 1) throw new Error(`文件路径包含硬链接：${relative}`);
    const actual = realpathSync.native(cursor);
    if (!inside(actual, root)) throw new Error(`文件实际路径越过授权目录：${relative}`);
    const name = path.basename(actual);
    if (!sameName(name, parts[index]!)) {
      // 短文件名（ENV~1）之类的别名：先按真实名字过一遍名单，再请调用方写真实名字。
      const real = safeRelative([...parts.slice(0, index), name].join('/'));
      throw new WorkspacePathError(`文件路径用了别名，请写真实名字：${real.replaceAll('\\', '/')}`);
    }
  }
  return candidate;
}

function walk(root: string, copyRoot?: string, excludePipelineMetadata = false): Record<string, string> {
  const files: Record<string, string> = {};
  const queue = [''];
  while (queue.length) {
    const relativeDir = queue.shift()!;
    const absoluteDir = relativeDir ? resolveSafe(root, relativeDir) : root;
    for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
      const relative = relativeDir ? path.join(relativeDir, entry.name) : entry.name;
      const lower = entry.name.toLowerCase();
      assertSafeWindowsSegment(entry.name);
      if (!relativeDir && (lower === PROJECT_OUTPUT_DIRECTORY || (excludePipelineMetadata && lower === '.agent'))) continue;
      if (sensitivePath(relative.split(path.sep)) || SKIP_COPY.has(entry.name)) continue;
      const absolute = path.join(absoluteDir, entry.name);
      const info = lstatSync(absolute);
      if (isReparse(info)) throw new Error(`工作区包含链接或 junction：${relative}`);
      if (info.isFile() && info.nlink > 1) throw new Error(`工作区包含硬链接：${relative}`);
      if (entry.isDirectory()) {
        queue.push(relative);
        if (copyRoot) mkdirSync(path.join(copyRoot, relative), { recursive: true });
        continue;
      }
      if (!entry.isFile()) throw new Error(`工作区包含非普通文件：${relative}`);
      if (info.size > MAX_FILE_BYTES) throw new Error(`文件超过快照上限：${relative}`);
      if (Object.keys(files).length >= MAX_FILES) throw new Error(`工作区文件数超过 ${MAX_FILES}。`);
      const data = readFileSync(absolute);
      files[relative.replaceAll('\\', '/')] = hash(data);
      if (copyRoot) {
        const destination = path.join(copyRoot, relative);
        mkdirSync(path.dirname(destination), { recursive: true });
        copyFileSync(absolute, destination, 0);
      }
    }
  }
  return files;
}

/** The folder of dependencies or build results in a path. Snapshots, and with them every comparison, leave these out. */
export function untrackedFolder(relative: string): string | undefined {
  return relative.split(/[\\/]/u).find((part) => SKIP_COPY.has(part));
}

/** A folder goes with its last file, as in Git. The first folder that still has something in it ends the search. */
function removeEmptyFolders(folder: string, root: string): void {
  for (; folder !== root && inside(folder, root); folder = path.dirname(folder)) {
    try { rmdirSync(folder); } catch { return; }
  }
}

function snapshotFile(root: string, id: string): string {
  return path.join(root, 'snapshots', id, 'snapshot.json');
}

/** 恰好叫这个名字的文件现在的哈希。Windows 上 button.tsx 也会应答 Button.tsx，那是另一个文件。 */
function hashAt(root: string, relative: string): string | null {
  try {
    const absolute = resolveSafe(root, relative);
    const actual = path.relative(root, realpathSync.native(absolute)).replaceAll('\\', '/');
    return actual === relative ? hash(readFileSync(absolute)) : null;
  } catch (error) {
    if (error instanceof WorkspaceFileMissingError) return null;
    throw error;
  }
}

/** 断在复制和改名之间会留下临时文件。名字带进程号和随机号，只有这里会这样起名。 */
function removeTemporaryCopies(target: string): void {
  const folder = path.dirname(target);
  const prefix = `${path.basename(target)}.`;
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder)) {
    if (name.startsWith(prefix) && /^\d+\.[0-9a-f-]{36}(?:\.rollback)?\.tmp$/u.test(name.slice(prefix.length))) unlinkSync(path.join(folder, name));
  }
}

export class WorkspaceRegistry {
  private readonly statePath: string;
  private readonly lockPath: string;
  private readonly pendingNativeRequests = new Set<string>();

  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
    this.statePath = path.join(root, 'workspaces.json');
    this.lockPath = path.join(root, '.workspaces.lock');
    try { this.readState(); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      withRegistryLock(this.lockPath, () => this.repairState());
    }
  }

  issueNativeSelectionRequest(): string {
    const requestId = randomUUID();
    this.pendingNativeRequests.add(requestId);
    return requestId;
  }

  list(): WorkspaceGrant[] {
    return this.readState().workspaces.map((workspace) => ({ ...workspace }));
  }

  get(id: string): WorkspaceGrant {
    const workspace = this.readState().workspaces.find((candidate) => candidate.id === id);
    if (!workspace) throw new Error('工作区授权不存在。');
    return { ...workspace };
  }

  grantFromNativeSelection(selectedPath: string, requestId: string): WorkspaceGrant {
    if (!this.pendingNativeRequests.delete(requestId)) throw new Error('目录选择请求无效、已消费或不是由宿主签发。');
    const actual = canonicalRoot(selectedPath);
    return this.mutate((state) => {
      const existing = state.workspaces.find((workspace) => sameWorkspacePath(workspace.path, actual));
      const now = new Date().toISOString();
      if (existing) {
        existing.active = true;
        existing.version += 1;
        existing.grantedAt = now;
        delete existing.revokedAt;
        return { ...existing };
      }
      const workspace: WorkspaceGrant = {
        id: 'w-' + randomUUID(),
        path: actual,
        name: path.basename(actual),
        version: 1,
        active: true,
        grantedAt: now,
      };
      state.workspaces.push(workspace);
      return { ...workspace };
    });
  }

  /** Authorizes an existing local directory chosen via the authenticated loopback browser picker or worktree creation. */
  grantLocalDirectory(selectedPath: string, label?: string): WorkspaceGrant {
    const actual = canonicalRoot(selectedPath);
    const trimmedLabel = label?.trim();
    return this.mutate((state) => {
      const existing = state.workspaces.find((workspace) => sameWorkspacePath(workspace.path, actual));
      const now = new Date().toISOString();
      if (existing) {
        existing.active = true;
        existing.version += 1;
        existing.grantedAt = now;
        if (trimmedLabel) existing.name = trimmedLabel.slice(0, 120);
        delete existing.revokedAt;
        return { ...existing };
      }
      const workspace: WorkspaceGrant = {
        id: 'w-' + randomUUID(),
        path: actual,
        name: (trimmedLabel || path.basename(actual) || actual).slice(0, 120),
        version: 1,
        active: true,
        grantedAt: now,
      };
      state.workspaces.push(workspace);
      return { ...workspace };
    });
  }

  revoke(id: string): WorkspaceGrant {
    return this.mutate((state) => {
      const workspace = this.mutable(state, id);
      workspace.active = false;
      workspace.version += 1;
      workspace.revokedAt = new Date().toISOString();
      return { ...workspace };
    });
  }

  assert(id: string, version?: number): WorkspaceGrant {
    const workspace = this.mutable(this.readState(), id);
    if (!workspace.active) throw new Error('工作区授权已撤销。');
    if (version !== undefined && version !== workspace.version) throw new Error('工作区授权版本已变化。');
    const actual = canonicalRoot(workspace.path);
    if (!sameWorkspacePath(actual, workspace.path)) throw new Error('工作区实际路径已变化。');
    return { ...workspace };
  }

  read(id: string, relativePath: string, maxChars = 4_000, offset = 0): { text: string; truncated: boolean; hash: string; next: number | null } {
    const workspace = this.assert(id);
    return this.readAt(workspace.path, relativePath, maxChars, offset);
  }

  listFiles(id: string, relativePath = ''): string[] {
    const workspace = this.assert(id);
    if (!relativePath) return Object.keys(walk(workspace.path)).sort();
    const absolute = resolveSafe(workspace.path, relativePath);
    const info = statSync(absolute);
    if (info.isFile()) return [relativePath.replaceAll('\\', '/')];
    return Object.keys(walk(absolute)).map((item) => `${relativePath.replaceAll('\\', '/')}/${item}`).sort();
  }

  search(id: string, query: string): { path: string; line: number; text: string }[] {
    if (!query || query.length > 500) throw new Error('搜索词长度无效。');
    const workspace = this.assert(id);
    const results: { path: string; line: number; text: string }[] = [];
    for (const relative of Object.keys(walk(workspace.path))) {
      const absolute = resolveSafe(workspace.path, relative);
      if (statSync(absolute).size > 1024 * 1024) continue;
      const lines = readFileSync(absolute, 'utf8').split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        if (lines[index]!.includes(query)) results.push({ path: relative, line: index + 1, text: lines[index]!.slice(0, 500) });
        if (results.length >= 200) return results;
      }
    }
    return results;
  }

  write(id: string, relativePath: string, text: string, expectedHash: string | null): { hash: string; created: boolean } {
    return this.writeAt(this.assert(id).path, relativePath, text, expectedHash);
  }

  /** Write, edit, delete or rename one file of the project, based on a version the caller has seen. */
  changeFile(id: string, change: FileChange): FileChangeResult {
    return this.changeAt(this.assert(id).path, change);
  }

  freeze(id: string, taskId: string, options?: { excludePipelineMetadata?: boolean }): WorkspaceSnapshot {
    const workspace = this.assert(id);
    return this.copySnapshot(workspace, taskId, 'baseline', workspace.path, undefined, options?.excludePipelineMetadata === true);
  }

  createEditCopy(baseline: WorkspaceSnapshot): WorkspaceSnapshot {
    baseline = this.verifiedSnapshot(baseline);
    if (JSON.stringify(walk(baseline.path)) !== JSON.stringify(baseline.files)) throw new Error('基线快照内容已漂移。');
    this.assert(baseline.workspaceId);
    return this.copySnapshot(this.get(baseline.workspaceId), baseline.taskId, 'edit', baseline.path, baseline.id, baseline.excludesPipelineMetadata === true);
  }

  cloneReadOnlySnapshot(source: WorkspaceSnapshot, taskId: string): WorkspaceSnapshot {
    source = this.verifiedSnapshot(source);
    if (!['baseline', 'edit'].includes(source.kind)) throw new Error('只读验收快照必须从冻结源码候选克隆。');
    if (JSON.stringify(walk(source.path)) !== JSON.stringify(source.files)) throw new Error('父验收快照内容已漂移。');
    this.assert(source.workspaceId);
    return this.copySnapshot(this.get(source.workspaceId), taskId, 'baseline', source.path, source.id, source.excludesPipelineMetadata === true);
  }

  freezeCopy(copy: WorkspaceSnapshot): WorkspaceSnapshot {
    copy = this.verifiedSnapshot(copy);
    if (!['edit', 'test'].includes(copy.kind)) throw new Error('只能冻结编辑或测试副本。');
    return this.copySnapshot(this.get(copy.workspaceId), copy.taskId, copy.kind, copy.path, copy.sourceSnapshotId, copy.excludesPipelineMetadata === true);
  }

  /** Bind a finished command's writable copy to the main snapshot captured before dispatch. */
  freezeExecEdit(copy: WorkspaceSnapshot, baseline: WorkspaceSnapshot): WorkspaceSnapshot {
    copy = this.verifiedSnapshot(copy);
    baseline = this.verifiedSnapshot(baseline);
    if (copy.kind !== 'edit' || baseline.kind !== 'baseline' || copy.workspaceId !== baseline.workspaceId ||
      copy.taskId !== baseline.taskId) throw new Error('执行副本与主工作区基线不匹配');
    return this.copySnapshot(this.assert(copy.workspaceId), copy.taskId, 'edit', copy.path, baseline.id, baseline.excludesPipelineMetadata === true);
  }

  createTestCopy(edited: WorkspaceSnapshot): WorkspaceSnapshot {
    edited = this.verifiedSnapshot(edited);
    if (!['baseline', 'edit'].includes(edited.kind)) throw new Error('测试副本必须由已冻结源码快照派生。');
    if (JSON.stringify(walk(edited.path)) !== JSON.stringify(edited.files)) throw new Error('源码快照内容已漂移。');
    return this.copySnapshot(this.get(edited.workspaceId), edited.taskId, 'test', edited.path, edited.id, edited.excludesPipelineMetadata === true);
  }

  snapshotRead(snapshot: WorkspaceSnapshot, relativePath: string, maxChars = 4_000, offset = 0): { text: string; truncated: boolean; hash: string; next: number | null } {
    snapshot = this.verifiedSnapshot(snapshot);
    this.assert(snapshot.workspaceId);
    return this.readAt(snapshot.path, relativePath, maxChars, offset);
  }

  snapshotList(snapshot: WorkspaceSnapshot, relativePath = ''): string[] {
    snapshot = this.verifiedSnapshot(snapshot);
    this.assert(snapshot.workspaceId);
    return this.listAt(snapshot.path, relativePath);
  }

  snapshotSearch(snapshot: WorkspaceSnapshot, query: string): { path: string; line: number; text: string }[] {
    snapshot = this.verifiedSnapshot(snapshot);
    this.assert(snapshot.workspaceId);
    return this.searchAt(snapshot.path, query);
  }

  snapshotChangeFile(snapshot: WorkspaceSnapshot, change: FileChange): FileChangeResult {
    snapshot = this.verifiedSnapshot(snapshot);
    this.assert(snapshot.workspaceId);
    if (snapshot.kind !== 'edit') throw new Error('只有独立编辑副本允许写入。');
    return this.changeAt(snapshot.path, change);
  }

  snapshotChanges(baseline: WorkspaceSnapshot, working: WorkspaceSnapshot): WorkspaceChanges {
    baseline = this.verifiedSnapshot(baseline);
    working = this.verifiedSnapshot(working);
    if (baseline.workspaceId !== working.workspaceId) throw new Error('不能比较不同工作区的快照。');
    this.assert(baseline.workspaceId);
    return changes(baseline.files, walk(working.path));
  }

  snapshotDiff(before: WorkspaceSnapshot, after: WorkspaceSnapshot): WorkspaceDiffReport {
    before = this.verifiedSnapshot(before);
    after = this.verifiedSnapshot(after);
    if (before.workspaceId !== after.workspaceId || before.taskId !== after.taskId) throw new Error('不能比较不同工作区或任务的快照。');
    this.assert(before.workspaceId);
    if (JSON.stringify(walk(before.path)) !== JSON.stringify(before.files)) throw new Error('差异基线快照内容已漂移。');
    if (JSON.stringify(walk(after.path)) !== JSON.stringify(after.files)) throw new Error('差异目标快照内容已漂移。');
    return buildWorkspaceDiff(before, after);
  }

  workspaceChanges(baseline: WorkspaceSnapshot): WorkspaceChanges {
    baseline = this.verifiedSnapshot(baseline);
    const workspace = this.assert(baseline.workspaceId);
    return changes(baseline.files, walk(workspace.path, undefined, baseline.excludesPipelineMetadata === true));
  }

  /** Load a persisted host snapshot without accepting a caller-supplied path. */
  loadSnapshot(id: string): WorkspaceSnapshot {
    if (!/^wsnap-[0-9a-f-]+$/i.test(id)) throw new Error('快照身份无效。');
    const stored = JSON.parse(readFileSync(snapshotFile(this.root, id), 'utf8')) as WorkspaceSnapshot;
    if (stored.id !== id) throw new Error('快照身份与受管记录不一致。');
    return this.verifiedSnapshot(stored);
  }

  /** Read only the current hash so trusted program writes can preflight all replacements. */
  fileHash(id: string, relativePath: string): string | null {
    const workspace = this.assert(id);
    let absolute: string;
    try { absolute = resolveSafe(workspace.path, relativePath); }
    catch (error) {
      if (error instanceof WorkspaceFileMissingError) return null;
      throw error;
    }
    const info = statSync(absolute);
    if (!info.isFile()) throw new Error('受管路径必须指向普通文件。');
    return hash(readFileSync(absolute));
  }

  integrateEdit(workspaceId: string, baseline: WorkspaceSnapshot, edited: WorkspaceSnapshot, allowedFiles: readonly string[]): IntegrationResult {
    return this.whileIntegrating(workspaceId, () => this.integrateLocked(workspaceId, baseline, edited, allowedFiles));
  }

  /** 启动时收口断在中途的集成，项目里不留一半的改动。 */
  settleIntegrations(): void {
    const directory = path.join(this.root, 'integration');
    if (!existsSync(directory)) return;
    for (const workspaceId of readdirSync(directory)) {
      try {
        if (!this.pendingJournals(workspaceId).length) continue;
        const problem = this.whileIntegrating(workspaceId, () => this.settle(this.assert(workspaceId)));
        if (problem) notice(problem);
      } catch { /* 授权已撤销、文件夹不在或正被占用：留到下次向它集成时处理 */ }
    }
  }

  private whileIntegrating<T>(workspaceId: string, action: () => T): T {
    const locks = path.join(this.root, 'locks');
    mkdirSync(locks, { recursive: true });
    return withRegistryLock(path.join(locks, `${this.get(workspaceId).id}.integration`), action, '另一个工作台正在向这个项目写入改动，请稍后再试。');
  }

  private integrateLocked(
    workspaceId: string,
    baseline: WorkspaceSnapshot,
    edited: WorkspaceSnapshot,
    allowedFiles: readonly string[],
  ): IntegrationResult {
    const workspace = this.assert(workspaceId);
    baseline = this.verifiedSnapshot(baseline);
    edited = this.verifiedSnapshot(edited);
    if (baseline.workspaceId !== workspaceId || baseline.kind !== 'baseline' || edited.kind !== 'edit') throw new Error('集成快照关系无效。');
    if (edited.sourceSnapshotId !== baseline.id) throw new Error('编辑副本不是从指定基线派生。');
    if (JSON.stringify(walk(baseline.path)) !== JSON.stringify(baseline.files)) throw new Error('基线快照内容已漂移。');
    if (JSON.stringify(walk(edited.path)) !== JSON.stringify(edited.files)) throw new Error('编辑快照内容已漂移。');
    const unsettled = this.settle(workspace);
    if (unsettled) throw new Error(unsettled);
    const applied = this.findAppliedIntegration(workspaceId, baseline.id, edited.id);
    if (applied) return applied;
    const allowed = new Set(allowedFiles.map((item) => safeRelative(item).replaceAll('\\', '/')));
    const changed = Object.keys(edited.files).filter((file) => baseline.files[file] !== edited.files[file]);
    const deleted = Object.keys(baseline.files).filter((file) => !(file in edited.files));
    // Deletions go first: a renamed file may differ from the old name only in upper and lower case.
    const steps = [...deleted, ...changed];
    const unlisted = steps.filter((file) => !allowed.has(file));
    if (unlisted.length) throw new Error(`编辑副本包含允许文件清单外的变化：${unlisted.join(', ')}`);
    const created = changed.filter((file) => !(file in baseline.files));
    /** The version at exactly this name. On Windows "button.tsx" also answers to "Button.tsx". */
    const currentHash = (file: string): string | null => {
      const destination = resolveSafe(workspace.path, file, true);
      if (!existsSync(destination)) return null;
      const actual = path.relative(workspace.path, realpathSync.native(destination)).replaceAll('\\', '/');
      return actual !== file && deleted.includes(actual) ? null : hash(readFileSync(destination));
    };
    for (const file of steps) {
      if (currentHash(file) === (baseline.files[file] ?? null)) continue;
      throw new Error(`${file in baseline.files ? '原工作区在集成前发生变化' : '待创建文件已由其他操作创建'}：${file}`);
    }
    const journal: IntegrationJournal = {
      version: 1,
      id: `ij-${randomUUID()}`,
      workspaceId,
      baselineSnapshotId: baseline.id,
      editedSnapshotId: edited.id,
      state: 'pending',
      changed,
      created,
      deleted,
      entries: [],
      createdAt: new Date().toISOString(),
    };
    const journalPath = path.join(this.root, 'integration', workspaceId, `${journal.id}.json`);
    const done = new Set<string>();
    const newFolders: string[] = [];
    try {
      const backupRoot = path.join(this.root, 'integration', workspaceId, journal.id, 'backups');
      for (const file of steps) {
        const destination = resolveSafe(workspace.path, file, true);
        const actualBefore = currentHash(file);
        const expectedBefore = baseline.files[file] ?? null;
        if (actualBefore !== expectedBefore) throw new Error(`文件在集成准备期间发生变化：${file}`);
        const entry: IntegrationJournal['entries'][number] = {
          path: file,
          beforeHash: actualBefore,
          afterHash: file in edited.files ? hash(readFileSync(resolveSafe(edited.path, file))) : null,
        };
        if (entry.beforeHash) {
          const backup = path.join(backupRoot, file.split('/').join(path.sep));
          mkdirSync(path.dirname(backup), { recursive: true }); copyFileFlushedSync(destination, backup);
          entry.backup = backup;
        }
        journal.entries.push(entry);
      }
      atomicJson(journalPath, journal);
      for (const file of steps) {
        const destination = resolveSafe(workspace.path, file, true);
        const entry = journal.entries.find((candidate) => candidate.path === file)!;
        if (currentHash(file) !== entry.beforeHash) throw new Error(`文件在集成提交期间发生变化：${file}`);
        if (entry.afterHash === null) {
          unlinkSync(destination);
          done.add(file);
          removeEmptyFolders(path.dirname(destination), workspace.path);
          continue;
        }
        const folder = path.dirname(destination);
        if (mkdirSync(folder, { recursive: true })) newFolders.push(folder);
        const temp = `${destination}.${process.pid}.${randomUUID()}.tmp`;
        copyFileSync(resolveSafe(edited.path, file), temp, 0);
        renameSync(temp, destination);
        done.add(file);
      }
      journal.state = 'applied';
      journal.appliedAt = new Date().toISOString();
      atomicJson(journalPath, journal);
      return { journalId: journal.id, changed, created, deleted };
    } catch (error) {
      const uncertain: string[] = [];
      // 只撤销已经做出的改动；没有动过的文件无需回滚。
      for (const entry of [...journal.entries].reverse().filter((item) => done.has(item.path))) {
        const destination = path.resolve(workspace.path, entry.path.split('/').join(path.sep));
        try {
          const now = existsSync(destination) ? hash(readFileSync(destination)) : null;
          if (now === entry.beforeHash) continue;
          // 其他内容说明出现并发变化，不能覆盖。
          if (now !== entry.afterHash) { uncertain.push(entry.path); continue; }
          if (entry.beforeHash && entry.backup) {
            mkdirSync(path.dirname(destination), { recursive: true });
            const temp = `${destination}.${process.pid}.${randomUUID()}.rollback.tmp`;
            copyFileSync(entry.backup, temp, 0); renameSync(temp, destination);
          } else unlinkSync(destination);
        } catch { uncertain.push(entry.path); }
      }
      newFolders.reverse().forEach((folder) => removeEmptyFolders(folder, workspace.path));
      journal.state = uncertain.length ? 'rollback_uncertain' : 'rolled_back';
      journal.error = `${error instanceof Error ? error.message : String(error)}${uncertain.length ? `；无法确认回滚：${uncertain.join(', ')}` : ''}`;
      atomicJson(journalPath, journal);
      throw new Error(`集成失败${uncertain.length ? '且回滚状态未知' : '，已回滚'}：${journal.error}`);
    }
  }

  private copySnapshot(
    workspace: WorkspaceGrant,
    taskId: string,
    kind: WorkspaceSnapshot['kind'],
    source: string,
    sourceSnapshotId?: string,
    excludePipelineMetadata = false,
  ): WorkspaceSnapshot {
    this.assert(workspace.id);
    const id = `wsnap-${randomUUID()}`;
    const destination = path.join(this.root, 'snapshots', id, 'files');
    mkdirSync(destination, { recursive: true });
    const files = walk(source, destination, excludePipelineMetadata);
    const snapshot: WorkspaceSnapshot = {
      id,
      workspaceId: workspace.id,
      taskId,
      kind,
      path: destination,
      createdAt: new Date().toISOString(),
      files,
      ...(sourceSnapshotId ? { sourceSnapshotId } : {}),
      ...(excludePipelineMetadata ? { excludesPipelineMetadata: true as const } : {}),
    };
    atomicJson(snapshotFile(this.root, id), snapshot);
    return snapshot;
  }

  private verifiedSnapshot(input: WorkspaceSnapshot): WorkspaceSnapshot {
    if (!/^wsnap-[0-9a-f-]+$/i.test(input.id)) throw new Error('快照身份无效。');
    const metadata = snapshotFile(this.root, input.id);
    if (!existsSync(metadata)) throw new Error('快照不是由工作台创建。');
    const stored = JSON.parse(readFileSync(metadata, 'utf8')) as WorkspaceSnapshot;
    if (
      stored.id !== input.id || stored.workspaceId !== input.workspaceId || stored.taskId !== input.taskId ||
      stored.kind !== input.kind || stored.path !== input.path || stored.sourceSnapshotId !== input.sourceSnapshotId ||
      stored.excludesPipelineMetadata !== input.excludesPipelineMetadata ||
      JSON.stringify(stored.files) !== JSON.stringify(input.files)
    ) throw new Error('快照元数据与受管记录不一致。');
    const snapshotRoot = canonicalRoot(path.dirname(metadata));
    const actual = canonicalRoot(stored.path);
    if (!inside(actual, snapshotRoot)) throw new Error('快照文件路径越过受管快照目录。');
    return stored;
  }

  private pendingJournals(workspaceId: string): string[] {
    const directory = path.join(this.root, 'integration', workspaceId);
    if (!existsSync(directory)) return [];
    return readdirSync(directory)
      .filter((file) => file.endsWith('.json'))
      .filter((file) => !['applied', 'rolled_back'].includes(readJournal(path.join(directory, file))?.state ?? ''));
  }

  /** 收口这个项目所有断在中途的集成。收不了口就返回原因。 */
  private settle(workspace: WorkspaceGrant): string | undefined {
    for (const name of this.pendingJournals(workspace.id)) {
      const file = path.join(this.root, 'integration', workspace.id, name);
      let problem: string | undefined;
      try { problem = this.settleJournal(workspace, file); }
      catch (error) { problem = error instanceof Error ? error.message : String(error); }
      if (problem) return `上次向「${workspace.name}」写入改动时断在中途，没有自动处理：${problem} 请先核对项目里的文件，再删掉这份未收口的集成 journal：${file}`;
    }
    return undefined;
  }

  /** 全部写完的算完成，只写了一部分的退回原样。断掉之后文件又有别的变化，就什么都不动。 */
  private settleJournal(workspace: WorkspaceGrant, file: string): string | undefined {
    const journal = readJournal(file);
    if (!journal?.entries?.length) return '记录不完整，看不出写到了哪里。';
    const written: IntegrationJournal['entries'] = [];
    const touched: string[] = [];
    for (const entry of journal.entries) {
      const current = hashAt(workspace.path, entry.path);
      if (current === entry.afterHash) written.push(entry);
      else if (current !== entry.beforeHash) touched.push(entry.path);
    }
    const backups = path.join(path.dirname(file), journal.id, 'backups');
    if (touched.length) return `${touched.join('、')} 后来又改过，原来的内容在 ${backups}。`;
    const complete = written.length === journal.entries.length;
    if (!complete) {
      const spoiled = written.filter((entry) => entry.beforeHash && (!entry.backup || !existsSync(entry.backup) || hash(readFileSync(entry.backup)) !== entry.beforeHash));
      if (spoiled.length) return `${spoiled.map((entry) => entry.path).join('、')} 的备份不完整。`;
      for (const entry of written.reverse()) {
        const target = path.join(workspace.path, ...entry.path.split('/'));
        if (!entry.beforeHash) { unlinkSync(target); continue; }
        mkdirSync(path.dirname(target), { recursive: true });
        const temp = `${target}.${process.pid}.${randomUUID()}.rollback.tmp`;
        copyFileFlushedSync(entry.backup!, temp); renameSync(temp, target);
      }
    }
    for (const entry of journal.entries) removeTemporaryCopies(path.join(workspace.path, ...entry.path.split('/')));
    if (complete) journal.appliedAt = new Date().toISOString();
    else journal.error = '写到一半时工作台中断，已退回原来的内容。';
    atomicJson(file, { ...journal, state: complete ? 'applied' : 'rolled_back' });
    if (written.length && !complete) notice(`上次向「${workspace.name}」写入改动时断在中途，${written.length} 个已经写入的文件退回了原来的内容。`);
    return undefined;
  }

  /** Find a durable completed integration so callers can make retry side effects idempotent. */
  findAppliedIntegration(workspaceId: string, baselineSnapshotId: string, editedSnapshotId: string): IntegrationResult | undefined {
    const directory = path.join(this.root, 'integration', workspaceId);
    if (!existsSync(directory)) return undefined;
    const journal = readdirSync(directory).filter(file => file.endsWith('.json')).flatMap(file =>
      readJournal(path.join(directory, file)) ?? [])
      .find(item => item.state === 'applied' && item.baselineSnapshotId === baselineSnapshotId && item.editedSnapshotId === editedSnapshotId);
    return journal && { journalId: journal.id, changed: [...journal.changed], created: [...journal.created], deleted: [...journal.deleted ?? []] };
  }

  private mutable(state: StateFile, id: string): WorkspaceGrant {
    const workspace = state.workspaces.find((candidate) => candidate.id === id);
    if (!workspace) throw new Error('工作区授权不存在。');
    return workspace;
  }

  private readState(): StateFile {
    if (!existsSync(this.statePath)) return { version: 1, workspaces: [] };
    const state = JSON.parse(readFileSync(this.statePath, 'utf8')) as StateFile;
    if (state.version !== 1 || !Array.isArray(state.workspaces)) throw new Error('工作区授权注册表格式无效。');
    return state;
  }

  private repairState(): void {
    const raw = readFileSync(this.statePath, 'utf8');
    try { JSON.parse(raw); return; } catch { /* 等锁的时候没有别的进程修好它 */ }
    const workspaces = salvageGrants(raw);
    const savedAs = setAside(this.statePath);
    atomicJson(this.statePath, { version: 1, workspaces });
    notice(`项目文件夹的授权名单没有写完，找回 ${workspaces.filter((item) => item.active).length} 个。少了的请重新选择一次文件夹。损坏的原件另存为 ${savedAs}`);
  }

  private mutate<T>(action: (state: StateFile) => T): T {
    return withRegistryLock(this.lockPath, () => {
      const state = this.readState();
      const result = action(state);
      atomicJson(this.statePath, state);
      return result;
    });
  }

  private readAt(root: string, relativePath: string, maxChars: number, offset: number) {
    if (!Number.isInteger(offset) || offset < 0) throw new Error('文件读取偏移量无效。');
    const absolute = resolveSafe(root, relativePath);
    const info = statSync(absolute);
    if (info.isDirectory()) throw new Error('这是文件夹，请用 file_list 查看里面的文件。');
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('只允许读取大小受限的普通文件。');
    const data = readFileSync(absolute); const text = data.toString('utf8');
    const end = Math.min(text.length, offset + maxChars);
    return { text: text.slice(offset, end), truncated: end < text.length, hash: hash(data), next: end < text.length ? end : null };
  }

  private listAt(root: string, relativePath: string): string[] {
    if (!relativePath) return Object.keys(walk(root)).sort();
    const absolute = resolveSafe(root, relativePath); const info = statSync(absolute);
    if (info.isFile()) return [relativePath.replaceAll('\\', '/')];
    return Object.keys(walk(absolute)).map((item) => `${relativePath.replaceAll('\\', '/')}/${item}`).sort();
  }

  private searchAt(root: string, query: string) {
    if (!query || query.length > 500) throw new Error('搜索词长度无效。');
    const results: { path: string; line: number; text: string }[] = [];
    for (const relative of Object.keys(walk(root))) {
      const absolute = resolveSafe(root, relative); if (statSync(absolute).size > 1024 * 1024) continue;
      const lines = readFileSync(absolute, 'utf8').split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        if (lines[index]!.includes(query)) results.push({ path: relative, line: index + 1, text: lines[index]!.slice(0, 500) });
        if (results.length >= 200) return results;
      }
    }
    return results;
  }

  private writeAt(root: string, relativePath: string, text: string, expectedHash: string | null) {
    const absolute = resolveSafe(root, relativePath, true); const created = !existsSync(absolute);
    if (created && expectedHash !== null) throw new Error(newFileHash);
    if (!created && (!expectedHash || hash(readFileSync(absolute)) !== expectedHash)) throw new Error(staleHash(expectedHash));
    mkdirSync(path.dirname(absolute), { recursive: true }); const data = Buffer.from(text, 'utf8');
    const temp = `${absolute}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, data, { flag: 'wx' });
      // A script stays executable.
      if (!created) chmodSync(temp, statSync(absolute).mode);
      const parent = path.dirname(absolute);
      if (isReparse(lstatSync(parent)) || !inside(realpathSync.native(parent), root)) throw new Error('文件父目录在写入期间发生变化。');
      if (!created && hash(readFileSync(absolute)) !== expectedHash) throw new Error(`文件在写入提交前发生变化，拒绝覆盖。${readAgain}`);
      renameSync(temp, absolute);
    } catch (error) {
      // For example a file that another program holds open. The project must not keep the half-finished copy.
      rmSync(temp, { force: true });
      throw error;
    }
    return { hash: hash(data), created };
  }

  private changeAt(root: string, change: FileChange): FileChangeResult {
    if (change.kind === 'write') return this.writeAt(root, change.path, change.text, change.expectedHash);
    const absolute = resolveSafe(root, change.path);
    const info = statSync(absolute);
    if (!info.isFile()) throw new Error('这是文件夹。这个工具一次处理一个文件，请用 file_list 查看里面的文件。');
    if (info.size > MAX_FILE_BYTES) throw new Error(`文件超过 ${MAX_FILE_BYTES / 1024 / 1024} MB，不能在这里处理。`);
    const data = readFileSync(absolute);
    if (hash(data) !== change.expectedHash) throw new Error(staleHash(change.expectedHash));
    if (change.kind === 'edit') {
      const { text, replaced } = editText(editableText(data), change.edits);
      return { ...this.writeAt(root, change.path, text, change.expectedHash), replaced };
    }
    if (change.kind === 'delete') {
      unlinkSync(absolute);
      removeEmptyFolders(path.dirname(absolute), root);
      return { deleted: true };
    }
    const target = resolveSafe(root, change.newPath, true);
    if (target === absolute) throw new Error('newPath 与 path 是同一个文件，没有改名。');
    // Changing only upper and lower case finds the file itself on Windows and macOS.
    if (existsSync(target) && realpathSync.native(target) !== realpathSync.native(absolute)) throw new Error(`${change.newPath} 已经存在，拒绝覆盖。`);
    const parent = path.dirname(target);
    mkdirSync(parent, { recursive: true });
    if (isReparse(lstatSync(parent)) || !inside(realpathSync.native(parent), root)) throw new Error('文件父目录在写入期间发生变化。');
    renameSync(absolute, target);
    removeEmptyFolders(path.dirname(absolute), root);
    return { path: path.relative(root, realpathSync.native(target)).replaceAll('\\', '/'), hash: hash(data) };
  }
}

function changes(baseline: Record<string, string>, current: Record<string, string>): WorkspaceChanges {
  return {
    modified: Object.keys(current).filter((file) => file in baseline && baseline[file] !== current[file]).sort(),
    created: Object.keys(current).filter((file) => !(file in baseline)).sort(),
    deleted: Object.keys(baseline).filter((file) => !(file in current)).sort(),
  };
}
