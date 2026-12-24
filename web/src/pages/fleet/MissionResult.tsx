import { useState } from 'react';
import { MarkdownRich } from '../../components/markdown/MarkdownRich';
import { Modal } from '../../components/ui';
import { fleetApi, type MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { whyWords } from './fleetWords';
import { useAct } from './useAct';

/** What the lead handed in at the end: its summary here, the whole of it in a window. */
export function MissionResult({ mission }: { mission: MissionState }) {
  const { t } = useI18n();
  const { busy, act } = useAct();
  const [text, setText] = useState<string | null>(null);
  const report = mission.agents[mission.order[0] ?? '']?.report;
  const open = (ref: string) => act(async () => setText(await fleetApi.blob(mission.id, ref)));
  return <section className="fleet-section fleet-result">
    <h3>{t('结果', 'Result')}</h3>
    {report ? <p>{report.plain}</p> : <p>{mission.why ? t(...whyWords(mission.why)) : t('没有交出结果。', 'No result was handed in.')}</p>}
    <div className="row">
      {report?.ref ? <button type="button" className="btn primary" disabled={busy} onClick={() => void open(report.ref!)}>{t('看全文', 'Read all of it')}</button> : null}
      <a className="btn" href={fleetApi.reportUrl(mission.id)} download>{t('下载报告', 'Download the report')}</a>
    </div>
    {text === null ? null : <Modal title={mission.title} size="lg" onClose={() => setText(null)}><MarkdownRich text={text} /></Modal>}
  </section>;
}
