import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkspaceGrant, WorkspaceRegistry } from './workspace.js';

export interface LocalFolderEntry {
  name: string;
  path: string;
  isGit: boolean;
  hasPackageJson: boolean;
  detectedConfig?: string;
}

export interface LocalFolderBrowseResult {
  currentDir: string;
  parentDir: string | null;
  roots: string[];
  entries: LocalFolderEntry[];
}

const SKIP_FOLDER_NAMES = new Set([
  '$recycle.bin', 'system volume information', 'windows', 'programdata',
  '.git', '.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', 'node_modules',
]);

const CONFIG_PROBES = ['apex.yaml', 'apex.yml', 'orca.yaml', 'orca.yml', '.cursorrules', 'AGENTS.md', 'CLAUDE.md'];

function discoverRoots(): string[] {
  if (process.platform !== 'win32') return ['/'];
  const roots: string[] = [];
  for (let code = 65; code <= 90; code++) {
    const drive = `${String.fromCharCode(code)}:\\`;
    try {
      if (existsSync(drive)) roots.push(drive);
    } catch { /* drive not ready */ }
  }
  return roots.length ? roots : [path.parse(process.cwd()).root];
}

function probeConfig(dirPath: string): string | undefined {
  for (const name of CONFIG_PROBES) {
    try {
      if (existsSync(path.join(dirPath, name))) return name;
    } catch { /* ignore */ }
  }
  try {
    if (existsSync(path.join(dirPath, '.devcontainer', 'devcontainer.json'))) return '.devcontainer/devcontainer.json';
  } catch { /* ignore */ }
  return undefined;
}

export function browseLocalFolders(requestedDir?: string, fallbackDir = process.cwd()): LocalFolderBrowseResult {
  const roots = discoverRoots();
  const raw = requestedDir?.trim() || fallbackDir || os.homedir();
  const resolved = path.resolve(raw);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`目录不存在或无法访问：${raw}`);
  }
  const currentDir = realpathSync.native(resolved);
  const parsed = path.parse(currentDir);
  const parentDir = parsed.root && currentDir.toLowerCase() === parsed.root.toLowerCase()
    ? null
    : path.dirname(currentDir);

  const entries: LocalFolderEntry[] = [];
  let dirItems;
  try {
    dirItems = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    throw new Error(`无法读取目录内容：${currentDir}`);
  }
  for (const item of dirItems) {
    if (!item.isDirectory()) continue;
    const lower = item.name.toLowerCase();
    if (SKIP_FOLDER_NAMES.has(lower) || lower.startsWith('.env')) continue;
    const full = path.join(currentDir, item.name);
    let info;
    try { info = lstatSync(full); } catch { continue; }
    if (!info.isDirectory() || info.isSymbolicLink()) continue;
    let isGit = false;
    let hasPackageJson = false;
    try { isGit = existsSync(path.join(full, '.git')); } catch { /* ignore */ }
    try { hasPackageJson = existsSync(path.join(full, 'package.json')); } catch { /* ignore */ }
    const detectedConfig = probeConfig(full);
    entries.push({
      name: item.name,
      path: full,
      isGit,
      hasPackageJson,
      ...(detectedConfig ? { detectedConfig } : {}),
    });
    if (entries.length >= 300) break;
  }
  entries.sort((a, b) => {
    const scoreA = (a.isGit ? 2 : 0) + (a.hasPackageJson ? 1 : 0);
    const scoreB = (b.isGit ? 2 : 0) + (b.hasPackageJson ? 1 : 0);
    if (scoreA !== scoreB) return scoreB - scoreA;
    return a.name.localeCompare(b.name);
  });
  return { currentDir, parentDir, roots, entries };
}

export function grantWorkspaceFromBrowser(
  registry: WorkspaceRegistry,
  selectedPath: string,
  label?: string,
): { workspace: WorkspaceGrant & { label: string } } {
  const trimmed = selectedPath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) {
    throw new Error('工作区路径必须是绝对路径');
  }
  if (!existsSync(trimmed)) throw new Error(`没有这个文件夹：${trimmed}`);
  const grant = registry.grantLocalDirectory(trimmed, label);
  return { workspace: { ...grant, label: grant.name } };
}
