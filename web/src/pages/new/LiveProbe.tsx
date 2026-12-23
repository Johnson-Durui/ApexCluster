// Ask a model for real, to see that it answers: which ones, a tick that it costs something, a sheet to confirm. The answers
// stay until the next time.
import { useI18n } from '../../lib/i18n';
import { duration, roleLabel } from '../../lib/labels';
import { STATUS_GLYPH } from '../../components/ui';
import { hhmm, levelKind, liveLevel, PROBE_TARGETS, type LiveResult } from './environmentModel';

const sourceLabels: Record<string, string> = { server_usage: '服务端用量', cli_config: 'CLI 配置摘要', init_event: '初始化事件' };
const probeStatusLabels: Record<string, string> = { succeeded: '回答了', failed: '没有回答', cancelled: '取消了', timed_out: '等太久，没有等到', interrupted: '中断了' };

export interface LiveProbeProps {
  selected: string[]; onSelected(next: string[]): void;
  confirmed: boolean; onConfirmed(value: boolean): void;
  disabled: boolean; running: number | null; onRun(): void;
  last: { at: string; results: LiveResult[] } | null;
}

function LiveResults({ results }: { results: LiveResult[] }) {
  return <ul className="finding-list live-results">{results.map((item, index) => {
    const level = liveLevel(item);
    const kind = levelKind[level];
    return <li className={`finding ${level}`} key={`${item.role}-${item.effort}-${index}`} data-seat={item.role}>
      <span className={`finding-glyph st ${kind}`} aria-hidden="true"><i>{STATUS_GLYPH[kind]}</i></span>
      <div><strong>{roleLabel[item.role]} · {probeStatusLabels[item.status] ?? item.status}</strong><small>{item.outputValid ? '回答的格式对' : '回答的格式不对'}{item.failure ? ` · ${item.failure.message}` : ''}</small>
        <dl className="kv"><dt>问的是</dt><dd className="mono">{item.meta.requestedModel || item.model} / {item.meta.requestedEffort || item.effort}</dd><dt>答的是</dt><dd>{item.meta.reportedModels.join(', ') || '未确认'} / {item.meta.reportedModelSource ? sourceLabels[item.meta.reportedModelSource] ?? item.meta.reportedModelSource : '来源未确认'}</dd><dt>对得上吗</dt><dd>{item.meta.modelConfirmed ? '型号对得上' : '型号没法确认'} · {item.meta.effortConfirmed ? '强度对得上' : '强度没法确认'}</dd><dt>用时</dt><dd>{duration(item.meta.durationMs)}</dd></dl>
      </div>
    </li>;
  })}</ul>;
}

export function LiveProbe({ selected, onSelected, confirmed, onConfirmed, disabled, running, onRun, last }: LiveProbeProps) {
  const { t } = useI18n();
  return <section className="panel live-probe" id="env-live" aria-labelledby="live-title">
    <div className="env-ptitle"><h2 id="live-title">{t('真的问一次', 'Ask for real')}</h2></div>
    <p className="env-lead">{t('想确认某个模型真的能用，就向它发一个很短的问题。会算在你的额度里。', 'To be sure that a model works, send it one very short question. It counts against your plan.')}</p>
    <div className="target-grid">{PROBE_TARGETS.map(item => <label className={`target${selected.includes(item.id) ? ' active' : ''}`} data-seat={item.role} key={item.id}>
      <input type="checkbox" checked={selected.includes(item.id)} disabled={running !== null} onChange={event => onSelected(event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
      <span><strong>{item.label}</strong></span>
    </label>)}</div>
    <div className="live-actions">
      <label className="check-label"><input type="checkbox" checked={confirmed} disabled={running !== null} onChange={event => onConfirmed(event.target.checked)} />{t('我知道这会用掉一点额度', 'I know that this uses a little of my plan')}</label>
      <button type="button" className="btn danger" onClick={onRun} disabled={disabled || !confirmed || !selected.length}>{t('问选中的', 'Ask the chosen ones')}</button>
    </div>
    {running !== null ? <p className="live-running" role="status">{t(`正在问 ${running} 个模型…`, `Asking ${running} ${running === 1 ? 'model' : 'models'}…`)}</p> : null}
    {last ? <div className="live-last"><h3>{t('上一次', 'Last time')} · {hhmm(last.at)}</h3>{last.results.length ? <LiveResults results={last.results} /> : <p className="muted">{t('没有收到回答。', 'No answer came back.')}</p>}</div> : null}
  </section>;
}
