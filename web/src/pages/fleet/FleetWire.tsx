// The words beside the picture: what waits for you first, then what is odd, what was said, which rules hold, what landed.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { digestOf } from '../../../../src/fleet/digest';
import { Status, type StatusKind } from '../../components/ui';
import { fleetApi, type AlertLevel, type AlertRow, type MissionState, type SelfTest } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { alertSentence } from './alertWords';
import { AgentLink } from './AgentLink';
import { Clamped } from './Clamped';
import { loudAlerts } from './fleetModel';
import { clock, grouped, many, MESSAGE_WORDS, openTickets, quotedName, since, span, whyWords } from './fleetWords';
import { Landings } from './Landings';
import { MissionResult } from './MissionResult';
import { isOver, standstill } from './pulse';
import { Rules } from './Rules';
import { SayBox } from './SayBox';
import { TicketCard } from './TicketCard';
import { useAct } from './useAct';

export type WireTab = 'you' | 'alerts' | 'messages' | 'rules' | 'landed';
interface WireProps { mission: MissionState; now: number; onPick(agentId: string): void }

const STUCK = 3;

function Waiting({ mission, now, onPick }: WireProps) {
  const { t, locale } = useI18n();
  const digest = useMemo(() => digestOf(mission, now), [mission, now]);
  const over = isOver(mission);
  const still = standstill(mission);
  // Who waits for an answer of the person stands above, as a question. When all stands still, no single agent is stuck.
  const stuck = still ? [] : digest.stuck.filter(item => !digest.needs.some(ticket => ticket.agentId === item.agentId));
  const lead = mission.agents[mission.order[0] ?? ''];
  return <>
    {mission.status === 'interrupted' && mission.why ? <div className="alert bad">{t(...whyWords(mission.why))}</div> : null}
    <div className="fleet-tickets" aria-live="polite">
      {digest.needs.map((ticket, index) => <TicketCard key={ticket.id} mission={mission} ticket={ticket} now={now} main={index === 0} onPick={onPick} />)}
      {digest.needsMore ? <p className="fleet-more">{t(`还有 ${digest.needsMore} 件，答完上面的就会出现`, `${digest.needsMore} more. They appear as you answer`)}</p> : null}
    </div>
    {over ? <MissionResult mission={mission} unanswered={digest.unanswered} onPick={onPick} /> : null}
    {!digest.needs.length && !over ? <p className="fleet-calm">{still ? t(`${still[0]}。`, `${still[1]}.`) : t('没有事等你。', 'Nothing waits for you.')}</p> : null}
    {!over && lead?.said ? <section className="fleet-section">
      <h3>{t('总负责人刚说', 'The lead just said')}</h3>
      <p className="fleet-quote">{lead.said}</p>
    </section> : null}
    {!over && stuck.length ? <section className="fleet-section">
      <h3>{t('没有往前走的', 'Not moving')}</h3>
      <ul className="fleet-lines">{stuck.slice(0, STUCK).map(item => <li key={item.agentId}><p>{item.why}</p><small><AgentLink mission={mission} id={item.agentId} onPick={onPick} /><span>{span(item.minutes * 60_000, locale)}</span></small></li>)}</ul>
      {stuck.length > STUCK ? <p className="fleet-more">{t(`还有 ${stuck.length - STUCK} 个`, `${stuck.length - STUCK} more`)}</p> : null}
    </section> : null}
    {digest.decisions.length ? <section className="fleet-section">
      <h3>{t('成员替你定的', 'Decided without you')}</h3>
      <ul className="fleet-lines">{digest.decisions.map((item, index) => <li key={`${item.agentId}-${index}`}><p>{item.text}</p><small><AgentLink mission={mission} id={item.agentId} onPick={onPick} /></small></li>)}</ul>
      {digest.decisionsMore ? <p className="fleet-more">{t(`还有 ${digest.decisionsMore} 处，写在各自的报告里`, `${digest.decisionsMore} more in the reports`)}</p> : null}
    </section> : null}
    <section className="fleet-section">
      <h3>{t('你的原话', 'Your words')}</h3>
      <Clamped text={mission.request.text} lines={3} />
    </section>
  </>;
}

const LEVELS: Record<AlertLevel, { kind: StatusKind; weight: number }> = { act: { kind: 'block', weight: 2 }, look: { kind: 'you', weight: 1 }, note: { kind: 'idle', weight: 0 } };
export const openAlerts = (mission: Pick<MissionState, 'alerts'>): AlertRow[] => Object.values(mission.alerts).filter(alert => !alert.closed)
  .sort((a, b) => LEVELS[b.level].weight - LEVELS[a.level].weight || b.at.localeCompare(a.at));

/** The words of an agent stand below the sentence as they were written, so that a person can judge for himself. */
function Quoted({ alert }: { alert: AlertRow }) {
  const { t } = useI18n();
  const { quote, by, args: { why } } = alert;
  if (quote === null) return null;
  return <>
    <blockquote>{quote}</blockquote>
    {by === 'reader' ? <p className="fleet-opinion">{t('一个模型读到的，可能看错', 'A model read this and may be wrong')}{why ? t(`。它说：${why}`, `. It says: ${why}`) : null}</p> : null}
  </>;
}

export function AlertLine({ mission, alert, now, onPick }: WireProps & { alert: AlertRow }) {
  const { t, locale } = useI18n();
  const { busy, act } = useAct();
  return <li data-level={alert.level}>
    <p><Status kind={LEVELS[alert.level].kind} hideWord>{alert.level === 'act' ? t('要处理', 'Act') : alert.level === 'look' ? t('看一眼', 'Look') : t('备注', 'Note')}</Status>{t(...alertSentence(alert.quote === null ? alert : { ...alert, args: {} }, (id, language) => quotedName(mission, id, language)))}</p>
    <Quoted alert={alert} />
    <small>
      {alert.agentIds.slice(0, 3).map(id => <AgentLink key={id} mission={mission} id={id} onPick={onPick} brief />)}
      <span>{since(alert.at, now, locale)}{alert.again ? t(` · 又出现 ${alert.again} 次`, ` · seen again, ${alert.again}×`) : ''}</span>
      <button type="button" className="btn-reset fleet-act" disabled={busy} onClick={() => void act(() => fleetApi.closeAlert(mission.id, alert.id))}>{t('知道了', 'Close')}</button>
    </small>
  </li>;
}

/** The program finds much less than there is to find. Whoever reads "nothing odd" should know how much less. */
function HowMuchItSees() {
  const { t } = useI18n();
  const [test, setTest] = useState<SelfTest | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fleetApi.selftest(controller.signal).then(next => { if (!controller.signal.aborted) setTest(next); }).catch(() => undefined); // only a remark
    return () => controller.abort();
  }, []);
  if (!test) return null;
  // What is only a hint reaches the person when the model that reads along agrees, so it is no find of the program.
  const [facts, hints] = [test.planted.filter(item => !item.hint), test.planted.filter(item => item.hint)];
  const found = (items: SelfTest['planted']) => items.filter(item => item.caught).length;
  return <p className="fleet-more">{t(`没有告警不等于没有问题。自检里埋了 ${test.planted.length} 处问题：数得清的 ${facts.length} 处，程序抓到 ${found(facts)} 处；藏在话里的 ${hints.length} 处，它只起疑 ${found(hints)} 处，抽查的模型也认为有问题才告诉你。`,
    `No alert is no proof. Of the problems planted in the self-test, the program catches ${found(facts)} of ${facts.length} that can be counted. Of ${hints.length} that sit in the words it suspects only ${found(hints)}, and you hear of those only when the model that reads along agrees.`)}</p>;
}

/** What the model that reads along has seen, and what it has not. */
function HowMuchWasRead({ mission: { reader, reading } }: { mission: MissionState }) {
  const { t } = useI18n();
  if (!reader) return <p className="fleet-more">{t('没有开抽查：成员话里可疑的地方只记在记录里，这里不会提示。', 'No model reads along: odd wording of the agents is only noted in the record and not shown here.')}</p>;
  const failed = reading.failed ? t(`，${reading.failed} 次没读成`, `, ${many(reading.failed, 'try', 'tries')} failed`) : '';
  // A reading counts when it has ended.
  return <p className="fleet-more">{reading.lines || reading.left || reading.failed
    ? t(`有个模型在抽查成员之间的话：读了 ${grouped(reading.lines)} 句，漏过 ${grouped(reading.left)} 句${failed}。`, `A model reads along: ${many(reading.lines, 'line')} read, ${grouped(reading.left)} left out${failed}.`)
    : reading.open ? t('有个模型正在抽查成员之间的话。', 'A model is reading along right now.')
    : t('有个模型会抽查成员之间的话，还没有开始读。', 'A model reads along. It has not started yet.')}</p>;
}

function Alerts(props: WireProps) {
  const { t } = useI18n();
  const alerts = openAlerts(props.mission);
  const loud = alerts.filter(alert => alert.level !== 'note');
  const notes = alerts.filter(alert => alert.level === 'note');
  return <>
    {loud.length ? <ul className="fleet-lines">{loud.map(alert => <AlertLine key={alert.id} {...props} alert={alert} />)}</ul> : <p className="fleet-calm">{t('没有发现异常。', 'Nothing odd was found.')}</p>}
    {notes.length ? <details className="fleet-fold"><summary>{t(`${notes.length} 件小事`, `${notes.length} small things`)}</summary>
      <ul className="fleet-lines">{notes.map(alert => <AlertLine key={alert.id} {...props} alert={alert} />)}</ul>
    </details> : null}
    <div className="fleet-sees"><HowMuchWasRead mission={props.mission} /><HowMuchItSees /></div>
  </>;
}

/** As many as fit into a long look; the older ones are with their agents. */
const MESSAGES = 80;

function Messages({ mission, onPick }: WireProps) {
  const { t, locale } = useI18n();
  const { busy, act } = useAct();
  const lead = mission.order[0];
  const newest = mission.messages.slice(-MESSAGES).reverse();
  const { ownerMessages, messages } = mission.totals;
  return <>
    {messages ? <p className="fleet-calm">{t(`你写了 ${ownerMessages} 条，成员之间 ${messages - ownerMessages} 条`, `You wrote ${ownerMessages}, the agents wrote ${messages - ownerMessages}`)}</p> : null}
    {newest.length ? <ul className="fleet-lines">{newest.map(message => <li key={message.id} data-owner={message.from === 'owner' || message.to === 'owner' || undefined}>
      <small><AgentLink mission={mission} id={message.from} onPick={onPick} /> {t(...MESSAGE_WORDS[message.kind])} <AgentLink mission={mission} id={message.to} onPick={onPick} /><time dateTime={message.at}>{clock(message.at, locale)}</time></small>
      <p>{message.plain}</p>
    </li>)}</ul> : <p className="fleet-calm">{t('还没有人说话。', 'Nobody has written yet.')}</p>}
    {lead && !isOver(mission) ? <div className="fleet-foot"><SayBox label={t('写给总负责人', 'Write to the lead')} placeholder={t('写给总负责人…', 'Write to the lead…')} button={t('发送', 'Send')} disabled={busy} onSend={text => act(() => fleetApi.say(mission.id, lead, text))} /></div> : null}
  </>;
}

export function FleetWire({ tab, onTab, ...props }: WireProps & { tab: WireTab; onTab(tab: WireTab): void }) {
  const { t } = useI18n();
  const { mission } = props;
  const list = useRef<HTMLDivElement>(null);
  const tickets = openTickets(mission).length;
  /** The keys go along: what was pressed is gone with the old tab. */
  const go = (next: WireTab) => {
    onTab(next);
    list.current?.querySelector<HTMLButtonElement>(`#fleet-tab-${next}`)?.focus();
  };
  const loud = loudAlerts(mission.alerts).length;
  const tabs: { id: WireTab; word: string; count?: number; tone?: 'you' | 'bad'; body(): ReactNode }[] = [
    { id: 'you', word: isOver(mission) && !tickets ? t('结果', 'Result') : t('等你处理', 'For you'), count: tickets, tone: 'you', body: () => <Waiting {...props} /> },
    { id: 'alerts', word: t('告警', 'Alerts'), count: loud, tone: 'bad', body: () => <Alerts {...props} /> },
    { id: 'messages', word: t('消息', 'Messages'), body: () => <Messages {...props} /> },
    { id: 'rules', word: t('规则', 'Rules'), count: Object.values(mission.rules).filter(rule => rule.status === 'active').length, body: () => <Rules {...props} /> },
    { id: 'landed', word: t('落地', 'Landed'), count: mission.totals.landed, body: () => <Landings {...props} onDecide={() => go('you')} /> },
  ];
  const current = tabs.find(item => item.id === tab) ?? tabs[0]!;
  const onKeyDown = (event: KeyboardEvent) => {
    const here = tabs.indexOf(current);
    const goal: Record<string, number> = { ArrowRight: here + 1, ArrowLeft: here - 1, Home: 0, End: tabs.length - 1 };
    if (!(event.key in goal)) return;
    event.preventDefault();
    go(tabs[(goal[event.key]! + tabs.length) % tabs.length]!.id);
  };
  return <div className="fleet-wire">
    <div ref={list} className="fleet-tabs" role="tablist" aria-label={t('这个任务', 'This mission')} onKeyDown={onKeyDown}>
      {tabs.map(item => <button key={item.id} type="button" className="btn-reset" role="tab" id={`fleet-tab-${item.id}`} aria-selected={item === current} aria-controls="fleet-tab-body" tabIndex={item === current ? 0 : -1} onClick={() => onTab(item.id)}>
        {item.word}{item.count ? <span data-tone={item.tone}>{item.count}</span> : null}
      </button>)}
    </div>
    <div className="fleet-wire-body" id="fleet-tab-body" role="tabpanel" aria-labelledby={`fleet-tab-${current.id}`}>{current.body()}</div>
  </div>;
}
