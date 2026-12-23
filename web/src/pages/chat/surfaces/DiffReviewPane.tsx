// Interactive Git Diff Reviewer, Workspace File Explorer & Line-Range Review-Notes Loop.
// Supports Unified & Split diff views, clickable line-range annotations (DiffCommentCard),
// "Send Notes to Chat", and "Dispatch Cross-Lab Critique" directly into the Composer.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../../components/ui';
import { useI18n } from '../../../lib/i18n';
import * as v2Api from '../../../lib/v2-api';
import {
  dispatchInjectPrompt,
  dispatchOpenFolderPicker,
  type DiffReviewNote,
} from './types';

export interface SplitRow {
  left: v2Api.GitDiffLine | null;
  right: v2Api.GitDiffLine | null;
}

/** Pairs consecutive deleted + added lines side-by-side for Split diff view. */
export function buildSplitRows(lines: v2Api.GitDiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.type === 'context') {
      rows.push({ left: line, right: line });
      i++;
      continue;
    }
    const dels: v2Api.GitDiffLine[] = [];
    const adds: v2Api.GitDiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') {
      dels.push(lines[i++]);
    }
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i++]);
    }
    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return rows;
}

/** Formats review notes into crisp Markdown as an instant fallback if backend dispatch is unavailable. */
export function formatReviewNotesMarkdown(
  notes: DiffReviewNote[],
  mode: 'active' | 'critique',
  targetLab?: string,
): string {
  const header =
    mode === 'critique'
      ? `### Cross-Lab Code Critique Request${targetLab ? ` (${targetLab})` : ''}\nPlease review the following annotated code ranges independently, identify bugs, edge cases, architectural risks, and suggest concrete improvements:\n`
      : `### Inline Code Review Notes (${notes.length})\nPlease address the following line-range review notes:\n`;

  const body = notes
    .map((note, idx) => {
      const range = note.startLine === note.endLine ? `L${note.startLine}` : `L${note.startLine}-L${note.endLine}`;
      const tagPart = note.tag ? ` [${note.tag.toUpperCase()}]` : '';
      const snippet = note.codeSnippet ? `\n\`\`\`\n${note.codeSnippet}\n\`\`\`` : '';
      return `${idx + 1}. **\`${note.file}\` (${range})**${tagPart}: ${note.comment}${snippet}`;
    })
    .join('\n\n');

  return `${header}\n${body}`;
}

const NOTE_TAGS: ReadonlyArray<{ id: NonNullable<DiffReviewNote['tag']>; zh: string; en: string }> = [
  { id: 'bug', zh: '缺陷', en: 'Bug' },
  { id: 'refactor', zh: '重构', en: 'Refactor' },
  { id: 'security', zh: '安全', en: 'Security' },
  { id: 'perf', zh: '性能', en: 'Perf' },
  { id: 'style', zh: '风格', en: 'Style' },
];

const CRITIQUE_LABS = [
  { id: '', zh: '自动跨 Lab', en: 'Auto Cross-Lab' },
  { id: 'claude', zh: 'Anthropic · Claude', en: 'Anthropic · Claude' },
  { id: 'astra', zh: 'OpenAI · Astra', en: 'OpenAI · Astra' },
  { id: 'grok', zh: 'xAI · Grok', en: 'xAI · Grok' },
  { id: 'deepseek', zh: 'DeepSeek', en: 'DeepSeek' },
  { id: 'carbon', zh: 'Google · Gemini', en: 'Google · Gemini' },
];

function splitPathParts(filePath: string): { name: string; dir: string } {
  const normalized = filePath.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  if (slash < 0) return { name: normalized, dir: '' };
  return { name: normalized.slice(slash + 1), dir: normalized.slice(0, slash) };
}

function statusClass(status: string): string {
  if (status === '?') return 'st-U';
  if (status === 'A' || status === 'M' || status === 'D' || status === 'R') return `st-${status}`;
  return 'st-M';
}

export interface DiffReviewPaneProps {
  workspaceId?: string;
  workspaceName?: string;
  onStatsChange?(stats: { files: number; added: number; deleted: number; notes: number }): void;
  disableLiveFetch?: boolean;
}

interface LineSelection {
  file: string;
  startLine: number;
  endLine: number;
  snippet: string;
}

export function DiffReviewPane({
  workspaceId,
  workspaceName,
  onStatsChange,
  disableLiveFetch = false,
}: DiffReviewPaneProps) {
  const { t } = useI18n();
  const [railMode, setRailMode] = useState<'changes' | 'files'>('changes');
  const [diffMode, setDiffMode] = useState<'unified' | 'split'>('unified');
  const [filter, setFilter] = useState('');

  // Git status & diff state
  const [status, setStatus] = useState<v2Api.GitStatusResponse | null>(null);
  const [diffFiles, setDiffFiles] = useState<v2Api.GitDiffFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Workspace file explorer state
  const [browseDir, setBrowseDir] = useState('');
  const [dirEntries, setDirEntries] = useState<v2Api.WorkspaceFileEntry[]>([]);
  const [fileContent, setFileContent] = useState<v2Api.WorkspaceFileReadResponse | null>(null);

  // Line selection & inline DiffCommentCard state
  const [selection, setSelection] = useState<LineSelection | null>(null);
  const [draftComment, setDraftComment] = useState('');
  const [draftTag, setDraftTag] = useState<DiffReviewNote['tag']>(undefined);
  const [notes, setNotes] = useState<DiffReviewNote[]>([]);
  const [targetLab, setTargetLab] = useState('');
  const [dispatching, setDispatching] = useState(false);
  const [dispatchNotice, setDispatchNotice] = useState('');

  // Restore saved notes per workspace
  useEffect(() => {
    if (!workspaceId) {
      setNotes([]);
      return;
    }
    try {
      const raw = sessionStorage.getItem(`apex:diff-notes:${workspaceId}`);
      setNotes(raw ? (JSON.parse(raw) as DiffReviewNote[]) : []);
    } catch {
      setNotes([]);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) return;
    try {
      sessionStorage.setItem(`apex:diff-notes:${workspaceId}`, JSON.stringify(notes));
    } catch {
      /* ignore */
    }
  }, [workspaceId, notes]);

  // Notify surface bar badge stats
  useEffect(() => {
    onStatsChange?.({
      files: status?.files.length ?? 0,
      added: status?.totalAdded ?? 0,
      deleted: status?.totalDeleted ?? 0,
      notes: notes.length,
    });
  }, [status, notes.length, onStatsChange]);

  const loadGit = useCallback(
    async (signal?: AbortSignal) => {
      if (!workspaceId || disableLiveFetch) return;
      setLoading(true);
      setError('');
      try {
        const [st, diff] = await Promise.all([
          v2Api.getGitStatus(workspaceId, signal),
          v2Api.getGitDiff(workspaceId, undefined, signal),
        ]);
        if (signal?.aborted) return;
        setStatus(st);
        setDiffFiles(diff.files ?? []);
        setSelectedPath(current => {
          if (current && (st.files.some(f => f.path === current) || diff.files.some(f => f.path === current))) {
            return current;
          }
          return st.files[0]?.path ?? diff.files[0]?.path ?? '';
        });
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : t('加载 Git 差异失败', 'Failed to load git diff'));
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [workspaceId, disableLiveFetch, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadGit(controller.signal);
    return () => controller.abort();
  }, [loadGit]);

  const loadDir = useCallback(
    async (dir: string, signal?: AbortSignal) => {
      if (!workspaceId || disableLiveFetch) return;
      try {
        const res = await v2Api.listWorkspaceFiles(workspaceId, dir || undefined, signal);
        if (signal?.aborted) return;
        setBrowseDir(res.dir ?? dir);
        setDirEntries(res.entries ?? []);
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : t('加载目录失败', 'Failed to list files'));
        }
      }
    },
    [workspaceId, disableLiveFetch, t],
  );

  useEffect(() => {
    if (railMode !== 'files' || !workspaceId || disableLiveFetch) return;
    const controller = new AbortController();
    void loadDir(browseDir, controller.signal);
    return () => controller.abort();
  }, [railMode, workspaceId, browseDir, loadDir, disableLiveFetch]);

  async function openWorkspaceFile(filePath: string) {
    if (!workspaceId) return;
    setSelectedPath(filePath);
    setSelection(null);
    setError('');
    try {
      const res = await v2Api.readWorkspaceFile(workspaceId, filePath);
      setFileContent(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('读取文件失败', 'Failed to read file'));
    }
  }

  async function selectDiffFile(filePath: string) {
    setSelectedPath(filePath);
    setFileContent(null);
    setSelection(null);
    if (!workspaceId || disableLiveFetch) return;
    if (diffFiles.some(f => f.path === filePath)) return;
    try {
      const res = await v2Api.getGitDiff(workspaceId, filePath);
      if (res.files?.length) {
        setDiffFiles(prev => [...prev.filter(f => f.path !== filePath), ...res.files]);
      }
    } catch {
      /* ignore */
    }
  }

  const filteredChangedFiles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = status?.files ?? [];
    if (!q) return list;
    return list.filter(f => f.path.toLowerCase().includes(q));
  }, [status, filter]);

  const activeDiffFile = useMemo(
    () => diffFiles.find(f => f.path === selectedPath) ?? null,
    [diffFiles, selectedPath],
  );

  function handleLineClick(file: string, lineNum: number | null, lineContent: string, shiftKey: boolean) {
    if (!lineNum || lineNum < 1) return;
    setSelection(prev => {
      if (shiftKey && prev && prev.file === file) {
        const startLine = Math.min(prev.startLine, lineNum);
        const endLine = Math.max(prev.endLine, lineNum);
        const snippet = prev.snippet.includes(lineContent) ? prev.snippet : `${prev.snippet}\n${lineContent}`;
        return { file, startLine, endLine, snippet };
      }
      return { file, startLine: lineNum, endLine: lineNum, snippet: lineContent };
    });
  }

  function saveInlineNote() {
    if (!selection || !draftComment.trim()) return;
    const note: DiffReviewNote = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `note-${Date.now()}`,
      file: selection.file,
      startLine: selection.startLine,
      endLine: selection.endLine,
      comment: draftComment.trim(),
      codeSnippet: selection.snippet.slice(0, 600),
      tag: draftTag,
      createdAt: new Date().toISOString(),
    };
    setNotes(prev => [...prev, note]);
    setDraftComment('');
    setDraftTag(undefined);
    setSelection(null);
  }

  function removeNote(id: string) {
    setNotes(prev => prev.filter(item => item.id !== id));
  }

  async function dispatchNotes(mode: 'active' | 'critique') {
    if (!notes.length || dispatching) return;
    setDispatching(true);
    setDispatchNotice('');
    try {
      let prompt = '';
      if (workspaceId && !disableLiveFetch) {
        try {
          const res = await v2Api.dispatchReviewNotes(workspaceId, {
            notes: notes.map(n => ({
              file: n.file,
              startLine: n.startLine,
              endLine: n.endLine,
              comment: n.tag ? `[${n.tag.toUpperCase()}] ${n.comment}` : n.comment,
              codeSnippet: n.codeSnippet,
            })),
            targetLab: mode === 'critique' && targetLab ? targetLab : undefined,
            mode,
          });
          prompt = res.prompt;
        } catch {
          prompt = formatReviewNotesMarkdown(notes, mode, targetLab || undefined);
        }
      } else {
        prompt = formatReviewNotesMarkdown(notes, mode, targetLab || undefined);
      }

      dispatchInjectPrompt({
        text: prompt,
        mode: mode === 'critique' ? 'route' : 'chat',
        source:
          mode === 'critique'
            ? t(`跨 Lab 评审 (${notes.length} 条批注)`, `Cross-Lab Critique (${notes.length} notes)`)
            : t(`代码审查批注 (${notes.length} 条)`, `Diff Review Notes (${notes.length})`),
      });
      setDispatchNotice(
        mode === 'critique'
          ? t('已将跨 Lab 评审请求注入输入框', 'Cross-Lab critique injected into Composer')
          : t('已将批注注入聊天输入框', 'Review notes injected into Composer'),
      );
      window.setTimeout(() => setDispatchNotice(''), 2600);
    } finally {
      setDispatching(false);
    }
  }

  if (!workspaceId) {
    return (
      <div className="diff-pane">
        <div className="sf-empty">
          <Icon name="review" size={28} />
          <h3>{t('尚未绑定项目工作区', 'No Workspace Bound')}</h3>
          <p>
            {t(
              '绑定本地 Git 仓库或项目目录后，即可在此实时查看代码差异、浏览文件、框选行号写批注，并一键发起跨 Lab 代码评审。',
              'Bind a local Git repository or workspace folder to inspect diffs, browse files, attach line-range review notes, and dispatch Cross-Lab critiques.',
            )}
          </p>
          <button type="button" className="sf-pill-btn is-primary" onClick={dispatchOpenFolderPicker}>
            <Icon name="folder" size={13} />
            {t('绑定本机目录 / Worktree', 'Bind Local Folder / Worktree')}
          </button>
        </div>
      </div>
    );
  }

  const fileLines = fileContent ? fileContent.content.replace(/\r\n?/g, '\n').split('\n') : [];
  const activeNotesForFile = notes.filter(n => n.file === selectedPath);

  return (
    <div className="diff-pane" aria-label={t('代码审查工作台', 'Diff Review Workbench')}>
      {/* Top toolbar */}
      <div className="sf-toolbar">
        <div className="sf-seg" role="group" aria-label={t('浏览模式', 'Explorer mode')}>
          <button
            type="button"
            aria-pressed={railMode === 'changes'}
            onClick={() => setRailMode('changes')}
          >
            {t('变更', 'Changes')} ({status?.files.length ?? 0})
          </button>
          <button
            type="button"
            aria-pressed={railMode === 'files'}
            onClick={() => setRailMode('files')}
          >
            {t('文件树', 'Files')}
          </button>
        </div>

        {status?.isGitRepo ? (
          <span className="sf-chip" title={workspaceName}>
            <Icon name="layers" size={11} />
            {status.branch || 'HEAD'}
            {status.ahead ? ` ↑${status.ahead}` : ''}
            {status.behind ? ` ↓${status.behind}` : ''}
          </span>
        ) : null}

        {status ? (
          <span>
            <span className="sf-stat-add">+{status.totalAdded}</span>{' '}
            <span className="sf-stat-del">-{status.totalDeleted}</span>
          </span>
        ) : null}

        <span className="sf-grow" />

        {railMode === 'changes' ? (
          <div className="sf-seg" role="group" aria-label={t('差异显示方式', 'Diff layout')}>
            <button type="button" aria-pressed={diffMode === 'unified'} onClick={() => setDiffMode('unified')}>
              {t('单栏 Unified', 'Unified')}
            </button>
            <button type="button" aria-pressed={diffMode === 'split'} onClick={() => setDiffMode('split')}>
              {t('双栏 Split', 'Split')}
            </button>
          </div>
        ) : null}

        <button
          type="button"
          className="sf-pill-btn"
          onClick={() => void (railMode === 'changes' ? loadGit() : loadDir(browseDir))}
          disabled={loading}
          title={t('刷新变更与文件', 'Refresh diff and files')}
        >
          <Icon name="refresh" size={12} />
          {loading ? t('刷新中…', 'Refreshing…') : t('刷新', 'Refresh')}
        </button>
      </div>

      {error ? (
        <div style={{ padding: '6px 12px', color: 'var(--git-del, var(--err))', fontSize: 12 }} role="alert">
          {error}
        </div>
      ) : null}
      {status?.notices?.map(text => <p key={text} className="quiet-notice" role="note">{text}</p>)}

      {/* Main split: file rail + diff/code viewer */}
      <div className="diff-workspace">
        <aside className="diff-rail" aria-label={t('文件列表', 'Files list')}>
          {railMode === 'changes' ? (
            <>
              <div className="diff-rail-filter">
                <input
                  type="search"
                  value={filter}
                  onChange={e => setFilter(e.target.value)}
                  placeholder={t('筛选变更文件…', 'Filter changed files…')}
                  aria-label={t('筛选变更文件', 'Filter changed files')}
                />
              </div>
              <ul className="diff-file-list">
                {filteredChangedFiles.length === 0 ? (
                  <li style={{ padding: '14px 10px', fontSize: 12, color: 'var(--ink-muted, var(--muted))' }}>
                    {status?.isGitRepo === false
                      ? t('当前目录不是 Git 仓库，可切换至“文件树”浏览并写批注。', 'Not a Git repository. Switch to "Files" to inspect & annotate.')
                      : t('工作区干净，暂无未提交改动。', 'Working tree is clean.')}
                  </li>
                ) : (
                  filteredChangedFiles.map(file => {
                    const { name, dir } = splitPathParts(file.path);
                    const fileNoteCount = notes.filter(n => n.file === file.path).length;
                    return (
                      <li key={file.path}>
                        <button
                          type="button"
                          className={`diff-file-btn${selectedPath === file.path ? ' is-active' : ''}`}
                          onClick={() => void selectDiffFile(file.path)}
                          title={file.path}
                        >
                          <span className={`diff-status-badge ${statusClass(file.status)}`}>{file.status}</span>
                          <span className="diff-file-name">
                            {name}
                            {dir ? <span className="diff-file-dir">{dir}</span> : null}
                          </span>
                          <span className="mono" style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>
                            {file.added > 0 ? <span className="sf-stat-add">+{file.added}</span> : null}
                            {file.deleted > 0 ? <span className="sf-stat-del"> -{file.deleted}</span> : null}
                            {fileNoteCount > 0 ? <span style={{ marginLeft: 4 }}>✎{fileNoteCount}</span> : null}
                          </span>
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
            </>
          ) : (
            <>
              <div className="diff-rail-filter" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="sf-pill-btn"
                  disabled={!browseDir}
                  onClick={() => {
                    const parts = browseDir.replace(/\\/g, '/').split('/').filter(Boolean);
                    parts.pop();
                    setBrowseDir(parts.join('/'));
                  }}
                >
                  ↑
                </button>
                <span className="mono" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  /{browseDir}
                </span>
              </div>
              <ul className="diff-file-list">
                {dirEntries.map(entry => (
                  <li key={entry.path}>
                    <button
                      type="button"
                      className={`diff-file-btn${selectedPath === entry.path ? ' is-active' : ''}`}
                      onClick={() => {
                        if (entry.type === 'dir') setBrowseDir(entry.path);
                        else void openWorkspaceFile(entry.path);
                      }}
                    >
                      <Icon name={entry.type === 'dir' ? 'folder' : 'file'} size={13} />
                      <span className="diff-file-name">{entry.name}</span>
                      <span style={{ fontSize: 10.5, color: 'var(--ink-muted, var(--muted))' }}>
                        {entry.type === 'dir' ? '›' : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>

        {/* Viewer column */}
        <div className="diff-viewer">
          <div className="diff-viewer-head">
            <span className="diff-viewer-path">
              {selectedPath || t('选择左侧文件查看差异或源码', 'Select a file to inspect diff or source')}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--ink-muted, var(--muted))' }}>
              {t('点击行号批注 · Shift+点击多行框选', 'Click line to comment · Shift+click for range')}
            </span>
          </div>

          <div className="diff-scroll">
            {fileContent ? (
              <table className="diff-table">
                <colgroup>
                  <col style={{ width: 44 }} />
                  <col />
                </colgroup>
                <tbody>
                  {fileLines.map((line, index) => {
                    const ln = index + 1;
                    const inSel =
                      selection?.file === fileContent.path &&
                      ln >= selection.startLine &&
                      ln <= selection.endLine;
                    return (
                      <tr
                        key={ln}
                        className={`diff-line-row${inSel ? ' is-selected' : ''}`}
                        onClick={e => handleLineClick(fileContent.path, ln, line, e.shiftKey)}
                      >
                        <td className="diff-ln">{ln}</td>
                        <td className="diff-code-cell">{line || ' '}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : activeDiffFile ? (
              activeDiffFile.hunks.length === 0 ? (
                <div className="sf-empty" style={{ height: 'auto', padding: 28 }}>
                  <p>{t('此文件暂无文本 hunk（可能是二进制或新建空文件）。', 'No text hunks available for this file.')}</p>
                  <button
                    type="button"
                    className="sf-pill-btn"
                    onClick={() => void openWorkspaceFile(activeDiffFile.path)}
                  >
                    {t('直接读取文件内容', 'Read Raw File')}
                  </button>
                </div>
              ) : (
                activeDiffFile.hunks.map((hunk, hunkIdx) => (
                  <div key={hunkIdx}>
                    <div className="diff-hunk-head">{hunk.header}</div>
                    {diffMode === 'unified' ? (
                      <table className="diff-table">
                        <colgroup>
                          <col style={{ width: 40 }} />
                          <col style={{ width: 40 }} />
                          <col style={{ width: 18 }} />
                          <col />
                        </colgroup>
                        <tbody>
                          {hunk.lines.map((line, idx) => {
                            const effectiveLine = line.newLine ?? line.oldLine;
                            const inSel =
                              selection?.file === activeDiffFile.path &&
                              effectiveLine !== null &&
                              effectiveLine >= selection.startLine &&
                              effectiveLine <= selection.endLine;
                            const rowCls =
                              line.type === 'add' ? 'is-add' : line.type === 'del' ? 'is-del' : '';
                            return (
                              <tr
                                key={idx}
                                className={`diff-line-row ${rowCls}${inSel ? ' is-selected' : ''}`}
                                onClick={e =>
                                  handleLineClick(activeDiffFile.path, effectiveLine, line.content, e.shiftKey)
                                }
                              >
                                <td className="diff-ln">{line.oldLine ?? ''}</td>
                                <td className="diff-ln">{line.newLine ?? ''}</td>
                                <td className="diff-sign">
                                  {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                                </td>
                                <td className="diff-code-cell">{line.content || ' '}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <table className="diff-split-table">
                        <colgroup>
                          <col style={{ width: 40 }} />
                          <col />
                          <col style={{ width: 40 }} />
                          <col />
                        </colgroup>
                        <tbody>
                          {buildSplitRows(hunk.lines).map((pair, idx) => {
                            const leftLn = pair.left?.oldLine ?? null;
                            const rightLn = pair.right?.newLine ?? null;
                            const leftSel =
                              selection?.file === activeDiffFile.path &&
                              leftLn !== null &&
                              leftLn >= selection.startLine &&
                              leftLn <= selection.endLine;
                            const rightSel =
                              selection?.file === activeDiffFile.path &&
                              rightLn !== null &&
                              rightLn >= selection.startLine &&
                              rightLn <= selection.endLine;
                            return (
                              <tr key={idx}>
                                <td
                                  className={`diff-ln${pair.left?.type === 'del' ? ' is-del' : ''}`}
                                  style={
                                    pair.left?.type === 'del'
                                      ? { background: 'var(--git-del-bg)' }
                                      : leftSel
                                        ? { background: 'color-mix(in srgb, var(--accent, #8b5cf6) 20%, transparent)' }
                                        : undefined
                                  }
                                  onClick={e =>
                                    pair.left &&
                                    handleLineClick(activeDiffFile.path, leftLn, pair.left.content, e.shiftKey)
                                  }
                                >
                                  {leftLn ?? ''}
                                </td>
                                <td
                                  className="diff-code-cell"
                                  style={pair.left?.type === 'del' ? { background: 'var(--git-del-bg)' } : undefined}
                                  onClick={e =>
                                    pair.left &&
                                    handleLineClick(activeDiffFile.path, leftLn, pair.left.content, e.shiftKey)
                                  }
                                >
                                  <div className="diff-split-code">{pair.left?.content ?? ''}</div>
                                </td>
                                <td
                                  className="diff-ln diff-split-mid"
                                  style={
                                    pair.right?.type === 'add'
                                      ? { background: 'var(--git-add-bg)' }
                                      : rightSel
                                        ? { background: 'color-mix(in srgb, var(--accent, #8b5cf6) 20%, transparent)' }
                                        : undefined
                                  }
                                  onClick={e =>
                                    pair.right &&
                                    handleLineClick(activeDiffFile.path, rightLn, pair.right.content, e.shiftKey)
                                  }
                                >
                                  {rightLn ?? ''}
                                </td>
                                <td
                                  className="diff-code-cell"
                                  style={pair.right?.type === 'add' ? { background: 'var(--git-add-bg)' } : undefined}
                                  onClick={e =>
                                    pair.right &&
                                    handleLineClick(activeDiffFile.path, rightLn, pair.right.content, e.shiftKey)
                                  }
                                >
                                  <div className="diff-split-code">{pair.right?.content ?? ''}</div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                ))
              )
            ) : (
              <div className="sf-empty" style={{ height: 'auto', padding: 36 }}>
                <p>
                  {t(
                    '在左侧选择任意变更文件或项目源码，点击行号即可添加精确的行级审查批注。',
                    'Select any changed file or workspace source file on the left, then click any line number to attach a structured review note.',
                  )}
                </p>
              </div>
            )}

            {/* Inline DiffCommentCard when a line range is selected */}
            {selection ? (
              <div className="diff-comment-card" role="region" aria-label={t('添加行级代码批注', 'Add line-range review note')}>
                <div className="diff-comment-head">
                  <strong className="mono">
                    {selection.file} · L{selection.startLine}
                    {selection.endLine !== selection.startLine ? `–L${selection.endLine}` : ''}
                  </strong>
                  <div className="diff-comment-tags">
                    {NOTE_TAGS.map(tag => (
                      <button
                        key={tag.id}
                        type="button"
                        className={`diff-tag-chip${draftTag === tag.id ? ' is-active' : ''}`}
                        onClick={() => setDraftTag(current => (current === tag.id ? undefined : tag.id))}
                      >
                        {t(tag.zh, tag.en)}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  value={draftComment}
                  onChange={e => setDraftComment(e.target.value)}
                  placeholder={t(
                    '写下对这几行代码的修改意见或安全/性能关注点…',
                    'Describe the fix, refactor, or review question for these lines…',
                  )}
                  onKeyDown={e => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      saveInlineNote();
                    }
                  }}
                />
                <div className="diff-comment-actions">
                  <button type="button" className="sf-pill-btn" onClick={() => setSelection(null)}>
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    className="sf-pill-btn is-primary"
                    disabled={!draftComment.trim()}
                    onClick={saveInlineNote}
                  >
                    <Icon name="check" size={12} />
                    {t('添加批注 (Ctrl+Enter)', 'Add Note (Ctrl+Enter)')}
                  </button>
                </div>
              </div>
            ) : null}

            {/* Inline summary of existing notes for active file */}
            {activeNotesForFile.length > 0 ? (
              <div style={{ padding: '8px 12px', display: 'grid', gap: 6 }}>
                {activeNotesForFile.map(note => (
                  <div key={note.id} className="diff-comment-card" style={{ margin: 0 }}>
                    <div className="diff-comment-head">
                      <span className="mono" style={{ fontWeight: 600 }}>
                        L{note.startLine}
                        {note.endLine !== note.startLine ? `–L${note.endLine}` : ''}
                        {note.tag ? ` · ${note.tag.toUpperCase()}` : ''}
                      </span>
                      <button
                        type="button"
                        className="sf-pill-btn"
                        onClick={() => removeNote(note.id)}
                        aria-label={t('删除批注', 'Remove note')}
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </div>
                    <p style={{ margin: 0, fontSize: 12.5 }}>{note.comment}</p>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Review notes dispatch tray */}
      <div className="diff-notes-tray">
        <div className="diff-notes-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong>{t(`审查批注队列 (${notes.length})`, `Review Notes (${notes.length})`)}</strong>
            {dispatchNotice ? (
              <span style={{ color: 'var(--git-add, var(--ok))', fontSize: 12 }}>{dispatchNotice}</span>
            ) : null}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <select
              className="surface-preset-select"
              aria-label={t('跨 Lab 评审目标', 'Cross-Lab Critique Target')}
              value={targetLab}
              onChange={e => setTargetLab(e.target.value)}
            >
              {CRITIQUE_LABS.map(lab => (
                <option key={lab.id} value={lab.id}>
                  {t(lab.zh, lab.en)}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="sf-pill-btn"
              disabled={!notes.length || dispatching}
              onClick={() => void dispatchNotes('active')}
            >
              <Icon name="message" size={12} />
              {t('发送批注到对话', 'Send Notes to Chat')}
            </button>

            <button
              type="button"
              className="sf-pill-btn is-primary"
              disabled={!notes.length || dispatching}
              onClick={() => void dispatchNotes('critique')}
            >
              <Icon name="layers" size={12} />
              {t('发起跨 Lab 深度评审', 'Dispatch Cross-Lab Critique')}
            </button>
          </div>
        </div>

        {notes.length > 0 ? (
          <div className="diff-notes-list">
            {notes.map(note => (
              <span key={note.id} className="diff-note-pill" title={`${note.file}:L${note.startLine} ${note.comment}`}>
                <strong className="mono">
                  {splitPathParts(note.file).name}:L{note.startLine}
                </strong>
                <span>{note.comment}</span>
                <button
                  type="button"
                  className="term-tab-close"
                  onClick={() => removeNote(note.id)}
                  aria-label={t('删除此批注', 'Remove note')}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
