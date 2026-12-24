// All missions: the ones that run or wait stand first and large, what is over is one line each. The band adds them up.
import { useCallback, useEffect, useState } from 'react';
import { StatusCell, StatusCells, TopBarActions, TopBarTitle } from '../../components/shell/ShellSlots';
import { Crumb } from '../../components/shell/TopBar';
import { EmptyState, Icon, Status, Tag } from '../../components/ui';
import { FLEET_UPDATED, fleetApi, type MissionSummary } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { BandCell } from './FleetBand';
import { ago, grouped, many, MISSION_WORDS, short, usd } from './fleetWords';
import { HaltButton } from './MissionControls';
import { atWork, isOver } from './pulse';
import { troubleOf, troubleWords } from './trouble';
import { useSlowNow } from './useAct';

/** While something runs, the list looks again; there is no stream over all missions. */
const LOOK_AGAIN_MS = 4_000;
const moves = (mission: MissionSummary) => mission.status === 'running' || mission.status === 'finishing' || mission.status === 'stopping';
/** Nothing will happen here any more. A question that is still open keeps a finished mission among the others. */
const isPast = (mission: MissionSummary) => !!mission.problem || (isOver(mission) && !mission.tickets);
const rank = (mission: MissionSummary) => isPast(mission) ? 3 : mission.tickets ? 0 : moves(mission) ? 1 : 2;
export const inOrder = (missions: MissionSummary[]): MissionSummary[] =>
  [...missions].sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));

export const missionHref = (id: string) => `#/fleet?mission=${encodeURIComponent(id)}`;

function MissionRow({ mission, now }: { mission: MissionSummary; now: number }) {
  const { t, locale } = useI18n();
  const tokens = t('token', 'tokens');
  const { kind, words } = MISSION_WORDS[mission.status];
  const done = mission.agents ? mission.done / mission.agents : 0;
  const present = [atWork(mission.status, mission.running) ? t(`${mission.running} 个在做`, `${mission.running} at work`) : '', mission.failed ? t(`${mission.failed} 个没做成`, `${mission.failed} failed`) : ''].filter(Boolean);
  return <li>
    <a className="fleet-mission" href={missionHref(mission.id)}>
      <div className="fleet-mission-title">
        <b>{mission.title}</b>
        <small><Status kind={kind}>{t(...words)}</Status>{mission.simulated ? <Example /> : null}</small>
      </div>
      <span className="fleet-mission-you">{mission.tickets ? <Status kind="you">{t(`${mission.tickets} 件等你`, `${mission.tickets} for you`)}</Status> : null}</span>
      <span className="fleet-mission-agents">
        <b className="numeral">{grouped(mission.done)}</b><small>{t(`/ ${grouped(mission.agents)} 个成员做完`, `/ ${many(mission.agents, 'agent')} done`)}</small>
        <i className="fleet-mission-bar" aria-hidden="true"><i style={{ width: `${done * 100}%` }} /></i>
        {present.length ? <small>{present.join(' · ')}</small> : null}
      </span>
      <span className="fleet-mission-cost"><b className="numeral">{mission.usd > 0 ? usd(mission.usd) : short(mission.tokens, locale)}</b><small>{mission.usd > 0 ? `${short(mission.tokens, locale)} ${tokens}` : tokens}</small></span>
      <time dateTime={mission.updatedAt}>{ago(mission.updatedAt, now, locale)}</time>
    </a>
  </li>;
}

/** What is over: enough to find it again. */
function PastRow({ mission, now }: { mission: MissionSummary; now: number }) {
  const { t, locale } = useI18n();
  const { kind, words } = MISSION_WORDS[mission.status];
  if (mission.problem) return <li className="fleet-past is-broken"><b>{mission.title || mission.id}</b><small className="bad-text">{mission.problem}</small></li>;
  return <li>
    <a className="fleet-past" href={missionHref(mission.id)}>
      <span className="fleet-past-title"><b>{mission.title}</b>{mission.simulated ? <Example /> : null}</span>
      <Status kind={kind}>{t(...words)}</Status>
      <span>{t(`${grouped(mission.done)} / ${grouped(mission.agents)} 个成员`, `${grouped(mission.done)} / ${many(mission.agents, 'agent')}`)}</span>
      <span className="fleet-past-cost">{mission.usd > 0 ? usd(mission.usd) : `${short(mission.tokens, locale)} ${t('token', 'tokens')}`}</span>
      <time dateTime={mission.updatedAt}>{ago(mission.updatedAt, now, locale)}</time>
    </a>
  </li>;
}

function Example() {
  const { t } = useI18n();
  return <Tag tone="mock">{t('▷ 写好的例子', '▷ written example')}</Tag>;
}

export function MissionList({ onNew }: { onNew(): void }) {
  const { t, locale } = useI18n();
  const tokens = t('token', 'tokens');
  const now = useSlowNow();
  const [missions, setMissions] = useState<MissionSummary[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => fleetApi.missions().then(
    answer => { setMissions(inOrder(answer.missions)); setError(''); },
    (cause: unknown) => setError(troubleOf(cause)),
  ), []);
  useEffect(() => {
    void load();
    window.addEventListener(FLEET_UPDATED, load);
    return () => window.removeEventListener(FLEET_UPDATED, load);
  }, [load]);
  const running = missions?.filter(moves).length ?? 0;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void load(), LOOK_AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [running, load]);

  const sum = (key: 'tickets' | 'agents' | 'tokens' | 'usd') => missions?.reduce((total, mission) => total + mission[key], 0) ?? 0;
  const tickets = sum('tickets');
  const working = missions?.reduce((total, mission) => total + atWork(mission.status, mission.running), 0) ?? 0;
  const money = sum('usd');
  const live = missions?.filter(mission => !isPast(mission)) ?? [];
  const past = missions?.filter(isPast) ?? [];
  return <div className="fleet-home">
    <TopBarTitle><Crumb current={t('集群', 'Fleet')} heading /></TopBarTitle>
    <TopBarActions>
      {running ? <HaltButton onDone={load} /> : null}
      {missions?.length ? <button type="button" className="btn primary" onClick={onNew}><Icon name="plus" size={15} />{t('新任务', 'New mission')}</button> : null}
    </TopBarActions>
    {running ? <StatusCells><StatusCell>{t(`${running} 个任务在进行`, `${many(running, 'mission')} running`)}</StatusCell></StatusCells> : null}

    {error ? <div className="alert bad fleet-problem" role="alert">{troubleWords(error, t)}<button type="button" className="btn sm" onClick={() => void load()}>{t('再试一次', 'Try again')}</button></div> : null}
    {missions?.length ? <>
      {/* Over a single mission it would only say everything twice. */}
      {missions.length > 1 ? <section className="fleet-band" aria-label={t('所有任务', 'All missions')}>
        <BandCell value={tickets} kind={tickets ? 'you' : undefined} tone={tickets ? 'you' : 'quiet'} word={t('等你处理', 'Waiting for you')} />
        <BandCell value={running} word={t('个任务在进行', running === 1 ? 'mission running' : 'missions running')} note={t(`一共 ${missions.length} 个`, `${missions.length} in all`)} />
        <BandCell value={grouped(sum('agents'))} word={t('个成员', 'agents')} note={t(`${working} 个在做`, `${working} at work`)} />
        <BandCell value={money ? usd(money) : short(sum('tokens'), locale)} word={money ? t('花费', 'spent') : tokens} note={money ? `${short(sum('tokens'), locale)} ${tokens}` : undefined} />
      </section> : null}
      {live.length ? <ul className="fleet-missions" aria-label={t('在进行的任务', 'Missions under way')}>{live.map(mission => <MissionRow key={mission.id} mission={mission} now={now} />)}</ul> : null}
      {past.length ? <section className="fleet-pasts">
        <h2>{t('结束了的', 'Over')}<small>{past.length}</small></h2>
        <ul className="fleet-missions">{past.map(mission => <PastRow key={mission.id} mission={mission} now={now} />)}</ul>
      </section> : null}
    </> : null}
    {missions?.length === 0 ? <div className="fleet-empty">
      <EmptyState icon="fleet" title={t('把一件大事交给一队成员', 'Give one big job to a whole crew')}>
        <p>{t('负责人分活，成员各做一块，程序核对结果，拿不准的来问你。', 'A lead splits the work, each agent does one piece, the program checks the results, and you are asked when it matters.')}</p>
        <button type="button" className="btn primary lg" onClick={onNew}>{t('开始第一个任务', 'Start the first mission')}</button>
      </EmptyState>
    </div> : null}
    {!missions && !error ? <div className="loading" role="status">{t('正在打开…', 'Opening…')}</div> : null}
  </div>;
}
