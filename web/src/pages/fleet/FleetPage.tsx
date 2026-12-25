// The fleet: all missions, or one of them. The address says which; the agent that is open is written there too, so that a
// reload or a copied address comes back to the same place.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { costsNothing } from '../../../../src/fleet/state';
import { StatusCell, StatusCells, StatusConnection, StatusUsage, TopBarActions, TopBarTitle } from '../../components/shell/ShellSlots';
import { CONN_WORDS, Crumb } from '../../components/shell/TopBar';
import { Icon, Status, Tag } from '../../components/ui';
import type { MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { useMedia } from '../home/HistoryQueue';
import './fleet.css';
import { FleetBand } from './FleetBand';
import { FleetField } from './FleetField';
import { FleetInspector } from './FleetInspector';
import { FleetList } from './FleetList';
import { connectMission, createFleetStore, useFleet, type FleetView } from './fleetStore';
import { FleetWire, type WireTab } from './FleetWire';
import { grouped, openTickets, spent, tokensOf, usd } from './fleetWords';
import { MissionControls } from './MissionControls';
import { missionHref, MissionList } from './MissionList';
import { NewMission } from './NewMission';
import { countAgents, headline, workWords } from './pulse';
import { troubleWords, UNREACHABLE } from './trouble';
import { useSlowNow } from './useAct';

export default function FleetPage({ route }: { route: string }) {
  const [asking, setAsking] = useState(false);
  const params = new URLSearchParams(route.split('?')[1] ?? '');
  const missionId = params.get('mission');
  const open = (id: string) => {
    setAsking(false);
    window.location.hash = missionHref(id);
  };
  return <>
    {missionId ? <MissionView key={missionId} id={missionId} agent={params.get('agent')} /> : <MissionList onNew={() => setAsking(true)} />}
    {asking ? <NewMission onClose={() => setAsking(false)} onCreated={open} /> : null}
  </>;
}

function ExampleTag({ mission }: { mission: MissionState }) {
  const { t } = useI18n();
  return <Tag tone="mock">{costsNothing(mission) ? t('▷ 预设的演示，不花钱', '▷ Prepared example, costs nothing') : t('▷ 部分回答是预设的', '▷ Some answers are prepared')}</Tag>;
}

function ShellWords({ mission, connection, narrow }: { mission: MissionState; connection: FleetView['connection']; narrow: boolean }) {
  const { t, locale } = useI18n();
  // A written example says so, but a server that does not answer is the bigger news.
  const reach = mission.simulated && connection === 'live' ? 'demo' : connection;
  const words = CONN_WORDS[reach];
  const counts = countAgents(mission);
  const state = headline(mission, counts);
  const [zh, en] = workWords(mission.status, counts.running);
  const waiting = openTickets(mission).length;
  const cost = spent(mission.totals, locale);
  return <>
    <TopBarTitle><Crumb trail={[{ label: t('集群', 'Fleet'), href: '#/fleet' }]} current={mission.title} heading>
      {narrow ? null : <><Status kind={state.kind}>{t(...state.words)}</Status>{mission.simulated ? <ExampleTag mission={mission} /> : null}</>}
    </Crumb></TopBarTitle>
    <TopBarActions><MissionControls mission={mission} /></TopBarActions>
    <StatusConnection><span className={`sb-reach is-${reach}`}><i aria-hidden="true">{words.glyph}</i>{t(words.word, words.wordEn)}</span></StatusConnection>
    <StatusCells>
      <StatusCell>{t(`${zh} · 做完 ${grouped(counts.done)}/${grouped(mission.order.length)}`, `${en} · ${grouped(counts.done)} of ${grouped(mission.order.length)} done`)}</StatusCell>
      {waiting ? <StatusCell tone="gate">{t(`${waiting} 件等你`, `${waiting} waiting for you`)}</StatusCell> : null}
    </StatusCells>
    <StatusUsage>
      <StatusCell wide>{tokensOf(mission.totals, locale)} {t('token', 'tokens')}</StatusCell>
      {cost.unit ? null : <StatusCell>{costsNothing(mission) ? t(`真跑的话约 ${usd(mission.totals.usd)}`, `about ${usd(mission.totals.usd)} if run for real`) : cost.value}</StatusCell>}
    </StatusUsage>
  </>;
}

type Pane = 'words' | 'agents';
type Picture = 'field' | 'list';

/** What had the focus can go away when an agent opens or closes. Then the focus goes along, or the keyboard would start at the top again. */
function useFocusAlong(selected: string | null) {
  const main = useRef<HTMLDivElement>(null);
  const before = useRef(selected);
  useEffect(() => {
    if (before.current === selected) return;
    before.current = selected;
    if (document.activeElement && document.activeElement !== document.body) return;
    main.current?.querySelector<HTMLElement>(selected ? '.fleet-insp h2' : '[role=tab][aria-selected=true], [role=tree]')?.focus({ preventScroll: true });
  }, [selected]);
  return main;
}

function MissionView({ id, agent }: { id: string; agent: string | null }) {
  const { t } = useI18n();
  const [store] = useState(createFleetStore);
  useEffect(() => connectMission(store, id), [store, id]);
  const { mission, connection, problem, asking } = useFleet(store);
  const now = useSlowNow();
  const [selected, setSelected] = useState(agent);
  const [focus, setFocus] = useState<string | null>(null);
  const [tab, setTab] = useState<WireTab>('you');
  const [picture, setPicture] = useState<Picture>('field');
  const [pane, setPane] = useState<Pane>('words');
  const oneColumn = useMedia('(max-width:1099px)');
  const phone = useMedia('(max-width:640px)');
  const main = useFocusAlong(selected);
  // Back from an agent that had the page to itself, the list is where it was left.
  const [last, setLast] = useState(agent);
  useEffect(() => { if (selected) setLast(selected); }, [selected]);

  // Without a hashchange the page stays as it is, and the address still leads back here.
  useEffect(() => {
    window.history.replaceState(null, '', missionHref(id) + (selected ? `&agent=${encodeURIComponent(selected)}` : ''));
  }, [id, selected]);
  // The address can change from outside: a link to another agent of the same mission.
  useEffect(() => setSelected(agent), [agent]);

  if (!mission) return problem
    ? <div className="fleet-home"><div className="alert bad fleet-problem" role="alert">{troubleWords(problem, t)}<a className="btn sm" href="#/fleet">{t('回到所有任务', 'All missions')}</a></div></div>
    : <div className="loading" role="status">{t('正在打开…', 'Opening…')}</div>;

  /** In one column an agent that is open has the page to itself. */
  const alone = oneColumn && selected !== null;
  const showWords = !oneColumn || alone || pane === 'words';
  const showAgents = !oneColumn || (!alone && pane === 'agents');
  const Agents = phone || picture === 'list' ? FleetList : FleetField;
  const openTab = (next: WireTab) => {
    setSelected(null);
    setTab(next);
    setPane('words');
  };
  // On a phone the bar has no room for the state of the mission, and an agent that is open takes the place of the band.
  const stands = phone && alone ? headline(mission) : null;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // In a field Escape belongs to the field: nobody should lose a sentence with it.
    if (event.key === 'Escape' && selected && !(event.target as HTMLElement).closest('textarea,input')) setSelected(null);
  };
  return <div className="fleet-view" data-one-column={oneColumn || undefined}>
    <ShellWords mission={mission} connection={connection} narrow={phone} />
    {phone && (stands || mission.simulated) ? <p className="fleet-example">{stands ? <Status kind={stands.kind}>{t(...stands.words)}</Status> : null}{mission.simulated ? <ExampleTag mission={mission} /> : null}</p> : null}
    {problem ? <div className="alert bad fleet-problem" role="alert">{troubleWords(problem, t)}{problem === UNREACHABLE ? t('下面是断开之前的样子，连上后会自己更新。', ' This is how it stood before; it updates by itself once the program is back.') : null}</div> : null}
    {alone ? null : <FleetBand mission={mission} now={now} onOpen={openTab} />}
    {oneColumn && !alone ? <div className="fleet-switch seg-control" role="group" aria-label={t('看什么', 'What to look at')}>
      <button type="button" aria-pressed={pane === 'words'} onClick={() => setPane('words')}>{t('进展', 'Progress')}</button>
      <button type="button" aria-pressed={pane === 'agents'} onClick={() => setPane('agents')}>{t(`成员 ${grouped(mission.order.length)}`, `Agents ${grouped(mission.order.length)}`)}</button>
    </div> : null}
    <div ref={main} className="fleet-main">
      {showWords ? <aside className="fleet-words" onKeyDown={onKeyDown} aria-label={selected ? t('这个成员', 'This agent') : t('这个任务', 'This mission')}>
        {selected
          ? <FleetInspector mission={mission} asking={asking} id={selected} now={now} onPick={setSelected} />
          : <FleetWire mission={mission} now={now} tab={tab} onTab={setTab} onPick={setSelected} />}
      </aside> : null}
      {showAgents ? <section className="fleet-stage" aria-label={t('成员', 'Agents')}>
        {phone ? null : <div className="fleet-stage-switch seg-control" role="group" aria-label={t('怎么看', 'How to look at them')}>
          <button type="button" aria-pressed={picture === 'field'} onClick={() => setPicture('field')}><Icon name="fleet" size={14} />{t('图', 'Picture')}</button>
          <button type="button" aria-pressed={picture === 'list'} onClick={() => setPicture('list')}><Icon name="list" size={14} />{t('列表', 'List')}</button>
        </div>}
        <Agents store={store} selected={selected} onPick={setSelected} focus={focus} onFocus={setFocus} {...(oneColumn ? { at: last, onWalk: setLast } : {})} />
      </section> : null}
    </div>
  </div>;
}
