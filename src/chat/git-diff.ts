import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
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
const SENSITIVE_NAMES = new Set([
  '.env', '.git', '.ssh', '.aws', '.azure', '.claude', '.codex', '.docker', '.gnupg', '.kube', '.terraform.d',
  '.npmrc', '.pypirc', '.netrc', '.git-credentials',
  'credentials.json', 'secrets.json', 'auth.json', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
]);
const MAX_READ_BYTES = 128 * 1024;
const MAX_DIFF_LINES_PER_FILE = 1_500;
const MAX_DIFF_FILES = 60;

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
  const parts = relPath.replaceAll('\\', '/').split('/').filter(Boolean).map((p) => p.toLowerCase());
  return parts.some((p) => SENSITIVE_NAMES.has(p) || p.startsWith('.env.'))
    || parts.some((p, i) => p === '.config' && ['gcloud', 'gh'].includes(parts[i + 1] ?? ''));
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
}

function gitRun(cwd: string, args: readonly string[]): { ok: boolean; stdout: string } {
  const res = spawnSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (res.error || res.status !== 0) return { ok: false, stdout: '' };
  return { ok: true, stdout: String(res.stdout ?? '') };
}

function parseNumstat(output: string): Map<string, { added: number; deleted: number }> {
  const stats = new Map<string, { added: number; deleted: number }>();
  for (const line of output.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const added = parts[0] === '-' ? 0 : Number(parts[0]) || 0;
    const deleted = parts[1] === '-' ? 0 : Number(parts[1]) || 0;
    const file = parts.slice(2).join('\t').trim();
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

export function getGitStatus(registry: WorkspaceRegistry, workspaceId: string): GitStatusResponse {
  const ws = registry.assert(workspaceId);
  const check = gitRun(ws.path, ['rev-parse', '--is-inside-work-tree']);
  if (!check.ok || check.stdout.trim() !== 'true') {
    return { isGitRepo: false, branch: '', ahead: 0, behind: 0, totalAdded: 0, totalDeleted: 0, files: [] };
  }
  const statusOut = gitRun(ws.path, ['status', '--porcelain=v1', '-b', '-uall']);
  const unstagedNum = parseNumstat(gitRun(ws.path, ['diff', '--numstat']).stdout);
  const stagedNum = parseNumstat(gitRun(ws.path, ['diff', '--cached', '--numstat']).stdout);

  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;
  const files: GitStatusFile[] = [];

  for (const line of statusOut.stdout.replaceAll('\r\n', '\n').split('\n')) {
    if (!line) continue;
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
    if (line.length < 4) continue;
    const x = line[0]!;
    const y = line[1]!;
    let filePath = line.slice(3).trim();
    if (filePath.includes(' -> ')) filePath = filePath.split(' -> ').at(-1)!.trim();
    if (filePath.startsWith('"') && filePath.endsWith('"')) filePath = filePath.slice(1, -1);
    if (isSensitiveRelPath(filePath)) continue;
    const { status, staged } = mapStatusCode(x, y);
    let added = (unstagedNum.get(filePath)?.added ?? 0) + (stagedNum.get(filePath)?.added ?? 0);
    const deleted = (unstagedNum.get(filePath)?.deleted ?? 0) + (stagedNum.get(filePath)?.deleted ?? 0);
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
  return { isGitRepo: true, branch, ahead, behind, totalAdded, totalDeleted, files };
}

function parseUnifiedDiff(raw: string): DiffFile[] {
  const files: DiffFile[] = [];
  const chunks = raw.replaceAll('\r\n', '\n').split(/^diff --git /m).filter((c) => c.trim().length > 0);
  for (const chunk of chunks) {
    if (files.length >= MAX_DIFF_FILES) break;
    const lines = chunk.split('\n');
    const headerMatch = /^a\/(.+?)\s+b\/(.+)$/.exec(lines[0] ?? '');
    let oldPath = headerMatch?.[1];
    let filePath = headerMatch?.[2] ?? '';
    let status = 'M';
    const hunks: DiffHunk[] = [];
    let currentHunk: DiffHunk | null = null;
    let oldLine = 0;
    let newLine = 0;
    let added = 0;
    let deleted = 0;
    let totalLines = 0;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.startsWith('new file mode')) { status = 'A'; continue; }
      if (line.startsWith('deleted file mode')) { status = 'D'; continue; }
      if (line.startsWith('rename from ')) { status = 'R'; oldPath = line.slice('rename from '.length); continue; }
      if (line.startsWith('rename to ')) { filePath = line.slice('rename to '.length); continue; }
      if (line.startsWith('+++ b/')) { filePath = line.slice('+++ b/'.length); continue; }
      if (line.startsWith('--- a/')) { oldPath = line.slice('--- a/'.length); continue; }
      if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ') || line.startsWith('similarity ') || line.startsWith('Binary files')) continue;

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

    if (!filePath || isSensitiveRelPath(filePath)) continue;
    files.push({
      path: filePath,
      ...(oldPath && oldPath !== filePath ? { oldPath } : {}),
      status,
      added,
      deleted,
      language: languageForPath(filePath),
      hunks,
    });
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

export function getGitDiff(registry: WorkspaceRegistry, workspaceId: string, filterPath?: string): { files: DiffFile[] } {
  const ws = registry.assert(workspaceId);
  const check = gitRun(ws.path, ['rev-parse', '--is-inside-work-tree']);
  if (!check.ok || check.stdout.trim() !== 'true') return { files: [] };

  const cleanFilter = filterPath?.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (cleanFilter && (path.isAbsolute(cleanFilter) || cleanFilter.includes('..') || isSensitiveRelPath(cleanFilter))) {
    throw new Error('Diff 文件路径不合法或受保护');
  }

  const hasHead = gitRun(ws.path, ['rev-parse', '--verify', '--quiet', 'HEAD']).ok;
  const baseArgs = hasHead
    ? ['diff', 'HEAD', '--unified=3', '--no-color']
    : ['diff', '--unified=3', '--no-color'];
  const args = cleanFilter ? [...baseArgs, '--', cleanFilter] : baseArgs;
  const primary = gitRun(ws.path, args);
  const files = parseUnifiedDiff(primary.stdout);

  if (!hasHead) {
    const stagedArgs = cleanFilter ? ['diff', '--cached', '--unified=3', '--no-color', '--', cleanFilter] : ['diff', '--cached', '--unified=3', '--no-color'];
    const seen = new Set(files.map((f) => f.path));
    for (const f of parseUnifiedDiff(gitRun(ws.path, stagedArgs).stdout)) {
      if (!seen.has(f.path)) { files.push(f); seen.add(f.path); }
    }
  }

  const seenPaths = new Set(files.map((f) => f.path));
  const status = getGitStatus(registry, workspaceId);
  for (const item of status.files) {
    if (item.status !== '?') continue;
    if (cleanFilter && item.path !== cleanFilter) continue;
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
  const ws = registry.assert(workspaceId);
  const root = realpathSync.native(ws.path);
  const relDir = (dir ?? '').trim().replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  if (relDir && (path.isAbsolute(relDir) || relDir.split('/').some((s) => s === '.' || s === '..') || isSensitiveRelPath(relDir))) {
    throw new Error('目录路径不合法或受保护');
  }
  const target = relDir ? path.resolve(root, relDir) : root;
  if (!isInsideRoot(target, root) || !existsSync(target)) throw new Error('目录不存在');
  const targetReal = realpathSync.native(target);
  if (!isInsideRoot(targetReal, root) || !statSync(targetReal).isDirectory()) throw new Error('目标不是合法目录');

  const entries: WorkspaceDirEntry[] = [];
  for (const item of readdirSync(targetReal, { withFileTypes: true })) {
    if (SKIP_DIRS.has(item.name)) continue;
    const rel = relDir ? `${relDir}/${item.name}` : item.name;
    if (isSensitiveRelPath(rel)) continue;
    const full = path.join(targetReal, item.name);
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
  const ws = registry.assert(workspaceId);
  const root = realpathSync.native(ws.path);
  const rel = filePath.trim().replaceAll('\\', '/').replace(/^\/+/, '');
  if (!rel || path.isAbsolute(rel) || rel.split('/').some((s) => !s || s === '.' || s === '..') || isSensitiveRelPath(rel)) {
    throw new Error('文件路径不合法或受保护');
  }
  const full = path.resolve(root, rel);
  if (!isInsideRoot(full, root) || !existsSync(full)) throw new Error('文件不存在');
  const info = lstatSync(full);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('只允许读取普通文件');
  const actual = realpathSync.native(full);
  if (!isInsideRoot(actual, root)) throw new Error('文件越出工作区边界');

  const buf = readFileSync(actual);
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
