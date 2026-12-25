// What the person can do with a whole mission: pause, go on, wrap up, stop, change the limits.
import { useState, type ReactNode } from 'react';
import Popover from '../../components/Popover';
import { Icon } from '../../components/ui';
import { toast } from '../../components/Toast';
import { fleetApi, type ControlAction, type MissionState, type MissionStatus, type MissionSummary } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { haltAsk, missionsByName, stopAsk, WRAP_UP, type Ask } from './askWords';
import { LimitsDialog } from './LimitFields';
import { atLimit, isOver } from './pulse';
import { useAct } from './useAct';

const CAN: Record<ControlAction, readonly MissionStatus[]> = {
  pause: ['running'],
  resume: ['paused', 'interrupted'],
  // An interrupted mission has to go on first: nobody is there who could wrap up.
  finish: ['running', 'paused'],
  stop: ['running', 'paused', 'finishing', 'interrupted'],
};

/** The question may open below the edge of a list that scrolls. */
const intoView = (row: HTMLElement | null): void => row?.scrollIntoView({ block: 'nearest' });

/** A button that asks once more before it does something that cannot be taken back. The dots say so before it is pressed. */
export function AskFirst({ ask, icon, buttonClassName = 'btn danger', disabled = false, onYes }: { ask: Ask; icon?: ReactNode; buttonClassName?: string; disabled?: boolean; onYes(): Promise<unknown> }) {
  const { t } = useI18n();
  const yes = t(...ask.yes);
  return <Popover label={yes} button={<>{icon}{t(...ask.button)}…</>} buttonClassName={buttonClassName} disabled={disabled} align="end" panelClassName="fleet-ask">
    {close => <>
      <p>{t(...ask.question)}</p>
      <div className="row" ref={intoView}><button type="button" className="btn" onClick={close}>{t('不了', 'No')}</button><button type="button" className={`btn ${ask.good ? 'primary' : 'danger'}`} onClick={() => { close(); void onYes(); }}>{yes}</button></div>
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
    {can('resume') && !atLimit(mission) ? <button type="button" className="btn primary" disabled={busy} onClick={() => void control('resume')}>{t('继续', 'Go on')}</button> : null}
    {can('stop') ? <AskFirst ask={stopAsk(mission)} onYes={() => control('stop')} /> : null}
    <Popover label={t('更多', 'More')} button={t('更多', 'More')} align="end" panelClassName="fleet-menu">
      {close => <>
        {can('finish') ? <AskFirst ask={WRAP_UP} buttonClassName="btn ghost" onYes={() => { close(); return control('finish'); }} /> : null}
        {isOver(mission) ? null : <button type="button" className="btn ghost" onClick={() => { close(); setLimits(true); }}><span>{t('改上限', 'Change the limits')}</span></button>}
        <a className="btn ghost" href={fleetApi.reportUrl(mission.id)} download onClick={close}><Icon name="download" size={15} /><span>{t('下载报告', 'Download the report')}</span></a>
      </>}
    </Popover>
    {limits ? <LimitsDialog mission={mission} onClose={() => setLimits(false)} /> : null}
  </>;
}

/** What the emergency brake stops, by the same rule as on the server. One that was interrupted runs nowhere, and stays as it is. */
export const halted = (missions: readonly MissionSummary[]): MissionSummary[] => missions.filter(({ status, problem }) => !problem && (status === 'running' || status === 'finishing' || status === 'paused'));

/** The emergency brake: every mission, at once. It names them before, and afterwards those that the server has stopped. */
export function HaltButton({ missions, onDone }: { missions: readonly MissionSummary[]; onDone(): void }) {
  const { t } = useI18n();
  const { act } = useAct();
  const stop = async () => {
    let caught: MissionSummary[] = [];
    if (!await act(async () => { caught = (await fleetApi.halt()).missions; })) return;
    const [zh, en] = missionsByName(caught.map(({ title }) => title));
    toast({ id: 'fleet-halted', title: caught.length ? t(`停止了 ${zh}`, `Stopped ${en}`) : t('没有任务在进行，什么都没有停。', 'No mission was running, so nothing was stopped.') });
    onDone();
  };
  return <AskFirst ask={haltAsk(halted(missions).map(({ title }) => title), missions.some(({ status }) => status === 'interrupted'))} icon={<Icon name="stop" size={14} />} onYes={stop} />;
}
