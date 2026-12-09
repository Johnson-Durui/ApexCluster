import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { WorkspaceGrant, WorkspaceRegistry } from './workspace.js';

export interface WorktreeEntry {
  id: string;
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  dirtyCount: number;
  added: number;
  deleted: number;
  workspaceId?: string;
}

export interface WorktreeListResult {
  supported: boolean;
  branch?: string;
  rootPath: string;
  worktrees: WorktreeEntry[];
}

export interface DetectedWorkspaceConfig {
  kind: 'apex.yaml' | 'orca.yaml' | 'cursorrules' | 'agents.md' | 'devcontainer';
  path: string;
  scripts: Record<string, string>;
  sharedDirectories: string[];
  include: string[];
  defaultTabs: string[];
  summary?: string;
}

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const SENSITIVE_INCLUDE = new Set(['.git', '.ssh', '.aws', '.azure', '.gnupg', '.kube', 'id_rsa', 'id_ed25519']);

function gitExec(cwd: string, args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (res.error) return { ok: false, stdout: '', stderr: res.error.message };
  return { ok: res.status === 0, stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
}

function normalizeKey(value: string): string {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function worktreeIdFor(wtPath: string, isMain: boolean): string {
  if (isMain) return 'main';
  return `wt-${createHash('sha256').update(normalizeKey(wtPath)).digest('hex').slice(0, 12)}`;
}

function diffStatsFor(dir: string): { dirtyCount: number; added: number; deleted: number } {
  if (!existsSync(dir)) return { dirtyCount: 0, added: 0, deleted: 0 };
  const status = gitExec(dir, ['status', '--porcelain=v1']);
  const dirtyCount = status.ok ? status.stdout.split(/\r?\n/).filter((line) => line.trim().length > 0).length : 0;
  let added = 0;
  let deleted = 0;
  for (const args of [['diff', '--numstat'], ['diff', '--cached', '--numstat']]) {
    const num = gitExec(dir, args);
    if (!num.ok) continue;
    for (const line of num.stdout.split(/\r?\n/)) {
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const a = Number(parts[0]);
      const d = Number(parts[1]);
      if (Number.isFinite(a)) added += a;
      if (Number.isFinite(d)) deleted += d;
    }
  }
  return { dirtyCount, added, deleted };
}

function parsePorcelainWorktrees(raw: string): Array<{ path: string; head: string; branch: string }> {
  const blocks = raw.replaceAll('\r\n', '\n').split(/\n\n+/).map((b) => b.trim()).filter(Boolean);
  const out: Array<{ path: string; head: string; branch: string }> = [];
  for (const block of blocks) {
    let wtPath = '';
    let head = '';
    let branch = 'HEAD';
    let bare = false;
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length).trim();
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim();
      else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
      else if (line === 'bare') bare = true;
    }
    if (!wtPath || bare) continue;
    const resolved = existsSync(wtPath) ? realpathSync.native(wtPath) : path.resolve(wtPath);
    out.push({ path: resolved, head: head.slice(0, 12), branch });
  }
  return out;
}

export function listWorktrees(registry: WorkspaceRegistry, workspaceId: string): WorktreeListResult {
  const ws = registry.assert(workspaceId);
  const inside = gitExec(ws.path, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return { supported: false, rootPath: ws.path, worktrees: [] };
  }
  const topRes = gitExec(ws.path, ['rev-parse', '--show-toplevel']);
  const rootPath = topRes.ok && topRes.stdout.trim() ? realpathSync.native(topRes.stdout.trim()) : ws.path;
  const branchRes = gitExec(ws.path, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const currentBranch = branchRes.ok ? branchRes.stdout.trim() : undefined;
  const porcelain = gitExec(rootPath, ['worktree', 'list', '--porcelain']);
  if (!porcelain.ok) {
    return { supported: false, rootPath, worktrees: [] };
  }
  const grants = registry.list().filter((g) => g.active);
  const grantByPath = new Map(grants.map((g) => [normalizeKey(g.path), g.id]));
  const parsed = parsePorcelainWorktrees(porcelain.stdout);
  const worktrees: WorktreeEntry[] = parsed.map((item, index) => {
    const isMain = index === 0;
    const stats = diffStatsFor(item.path);
    const id = worktreeIdFor(item.path, isMain);
    const matchedWs = grantByPath.get(normalizeKey(item.path));
    return {
      id,
      path: item.path,
      branch: item.branch,
      head: item.head,
      isMain,
      dirtyCount: stats.dirtyCount,
      added: stats.added,
      deleted: stats.deleted,
      ...(matchedWs ? { workspaceId: matchedWs } : {}),
    };
  });
  return { supported: true, ...(currentBranch ? { branch: currentBranch } : {}), rootPath, worktrees };
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseSimpleYamlConfig(text: string): {
  scripts: Record<string, string>;
  sharedDirectories: string[];
  include: string[];
  defaultTabs: string[];
} {
  const scripts: Record<string, string> = {};
  const sharedDirectories: string[] = [];
  const include: string[] = [];
  const defaultTabs: string[] = [];
  let section = '';
  for (const rawLine of text.replaceAll('\r\n', '\n').split('\n')) {
    const line = rawLine.replace(/\s+#.*$/, '');
    if (!line.trim()) continue;
    const topMatch = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (topMatch) {
      const key = topMatch[1]!;
      const rest = topMatch[2]!.trim();
      section = key;
      if ((key === 'setup' || key === 'run' || key === 'teardown') && rest) {
        scripts[key] = unquoteYaml(rest);
      }
      continue;
    }
    const listMatch = /^\s+-\s+(.+)$/.exec(line);
    if (listMatch) {
      const value = unquoteYaml(listMatch[1]!);
      if (!value) continue;
      if (section === 'sharedDirectories' || section === 'shared_directories') sharedDirectories.push(value);
      else if (section === 'include' || section === 'copyFiles' || section === 'copy') include.push(value);
      else if (section === 'defaultTabs' || section === 'default_tabs' || section === 'tabs') defaultTabs.push(value);
      else if (section === 'setup' || section === 'scripts') scripts[`${section}_${Object.keys(scripts).length + 1}`] = value;
      continue;
    }
    const mapMatch = /^\s+([A-Za-z0-9_.-]+):\s+(.+)$/.exec(line);
    if (mapMatch && (section === 'scripts' || section === 'setup' || section === 'commands')) {
      scripts[mapMatch[1]!] = unquoteYaml(mapMatch[2]!);
    }
  }
  return { scripts, sharedDirectories, include, defaultTabs };
}

export function detectWorkspaceConfigs(rootPath: string): DetectedWorkspaceConfig[] {
  const detected: DetectedWorkspaceConfig[] = [];
  const yamlCandidates: Array<{ file: string; kind: 'apex.yaml' | 'orca.yaml' }> = [
    { file: 'apex.yaml', kind: 'apex.yaml' },
    { file: 'apex.yml', kind: 'apex.yaml' },
    { file: 'orca.yaml', kind: 'orca.yaml' },
    { file: 'orca.yml', kind: 'orca.yaml' },
  ];
  for (const candidate of yamlCandidates) {
    const full = path.join(rootPath, candidate.file);
    if (!existsSync(full) || !statSync(full).isFile()) continue;
    const content = readFileSync(full, 'utf8').slice(0, 64_000);
    const parsed = parseSimpleYamlConfig(content);
    detected.push({
      kind: candidate.kind,
      path: candidate.file,
      ...parsed,
      summary: `${candidate.file} (${Object.keys(parsed.scripts).length} scripts, ${parsed.include.length} includes)`,
    });
  }
  const cursorRules = path.join(rootPath, '.cursorrules');
  if (existsSync(cursorRules) && statSync(cursorRules).isFile()) {
    const firstLine = readFileSync(cursorRules, 'utf8').split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 140);
    detected.push({
      kind: 'cursorrules',
      path: '.cursorrules',
      scripts: {},
      sharedDirectories: [],
      include: [],
      defaultTabs: [],
      ...(firstLine ? { summary: firstLine } : {}),
    });
  }
  for (const docFile of ['AGENTS.md', 'CLAUDE.md']) {
    const full = path.join(rootPath, docFile);
    if (!existsSync(full) || !statSync(full).isFile()) continue;
    const firstLine = readFileSync(full, 'utf8').split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 140);
    detected.push({
      kind: 'agents.md',
      path: docFile,
      scripts: {},
      sharedDirectories: [],
      include: [],
      defaultTabs: [],
      ...(firstLine ? { summary: firstLine } : {}),
    });
  }
  const devcontainer = path.join(rootPath, '.devcontainer', 'devcontainer.json');
  if (existsSync(devcontainer) && statSync(devcontainer).isFile()) {
    const scripts: Record<string, string> = {};
    try {
      const raw = readFileSync(devcontainer, 'utf8').replace(/^\s*\/\/.*$/gm, '');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const field of ['postCreateCommand', 'postStartCommand', 'updateContentCommand']) {
        const val = parsed[field];
        if (typeof val === 'string' && val.trim()) scripts[field] = val.trim();
        else if (Array.isArray(val) && val.every((v) => typeof v === 'string')) scripts[field] = val.join(' ');
      }
    } catch {
      /* Keep detected entry even with JSONC comments */
    }
    detected.push({
      kind: 'devcontainer',
      path: '.devcontainer/devcontainer.json',
      scripts,
      sharedDirectories: [],
      include: [],
      defaultTabs: [],
      summary: `devcontainer.json (${Object.keys(scripts).length} lifecycle hooks)`,
    });
  }
  return detected;
}

function safeCopyIncludeFiles(sourceRoot: string, destRoot: string, includePatterns: readonly string[]): string[] {
  const imported: string[] = [];
  for (const item of includePatterns) {
    const rel = item.replaceAll('\\', '/').replace(/^\.\//, '').trim();
    if (!rel || path.isAbsolute(rel) || rel.includes('..') || rel.includes('*')) continue;
    const segments = rel.split('/');
    if (segments.some((s) => !s || s === '.' || s === '..' || SENSITIVE_INCLUDE.has(s.toLowerCase()))) continue;
    const src = path.resolve(sourceRoot, rel);
    const dst = path.resolve(destRoot, rel);
    if (!src.startsWith(sourceRoot + path.sep) || !dst.startsWith(destRoot + path.sep)) continue;
    if (!existsSync(src)) continue;
    const info = lstatSync(src);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024) continue;
    if (existsSync(dst)) continue;
    mkdirSync(path.dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    imported.push(rel);
  }
  return imported;
}

export function createWorktree(
  registry: WorkspaceRegistry,
  workspaceId: string,
  input: { name: string; branch?: string; baseRef?: string },
): { worktree: WorktreeEntry; workspace: WorkspaceGrant; setupImported: string[] } {
  const name = input.name.trim();
  if (!SLUG_RE.test(name) || name === '.' || name === '..' || name.includes('..')) {
    throw new Error('Worktree 名称只允许字母、数字、点、横线或下划线（1-64 字符）');
  }
  const branch = (input.branch?.trim() || `apex/${name}`).replace(/^refs\/heads\//, '');
  if (!BRANCH_RE.test(branch) || branch.includes('..') || branch.endsWith('/') || branch.endsWith('.lock')) {
    throw new Error('分支名称不合法');
  }
  const baseRef = input.baseRef?.trim();
  if (baseRef && (!/^[A-Za-z0-9._/@~^-]{1,128}$/.test(baseRef) || baseRef.startsWith('-'))) {
    throw new Error('baseRef 不合法');
  }

  const list = listWorktrees(registry, workspaceId);
  if (!list.supported) throw new Error('当前工作区不是 Git 仓库，无法创建 Git Worktree');

  const repoRoot = list.rootPath;
  const repoParent = path.dirname(repoRoot);
  const repoName = path.basename(repoRoot);
  const worktreesBase = path.join(repoParent, '.apex-worktrees', repoName);
  mkdirSync(worktreesBase, { recursive: true });
  const destPath = path.join(worktreesBase, name);
  if (existsSync(destPath)) {
    throw new Error(`Worktree 目标路径已存在：${destPath}`);
  }

  const branchExists = gitExec(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).ok;
  const addArgs = branchExists
    ? ['worktree', 'add', destPath, branch]
    : ['worktree', 'add', '-b', branch, destPath, ...(baseRef ? [baseRef] : [])];
  const created = gitExec(repoRoot, addArgs);
  if (!created.ok) {
    throw new Error(`创建 Git Worktree 失败：${(created.stderr || created.stdout || 'unknown error').trim()}`);
  }

  const actualDest = realpathSync.native(destPath);
  const configs = detectWorkspaceConfigs(repoRoot);
  const includePaths = configs.flatMap((c) => c.include);
  const setupImported = safeCopyIncludeFiles(repoRoot, actualDest, includePaths);
  const ws = registry.assert(workspaceId);
  const granted = registry.grantLocalDirectory(actualDest, `${ws.name} (${branch})`);
  const refreshed = listWorktrees(registry, workspaceId);
  const entry = refreshed.worktrees.find((item) => normalizeKey(item.path) === normalizeKey(actualDest)) ?? {
    id: worktreeIdFor(actualDest, false),
    path: actualDest,
    branch,
    head: '',
    isMain: false,
    dirtyCount: 0,
    added: 0,
    deleted: 0,
    workspaceId: granted.id,
  };
  return { worktree: entry, workspace: granted, setupImported };
}

export function removeWorktree(
  registry: WorkspaceRegistry,
  workspaceId: string,
  worktreeId: string,
  force = false,
): { removed: boolean } {
  const list = listWorktrees(registry, workspaceId);
  if (!list.supported) throw new Error('当前工作区不是 Git 仓库');
  const target = list.worktrees.find((wt) => wt.id === worktreeId);
  if (!target) throw new Error(`未找到 Worktree：${worktreeId}`);
  if (target.isMain) throw new Error('不能移除主仓库工作树');
  const args = force ? ['worktree', 'remove', '--force', target.path] : ['worktree', 'remove', target.path];
  const res = gitExec(list.rootPath, args);
  if (!res.ok) {
    throw new Error(`移除 Git Worktree 失败：${(res.stderr || res.stdout || 'worktree may have uncommitted changes').trim()}`);
  }
  if (target.workspaceId) {
    try {
      registry.revoke(target.workspaceId);
    } catch {
      /* Grant may already be revoked */
    }
  }
  return { removed: true };
}
