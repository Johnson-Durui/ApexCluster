import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gitText, openRepository, runGit, type GitRepository } from '../adapters/git.js';
import { locatePlain, sensitivePath } from './private-paths.js';
import type { WorkspaceRegistry } from './workspace.js';

export type GitFileStatusCode = 'M' | 'A' | 'D' | 'R' | '?';

export interface GitStatusFile {
  path: string;
  status: GitFileStatusCode;
  staged: boolean;
  added: number;
  deleted: number;
}

export interface GitStatusResponse {
  isGitRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  totalAdded: number;
  totalDeleted: number;
  files: GitStatusFile[];
  /** 影响显示结果、用户应当知道的事，每条一句话。 */
  notices?: string[];
}

export interface DiffLine {
  type: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: string;
  added: number;
  deleted: number;
  language: string;
  hunks: DiffHunk[];
}

export interface WorkspaceDirEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number;
}

export interface ReviewNoteInput {
  file: string;
  startLine: number;
  endLine: number;
  comment: string;
  codeSnippet?: string;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.cache', '__pycache__', '.next', '.vite']);
const MAX_READ_BYTES = 128 * 1024;
const MAX_DIFF_LINES_PER_FILE = 1_500;
const MAX_DIFF_FILES = 60;
/** 改名总是成对列出，路径总是从仓库最上层算起，不管用户或仓库怎样设置。 */
const PAIRS = ['--find-renames', '-l1000', '--no-relative'];

const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx', mjs: 'javascript', cjs: 'javascript',
  json: 'json', md: 'markdown', css: 'css', scss: 'scss', html: 'html', svg: 'xml', xml: 'xml',
  py: 'python', rs: 'rust', go: 'go', java: 'java', cs: 'csharp', cpp: 'cpp', c: 'c', h: 'c',
  sh: 'bash', ps1: 'powershell', yaml: 'yaml', yml: 'yaml', toml: 'toml', sql: 'sql', dockerfile: 'dockerfile',
};

export function languageForPath(filePath: string): string {
  const base = path.basename(filePath).toLowerCase();
  if (base === 'dockerfile') return 'dockerfile';
  const ext = path.extname(base).slice(1);
  return LANG_BY_EXT[ext] ?? 'text';
}

function isSensitiveRelPath(relPath: string): boolean {
  return sensitivePath(relPath.replaceAll('\\', '/').split('/'));
}

/** git 的路径从仓库最上层算起，这里换成从工作区算起；在工作区之外或属于私密名单时返回空。 */
function shownPath(git: GitRepository, name: string): string {
  const relative = name.startsWith(git.prefix) ? name.slice(git.prefix.length) : '';
  return isSensitiveRelPath(relative) ? '' : relative;
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
}

/** 仓库可以带着自己的过滤程序（例如清理笔记本输出）；工作台不运行它们，差异里因此会多出内容。 */
export function filterNotice(skipped: readonly string[]): string[] {
  return skipped.length ? [`这个仓库的设置要求用它自己指定的程序处理部分文件（${skipped.join('、')}）。工作台没有运行这些程序，相关文件可能显示为已修改。信任它们时，请把同样的设置写进你自己的全局 git 配置。`] : [];
}

/** 读 --numstat -z：每条是“增、删、路径”；改过名的路径为空，后面另跟旧名和新名。 */
function parseNumstat(output: string): Map<string, { added: number; deleted: number }> {
  const stats = new Map<string, { added: number; deleted: number }>();
  const fields = output.split('\0');
  for (let i = 0; i < fields.length - 1; i++) {
    const [plus, minus, ...name] = fields[i]!.split('\t');
    const added = Number(plus) || 0;
    const deleted = Number(minus) || 0;
    const file = name.join('\t') || fields[i += 2]!;
    const prev = stats.get(file);
    stats.set(file, { added: (prev?.added ?? 0) + added, deleted: (prev?.deleted ?? 0) + deleted });
  }
  return stats;
}

function mapStatusCode(x: string, y: string): { status: GitFileStatusCode; staged: boolean } {
  if (x === '?' && y === '?') return { status: '?', staged: false };
  const staged = x !== ' ' && x !== '?';
  const code = staged ? x : y;
  if (code === 'A') return { status: 'A', staged };
  if (code === 'D') return { status: 'D', staged };
  if (code === 'R' || code === 'C') return { status: 'R', staged };
  return { status: 'M', staged };
}

export async function getGitStatus(registry: WorkspaceRegistry, workspaceId: string): Promise<GitStatusResponse> {
  const ws = registry.assert(workspaceId);
  const git = await openRepository(ws.path);
  if (!git) {
    return { isGitRepo: false, branch: '', ahead: 0, behind: 0, totalAdded: 0, totalDeleted: 0, files: [] };
  }
  const entries = (await gitText(git, ['status', '--porcelain=v1', '-z', '-b', '-uall', '--find-renames'], { cwd: ws.path })).split('\0');
  const unstagedNum = parseNumstat(await gitText(git, ['diff', '--numstat', '-z', ...PAIRS], { cwd: ws.path }));
  const stagedNum = parseNumstat(await gitText(git, ['diff', '--cached', '--numstat', '-z', ...PAIRS], { cwd: ws.path }));

  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;
  const files: GitStatusFile[] = [];

  for (let i = 0; i < entries.length - 1; i++) {
    const line = entries[i]!;
    if (line.startsWith('## ')) {
      const head = line.slice(3);
      const branchPart = head.split('...')[0] ?? head;
      branch = branchPart.replace(/^No commits yet on\s+/i, '').trim() || 'HEAD';
      const aheadMatch = /ahead (\d+)/.exec(head);
      const behindMatch = /behind (\d+)/.exec(head);
      if (aheadMatch) ahead = Number(aheadMatch[1]);
      if (behindMatch) behind = Number(behindMatch[1]);
      continue;
    }
    const x = line[0]!;
    const y = line[1]!;
    const name = line.slice(3);
    const oldName = /[RC]/.test(x + y) ? entries[++i]! : name;
    const filePath = shownPath(git, name);
    if (!filePath || !shownPath(git, oldName)) continue;
    const { status, staged } = mapStatusCode(x, y);
    let added = (unstagedNum.get(name)?.added ?? 0) + (stagedNum.get(name)?.added ?? 0);
    const deleted = (unstagedNum.get(name)?.deleted ?? 0) + (stagedNum.get(name)?.deleted ?? 0);
    if (status === '?' && added === 0) {
      try {
        const full = path.resolve(ws.path, filePath);
        if (isInsideRoot(full, ws.path) && existsSync(full) && statSync(full).isFile() && statSync(full).size <= MAX_READ_BYTES) {
          const buf = readFileSync(full);
          if (!buf.includes(0)) added = buf.toString('utf8').split(/\r?\n/).length;
        }
      } catch { /* ignore unreadable untracked file */ }
    }
    files.push({ path: filePath, status, staged, added, deleted });
    if (files.length >= 250) break;
  }

  const totalAdded = files.reduce((sum, f) => sum + f.added, 0);
  const totalDeleted = files.reduce((sum, f) => sum + f.deleted, 0);
  const notices = filterNotice(git.skippedFilters);
  return { isGitRepo: true, branch, ahead, behind, totalAdded, totalDeleted, files, ...(notices.length ? { notices } : {}) };
}

/** 补丁头部里的名字：含有引号、反斜杠或控制字符时，git 会加上引号并转义。 */
function quoted(name: string): string {
  const escaped = name.replace(/["\\\u0000-\u001f\u007f]/g, (char) => {
    const letter = 'abtnvfr'['\x07\b\t\n\v\f\r'.indexOf(char)] ?? (/["\\]/.test(char) ? char : char.charCodeAt(0).toString(8).padStart(3, '0'));
    return `\\${letter}`;
  });
  return escaped === name ? name : `"${escaped}"`;
}

/**
 * 同一次 git diff 给出清单和补丁。能显示哪些文件只看清单：那里的名字（-z）是原样的，改名的两边都在。
 * 补丁里的一段对不上清单中允许显示的文件，就不显示。
 */
async function readDiff(git: GitRepository, cwd: string, against: readonly string[], filter = ''): Promise<DiffFile[]> {
  const raw = await gitText(git, ['-c', 'core.quotePath=false', 'diff', ...against, '--raw', '-z', '--patch', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', ...PAIRS], { cwd });
  const shown = new Map<string, Pick<DiffFile, 'path' | 'oldPath' | 'status'>>();
  let at = 0;
  const field = () => {
    const from = at, end = raw.indexOf('\0', at);
    at = end < 0 ? raw.length : end + 1;
    return raw.slice(from, end < 0 ? undefined : end);
  };
  while (raw[at] === ':') {
    const letter = field().split(' ').at(-1)![0] ?? 'M';
    const oldName = field();
    const name = /[RC]/.test(letter) ? field() : oldName;
    const filePath = shownPath(git, name);
    const oldPath = shownPath(git, oldName);
    if (!filePath || !oldPath || !`${filePath}/`.startsWith(filter && `${filter}/`)) continue;
    shown.set(`${quoted(`a/${oldName}`)} ${quoted(`b/${name}`)}`, {
      path: filePath, ...(oldPath !== filePath ? { oldPath } : {}), status: 'ADR'.includes(letter) ? letter : 'M',
    });
  }

  const files: DiffFile[] = [];
  for (const chunk of raw.slice(at + 1).replaceAll('\r\n', '\n').split(/(?:^|\n)diff --git /).slice(1)) {
    if (files.length >= MAX_DIFF_FILES) break;
    const lines = chunk.split('\n');
    const file = shown.get(lines[0]!);
    if (!file) continue;
    const hunks: DiffHunk[] = [];
    let currentHunk: DiffHunk | null = null;
    let oldLine = 0;
    let newLine = 0;
    let added = 0;
    let deleted = 0;
    let totalLines = 0;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!;
      const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
      if (hunkMatch) {
        oldLine = Number(hunkMatch[1]);
        newLine = Number(hunkMatch[2]);
        currentHunk = { header: line, oldStart: oldLine, newStart: newLine, lines: [] };
        hunks.push(currentHunk);
        continue;
      }
      if (!currentHunk || totalLines >= MAX_DIFF_LINES_PER_FILE) continue;
      if (line.startsWith('+')) {
        currentHunk.lines.push({ type: 'add', oldLine: null, newLine: newLine++, content: line.slice(1) });
        added++;
        totalLines++;
      } else if (line.startsWith('-')) {
        currentHunk.lines.push({ type: 'del', oldLine: oldLine++, newLine: null, content: line.slice(1) });
        deleted++;
        totalLines++;
      } else if (line.startsWith(' ')) {
        currentHunk.lines.push({ type: 'context', oldLine: oldLine++, newLine: newLine++, content: line.slice(1) });
        totalLines++;
      }
    }

    files.push({ ...file, added, deleted, language: languageForPath(file.path), hunks });
  }
  return files;
}

function synthesizeUntrackedDiff(root: string, relPath: string): DiffFile | null {
  if (isSensitiveRelPath(relPath)) return null;
  const full = path.resolve(root, relPath);
  if (!isInsideRoot(full, root) || !existsSync(full)) return null;
  const info = lstatSync(full);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_READ_BYTES) return null;
  const buf = readFileSync(full);
  if (buf.includes(0)) return null;
  const rawLines = buf.toString('utf8').replaceAll('\r\n', '\n').split('\n').slice(0, MAX_DIFF_LINES_PER_FILE);
  return {
    path: relPath,
    status: '?',
    added: rawLines.length,
    deleted: 0,
    language: languageForPath(relPath),
    hunks: [{
      header: `@@ -0,0 +1,${rawLines.length} @@ (untracked)`,
      oldStart: 0,
      newStart: 1,
      lines: rawLines.map((content, idx) => ({ type: 'add', oldLine: null, newLine: idx + 1, content })),
    }],
  };
}

export async function getGitDiff(registry: WorkspaceRegistry, workspaceId: string, filterPath?: string): Promise<{ files: DiffFile[] }> {
  const ws = registry.assert(workspaceId);
  const git = await openRepository(ws.path);
  if (!git) return { files: [] };

  const cleanFilter = filterPath?.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (cleanFilter && (path.isAbsolute(cleanFilter) || cleanFilter.includes('..') || isSensitiveRelPath(cleanFilter))) {
    throw new Error('Diff 文件路径不合法或受保护');
  }

  const hasHead = (await runGit(git, ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: ws.path, ok: [0, 1] })).code === 0;
  // 过滤在读完之后进行：只让 git 看新名字，它就不知道这个文件是从哪里改名来的。
  const files = await readDiff(git, ws.path, hasHead ? ['HEAD'] : [], cleanFilter);

  if (!hasHead) {
    const seen = new Set(files.map((f) => f.path));
    for (const f of await readDiff(git, ws.path, ['--cached'], cleanFilter)) {
      if (!seen.has(f.path)) { files.push(f); seen.add(f.path); }
    }
  }

  const seenPaths = new Set(files.map((f) => f.path));
  const status = await getGitStatus(registry, workspaceId);
  for (const item of status.files) {
    if (item.status !== '?') continue;
    if (cleanFilter && !`${item.path}/`.startsWith(`${cleanFilter}/`)) continue;
    if (seenPaths.has(item.path) || files.length >= MAX_DIFF_FILES) continue;
    const synth = synthesizeUntrackedDiff(ws.path, item.path);
    if (synth) { files.push(synth); seenPaths.add(item.path); }
  }
  return { files };
}

export function listWorkspaceDirectory(
  registry: WorkspaceRegistry,
  workspaceId: string,
  dir?: string,
): { dir: string; entries: WorkspaceDirEntry[] } {
  const root = registry.assert(workspaceId).path;
  const relDir = (dir ?? '').replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  const target = relDir ? locatePlain(root, relDir) : root;
  if (!statSync(target).isDirectory()) throw new Error('目标不是合法目录');

  const entries: WorkspaceDirEntry[] = [];
  for (const item of readdirSync(target, { withFileTypes: true })) {
    if (SKIP_DIRS.has(item.name)) continue;
    const rel = relDir ? `${relDir}/${item.name}` : item.name;
    if (isSensitiveRelPath(rel)) continue;
    const full = path.join(target, item.name);
    let info;
    try { info = lstatSync(full); } catch { continue; }
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      entries.push({ name: item.name, path: rel, type: 'dir' });
    } else if (info.isFile()) {
      entries.push({ name: item.name, path: rel, type: 'file', size: info.size });
    }
    if (entries.length >= 500) break;
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  return { dir: relDir, entries };
}

export function readWorkspaceTextFile(
  registry: WorkspaceRegistry,
  workspaceId: string,
  filePath: string,
): { path: string; content: string; truncated: boolean; language: string } {
  const rel = filePath.replaceAll('\\', '/').replace(/^\/+/, '');
  const full = locatePlain(registry.assert(workspaceId).path, rel);
  if (!statSync(full).isFile()) throw new Error('只允许读取普通文件');

  const buf = readFileSync(full);
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  if (sample.includes(0)) throw new Error('二进制文件不支持文本预览');
  const truncated = buf.length > MAX_READ_BYTES;
  const content = (truncated ? buf.subarray(0, MAX_READ_BYTES) : buf).toString('utf8');
  return { path: rel, content, truncated, language: languageForPath(rel) };
}

export function buildReviewNotesDispatch(
  registry: WorkspaceRegistry,
  workspaceId: string,
  input: { notes: ReviewNoteInput[]; targetLab?: string; mode: 'active' | 'critique' },
): { prompt: string; targetLab?: string; noteCount: number } {
  const ws = registry.assert(workspaceId);
  const header = input.mode === 'critique'
    ? `## Cross-Lab Code Critique Request (${ws.name})${input.targetLab ? ` → Target Lab: ${input.targetLab}` : ''}\nPlease critically audit the following annotated code locations for bugs, edge cases, architecture risks, and concrete fixes:`
    : `## Inline Diff Review Notes (${ws.name})${input.targetLab ? ` → Target Lab: ${input.targetLab}` : ''}\nPlease address each review note below with clean, verified code changes:`;

  const sections = input.notes.map((note, idx) => {
    const loc = note.endLine > note.startLine ? `${note.file}:${note.startLine}-${note.endLine}` : `${note.file}:${note.startLine}`;
    const lang = languageForPath(note.file);
    const snippet = note.codeSnippet?.trim()
      ? `\n\`\`\`${lang}\n${note.codeSnippet.trim().slice(0, 2000)}\n\`\`\``
      : '';
    return `### ${idx + 1}. \`${loc}\`\n${note.comment.trim()}${snippet}`;
  });
  return {
    prompt: `${header}\n\n${sections.join('\n\n')}`,
    ...(input.targetLab ? { targetLab: input.targetLab } : {}),
    noteCount: input.notes.length,
  };
}
