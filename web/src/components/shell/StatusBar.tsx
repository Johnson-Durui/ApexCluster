// Status bar (28px mono HUD across full width):
// Connection · Sandbox (shrinkable) · Page slots · grow · 6-Lab Ready HUD · Active Dev Ports · Attention · Cost · ⌘K · Theme · 中/EN.
// Preserves all exported pure helpers and shell.test.tsx / styles.test.ts invariants.
import { useEffect, useState } from 'react';
import { chatApi, type ChatCapabilities, type ExecCapability } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import { getTelemetrySummary, listWorkspacePorts, type TelemetrySummaryResponse, type WorkspacePortEntry } from '../../lib/v2-api';
import { dispatchApexEvent, OPEN_PALETTE_EVENT } from '../palette/CommandPalette';
import { OPEN_QUICK_SETUP_EVENT } from '../onboarding/QuickSetupModal';
import { SlotHost, StatusCell, useReachability, useSlotClaimed, type Reachability } from './ShellSlots';

export type ExecState = { status: 'loading' } | { status: 'ready'; exec?: ExecCapability } | { status: 'error' };

export const CAPABILITIES_CHANGED = 'workbench:capabilities-changed';
export const SANDBOX_REASON_MAX = 48;

const BACKEND_NAMES: Record<NonNullable<ExecCapability['backend']>, string> = {
  docker: 'Docker',
  'wsl-bwrap': 'WSL bwrap',
  'windows-mxc': 'Windows MXC',
  'local-unsafe': '本机直连',
};

export function shortReason(reason: string, max = SANDBOX_REASON_MAX): string {
  const line = reason.replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : line;
}

export interface SandboxCellWords { text: string; title?: string; tone?: 'alert'; muted?: boolean }

function withReason(prefix: string, reason: string, muted?: boolean): SandboxCellWords {
  const text = `${prefix}${shortReason(reason)}`;
  const full = `${prefix}${reason.trim()}`;
  return { text, ...(full !== text ? { title: full } : {}), ...(muted ? { muted } : {}) };
}

export function sandboxCell(state: ExecState, locale: 'zh' | 'en' = 'zh'): SandboxCellWords {
  if (locale === 'en') {
    if (state.status === 'loading') return { text: 'Sandbox · Loading', muted: true };
    if (state.status === 'error') return { text: 'Sandbox · Unknown', muted: true };
    const exec = state.exec;
    if (exec?.unsafe) return { text: 'Unsandboxed local exec · Host file & network access enabled', tone: 'alert' };
    if (!exec?.backend) {
      const hasCjk = /[\u4e00-\u9fff]/.test(exec?.reason ?? '');
      return withReason('Sandbox · ', !exec?.reason || hasCjk ? 'API runtime ready (local sandbox off)' : exec.reason, true);
    }
    const name = exec.backend === 'local-unsafe' ? 'Local Direct' : (BACKEND_NAMES[exec.backend] ?? exec.backend);
    return exec.available ? { text: `Sandbox ${name} · Ready` } : withReason(`Sandbox ${name} · `, exec.reason ?? 'Unavailable');
  }
  if (state.status === 'loading') return { text: '执行沙箱 · 正在读取', muted: true };
  if (state.status === 'error') return { text: '执行沙箱 · 状态未知', muted: true };
  const exec = state.exec;
  if (exec?.unsafe) return { text: '本机无沙箱执行 · 模型命令可以访问宿主文件和网络', tone: 'alert' };
  if (!exec?.backend) return withReason('执行沙箱 · ', exec?.reason ?? '未配置', true);
  const name = BACKEND_NAMES[exec.backend] ?? exec.backend;
  return exec.available ? { text: `执行沙箱 ${name} · 已就绪` } : withReason(`执行沙箱 ${name} · `, exec.reason ?? '不可用');
}

const REACH: Record<Reachability, { glyph: string; word: string; wordEn: string; tone: string }> = {
  ok: { glyph: '●', word: '服务可达', wordEn: 'Connected', tone: 'is-ok' },
  connecting: { glyph: '…', word: '正在连接', wordEn: 'Connecting', tone: 'is-wait' },
  offline: { glyph: '✕', word: '服务离线', wordEn: 'Offline', tone: 'is-err' },
};

export function watchExecCapability(target: EventTarget, load: (signal: AbortSignal) => Promise<Pick<ChatCapabilities, 'exec'>>, onState: (state: ExecState) => void): () => void {
  let controller: AbortController | undefined;
  const refresh = () => {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    load(current.signal)
      .then(value => { if (!current.signal.aborted) onState({ status: 'ready', exec: value.exec }); })
      .catch(() => { if (!current.signal.aborted) onState({ status: 'error' }); });
  };
  refresh();
  target.addEventListener(CAPABILITIES_CHANGED, refresh);
  return () => { target.removeEventListener(CAPABILITIES_CHANGED, refresh); controller?.abort(); };
}

function useExecCapability(): ExecState {
  const [state, setState] = useState<ExecState>({ status: 'loading' });
  useEffect(() => watchExecCapability(window, signal => chatApi.capabilities(signal), setState), []);
  return state;
}

export function SandboxCell({ words }: { words: SandboxCellWords }) {
  return words.tone === 'alert'
    ? <StatusCell tone="alert" role="alert">{words.text}</StatusCell>
    : <StatusCell wide className="sb-sandbox" title={words.title ?? words.text}><span className={words.muted ? 'sb-muted' : undefined}>{words.text}</span></StatusCell>;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export default function StatusBar() {
  const reach = useReachability();
  const connectionClaimed = useSlotClaimed('status-connection');
  const usageClaimed = useSlotClaimed('status-usage');
  const { locale, toggleLocale, t } = useI18n();
  const sandbox = sandboxCell(useExecCapability(), locale);
  const { theme, toggleTheme } = useTheme();
  const [telemetry, setTelemetry] = useState<TelemetrySummaryResponse | null>(null);
  const [ports, setPorts] = useState<WorkspacePortEntry[]>([]);

  useEffect(() => {
    let mounted = true;
    const load = () => {
      getTelemetrySummary().then(res => { if (mounted) setTelemetry(res); }).catch(() => undefined);
      listWorkspacePorts().then(res => { if (mounted) setPorts(res.ports ?? []); }).catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 25_000);
    window.addEventListener(CAPABILITIES_CHANGED, load);
    window.addEventListener('workbench:chat-updated', load);
    return () => {
      mounted = false;
      window.clearInterval(timer);
      window.removeEventListener(CAPABILITIES_CHANGED, load);
      window.removeEventListener('workbench:chat-updated', load);
    };
  }, []);

  const words = REACH[reach];
  const readyLabs = telemetry?.labs?.filter(l => l.ready).length ?? 0;
  const totalLabs = telemetry?.labs?.length || 6;
  const webPorts = ports.filter(p => p.kind === 'web' || p.kind === 'api');
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

  return <footer className="app-status" aria-label={t('状态栏', 'Status bar')}>
    <span className="sb-cell sb-conn">
      <SlotHost name="status-connection" />
      {connectionClaimed ? null : <span className={`sb-reach ${words.tone}`}><i aria-hidden="true">{words.glyph}</i>{locale === 'en' ? words.wordEn : words.word}</span>}
      <span className="sb-local">{locale === 'en' ? ' · Localhost' : ' · 本机 · 仅本机访问'}</span>
    </span>
    <SandboxCell words={sandbox} />
    <SlotHost name="status-cells" />
    <span className="sb-grow" aria-hidden="true" />

    <div className="sb-hud">
      {telemetry ? (
        <button
          type="button"
          className="btn-reset sb-cell sb-action"
          onClick={() => dispatchApexEvent(OPEN_QUICK_SETUP_EVENT)}
          title={t('点击打开 6-Lab 健康矩阵', 'Open 6-Lab Health Matrix')}
        >
          <span className={`sb-dot${readyLabs > 0 ? ' is-ok' : ''}`} aria-hidden="true" />
          <span>{readyLabs}/{totalLabs} Labs</span>
        </button>
      ) : null}

      {webPorts.length > 0 ? (
        <button
          type="button"
          className="btn-reset sb-cell sb-action wide"
          onClick={() => {
            window.location.hash = '/';
            dispatchApexEvent('apex:switch-surface', { surface: 'preview' });
          }}
          title={webPorts.map(p => `${p.label} (${p.url})`).join('\n')}
        >
          <span className="sb-dot is-port" aria-hidden="true" />
          <span>{webPorts.length} {t('端口', 'Ports')}</span>
        </button>
      ) : null}

      {telemetry && (telemetry.attention.needsYou > 0 || telemetry.attention.working > 0) ? (
        <span className={`sb-cell wide${telemetry.attention.needsYou > 0 ? ' is-gate' : ''}`}>
          {telemetry.attention.needsYou > 0 ? `${telemetry.attention.needsYou} ${t('待处理', 'Needs You')}` : ''}
          {telemetry.attention.needsYou > 0 && telemetry.attention.working > 0 ? ' · ' : ''}
          {telemetry.attention.working > 0 ? `${telemetry.attention.working} ${t('运行中', 'Working')}` : ''}
        </span>
      ) : null}

      {!usageClaimed && telemetry && telemetry.totals.tokens > 0 ? (
        <span className="sb-cell wide" title={`$${telemetry.totals.estimatedUsd.toFixed(4)}`}>
          {formatCompactTokens(telemetry.totals.tokens)} tok · ${telemetry.totals.estimatedUsd.toFixed(2)}
        </span>
      ) : null}

      <SlotHost name="status-usage" className="sb-right" />

      <button
        type="button"
        className="btn-reset sb-cell sb-action"
        onClick={() => dispatchApexEvent(OPEN_PALETTE_EVENT)}
        aria-label={t('打开命令面板', 'Open command palette')}
      >
        <span>{isMac ? '⌘K' : 'Ctrl+K'}</span>
      </button>
      <button
        type="button"
        className="btn-reset sb-cell sb-action"
        onClick={toggleTheme}
        aria-label={theme === 'dark' ? t('切换浅色', 'Light theme') : t('切换深色', 'Dark theme')}
      >
        <span>{theme === 'dark' ? '☀' : '☾'}</span>
      </button>
      <button
        type="button"
        className="btn-reset sb-cell sb-action"
        onClick={toggleLocale}
        aria-label={locale === 'zh' ? 'Switch to English' : '切换到中文'}
      >
        <span>{locale === 'zh' ? '中/EN' : 'EN/中'}</span>
      </button>
    </div>
  </footer>;
}
