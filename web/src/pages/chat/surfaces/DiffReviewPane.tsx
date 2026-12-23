// What changed: the files, the lines, and notes on them that go back to a model.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../../components/ui';
import { useI18n, type Locale } from '../../../lib/i18n';
import { VENDORS } from '../../../lib/vendors';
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

const TAG_WORDS = (tag: DiffReviewNote['tag'], locale: Locale) => { const found = NOTE_TAGS.find(item => item.id === tag); return found ? (locale === 'en' ? found.en : found.zh) : ''; };

/** The notes as a message to the model: 'active' asks the one that is working to change the code, 'critique' asks for a second look by another vendor. */
export function formatReviewNotesMarkdown(notes: DiffReviewNote[], mode: 'active' | 'critique', vendor?: string, locale: Locale = 'zh'): string {
  const header = locale === 'en'
    ? mode === 'critique'
      ? `Have ${vendor ? `a model from ${vendor}` : 'a model from another vendor'} look at the places below on its own: mistakes, missed cases, risks, and how to fix each one. The model that wrote this code stays out of it.`
      : `Please change the code according to ${notes.length === 1 ? 'this note' : `these ${notes.length} notes`}, then run the tests.`
    : mode === 'critique'
      ? `请让${vendor ? ` ${vendor} 的模型` : '另一家的模型'}单独看一遍下面这几处：有没有错误、漏掉的情况和风险，每一处怎么改。写这段代码的模型不参加。`
      : `请按下面 ${notes.length} 条批注改代码，改完跑一遍测试。`;
  const body = notes.map((note, index) => {
    const lines = note.startLine === note.endLine ? `L${note.startLine}` : `L${note.startLine}-L${note.endLine}`;
    const tag = TAG_WORDS(note.tag, locale);
    return `${index + 1}. \`${note.file}\` (${lines})${tag ? ` [${tag}]` : ''}: ${note.comment}${note.codeSnippet ? `\n\`\`\`\n${note.codeSnippet}\n\`\`\`` : ''}`;
  });
  return `${header}\n\n${body.join('\n\n')}`;
}

const NOTE_TAGS: ReadonlyArray<{ id: NonNullable<DiffReviewNote['tag']>; zh: string; en: string }> = [
  { id: 'bug', zh: '错误', en: 'Bug' },
  { id: 'refactor', zh: '写法', en: 'Structure' },
  { id: 'security', zh: '安全', en: 'Security' },
  { id: 'perf', zh: '速度', en: 'Speed' },
  { id: 'style', zh: '样式', en: 'Style' },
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
  const { t, locale } = useI18n();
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
  const [vendor, setVendor] = useState('');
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
          setError(err instanceof Error ? err.message : t('改动读不出来', 'The changes could not be read'));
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
          setError(err instanceof Error ? err.message : t('文件夹读不出来', 'The folder could not be read'));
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
      setError(err instanceof Error ? err.message : t('文件读不出来', 'The file could not be read'));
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

  function sendNotes(mode: 'active' | 'critique') {
    if (!notes.length) return;
    dispatchInjectPrompt({ text: formatReviewNotesMarkdown(notes, mode, vendor || undefined, locale), mode: mode === 'critique' ? 'route' : 'chat', source: t(`${notes.length} 条批注`, `${notes.length} notes`) });
    setDispatchNotice(t('写进输入框了，看一眼再发。', 'It is in the message box. Read it, then send.'));
    window.setTimeout(() => setDispatchNotice(''), 4000);
  }

  if (!workspaceId) {
    return (
      <div className="diff-pane">
        <div className="sf-empty">
          <Icon name="review" size={28} />
          <h3>{t('先选一个项目文件夹', 'Choose a project folder first')}</h3>
          <p>
            {t(
              '选好以后，这里列出改动过的文件。点行号写批注，再交给模型去改。',
              'Then the changed files are listed here. Click a line number to write a note and hand it to the model.',
            )}
          </p>
          <button type="button" className="sf-pill-btn is-primary" onClick={dispatchOpenFolderPicker}>
            <Icon name="folder" size={13} />
            {t('选文件夹', 'Choose a folder')}
          </button>
        </div>
      </div>
    );
  }

  const fileLines = fileContent ? fileContent.content.replace(/\r\n?/g, '\n').split('\n') : [];
  const activeNotesForFile = notes.filter(n => n.file === selectedPath);

  return (
    <div className="diff-pane" aria-label={t('改动', 'Changes')}>
      {/* Top toolbar */}
      <div className="sf-toolbar">
        <div className="sf-seg" role="group" aria-label={t('看哪些文件', 'Which files')}>
          <button
            type="button"
            aria-pressed={railMode === 'changes'}
            onClick={() => setRailMode('changes')}
          >
            {t('改动', 'Changes')} ({status?.files.length ?? 0})
          </button>
          <button
            type="button"
            aria-pressed={railMode === 'files'}
            onClick={() => setRailMode('files')}
          >
            {t('全部文件', 'All files')}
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
          <div className="sf-seg" role="group" aria-label={t('新旧怎么放', 'Layout')}>
            <button type="button" aria-pressed={diffMode === 'unified'} onClick={() => setDiffMode('unified')}>
              {t('上下', 'Stacked')}
            </button>
            <button type="button" aria-pressed={diffMode === 'split'} onClick={() => setDiffMode('split')}>
              {t('左右', 'Side by side')}
            </button>
          </div>
        ) : null}

        <button
          type="button"
          className="sf-pill-btn"
          onClick={() => void (railMode === 'changes' ? loadGit() : loadDir(browseDir))}
          disabled={loading}
          title={t('重新读取文件', 'Read the files again')}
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
        <aside className="diff-rail" aria-label={t('文件', 'Files')}>
          {railMode === 'changes' ? (
            <>
              <div className="diff-rail-filter">
                <input
                  type="search"
                  value={filter}
                  onChange={e => setFilter(e.target.value)}
                  placeholder={t('找文件', 'Find a file')}
                  aria-label={t('在改动过的文件里找', 'Find a changed file')}
                />
              </div>
              <ul className="diff-file-list">
                {filteredChangedFiles.length === 0 ? (
                  <li style={{ padding: '14px 10px', fontSize: 12, color: 'var(--ink-muted, var(--muted))' }}>
                    {status?.isGitRepo === false
                      ? t('这个文件夹没有用 git 管理，看不出改了什么。可以在“全部文件”里看代码、写批注。', 'This folder is not a git repository, so there are no changes to show. You can still read and annotate the code under "All files".')
                      : t('没有改动。', 'No changes.')}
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
              {selectedPath || t('选一个文件', 'Choose a file')}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--ink-muted, var(--muted))' }}>
              {t('点行号写批注，按住 Shift 再点选多行', 'Click a line number to write a note, Shift+click for several lines')}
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
                  <p>{t('这个文件没有能显示的文字改动，可能是图片，也可能是空文件。', 'Nothing to show as text: probably a picture or an empty file.')}</p>
                  <button
                    type="button"
                    className="sf-pill-btn"
                    onClick={() => void openWorkspaceFile(activeDiffFile.path)}
                  >
                    {t('打开文件', 'Open the file')}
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
                    '选一个文件，点行号写批注。',
                      'Choose a file and click a line number to write a note.',
                  )}
                </p>
              </div>
            )}

            {/* Inline DiffCommentCard when a line range is selected */}
            {selection ? (
              <div className="diff-comment-card" role="region" aria-label={t('写批注', 'Write a note')}>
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
                    '这几行要怎么改？',
                          'What should change here?',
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
                    {t('记下（Ctrl+Enter）', 'Add (Ctrl+Enter)')}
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

      {/* The notes, and who gets them */}
      {notes.length ? <div className="diff-notes-tray">
        <div className="diff-notes-head">
          <strong>{t(`${notes.length} 条批注`, notes.length === 1 ? '1 note' : `${notes.length} notes`)}</strong>
          <span className="sf-grow" role="status">{dispatchNotice}</span>
          <button type="button" className="sf-pill-btn is-primary" onClick={() => sendNotes('active')}>{t('照着改', 'Make these changes')}</button>
          <button type="button" className="sf-pill-btn" onClick={() => sendNotes('critique')}>{t('请另一家看看', 'Ask another vendor')}</button>
          <select className="surface-preset-select" aria-label={t('请哪一家看', 'Which vendor')} value={vendor} onChange={event => setVendor(event.target.value)}>
            <option value="">{t('哪一家都行', 'Any vendor')}</option>
            {Object.values(VENDORS).map(name => <option key={name} value={name}>{name}</option>)}
          </select>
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
                  aria-label={t('删掉这条批注', 'Remove this note')}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </div> : null}
    </div>
  );
}
