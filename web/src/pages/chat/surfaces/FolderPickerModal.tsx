// Browser-native Local Folder Picker & Git Worktree Manager Modal.
// Works seamlessly in `npm start` browser mode (where nativePicker === false) while retaining
// optional fallback to the Desktop WebView2 native OS folder dialog.
import { useCallback, useEffect, useState } from 'react';
import { Icon, Modal, Tag } from '../../../components/ui';
import type { WorkspaceGrant } from '../../../lib/chat-api';
import { useI18n } from '../../../lib/i18n';
import * as v2Api from '../../../lib/v2-api';
import { projectsByUse } from '../hooks/useWorkspaceGrants';
import './surfaces.css';

export interface FolderPickerModalProps {
  workspaces: WorkspaceGrant[];
  selectedWorkspaceId?: string;
  nativePicker?: boolean;
  onNativeChoose?(): Promise<boolean> | void;
  onGranted(workspace: { id: string; path: string; name?: string }): void;
  onSelectWorkspace(id: string): void;
  onClose(): void;
  initialTab?: 'browse' | 'worktrees';
  /** false: only a folder is asked for, and separate copies are not offered. */
  copies?: boolean;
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
  copies = true,
  disableLiveFetch = false,
}: FolderPickerModalProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'browse' | 'worktrees'>(initialTab);
  /** As it was when the window opened, or a choice would move the lines under the pointer. */
  const [projects] = useState(() => projectsByUse(workspaces));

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
    async (dir?: string, signal?: AbortSignal, orElse?: () => void) => {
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
        if (signal?.aborted) return;
        if (orElse) orElse();
        else setError(err instanceof Error ? err.message : t('文件夹打不开', 'The folder could not be opened'));
      } finally {
        if (!signal?.aborted) setLoadingBrowse(false);
      }
    },
    [disableLiveFetch, t],
  );

  useEffect(() => {
    if (tab !== 'browse') return;
    const controller = new AbortController();
    // Without a project of its own the server begins in the folder of the program, where nobody has anything to look for.
    const start = currentDir || (workspaces.find(w => w.id === selectedWorkspaceId) ?? projects[0])?.path;
    // The folder may be gone since. Nobody asked for it, so this is no fault to report.
    void browse(start, controller.signal, start && !currentDir ? () => void browse(undefined, controller.signal) : undefined);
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
          setError(err instanceof Error ? err.message : t('工作副本读不出来', 'The copies could not be read'));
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
      setError(err instanceof Error ? err.message : t('这个文件夹没有选上', 'The folder could not be chosen'));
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
      setWtNotice(t(`已经建好工作副本“${res.worktree.branch}”${imported}`, `Created isolated worktree "${res.worktree.branch}"${imported}`));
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
      setError(err instanceof Error ? err.message : t('工作副本没有建成', 'The copy could not be made'));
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
      setError(err instanceof Error ? err.message : t('工作副本没有删掉', 'The copy could not be removed'));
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
      title={t('选一个项目文件夹', 'Choose a project folder')}
      size="lg"
      onClose={onClose}
    >
      <div className="fp-modal">
        {/* Top tab switcher */}
        {copies || (nativePicker !== false && onNativeChoose) ? <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          {copies ? <div className="sf-seg" role="tablist" aria-label={t('文件夹还是工作副本', 'Folder or separate copy')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'browse'}
              onClick={() => setTab('browse')}
            >
              <Icon name="folder" size={12} /> {t('文件夹', 'Folder')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'worktrees'}
              onClick={() => setTab('worktrees')}
            >
              <Icon name="layers" size={12} /> {t('工作副本', 'Separate copies')}
            </button>
          </div> : null}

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
              {t('用系统的窗口来选', 'Use the system dialog')}
            </button>
          ) : null}
        </div> : null}

        {error ? (
          <div style={{ color: 'var(--git-del, var(--err))', fontSize: 12.5 }} role="alert">
            {error}
          </div>
        ) : null}

        {/* Tab 1: Browse Local Folders */}
        {tab === 'browse' ? (
          <>
            {projects.length ? (
              <section className="fp-projects">
                <h3>{t('用过的项目', 'Projects used before')}</h3>
                <ul>
                  {projects.map(({ id, name, path }) => (
                    <li key={id}>
                      <button type="button" className="fp-entry-nav" title={path} onClick={() => { onSelectWorkspace(id); onClose(); }}>
                        <Icon name="folder" size={14} />
                        <span className="fp-entry-name">{name}</span>
                        <small className="mono">{path}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {roots.length > 0 ? (
              <div className="fp-roots">
                {roots.map(root => (
                  <button
                    key={root}
                    type="button"
                    className="sf-pill-btn"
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
                title={t('上一级', 'One level up')}
              >
                ↑
              </button>
              <input
                type="text"
                value={pathInput}
                onChange={e => setPathInput(e.target.value)}
                placeholder={t('也可以把路径粘贴到这里', 'Or paste a path here')}
                aria-label={t('现在的文件夹', 'Current folder')}
              />
              <button type="submit" className="sf-pill-btn" disabled={loadingBrowse}>
                {t('转到', 'Go')}
              </button>
              <button
                type="button"
                className="sf-pill-btn is-primary"
                disabled={!(pathInput.trim() || currentDir) || granting}
                onClick={() => void handleGrantPath(pathInput.trim() || currentDir)}
              >
                <Icon name="check" size={12} />
                {granting ? t('正在选…', 'Choosing…') : t('就用这个文件夹', 'Use this folder')}
              </button>
            </form>

            <ul className="fp-list" aria-label={t('里面的文件夹', 'Folders inside')}>
              {loadingBrowse ? (
                <li style={{ padding: 14, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                  {t('正在读取…', 'Reading…')}
                </li>
              ) : entries.length === 0 ? (
                <li style={{ padding: 14, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                  {t('里面没有别的文件夹了。', 'No more folders inside.')}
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
                      disabled={granting}
                      onClick={() => void handleGrantPath(entry.path)}
                    >
                      {t('用这个', 'Use this')}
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
                    '先选一个用 git 管理的文件夹。之后可以为它建几份工作副本，几件事同时做也不会互相弄乱。',
                    'Choose a folder with a git repository first. Then you can make separate copies of it, so that several tasks can run at once without mixing.',
                  )}
                </p>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <label style={{ fontSize: 12, color: 'var(--ink-muted, var(--muted))' }}>
                    {t('项目：', 'Project:')}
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
                    {t('正在读取…', 'Reading…')}
                  </p>
                ) : wtInfo && !wtInfo.supported ? (
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                    {t('这个文件夹没有用 git 管理，不能建工作副本。', 'This folder is not a git repository, so there are no copies of it.')}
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
                        placeholder={t('给副本起个名字，例如 feat-ui', 'Name of the copy, for example feat-ui')}
                        aria-label={t('副本的名字', 'Name of the copy')}
                      />
                      <input
                        type="text"
                        value={wtBranch}
                        onChange={e => setWtBranch(e.target.value)}
                        placeholder={t('分支名，可不填', 'Branch, optional')}
                        aria-label={t('分支名', 'Branch name')}
                      />
                      <input
                        type="text"
                        value={wtBaseRef}
                        onChange={e => setWtBaseRef(e.target.value)}
                        placeholder={t('从哪里分出来，默认是现在', 'Start from, default: now')}
                        aria-label={t('从哪里分出来', 'Start from')}
                      />
                      <button
                        type="submit"
                        className="sf-pill-btn is-primary"
                        disabled={!wtName.trim() || creatingWt}
                      >
                        <Icon name="plus" size={12} />
                        {creatingWt ? t('正在建…', 'Making it…') : t('建一份工作副本', 'Make a separate copy')}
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
                              {t('换到这份', 'Switch to it')}
                            </button>
                            {!wt.isMain ? (
                              <button
                                type="button"
                                className="sf-pill-btn"
                                style={{ color: 'var(--git-del, var(--err))' }}
                                onClick={() => void handleRemoveWorktree(wt.id)}
                              >
                                {t('删掉', 'Remove')}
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
