import { useState, type ReactNode } from 'react';
import { MarkdownRich } from '../../components/markdown/MarkdownRich';
import { Modal } from '../../components/ui';
import { fleetApi, type MissionState, type TicketRow } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { AgentLink } from './AgentLink';
import { whyWords } from './fleetWords';
import { useAct } from './useAct';

const FEW = 5;
/** The first few lines, and a button that opens the others in place. */
function Few<T>({ items, line }: { items: readonly T[]; line(item: T): ReactNode }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const more = all ? 0 : Math.max(0, items.length - FEW);
  return <>
    <ul className="fleet-lines">{(more ? items.slice(0, FEW) : items).map(line)}</ul>
    {more ? <button type="button" className="btn-reset fleet-act" onClick={() => setAll(true)}>{t(`还有 ${more} 个`, `${more} more`)}</button> : null}
  </>;
}

/** What the lead handed in at the end: its summary here, the whole of it in a window. Then who failed, and what was asked and never answered. */
export function MissionResult({ mission, unanswered, onPick }: { mission: MissionState; unanswered: TicketRow[]; onPick(agentId: string): void }) {
  const { t } = useI18n();
  const { busy, act } = useAct();
  const [text, setText] = useState<string | null>(null);
  const lead = mission.agents[mission.order[0] ?? ''];
  const report = lead?.report;
  const failed = mission.order.flatMap(id => mission.agents[id]?.status === 'failed' ? [mission.agents[id]!] : []);
  const open = (ref: string) => act(async () => setText(await fleetApi.blob(mission.id, ref)));
  return <><section className="fleet-section fleet-result">
    <h3>{t('结果', 'Result')}</h3>
    {report ? <p>{report.plain}</p> : <p>{mission.why ? t(...whyWords(mission.why)) : t('没有交出结果。', 'No result was handed in.')}</p>}
    <div className="row">
      {report?.ref ? <button type="button" className="btn primary" disabled={busy} onClick={() => void open(report.ref!)}>{t('看全文', 'Read all of it')}</button> : null}
      <a className="btn" href={fleetApi.reportUrl(mission.id)} download>{t('下载报告', 'Download the report')}</a>
    </div>
    {text === null ? null : <Modal title={mission.title} size="lg" onClose={() => setText(null)}><MarkdownRich text={text} /></Modal>}
  </section>
  {failed.length ? <section className="fleet-section">
    <h3>{t('没做成的', 'Failed')}</h3>
    <Few items={failed} line={row => <li key={row.id}><small><AgentLink mission={mission} id={row.id} onPick={onPick} />{row.why ? <span>{t(...whyWords(row.why))}</span> : null}</small></li>} />
  </section> : null}
  {unanswered.length ? <section className="fleet-section">
    <h3>{t('没等到你回答，现在不用答了', 'Not answered in time, no answer needed now')}</h3>
    <Few items={unanswered} line={({ id, question, agentId }) => <li key={id}><p>{question}</p>{agentId ? <small><span>{t('', 'asked by ')}<AgentLink mission={mission} id={agentId} onPick={onPick} quoted>{agentId === lead?.id ? t('总负责人', 'the lead') : null}</AgentLink>{t('问的', '')}</span></small> : null}</li>} />
  </section> : null}</>;
}
