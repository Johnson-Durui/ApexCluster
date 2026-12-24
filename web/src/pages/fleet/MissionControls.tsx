// What the person can do with a whole mission: pause, go on, wrap up, stop, change the limits.
import { useState, type ReactNode } from 'react';
import Popover from '../../components/Popover';
import { Icon } from '../../components/ui';
import { fleetApi, type ControlAction, type MissionState, type MissionStatus } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { LimitsDialog } from './LimitFields';
import { isOver } from './pulse';
import { useAct } from './useAct';

const CAN: Record<ControlAction, readonly MissionStatus[]> = {
  pause: ['running'],
  resume: ['paused', 'interrupted'],
  // An interrupted mission has to go on first: nobody is there who could wrap up.
  finish: ['running', 'paused'],
  stop: ['running', 'paused', 'finishing', 'interrupted'],
};

/** A button that asks once more before it does something that cannot be taken back. */
export function AskFirst({ button, buttonClassName = 'btn danger', label, question, yes, onYes }: { button: ReactNode; buttonClassName?: string; label: string; question: string; yes: string; onYes(): Promise<unknown> }) {
  const { t } = useI18n();
  return <Popover label={label} button={button} buttonClassName={buttonClassName} align="end" panelClassName="fleet-ask">
    {close => <>
      <p>{question}</p>
      <div className="row"><button type="button" className="btn" onClick={close}>{t('不了', 'No')}</button><button type="button" className="btn danger" onClick={() => { close(); void onYes(); }}>{yes}</button></div>
    </>}
  </Popover>;
}

export function MissionControls({ mission }: { mission: MissionState }) {
  const { t } = useI18n();
  const { busy, act } = useAct();
  const [limits, setLimits] = useState(false);
  const can = (action: ControlAction) => CAN[action].includes(mission.status);
  const control = (action: ControlAction) => act(() => fleetApi.control(mission.id, action));
  return <>
    {can('pause') ? <button type="button" className="btn" disabled={busy} onClick={() => void control('pause')}>{t('暂停', 'Pause')}</button> : null}
    {can('resume') ? <button type="button" className="btn primary" disabled={busy} onClick={() => void control('resume')}>{t('继续', 'Go on')}</button> : null}
    {can('stop') ? <AskFirst label={t('停止任务', 'Stop the mission')} button={t('停止', 'Stop')} yes={t('停止任务', 'Stop the mission')}
      question={t('所有成员马上停下，不能再继续。已经落地的改动和记录都留着。', 'Every agent stops at once, and the mission cannot go on. Landed changes and the record stay.')} onYes={() => control('stop')} /> : null}
    <Popover label={t('更多', 'More')} button={t('更多', 'More')} align="end" panelClassName="fleet-menu">
      {close => <>
        {can('finish') ? <button type="button" className="btn ghost" onClick={() => { close(); void control('finish'); }}><span>{t('收尾', 'Wrap up')}</span><small>{t('不再加人，手上的做完就交', 'No new agents, everybody finishes')}</small></button> : null}
        {isOver(mission) ? null : <button type="button" className="btn ghost" onClick={() => { close(); setLimits(true); }}><span>{t('改上限', 'Change the limits')}</span></button>}
        <a className="btn ghost" href={fleetApi.reportUrl(mission.id)} download onClick={close}><Icon name="download" size={15} /><span>{t('下载报告', 'Download the report')}</span></a>
      </>}
    </Popover>
    {limits ? <LimitsDialog mission={mission} onClose={() => setLimits(false)} /> : null}
  </>;
}

/** The emergency brake: every mission, at once. */
export function HaltButton({ onDone }: { onDone(): void }) {
  const { t } = useI18n();
  const { act } = useAct();
  return <AskFirst label={t('全部停下', 'Stop everything')} button={<><Icon name="stop" size={14} />{t('全部停下', 'Stop everything')}</>} yes={t('全部停下', 'Stop everything')}
    question={t('所有任务的所有成员马上停下。', 'Every agent of every mission stops at once.')} onYes={async () => { if (await act(fleetApi.halt)) onDone(); }} />;
}
