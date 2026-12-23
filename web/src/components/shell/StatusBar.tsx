// The status bar: is the service there, where do commands run, and what this chat has used. A cell appears when there is
// something to say. Search, language and light or dark are in the side bar.
import { useEffect, useState } from 'react';
import { chatApi, type ChatCapabilities, type ExecCapability } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import { getTelemetrySummary, listWorkspacePorts, type TelemetrySummaryResponse, type WorkspacePortEntry } from '../../lib/v2-api';
import { dispatchSwitchSurface, onChatPage } from '../../pages/chat/surfaces/types';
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
  ok: { glyph: '●', word: '已连接', wordEn: 'Connected', tone: 'is-ok' },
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

export default function StatusBar() {
  const reach = useReachability();
  const connectionClaimed = useSlotClaimed('status-connection');
  const { locale, t } = useI18n();
  const exec = useExecCapability();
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
  // More than a few are the computer's own business, not a page this work has started.
  const webPorts = ports.filter(p => p.kind === 'web' || p.kind === 'api');

  return <footer className="app-status" aria-label={t('状态栏', 'Status bar')}>
    <span className="sb-cell sb-conn">
      <SlotHost name="status-connection" />
      {connectionClaimed ? null : <span className={`sb-reach ${words.tone}`}><i aria-hidden="true">{words.glyph}</i>{locale === 'en' ? words.wordEn : words.word}</span>}
      <span className="sb-local">{t(' · 只在这台电脑上', ' · on this computer only')}</span>
    </span>
    {/* A sandbox that is not set up is a line in the settings; it matters only to work that needs one. */}
    {exec.status === 'ready' && (exec.exec?.available || exec.exec?.unsafe) ? <SandboxCell words={sandboxCell(exec, locale)} /> : null}
    <SlotHost name="status-cells" />
    <span className="sb-grow" aria-hidden="true" />

    <div className="sb-hud">
      {webPorts.length > 0 && webPorts.length <= 3 ? (
        <button
          type="button"
          className="btn-reset sb-cell sb-action wide"
          onClick={() => onChatPage(() => dispatchSwitchSurface('preview'))}
          title={webPorts.map(p => `${p.label} (${p.url})`).join('\n')}
        >
          <span className="sb-dot is-port" aria-hidden="true" />
          <span>{webPorts.length === 1 ? webPorts[0].label : t(`${webPorts.length} 个页面在运行`, `${webPorts.length} pages running`)}</span>
        </button>
      ) : null}

      {telemetry && telemetry.attention.working > 0 ? <span className="sb-cell wide">{t(`${telemetry.attention.working} 件在做`, `${telemetry.attention.working} in progress`)}</span> : null}

      <SlotHost name="status-usage" className="sb-right" />
    </div>
  </footer>;
}
