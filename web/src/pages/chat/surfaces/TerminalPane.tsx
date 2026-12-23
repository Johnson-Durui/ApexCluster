// Interactive Workspace Streaming Terminal with multi-tab strip, safe pure-React ANSI SGR color rendering,
// OSC 7501 live status indicator (working / needs-you / idle), auto-detected apex.yaml / orca.yaml script chips,
// and command history (ArrowUp / ArrowDown). Zero dangerouslySetInnerHTML.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Icon } from '../../../components/ui';
import { ApiError } from '../../../lib/api';
import { useI18n } from '../../../lib/i18n';
import { useTheme, type ThemeMode } from '../../../lib/theme';
import * as v2Api from '../../../lib/v2-api';
import type { TerminalOscState } from './types';

export interface AnsiSpan {
  text: string;
  style?: CSSProperties;
}

const ANSI_FG: Record<number, string> = {
  30: '#4b5563',
  31: '#f87171',
  32: '#4ade80',
  33: '#facc15',
  34: '#60a5fa',
  35: '#c084fc',
  36: '#22d3ee',
  37: '#e5e7eb',
  90: '#9ca3af',
  91: '#fca5a5',
  92: '#86efac',
  93: '#fde047',
  94: '#93c5fd',
  95: '#d8b4fe',
  96: '#67e8f9',
  97: '#ffffff',
};

const ANSI_BG: Record<number, string> = {
  40: '#111827',
  41: '#7f1d1d',
  42: '#14532d',
  43: '#713f12',
  44: '#1e3a8a',
  45: '#581c87',
  46: '#164e63',
  47: '#d1d5db',
};

const ANSI_FG_LIGHT: Record<number, string> = {
  30: '#334155',
  31: '#b91c1c',
  32: '#15803d',
  33: '#a16207',
  34: '#1d4ed8',
  35: '#7e22ce',
  36: '#0e7490',
  37: '#475569',
  90: '#64748b',
  91: '#dc2626',
  92: '#16a34a',
  93: '#b45309',
  94: '#2563eb',
  95: '#9333ea',
  96: '#0891b2',
  97: '#1e293b',
};

const ANSI_BG_LIGHT: Record<number, string> = {
  40: '#e2e8f0',
  41: '#fee2e2',
  42: '#dcfce7',
  43: '#fef3c7',
  44: '#dbeafe',
  45: '#f3e8ff',
  46: '#cffafe',
  47: '#f1f5f9',
};

// Strips OSC sequences (e.g. \x1b]7501;...\x07 or ST) and parses SGR \x1b[...m into React spans.
const OSC_STRIP_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CSI_RE = /\x1b\[([0-9;]*)([a-zA-Z])/g;

export function parseAnsiSpans(raw: string, theme: ThemeMode = 'dark'): AnsiSpan[] {
  const fgTable = theme === 'light' ? ANSI_FG_LIGHT : ANSI_FG;
  const bgTable = theme === 'light' ? ANSI_BG_LIGHT : ANSI_BG;
  const cleaned = raw.replace(OSC_STRIP_RE, '');
  const spans: AnsiSpan[] = [];
  let fg: string | undefined;
  let bg: string | undefined;
  let bold = false;
  let dim = false;
  let italic = false;
  let underline = false;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const style: CSSProperties = {};
    if (fg) style.color = fg;
    if (bg) style.backgroundColor = bg;
    if (bold) style.fontWeight = 650;
    if (dim) style.opacity = 0.7;
    if (italic) style.fontStyle = 'italic';
    if (underline) style.textDecoration = 'underline';
    spans.push({ text: chunk, style: Object.keys(style).length ? style : undefined });
  };

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  CSI_RE.lastIndex = 0;
  while ((match = CSI_RE.exec(cleaned)) !== null) {
    if (match.index > lastIndex) pushText(cleaned.slice(lastIndex, match.index));
    const params = match[1];
    const cmd = match[2];
    if (cmd === 'm') {
      const codes = params ? params.split(';').map(v => Number.parseInt(v, 10) || 0) : [0];
      for (const code of codes) {
        if (code === 0) {
          fg = undefined;
          bg = undefined;
          bold = false;
          dim = false;
          italic = false;
          underline = false;
        } else if (code === 1) bold = true;
        else if (code === 2) dim = true;
        else if (code === 3) italic = true;
        else if (code === 4) underline = true;
        else if (code === 22) {
          bold = false;
          dim = false;
        } else if (code === 39) fg = undefined;
        else if (code === 49) bg = undefined;
        else if (fgTable[code]) fg = fgTable[code];
        else if (bgTable[code]) bg = bgTable[code];
      }
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < cleaned.length) pushText(cleaned.slice(lastIndex));
  return spans;
}

interface QuickChip {
  label: string;
  command: string;
  source?: string;
}

const DEFAULT_CHIPS: ReadonlyArray<QuickChip> = [
  { label: 'git status', command: 'git status' },
  { label: 'git diff --stat', command: 'git diff --stat' },
  { label: 'npm test', command: 'npm test' },
];

export interface TerminalPaneProps {
  workspaceId?: string;
  workspacePath?: string;
  onStatusChange?(info: { state: TerminalOscState; tabs: number }): void;
  disableLiveFetch?: boolean;
}

const MAX_BUFFER_CHARS = 180_000;

export function TerminalPane({
  workspaceId,
  workspacePath,
  onStatusChange,
  disableLiveFetch = false,
}: TerminalPaneProps) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const [sessions, setSessions] = useState<v2Api.TerminalSessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [buffers, setBuffers] = useState<Record<string, string>>({});
  const [oscMap, setOscMap] = useState<Record<string, { state: TerminalOscState; message?: string }>>({});
  const [detectedScripts, setDetectedScripts] = useState<QuickChip[]>([]);
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const viewportRef = useRef<HTMLDivElement>(null);

  // Load existing terminals on mount
  useEffect(() => {
    if (disableLiveFetch) return;
    const controller = new AbortController();
    void v2Api
      .listTerminals(controller.signal)
      .then(res => {
        if (controller.signal.aborted) return;
        const list = res.terminals ?? [];
        setSessions(list);
        if (list.length > 0) setActiveId(current => current || list[0].id);
        const oscInit: Record<string, { state: TerminalOscState; message?: string }> = {};
        for (const s of list) {
          if (s.oscState) oscInit[s.id] = { state: s.oscState, message: s.oscMessage };
        }
        setOscMap(prev => ({ ...oscInit, ...prev }));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [disableLiveFetch]);

  // Detect workspace scripts from apex.yaml / orca.yaml / devcontainer
  useEffect(() => {
    if (!workspaceId || disableLiveFetch) {
      setDetectedScripts([]);
      return;
    }
    const controller = new AbortController();
    void v2Api
      .detectWorkspaceConfig(workspaceId, controller.signal)
      .then(res => {
        if (controller.signal.aborted) return;
        const chips: QuickChip[] = [];
        for (const item of res.detected ?? []) {
          for (const [name, cmd] of Object.entries(item.scripts ?? {})) {
            if (cmd?.trim()) chips.push({ label: name, command: cmd.trim(), source: item.kind });
          }
        }
        setDetectedScripts(chips.slice(0, 8));
      })
      .catch(() => setDetectedScripts([]));
    return () => controller.abort();
  }, [workspaceId, disableLiveFetch]);

  // Report aggregate OSC status & tab count to surface bar
  useEffect(() => {
    let agg: TerminalOscState = 'idle';
    for (const s of sessions) {
      const st = oscMap[s.id]?.state ?? s.oscState ?? 'idle';
      if (st === 'needs-you') {
        agg = 'needs-you';
        break;
      }
      if (st === 'working') agg = 'working';
    }
    onStatusChange?.({ state: agg, tabs: sessions.length });
  }, [sessions, oscMap, onStatusChange]);

  // Load snapshot & open live SSE stream for the active terminal
  useEffect(() => {
    if (!activeId || disableLiveFetch) return;
    const controller = new AbortController();

    void v2Api
      .getTerminalSnapshot(activeId, controller.signal)
      .then(snap => {
        if (controller.signal.aborted) return;
        setBuffers(prev => ({ ...prev, [activeId]: (snap.output ?? '').slice(-MAX_BUFFER_CHARS) }));
        if (snap.oscState) {
          setOscMap(prev => ({ ...prev, [activeId]: { state: snap.oscState!, message: snap.oscMessage } }));
        }
      })
      .catch(() => undefined);

    const close = v2Api.openTerminalStream(activeId, ev => {
      if (ev.type === 'snapshot' && typeof ev.data === 'string') {
        setBuffers(prev => ({ ...prev, [activeId]: ev.data!.slice(-MAX_BUFFER_CHARS) }));
      } else if (ev.type === 'chunk' && typeof ev.data === 'string') {
        setBuffers(prev => {
          const next = `${prev[activeId] ?? ''}${ev.data}`;
          return { ...prev, [activeId]: next.length > MAX_BUFFER_CHARS ? next.slice(-MAX_BUFFER_CHARS) : next };
        });
      }
      if (ev.oscState) {
        setOscMap(prev => ({ ...prev, [activeId]: { state: ev.oscState!, message: ev.oscMessage } }));
      }
      if (ev.type === 'exit' || ev.status === 'exited') {
        setSessions(prev =>
          prev.map(s => (s.id === activeId ? { ...s, status: 'exited', exitCode: ev.exitCode ?? s.exitCode } : s)),
        );
      }
    });

    return () => {
      controller.abort();
      close();
    };
  }, [activeId, disableLiveFetch]);

  // Auto-scroll terminal viewport when buffer grows
  const activeBuffer = activeId ? buffers[activeId] ?? '' : '';
  useEffect(() => {
    const el = viewportRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeBuffer, activeId]);

  const spawnTerminal = useCallback(
    async (opts?: { label?: string; initialCommand?: string }) => {
      if (busy) return null;
      setBusy(true);
      setError('');
      try {
        const res = await v2Api.createTerminal({
          workspaceId,
          cwd: workspacePath,
          label: opts?.label ?? `Shell ${sessions.length + 1}`,
          initialCommand: opts?.initialCommand,
        });
        const created: v2Api.TerminalSessionSummary = res.terminal ?? {
          id: res.id ?? `term-${Date.now()}`,
          label: res.label ?? opts?.label ?? `Shell ${sessions.length + 1}`,
          cwd: res.cwd ?? workspacePath ?? '',
          workspaceId,
          status: res.status ?? 'running',
          oscState: res.oscState,
          oscMessage: res.oscMessage,
        };
        setSessions(prev => [...prev.filter(s => s.id !== created.id), created]);
        setActiveId(created.id);
        return created;
      } catch (err) {
        setError(err instanceof Error ? err.message : t('创建终端失败', 'Failed to create terminal'));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, workspaceId, workspacePath, sessions.length, t],
  );

  /** The program in this terminal has ended, but this page had not heard of it. */
  function endedMeanwhile(id: string, err: unknown): boolean {
    if (!(err instanceof ApiError) || err.status !== 409) return false;
    setSessions(prev => prev.map(s => (s.id === id ? { ...s, status: 'exited' } : s)));
    return true;
  }

  async function runCommandText(cmd: string) {
    const trimmed = cmd.trim();
    if (!trimmed) return;
    setError('');
    setHistory(prev => [trimmed, ...prev.filter(h => h !== trimmed)].slice(0, 40));
    setHistoryIdx(-1);
    setCommand('');

    const current = sessions.find(s => s.id === activeId);
    if (!current || current.status === 'exited') {
      await spawnTerminal({ label: trimmed.slice(0, 20), initialCommand: trimmed });
      return;
    }

    try {
      await v2Api.sendTerminalInput(current.id, `${trimmed}\n`);
    } catch (err) {
      // Nothing was run: the command goes back into the line, for the next terminal.
      if (endedMeanwhile(current.id, err)) setCommand(trimmed);
      else setError(err instanceof Error ? err.message : t('发送命令失败', 'Failed to send input'));
    }
  }

  async function handleStop() {
    if (!activeId) return;
    try {
      await v2Api.stopTerminal(activeId);
      setSessions(prev => prev.map(s => (s.id === activeId ? { ...s, status: 'exited' } : s)));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('停止终端失败', 'Failed to stop terminal'));
    }
  }

  async function handleInterrupt() {
    if (!activeId) return;
    try {
      await v2Api.sendTerminalInput(activeId, '\x03');
    } catch (err) {
      endedMeanwhile(activeId, err);
    }
  }

  async function handleCloseTab(id: string) {
    try {
      await v2Api.deleteTerminal(id);
    } catch {
      /* ignore */
    }
    setSessions(prev => {
      const next = prev.filter(s => s.id !== id);
      if (activeId === id) setActiveId(next[0]?.id ?? '');
      return next;
    });
  }

  const activeSession = sessions.find(s => s.id === activeId) ?? null;
  const activeOsc = activeId ? oscMap[activeId] : undefined;
  const renderedSpans = useMemo(() => parseAnsiSpans(activeBuffer, theme), [activeBuffer, theme]);
  const allChips = useMemo(() => {
    const seen = new Set<string>();
    const out: QuickChip[] = [];
    for (const chip of [...detectedScripts, ...DEFAULT_CHIPS]) {
      const key = chip.label.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(chip);
    }
    return out;
  }, [detectedScripts]);

  return (
    <div className="term-pane" aria-label={t('工作区终端', 'Workspace Terminal')}>
      {/* Multi-tab strip */}
      <div className="term-tabs-row">
        {sessions.map(session => {
          const osc = oscMap[session.id]?.state ?? session.oscState ?? 'idle';
          return (
            <div
              key={session.id}
              className={`term-tab${session.id === activeId ? ' is-active' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => setActiveId(session.id)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setActiveId(session.id);
                }
              }}
            >
              <span
                className={`surface-status-dot${osc !== 'idle' ? ` is-${osc}` : ''}`}
                title={osc}
              />
              <span>{session.label}</span>
              {session.status === 'exited' ? (
                <small className="mono" style={{ opacity: 0.65 }}>
                  ({session.exitCode ?? t('已结束', 'ended')})
                </small>
              ) : null}
              <button
                type="button"
                className="term-tab-close"
                aria-label={t(`关闭 ${session.label}`, `Close ${session.label}`)}
                onClick={e => {
                  e.stopPropagation();
                  void handleCloseTab(session.id);
                }}
              >
                ×
              </button>
            </div>
          );
        })}

        <button
          type="button"
          className="sf-pill-btn"
          disabled={busy}
          onClick={() => void spawnTerminal()}
        >
          <Icon name="plus" size={12} />
          {t('新建终端', 'New Tab')}
        </button>

        <span className="sf-grow" />

        {activeSession ? (
          <>
            <button
              type="button"
              className="sf-pill-btn"
              onClick={() => void handleInterrupt()}
              disabled={activeSession.status !== 'running'}
              title="Send Ctrl+C"
            >
              Ctrl+C
            </button>
            <button
              type="button"
              className="sf-pill-btn"
              onClick={() => setBuffers(prev => ({ ...prev, [activeId]: '' }))}
            >
              {t('清屏', 'Clear')}
            </button>
            <button
              type="button"
              className="sf-pill-btn"
              onClick={() => void handleStop()}
              disabled={activeSession.status !== 'running'}
            >
              <Icon name="stop" size={11} />
              {t('停止', 'Stop')}
            </button>
          </>
        ) : null}
      </div>

      {/* Quick-run script chips (default + apex.yaml / orca.yaml detected) */}
      <div className="term-chips-row">
        <span style={{ fontSize: 11, color: 'var(--ink-muted, var(--muted))' }}>
          {t('快捷脚本：', 'Scripts:')}
        </span>
        {allChips.map(chip => (
          <button
            key={`${chip.source ?? 'builtin'}-${chip.label}`}
            type="button"
            className="sf-pill-btn"
            style={{ height: 22, fontSize: 11 }}
            title={chip.source ? `${chip.source}: ${chip.command}` : chip.command}
            onClick={() => void runCommandText(chip.command)}
          >
            {chip.source ? <span style={{ color: 'var(--accent, #8b5cf6)' }}>◆</span> : null}
            <span className="mono">{chip.label}</span>
          </button>
        ))}
      </div>

      {/* Live OSC 7501 status banner */}
      {activeOsc && activeOsc.state !== 'idle' ? (
        <div className={`term-osc-banner is-${activeOsc.state}`} role="status">
          <span className={`surface-status-dot is-${activeOsc.state}`} />
          <span>
            {activeOsc.state === 'working'
              ? t('OSC 7501 · Agent/进程运行中', 'OSC 7501 · Process working')
              : t('OSC 7501 · 等待你的输入或确认', 'OSC 7501 · Waiting for your input')}
            {activeOsc.message ? ` — ${activeOsc.message}` : ''}
          </span>
        </div>
      ) : null}

      {error ? (
        <div style={{ padding: '6px 12px', color: 'var(--git-del, var(--err))', fontSize: 12 }} role="alert">
          {error}
        </div>
      ) : null}

      {activeSession?.status === 'exited' ? (
        <p className="quiet-notice" role="status">
          {t('这个终端已经结束，不能再输入。', 'This terminal has ended and takes no more input.')}
          <button type="button" className="btn sm" disabled={busy} onClick={() => void spawnTerminal()}>
            {t('再开一个', 'Open a new one')}
          </button>
        </p>
      ) : null}

      {/* ANSI terminal viewport */}
      <div className="term-viewport" ref={viewportRef} role="log" aria-live="polite">
        {!activeSession ? (
          <div style={{ opacity: 0.72 }}>
            {t(
              '点击“新建终端”或上方任意快捷脚本启动工作区隔离终端（已自动清除 API 密钥环境变量）。',
              'Click "New Tab" or any script chip above to spawn a workspace-scoped terminal (API keys scrubbed).',
            )}
          </div>
        ) : renderedSpans.length === 0 ? (
          <div style={{ opacity: 0.6 }}>
            {t(`终端已就绪 (${activeSession.cwd || 'workspace'})，等待输出…`, `Terminal ready (${activeSession.cwd || 'workspace'}), awaiting output…`)}
          </div>
        ) : (
          renderedSpans.map((span, idx) =>
            span.style ? (
              <span key={idx} style={span.style}>
                {span.text}
              </span>
            ) : (
              span.text
            ),
          )
        )}
      </div>

      {/* Interactive command input */}
      <form
        className="term-input-bar"
        onSubmit={e => {
          e.preventDefault();
          void runCommandText(command);
        }}
      >
        <span className="term-prompt-glyph" aria-hidden="true">
          ❯
        </span>
        <input
          type="text"
          value={command}
          onChange={e => setCommand(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'ArrowUp' && history.length > 0) {
              e.preventDefault();
              const next = Math.min(historyIdx + 1, history.length - 1);
              setHistoryIdx(next);
              setCommand(history[next] ?? '');
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              const next = historyIdx - 1;
              setHistoryIdx(next);
              setCommand(next >= 0 ? (history[next] ?? '') : '');
            }
          }}
          placeholder={t('输入命令并按 Enter 执行（↑/↓ 切换历史）…', 'Run a command (↑/↓ for history)…')}
          aria-label={t('终端命令输入', 'Terminal command input')}
        />
        <button type="submit" className="sf-pill-btn is-primary" disabled={!command.trim()}>
          {t('运行', 'Run')}
        </button>
      </form>
    </div>
  );
}
