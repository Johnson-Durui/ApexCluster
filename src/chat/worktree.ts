import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { GitError, gitText, openRepository, runGit, type GitCommand } from '../adapters/git.js';
import { filterNotice } from './git-diff.js';
import { locatePlain } from './private-paths.js';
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
  /** 这一个工作树读不出来的原因；此时上面的数字没有意义。 */
  problem?: string;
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

function normalizeKey(value: string): string {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function worktreeIdFor(wtPath: string, isMain: boolean): string {
  if (isMain) return 'main';
  return `wt-${createHash('sha256').update(normalizeKey(wtPath)).digest('hex').slice(0, 12)}`;
}

async function diffStatsFor(dir: string): Promise<Pick<WorktreeEntry, 'dirtyCount' | 'added' | 'deleted'>> {
  // 每个工作树可以有自己的设置（extensions.worktreeConfig），所以分别打开。
  const git = existsSync(dir) ? await openRepository(dir) : null;
  if (!git) return { dirtyCount: 0, added: 0, deleted: 0 };
  const status = await gitText(git, ['status', '--porcelain=v1'], { cwd: dir });
  const dirtyCount = status.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
  let added = 0;
  let deleted = 0;
  for (const args of [['diff', '--numstat'], ['diff', '--cached', '--numstat']]) {
    for (const line of (await gitText(git, args, { cwd: dir })).split(/\r?\n/)) {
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

export async function listWorktrees(registry: WorkspaceRegistry, workspaceId: string): Promise<WorktreeListResult> {
  const ws = registry.assert(workspaceId);
  const git = await openRepository(ws.path);
  if (!git) return { supported: false, rootPath: ws.path, worktrees: [] };
  const rootPath = realpathSync.native(git.top);
  const branch = await runGit(git, ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ws.path, ok: [0, 128] });
  const currentBranch = branch.code === 0 ? branch.stdout.toString('utf8').trim() : undefined;
  const porcelain = await gitText(git, ['worktree', 'list', '--porcelain'], { cwd: rootPath });
  const grants = registry.list().filter((g) => g.active);
  const grantByPath = new Map(grants.map((g) => [normalizeKey(g.path), g.id]));
  const parsed = parsePorcelainWorktrees(porcelain);
  const worktrees: WorktreeEntry[] = [];
  for (const [index, item] of parsed.entries()) {
    const isMain = index === 0;
    const stats = await diffStatsFor(item.path).catch((error: Error) => ({ dirtyCount: 0, added: 0, deleted: 0, problem: error.message }));
    const id = worktreeIdFor(item.path, isMain);
    const matchedWs = grantByPath.get(normalizeKey(item.path));
    worktrees.push({
      id,
      path: item.path,
      branch: item.branch,
      head: item.head,
      isMain,
      ...stats,
      ...(matchedWs ? { workspaceId: matchedWs } : {}),
    });
  }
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

/** 清单来自仓库里的 apex.yaml：只复制其中的普通文件，密钥之类的一律不复制，并说明原因。 */
function copyIncludedFiles(sourceRoot: string, destRoot: string, include: readonly string[]): { imported: string[]; refused: string[] } {
  const imported: string[] = [];
  const refused: string[] = [];
  for (const item of new Set(include.map((value) => value.replaceAll('\\', '/').replace(/^\.\//, '').trim()))) {
    if (!item || !existsSync(path.join(sourceRoot, item)) || existsSync(path.join(destRoot, item))) continue;
    try {
      const info = statSync(locatePlain(sourceRoot, item));
      if (!info.isFile()) throw new Error('只复制文件，不复制文件夹');
      if (info.size > 2 * 1024 * 1024) throw new Error('文件超过 2 MB');
      let folder = destRoot;
      for (const part of item.split('/').slice(0, -1)) {
        folder = path.join(folder, part);
        if (!existsSync(folder)) mkdirSync(folder);
        // 新工作树的内容由仓库决定，里面的文件夹可能是通往别处的链接。
        if (!lstatSync(folder).isDirectory()) throw new Error('目标文件夹是链接');
      }
      copyFileSync(path.join(sourceRoot, item), path.join(destRoot, item), constants.COPYFILE_EXCL);
      imported.push(item);
    } catch (error) {
      refused.push(`${item}（${(error as Error).message}）`);
    }
  }
  return { imported, refused };
}

/** 只用本机已有的内容填充 Git LFS 文件：下载要联网，而传输程序可以由仓库指定。返回还缺多少个。 */
async function fillLargeFiles(git: GitCommand, destPath: string): Promise<number> {
  const common = (await gitText(git, ['rev-parse', '--git-common-dir'], { cwd: destPath })).trim();
  if (git.skippedFilters.includes('lfs') || !existsSync(path.resolve(destPath, common, 'lfs', 'objects'))) return 0;
  const result = await runGit(git, ['lfs', 'checkout'], { cwd: destPath, ok: [0, 1, 2], timeoutMs: 10 * 60_000 });
  return `${result.stdout.toString('utf8')}\n${result.stderr}`.match(/Skipped checkout for /g)?.length ?? 0;
}

export async function createWorktree(
  registry: WorkspaceRegistry,
  workspaceId: string,
  input: { name: string; branch?: string; baseRef?: string },
): Promise<{ worktree: WorktreeEntry; workspace: WorkspaceGrant; setupImported: string[]; notices?: string[] }> {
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

  const git = await openRepository(registry.assert(workspaceId).path);
  if (!git) throw new Error('当前工作区不是 Git 仓库，无法创建 Git Worktree');

  const repoRoot = realpathSync.native(git.top);
  const repoParent = path.dirname(repoRoot);
  const repoName = path.basename(repoRoot);
  const worktreesBase = path.join(repoParent, '.apex-worktrees', repoName);
  mkdirSync(worktreesBase, { recursive: true });
  const destPath = path.join(worktreesBase, name);
  if (existsSync(destPath)) {
    throw new Error(`Worktree 目标路径已存在：${destPath}`);
  }

  const commitOf = async (ref: string) => {
    const found = await runGit(git, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repoRoot, ok: [0, 1, 128] });
    return found.code === 0 ? found.stdout.toString('utf8').trim() : null;
  };
  const existing = await commitOf(`refs/heads/${branch}`);
  // 分支已在时 git 只会打开它，不会理会起点；悄悄给出旧内容比报错更糟。
  if (existing && baseRef && existing !== await commitOf(baseRef)) {
    throw new Error(`分支 ${branch} 已存在，内容与 ${baseRef} 不同。请换一个名称；如果要继续用这个旧分支，把起点留空。`);
  }
  try {
    // 检出整个仓库可以很久，和读状态不是一回事。
    await runGit(git, existing
      ? ['worktree', 'add', destPath, branch]
      : ['worktree', 'add', '-b', branch, destPath, ...(baseRef ? [baseRef] : [])], { cwd: repoRoot, timeoutMs: 10 * 60_000 });
  } catch (error) {
    throw new Error(`创建 Git Worktree 失败：${error instanceof GitError && error.stderr.trim() ? error.stderr.trim() : (error as Error).message}`);
  }
  const missingLargeFiles = await fillLargeFiles(git, destPath);

  const actualDest = realpathSync.native(destPath);
  const included = copyIncludedFiles(repoRoot, actualDest, detectWorkspaceConfigs(repoRoot).flatMap((c) => c.include));
  const ws = registry.assert(workspaceId);
  const granted = registry.grantLocalDirectory(actualDest, `${ws.name} (${branch})`);
  const refreshed = await listWorktrees(registry, workspaceId);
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
  const notices = [
    ...(existing ? [`分支 ${branch} 早已存在，这个工作树打开的是它原来的内容。`] : []),
    ...(included.refused.length ? [`以下文件列在 include 里，但没有复制到新工作树：${included.refused.join('、')}。需要时请自己复制。`] : []),
    ...(missingLargeFiles ? [`有 ${missingLargeFiles} 个大文件（Git LFS）还没有下载到这台电脑，工作树里只是占位文件。需要它们时，请在该目录运行 git lfs pull。`] : []),
    ...filterNotice(git.skippedFilters),
  ];
  return { worktree: entry, workspace: granted, setupImported: included.imported, ...(notices.length ? { notices } : {}) };
}

export async function removeWorktree(
  registry: WorkspaceRegistry,
  workspaceId: string,
  worktreeId: string,
  force = false,
): Promise<{ removed: boolean }> {
  const git = await openRepository(registry.assert(workspaceId).path);
  if (!git) throw new Error('当前工作区不是 Git 仓库');
  const list = await listWorktrees(registry, workspaceId);
  const target = list.worktrees.find((wt) => wt.id === worktreeId);
  if (!target) throw new Error(`未找到 Worktree：${worktreeId}`);
  if (target.isMain) throw new Error('不能移除主仓库工作树');
  try {
    await runGit(git, ['worktree', 'remove', ...(force ? ['--force'] : []), target.path], { cwd: list.rootPath, timeoutMs: 10 * 60_000 });
  } catch (error) {
    throw new Error(`移除 Git Worktree 失败：${error instanceof GitError && error.stderr.trim() ? error.stderr.trim() : (error as Error).message}`);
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
