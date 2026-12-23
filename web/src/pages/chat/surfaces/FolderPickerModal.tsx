// Browser-native Local Folder Picker & Git Worktree Manager Modal.
// Works seamlessly in `npm start` browser mode (where nativePicker === false) while retaining
// optional fallback to the Desktop WebView2 native OS folder dialog.
import { useCallback, useEffect, useState } from 'react';
import { Icon, Modal, Tag } from '../../../components/ui';
import type { WorkspaceGrant } from '../../../lib/chat-api';
import { useI18n } from '../../../lib/i18n';
import * as v2Api from '../../../lib/v2-api';

export interface FolderPickerModalProps {
  workspaces: WorkspaceGrant[];
  selectedWorkspaceId?: string;
  nativePicker?: boolean;
  onNativeChoose?(): Promise<boolean> | void;
  onGranted(workspace: { id: string; path: string; name?: string }): void;
  onSelectWorkspace(id: string): void;
  onClose(): void;
  initialTab?: 'browse' | 'worktrees';
  disableLiveFetch?: boolean;
}

function folderLabel(pathStr: string): string {
  const cleaned = pathStr.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned || pathStr;
}

export function FolderPickerModal({
  workspaces,
  selectedWorkspaceId,
  nativePicker,
  onNativeChoose,
  onGranted,
  onSelectWorkspace,
  onClose,
  initialTab = 'browse',
  disableLiveFetch = false,
}: FolderPickerModalProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'browse' | 'worktrees'>(initialTab);

  // Local browser state
  const [currentDir, setCurrentDir] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [roots, setRoots] = useState<string[]>([]);
  const [entries, setEntries] = useState<v2Api.LocalFolderEntry[]>([]);
  const [loadingBrowse, setLoadingBrowse] = useState(false);
  const [granting, setGranting] = useState(false);
  const [error, setError] = useState('');

  // Worktrees state
  const [wtWorkspaceId, setWtWorkspaceId] = useState(selectedWorkspaceId || workspaces[0]?.id || '');
  const [wtInfo, setWtInfo] = useState<v2Api.WorktreeListResponse | null>(null);
  const [detectedConfigs, setDetectedConfigs] = useState<v2Api.DetectedWorkspaceConfigItem[]>([]);
  const [loadingWt, setLoadingWt] = useState(false);
  const [wtName, setWtName] = useState('');
  const [wtBranch, setWtBranch] = useState('');
  const [wtBaseRef, setWtBaseRef] = useState('');
  const [creatingWt, setCreatingWt] = useState(false);
  const [wtNotice, setWtNotice] = useState('');
  const [wtRemarks, setWtRemarks] = useState<string[]>([]);

  const browse = useCallback(
    async (dir?: string, signal?: AbortSignal) => {
      if (disableLiveFetch) return;
      setLoadingBrowse(true);
      setError('');
      try {
        const res = await v2Api.browseLocalFolders(dir, signal);
        if (signal?.aborted) return;
        setCurrentDir(res.currentDir);
        setPathInput(res.currentDir);
        setParentDir(res.parentDir);
        setRoots(res.roots ?? []);
        setEntries((res.entries ?? []).filter(entry => entry.name !== '.git' && !entry.name.startsWith('.git')));
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : t('浏览本机目录失败', 'Failed to browse local folders'));
        }
      } finally {
        if (!signal?.aborted) setLoadingBrowse(false);
      }
    },
    [disableLiveFetch, t],
  );

  useEffect(() => {
    if (tab !== 'browse') return;
    const controller = new AbortController();
    const initialPath = workspaces.find(w => w.id === selectedWorkspaceId)?.path;
    void browse(currentDir || initialPath || undefined, controller.signal);
    return () => controller.abort();
  }, [tab]);

  const loadWorktrees = useCallback(
    async (wsId: string, signal?: AbortSignal) => {
      if (!wsId || disableLiveFetch) return;
      setLoadingWt(true);
      setError('');
      try {
        const [wtRes, cfgRes] = await Promise.all([
          v2Api.listWorktrees(wsId, signal),
          v2Api.detectWorkspaceConfig(wsId, signal).catch(() => ({ detected: [] })),
        ]);
        if (signal?.aborted) return;
        setWtInfo(wtRes);
        setDetectedConfigs(cfgRes.detected ?? []);
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : t('加载 Git Worktrees 失败', 'Failed to load Git worktrees'));
        }
      } finally {
        if (!signal?.aborted) setLoadingWt(false);
      }
    },
    [disableLiveFetch, t],
  );

  useEffect(() => {
    if (tab !== 'worktrees' || !wtWorkspaceId) return;
    const controller = new AbortController();
    void loadWorktrees(wtWorkspaceId, controller.signal);
    return () => controller.abort();
  }, [tab, wtWorkspaceId, loadWorktrees]);

  async function handleGrantPath(targetPath: string) {
    if (!targetPath.trim() || granting) return;
    setGranting(true);
    setError('');
    try {
      const res = await v2Api.grantWorkspacePath(targetPath.trim(), folderLabel(targetPath.trim()));
      onGranted({
        id: res.workspace.id,
        path: res.workspace.path,
        name: res.workspace.label ?? folderLabel(res.workspace.path),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('授权目录失败', 'Failed to grant workspace path'));
    } finally {
      setGranting(false);
    }
  }

  async function handleCreateWorktree() {
    if (!wtWorkspaceId || !wtName.trim() || creatingWt) return;
    setCreatingWt(true);
    setError('');
    setWtNotice('');
    setWtRemarks([]);
    try {
      const res = await v2Api.createWorktree(wtWorkspaceId, {
        name: wtName.trim(),
        branch: wtBranch.trim() || undefined,
        baseRef: wtBaseRef.trim() || undefined,
      });
      setWtName('');
      setWtBranch('');
      setWtBaseRef('');
      const imported = res.setupImported?.length ? ` · ${t('已导入配置', 'Imported')}: ${res.setupImported.join(', ')}` : '';
      setWtNotice(t(`已创建隔离 Worktree「${res.worktree.branch}」${imported}`, `Created isolated worktree "${res.worktree.branch}"${imported}`));
      setWtRemarks(res.notices ?? []);
      await loadWorktrees(wtWorkspaceId);
      if (res.worktree?.path) {
        // Also make sure frontend grants list picks up the newly registered worktree
        try {
          const granted = await v2Api.grantWorkspacePath(res.worktree.path, `${folderLabel(res.worktree.path)} (${res.worktree.branch})`);
          onGranted({
            id: granted.workspace.id,
            path: granted.workspace.path,
            name: granted.workspace.label ?? res.worktree.branch,
          });
        } catch {
          window.dispatchEvent(new Event('workbench:capabilities-changed'));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('创建 Git Worktree 失败', 'Failed to create Git worktree'));
    } finally {
      setCreatingWt(false);
    }
  }

  async function handleRemoveWorktree(wtId: string) {
    if (!wtWorkspaceId) return;
    setError('');
    try {
      await v2Api.removeWorktree(wtWorkspaceId, wtId);
      await loadWorktrees(wtWorkspaceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('移除 Worktree 失败', 'Failed to remove worktree'));
    }
  }

  async function switchToWorktree(entry: v2Api.WorktreeEntry) {
    const existing = workspaces.find(w => w.path.toLowerCase() === entry.path.toLowerCase());
    if (existing) {
      onSelectWorkspace(existing.id);
      onClose();
      return;
    }
    await handleGrantPath(entry.path);
  }

  return (
    <Modal
      title={t('选择项目工作区与 Git Worktrees', 'Workspace & Git Worktrees')}
      size="lg"
      onClose={onClose}
    >
      <div className="fp-modal">
        {/* Top tab switcher */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div className="sf-seg" role="tablist" aria-label={t('目录或 Worktree', 'Browse or Worktrees')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'browse'}
              onClick={() => setTab('browse')}
            >
              <Icon name="folder" size={12} /> {t('浏览本机目录', 'Browse Local Folders')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'worktrees'}
              onClick={() => setTab('worktrees')}
            >
              <Icon name="layers" size={12} /> {t('Git Worktrees', 'Git Worktrees')}
            </button>
          </div>

          {nativePicker !== false && onNativeChoose ? (
            <button
              type="button"
              className="sf-pill-btn"
              onClick={async () => {
                const picked = await onNativeChoose();
                if (picked === true) onClose();
              }}
            >
              <Icon name="monitor" size={12} />
              {t('改用系统原生目录弹窗', 'Use Native OS Dialog')}
            </button>
          ) : null}
        </div>

        {error ? (
          <div style={{ color: 'var(--git-del, var(--err))', fontSize: 12.5 }} role="alert">
            {error}
          </div>
        ) : null}

        {/* Tab 1: Browse Local Folders */}
        {tab === 'browse' ? (
          <>
            {roots.length > 0 ? (
              <div className="fp-roots">
                <span style={{ fontSize: 11.5, color: 'var(--ink-muted, var(--muted))' }}>
                  {t('盘符 / 根目录：', 'Roots:')}
                </span>
                {roots.map(root => (
                  <button
                    key={root}
                    type="button"
                    className="sf-pill-btn"
                    style={{ height: 23, fontSize: 11.5 }}
                    onClick={() => void browse(root)}
                  >
                    <span className="mono">{root}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <form
              className="fp-path-bar"
              onSubmit={e => {
                e.preventDefault();
                void browse(pathInput.trim());
              }}
            >
              <button
                type="button"
                className="sf-pill-btn"
                disabled={!parentDir || loadingBrowse}
                onClick={() => parentDir && void browse(parentDir)}
                title={t('返回上级目录', 'Go to parent folder')}
              >
                ↑
              </button>
              <input
                type="text"
                value={pathInput}
                onChange={e => setPathInput(e.target.value)}
                placeholder={t('输入或粘贴本机目录绝对路径…', 'Enter absolute local directory path…')}
                aria-label={t('当前目录路径', 'Current directory path')}
              />
              <button type="submit" className="sf-pill-btn" disabled={loadingBrowse}>
                {t('进入', 'Go')}
              </button>
              <button
                type="button"
                className="sf-pill-btn is-primary"
                disabled={!currentDir || granting}
                onClick={() => void handleGrantPath(currentDir)}
              >
                <Icon name="check" size={12} />
                {granting ? t('授权中…', 'Granting…') : t('绑定当前目录', 'Bind This Folder')}
              </button>
            </form>

            <ul className="fp-list" aria-label={t('子目录列表', 'Subdirectories')}>
              {loadingBrowse ? (
                <li style={{ padding: 14, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                  {t('正在读取目录…', 'Reading folders…')}
                </li>
              ) : entries.length === 0 ? (
                <li style={{ padding: 14, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                  {t('此目录下没有可浏览的子文件夹。可直接点击上方“绑定当前目录”。', 'No subdirectories here. Click "Bind This Folder" above to select this directory.')}
                </li>
              ) : (
                entries.map(entry => (
                  <li key={entry.path} className="fp-entry">
                    <button
                      type="button"
                      className="fp-entry-nav"
                      onClick={() => void browse(entry.path)}
                      title={entry.path}
                    >
                      <Icon name="folder" size={14} />
                      <span className="fp-entry-name">{entry.name}</span>
                      <span className="fp-badges">
                        {entry.isGit ? <span className="fp-badge is-git">git</span> : null}
                        {entry.hasPackageJson ? <span className="fp-badge">pkg</span> : null}
                        {entry.detectedConfig ? (
                          <span className="fp-badge is-cfg">{entry.detectedConfig}</span>
                        ) : null}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="sf-pill-btn"
                      style={{ height: 23, fontSize: 11 }}
                      disabled={granting}
                      onClick={() => void handleGrantPath(entry.path)}
                    >
                      {t('选择', 'Select')}
                    </button>
                  </li>
                ))
              )}
            </ul>
          </>
        ) : null}

        {/* Tab 2: Git Worktrees */}
        {tab === 'worktrees' ? (
          <>
            {workspaces.length === 0 ? (
              <div className="sf-empty" style={{ height: 'auto', padding: 24 }}>
                <p>
                  {t(
                    '请先在“浏览本机目录”中绑定一个 Git 仓库，即可为其创建隔离并行开发的 Git Worktrees。',
                    'Bind a Git repository under "Browse Local Folders" first to manage isolated Git Worktrees.',
                  )}
                </p>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <label style={{ fontSize: 12, color: 'var(--ink-muted, var(--muted))' }}>
                    {t('所属仓库：', 'Repository:')}
                  </label>
                  <select
                    value={wtWorkspaceId}
                    onChange={e => setWtWorkspaceId(e.target.value)}
                    style={{ width: 'auto', minWidth: 220, height: 30, minHeight: 30, fontSize: 12.5 }}
                  >
                    {workspaces.map(ws => (
                      <option key={ws.id} value={ws.id}>
                        {ws.name} — {ws.path}
                      </option>
                    ))}
                  </select>
                  {detectedConfigs.map(cfg => (
                    <Tag key={cfg.path} tone="ok">
                      {cfg.kind}
                    </Tag>
                  ))}
                </div>

                {wtNotice ? (
                  <div style={{ fontSize: 12, color: 'var(--git-add, var(--ok))' }} role="status">
                    {wtNotice}
                  </div>
                ) : null}
                {wtRemarks.map(text => <p key={text} className="quiet-notice" role="note">{text}</p>)}

                {loadingWt ? (
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                    {t('加载 Git Worktrees…', 'Loading Git worktrees…')}
                  </p>
                ) : wtInfo && !wtInfo.supported ? (
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                    {t('当前所选目录不是 Git 仓库，不支持 Worktree。', 'Selected workspace is not a Git repository.')}
                  </p>
                ) : (
                  <>
                    <form
                      className="fp-wt-form"
                      onSubmit={e => {
                        e.preventDefault();
                        void handleCreateWorktree();
                      }}
                    >
                      <input
                        type="text"
                        value={wtName}
                        onChange={e => setWtName(e.target.value)}
                        placeholder={t('新 Worktree 名称 (如 feat-ui)', 'Worktree slug (e.g. feat-ui)')}
                        aria-label={t('新 Worktree 名称', 'New worktree name')}
                      />
                      <input
                        type="text"
                        value={wtBranch}
                        onChange={e => setWtBranch(e.target.value)}
                        placeholder={t('分支名 (可选)', 'Branch (optional)')}
                        aria-label={t('分支名', 'Branch name')}
                      />
                      <input
                        type="text"
                        value={wtBaseRef}
                        onChange={e => setWtBaseRef(e.target.value)}
                        placeholder={t('基于 Ref (默认 HEAD)', 'Base ref (default HEAD)')}
                        aria-label={t('基准分支', 'Base ref')}
                      />
                      <button
                        type="submit"
                        className="sf-pill-btn is-primary"
                        disabled={!wtName.trim() || creatingWt}
                      >
                        <Icon name="plus" size={12} />
                        {creatingWt ? t('创建中…', 'Creating…') : t('新建 Worktree', 'New Worktree')}
                      </button>
                    </form>

                    <div style={{ display: 'grid', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
                      {(wtInfo?.worktrees ?? []).map(wt => (
                        <div key={wt.id} className="fp-wt-card">
                          <div style={{ display: 'grid', gap: 2, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong className="mono" style={{ fontSize: 12.5 }}>
                                {wt.branch || 'detached'}
                              </strong>
                              {wt.isMain ? <Tag tone="ok">main</Tag> : <Tag>worktree</Tag>}
                              <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted, var(--muted))' }}>
                                {wt.head.slice(0, 7)}
                              </span>
                              {wt.dirtyCount > 0 ? (
                                <span style={{ fontSize: 11.5 }}>
                                  <span className="sf-stat-add">+{wt.added}</span>{' '}
                                  <span className="sf-stat-del">-{wt.deleted}</span>
                                </span>
                              ) : null}
                            </div>
                            <small className="mono" style={{ color: 'var(--ink-muted, var(--muted))', overflowWrap: 'anywhere' }}>
                              {wt.path}
                            </small>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <button
                              type="button"
                              className="sf-pill-btn"
                              onClick={() => void switchToWorktree(wt)}
                            >
                              {t('切换工作区', 'Switch')}
                            </button>
                            {!wt.isMain ? (
                              <button
                                type="button"
                                className="sf-pill-btn"
                                style={{ color: 'var(--git-del, var(--err))' }}
                                onClick={() => void handleRemoveWorktree(wt.id)}
                              >
                                {t('移除', 'Remove')}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
