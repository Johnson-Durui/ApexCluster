// 运行状态 (#env-runtime) and 看 Word、PDF 和表格 (#env-docworker). ServiceStatusList is also the read-only list in the
// chat inspector's 设置 tab, so it carries no form state.
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ChatSettings, ExecCapability, ServiceCapability } from '../../../lib/chat-api';
import ExecCapabilityNotice from '../ExecCapabilityNotice';

export const stateLabels: Record<ServiceCapability['state'], string> = {
  disabled: '已停用', unconfigured: '未配置', unavailable: '不可用', unhealthy: '异常', drifted: '和设置不一样', ready: '已就绪', degraded: '只能用一部分',
};
/** Glyph per state (the word is always shown next to it; colour comes from the li state class). */
const stateGlyphs: Record<ServiceCapability['state'], string> = {
  disabled: '○', unconfigured: '○', unavailable: '⊘', unhealthy: '✕', drifted: '✕', ready: '✓', degraded: '‖',
};

export function ServiceStatusList({ services }: { services: ServiceCapability[] }) {
  return services.length ? <ul className="service-status-list">{services.map(service => <li key={service.id} className={`state-${service.state}`}>
    <span className="service-state-mark" aria-hidden="true">{stateGlyphs[service.state]}</span><div><b>{service.name}</b><small>{stateLabels[service.state]}{service.reason ? ` · ${service.reason}` : ''}</small>{service.tools.length ? <span>{service.tools.length} 个工具</span> : null}</div>
  </li>)}</ul> : <p className="muted">服务还没有回答，所以现在不知道能不能用。</p>;
}

export function RuntimeSection({ exec, services, loading, saving, dirty, onReload, headingRef }: {
  exec?: ExecCapability;
  services: ServiceCapability[];
  loading: boolean;
  saving: boolean;
  /** Unsaved changes. 重新读取 asks inline before it overwrites them. */
  dirty: number;
  onReload(): void;
  /** The 运行状态 heading (focusable with tabIndex -1), shared so the panel can move focus to it. */
  headingRef?: RefObject<HTMLHeadingElement | null>;
}) {
  const [confirming, setConfirming] = useState(false);
  // The confirm only stands while there is something to lose. Once the changes are saved or discarded it closes for
  // good, so a later edit never reopens it (or pulls focus) on its own.
  if (confirming && dirty === 0) setConfirming(false);
  const asking = confirming && dirty > 0;
  const trigger = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const ownHeading = useRef<HTMLHeadingElement>(null);
  const heading = headingRef ?? ownHeading;
  /** Set by the 重新读取 click: focus moves into the confirm only when the user opened it. */
  const focusOnOpen = useRef(false);
  useEffect(() => {
    if (!asking || !focusOnOpen.current) return;
    focusOnOpen.current = false;
    back.current?.focus();
  }, [asking]);
  const open = () => {
    if (dirty === 0) { onReload(); return; }
    focusOnOpen.current = true;
    setConfirming(true);
  };
  // Both answers unmount the focused button, so focus moves first: 返回 goes back to the trigger; 不要更改，重新读取
  // goes to the heading, because the trigger is disabled while the reload runs.
  const cancel = () => { setConfirming(false); trigger.current?.focus(); };
  const confirm = () => { setConfirming(false); heading.current?.focus(); onReload(); };
  return <section className="panel settings-card settings-status" id="env-runtime" aria-labelledby="service-status-heading">
    <div className="settings-section-title">
      <div><h2 id="service-status-heading" ref={heading} tabIndex={-1}>运行状态</h2><p>只有“已就绪”的现在能用。</p></div>
      <button type="button" className="button compact" ref={trigger} disabled={loading || saving} aria-expanded={dirty > 0 ? asking : undefined}
        onClick={open}>{loading ? '正在读取…' : '重新读取'}</button>
    </div>
    {asking ? <div className="settings-inline-confirm" role="group" aria-label="确认重新读取">
      <p>重新读取以后，没有存的 {dirty} 处更改就没有了。</p>
      <button type="button" className="button compact danger" onClick={confirm}>不要更改，重新读取</button>
      <button type="button" className="button compact" ref={back} onClick={cancel}>返回</button>
    </div> : null}
    <ExecCapabilityNotice capability={exec} />
    <ServiceStatusList services={services} />
  </section>;
}

export function DocWorkerSection({ settings, onChange }: { settings: ChatSettings; onChange(update: (current: ChatSettings) => ChatSettings): void }) {
  const worker = settings.documentWorker;
  return <section className="panel settings-card" id="env-docworker" aria-labelledby="env-docworker-heading">
    <div className="settings-section-title">
      <div><h2 id="env-docworker-heading">看 Word、PDF 和表格</h2><p>一个在 Docker 里运行的小服务。地址只能是本机。</p></div>
      <label className="settings-switch"><input type="checkbox" checked={worker.enabled} onChange={event => { const enabled = event.target.checked; onChange(current => ({ ...current, documentWorker: { ...current.documentWorker, enabled } })); }} />启用</label>
    </div>
    <label className="settings-field settings-url">本地 URL<input className="mono" value={worker.url} onChange={event => { const url = event.target.value; onChange(current => ({ ...current, documentWorker: { ...current.documentWorker, url } })); }} placeholder="http://127.0.0.1:18781" /></label>
  </section>;
}
