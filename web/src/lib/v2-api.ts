import { api, ApiError, initSession } from './api';

export interface WorktreeEntry {
  id: string;
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  dirtyCount: number;
  added: number;
  deleted: number;
}

export interface WorktreeListResponse {
  supported: boolean;
  branch?: string;
  rootPath: string;
  worktrees: WorktreeEntry[];
}

export interface CreateWorktreeBody {
  name: string;
  branch?: string;
  baseRef?: string;
}

export interface CreateWorktreeResponse {
  worktree: WorktreeEntry;
  setupImported?: string[];
  /** What the new folder does not hold, or shows differently, in whole sentences. */
  notices?: string[];
}

export interface RemoveWorktreeResponse {
  removed: boolean;
}

export interface GitStatusFile {
  path: string;
  status: 'M' | 'A' | 'D' | 'R' | '?';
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
  /** Why this list may differ from the person's own `git status`. */
  notices?: string[];
}

export interface GitDiffLine {
  type: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

export interface GitDiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: GitDiffLine[];
}

export interface GitDiffFile {
  path: string;
  oldPath?: string;
  status: string;
  added: number;
  deleted: number;
  language: string;
  hunks: GitDiffHunk[];
}

export interface GitDiffResponse {
  files: GitDiffFile[];
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number;
}

export interface WorkspaceFilesResponse {
  dir: string;
  entries: WorkspaceFileEntry[];
}

export interface WorkspaceFileReadResponse {
  path: string;
  content: string;
  truncated: boolean;
  language: string;
}

export interface ReviewNoteItem {
  file: string;
  startLine: number;
  endLine: number;
  comment: string;
  codeSnippet?: string;
}

export interface DispatchReviewNotesBody {
  notes: ReviewNoteItem[];
  targetLab?: string;
  mode: 'active' | 'critique';
}

export interface DispatchReviewNotesResponse {
  prompt: string;
  targetLab?: string;
  noteCount: number;
}

export interface LocalFolderEntry {
  name: string;
  path: string;
  isGit: boolean;
  hasPackageJson: boolean;
  detectedConfig?: string;
}

export interface BrowseLocalFoldersResponse {
  currentDir: string;
  parentDir: string | null;
  roots: string[];
  entries: LocalFolderEntry[];
}

export interface GrantWorkspacePathResponse {
  workspace: { id: string; path: string; label?: string };
}

export interface WorkspacePortEntry {
  port: number;
  url: string;
  pid?: number;
  label: string;
  kind: 'web' | 'bot' | 'worker' | 'api';
}

export interface WorkspacePortsResponse {
  ports: WorkspacePortEntry[];
}

export type TerminalOscState = 'working' | 'needs-you' | 'idle';

export interface TerminalSessionSummary {
  id: string;
  label: string;
  cwd: string;
  workspaceId?: string;
  status: 'running' | 'exited';
  exitCode?: number | null;
  oscState?: TerminalOscState;
  oscMessage?: string;
  createdAt?: string;
}

export interface TerminalListResponse {
  terminals: TerminalSessionSummary[];
}

export interface CreateTerminalBody {
  workspaceId?: string;
  cwd?: string;
  label?: string;
  initialCommand?: string;
}

export interface TerminalSnapshotResponse {
  id: string;
  label?: string;
  cwd?: string;
  status?: 'running' | 'exited';
  exitCode?: number | null;
  oscState?: TerminalOscState;
  oscMessage?: string;
  output: string;
}

export interface TerminalStreamEvent {
  type: 'chunk' | 'status' | 'exit' | 'osc' | 'snapshot';
  data?: string;
  stream?: 'stdout' | 'stderr';
  oscState?: TerminalOscState;
  oscMessage?: string;
  status?: 'running' | 'exited';
  exitCode?: number | null;
}

export interface MemoryResponse {
  scope: string;
  soul: string;
  memory: string;
  updatedAt: string | null;
}

export interface SaveMemoryBody {
  workspaceId?: string;
  soul: string;
  memory: string;
}

export interface SaveMemoryResponse {
  saved: boolean;
  updatedAt: string;
}

export interface DetectedWorkspaceConfigItem {
  kind: 'apex.yaml' | 'orca.yaml' | 'cursorrules' | 'agents.md' | 'devcontainer' | 'claude.md';
  path: string;
  scripts: Record<string, string>;
  sharedDirectories?: string[];
  include?: string[];
  defaultTabs?: string[];
  summary?: string;
}

export interface DetectWorkspaceConfigResponse {
  detected: DetectedWorkspaceConfigItem[];
}

export interface VaultSearchResultItem {
  kind: 'chat' | 'message' | 'skill';
  id: string;
  chatId?: string;
  title: string;
  snippet: string;
  updatedAt?: string;
}

export interface VaultSearchResponse {
  results: VaultSearchResultItem[];
}

export interface TelemetryLabItem {
  id: string;
  name: string;
  provider: string;
  ready: boolean;
  mode: 'api' | 'cli' | 'offline';
  models: string[];
}

export interface TelemetrySummaryResponse {
  labs: TelemetryLabItem[];
  attention: { needsYou: number; working: number; unread: number; completed: number };
  totals: { chats: number; activeTasks: number; tokens: number; estimatedUsd: number };
}

async function decodeJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text || 'Empty response' };
  }
  if (!response.ok) {
    throw new ApiError((data as { error?: string }).error || `Request failed (${response.status})`, response.status);
  }
  return data as T;
}

async function putJson<T>(url: string, body: unknown = {}): Promise<T> {
  const send = async () => {
    const token = await initSession();
    return fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-workbench-token': token },
      body: JSON.stringify(body),
    });
  };
  let response = await send();
  if (response.status === 403) {
    // Re-trigger session refresh via a safe GET /api/session before retrying once.
    await fetch('/api/session').catch(() => undefined);
    response = await send();
  }
  return decodeJson<T>(response);
}

export function listWorktrees(workspaceId: string, signal?: AbortSignal): Promise<WorktreeListResponse> {
  return api.get<WorktreeListResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/worktrees`, signal);
}

export function createWorktree(workspaceId: string, body: CreateWorktreeBody): Promise<CreateWorktreeResponse> {
  return api.post<CreateWorktreeResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/worktrees`, body);
}

export function removeWorktree(workspaceId: string, worktreeId: string): Promise<RemoveWorktreeResponse> {
  return api.delete<RemoveWorktreeResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/worktrees/${encodeURIComponent(worktreeId)}`,
  );
}

export function getGitStatus(workspaceId: string, signal?: AbortSignal): Promise<GitStatusResponse> {
  return api.get<GitStatusResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/git/status`, signal);
}

export function getGitDiff(workspaceId: string, filePath?: string, signal?: AbortSignal): Promise<GitDiffResponse> {
  const q = filePath ? `?path=${encodeURIComponent(filePath)}` : '';
  return api.get<GitDiffResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/git/diff${q}`, signal);
}

export function listWorkspaceFiles(workspaceId: string, dir?: string, signal?: AbortSignal): Promise<WorkspaceFilesResponse> {
  const q = dir ? `?dir=${encodeURIComponent(dir)}` : '';
  return api.get<WorkspaceFilesResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/files${q}`, signal);
}

export function readWorkspaceFile(workspaceId: string, filePath: string, signal?: AbortSignal): Promise<WorkspaceFileReadResponse> {
  return api.get<WorkspaceFileReadResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/files/read?path=${encodeURIComponent(filePath)}`,
    signal,
  );
}

export function dispatchReviewNotes(workspaceId: string, body: DispatchReviewNotesBody): Promise<DispatchReviewNotesResponse> {
  return api.post<DispatchReviewNotesResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/review-notes/dispatch`,
    body,
  );
}

export function browseLocalFolders(dir?: string, signal?: AbortSignal): Promise<BrowseLocalFoldersResponse> {
  const q = dir ? `?dir=${encodeURIComponent(dir)}` : '';
  return api.get<BrowseLocalFoldersResponse>(`/api/workspaces/browse${q}`, signal);
}

export function grantWorkspacePath(path: string, label?: string): Promise<GrantWorkspacePathResponse> {
  return api.post<GrantWorkspacePathResponse>('/api/workspaces/grant', label ? { path, label } : { path });
}

export function listWorkspacePorts(signal?: AbortSignal): Promise<WorkspacePortsResponse> {
  return api.get<WorkspacePortsResponse>('/api/workspaces/ports', signal);
}

export async function listTerminals(signal?: AbortSignal): Promise<TerminalListResponse> {
  const res = await api.get<TerminalListResponse | TerminalSessionSummary[]>('/api/terminals', signal);
  return Array.isArray(res) ? { terminals: res } : res;
}

export function createTerminal(body: CreateTerminalBody = {}): Promise<{ terminal: TerminalSessionSummary } & Partial<TerminalSessionSummary>> {
  return api.post('/api/terminals', body);
}

export function sendTerminalInput(id: string, data: string): Promise<{ ok?: boolean }> {
  return api.post(`/api/terminals/${encodeURIComponent(id)}/input`, { data });
}

export function stopTerminal(id: string): Promise<{ stopped?: boolean; ok?: boolean }> {
  return api.post(`/api/terminals/${encodeURIComponent(id)}/stop`, {});
}

export function deleteTerminal(id: string): Promise<{ deleted?: boolean; removed?: boolean; ok?: boolean }> {
  return api.delete(`/api/terminals/${encodeURIComponent(id)}`);
}

export function getTerminalSnapshot(id: string, signal?: AbortSignal): Promise<TerminalSnapshotResponse> {
  return api.get<TerminalSnapshotResponse>(`/api/terminals/${encodeURIComponent(id)}/snapshot`, signal);
}

export function openTerminalStream(id: string, onChunk: (ev: TerminalStreamEvent) => void): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;
  const source = new EventSource(`/api/terminals/${encodeURIComponent(id)}/stream`);
  const handle = (fallbackType: TerminalStreamEvent['type']) => (event: MessageEvent) => {
    try {
      const parsed = JSON.parse(String(event.data)) as Partial<TerminalStreamEvent>;
      onChunk({ type: parsed.type ?? fallbackType, ...parsed });
    } catch {
      onChunk({ type: fallbackType, data: String(event.data ?? '') });
    }
  };
  source.onmessage = handle('chunk');
  source.addEventListener('chunk', handle('chunk') as EventListener);
  source.addEventListener('output', handle('chunk') as EventListener);
  source.addEventListener('osc', handle('osc') as EventListener);
  source.addEventListener('status', handle('status') as EventListener);
  source.addEventListener('exit', handle('exit') as EventListener);
  source.addEventListener('snapshot', handle('snapshot') as EventListener);
  return () => source.close();
}

export function getMemory(workspaceId?: string, signal?: AbortSignal): Promise<MemoryResponse> {
  const q = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
  return api.get<MemoryResponse>(`/api/memory${q}`, signal);
}

export function saveMemory(body: SaveMemoryBody): Promise<SaveMemoryResponse> {
  return putJson<SaveMemoryResponse>('/api/memory', body);
}

export function detectWorkspaceConfig(workspaceId: string, signal?: AbortSignal): Promise<DetectWorkspaceConfigResponse> {
  return api.get<DetectWorkspaceConfigResponse>(
    `/api/workspace-config/detect?workspaceId=${encodeURIComponent(workspaceId)}`,
    signal,
  );
}

export function searchVault(q: string, signal?: AbortSignal): Promise<VaultSearchResponse> {
  return api.get<VaultSearchResponse>(`/api/vault/search?q=${encodeURIComponent(q)}`, signal);
}

export function getTelemetrySummary(signal?: AbortSignal): Promise<TelemetrySummaryResponse> {
  return api.get<TelemetrySummaryResponse>('/api/telemetry/summary', signal);
}
