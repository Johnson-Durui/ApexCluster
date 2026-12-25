// One agent: where it stands, what it was asked, what the program measured, what it says itself, whom it talks to.
import { useEffect, useState, type ReactNode } from 'react';
import { ended, pauseKey, pauseOf } from '../../../../src/fleet/state';
import { Icon, Status } from '../../components/ui';
import { fleetApi, type AgentDetail, type AgentRow, type MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { Facts, GateProblems, OwnWords } from './AgentFacts';
import { AgentLink } from './AgentLink';
import { stopAgentAsk } from './askWords';
import { Clamped } from './Clamped';
import { chainOf, stateSign, stateWord } from './fleetModel';
import { AlertLine, openAlerts } from './FleetWire';
import { ago, clock, grouped, MESSAGE_WORDS, openTickets, pausedName, REFUSAL_WORDS, ROLE_WORDS, seatName, seconds, short, since, span, whyWords } from './fleetWords';
import { AskFirst } from './MissionControls';
import { isOver, standstill } from './pulse';
import { SayBox } from './SayBox';
import { TicketCard } from './TicketCard';
import { useAct } from './useAct';

interface AgentProps { mission: MissionState; row: AgentRow; asking: ReadonlySet<string>; now: number; onPick(id: string | null): void }

/** What is not in the stream. It is read again when the agent has done something or its mail has changed. */
function useDetail(mission: MissionState, row: AgentRow): AgentDetail | null {
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const mail = mission.messages.reduce((count, message) => count + Number(message.from === row.id || message.to === row.id), 0);
  useEffect(() => {
    const controller = new AbortController();
    fleetApi.agent(mission.id, row.id, controller.signal)
      .then(next => { if (!controller.signal.aborted) setDetail(next); })
      .catch(() => undefined); // what the stream brought stays on the page
    return () => controller.abort();
  }, [mission.id, row.id, row.steps, row.status, mail]);
  return detail;
}

/** A brief is Markdown whose first heading is the title that stands above it. Here it is read as text, and the folder "." has a name. */
const withoutMarks = (brief: string, whole: string): string => brief.replace(/^\s*# .*\n+/, '').replace(/^- \.$/gm, `- ${whole}`).replace(/^#{1,6} +(.*)\n*/gm, '$1\n').replace(/\*\*(.+?)\*\*/g, '$1');

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return <section className="fleet-section"><h3>{title}{count ? <small>{count}</small> : null}</h3>{children}</section>;
}

function Head({ mission, row, asking, now, onPick }: AgentProps) {
  const { t, locale } = useI18n();
  const { act } = useAct();
  const above = chainOf(mission, row.id).slice(0, -1);
  const paths = row.grant.paths.map(path => path === '.' ? t('整个项目', 'the whole project') : path).join(' · ');
  const moment = row.wait?.since ?? row.updatedAt;
  return <header className="fleet-insp-head">
    <div className="fleet-insp-nav">
      <button type="button" className="btn ghost sm" onClick={() => onPick(null)}><Icon name="chevron-left" size={15} />{t('返回', 'Back')}</button>
      {ended(row) || row.stopping || isOver(mission) || row.parentId === null ? null : <AskFirst ask={stopAgentAsk(mission, row.id)} buttonClassName="btn sm danger" onYes={() => act(() => fleetApi.control(mission.id, 'stop', row.id))} />}
    </div>
    {above.length ? <nav className="fleet-chain" aria-label={t('它的上级', 'Those above it')}>{above.map(id => <AgentLink key={id} mission={mission} id={id} onPick={onPick} />)}</nav> : null}
    <h2 tabIndex={-1}>{row.parentId === null ? null : <span className="mono">{row.place}</span>}{row.title}</h2>
    <p className="fleet-insp-state">
      <Status kind={stateSign(row, asking, mission.status)}>{stateWord(row, asking, mission.status, t)}</Status>
      <span>{(ended(row) ? ago : since)(moment, now, locale)}</span>
      {row.why ? <span className="fleet-why">{t(...whyWords(row.why))}</span> : null}
    </p>
    <p className="fleet-insp-meta">
      <span>{t(...ROLE_WORDS[row.role])}</span><span>{seatName(row.seat)}</span>
      {row.grant.write ? <span>{row.role === 'worker' ? t('可以改', 'may change') : t('可以分派', 'may hand out')} <span className="mono">{paths}</span></span> : <span>{t('只读', 'read only')}</span>}
      {row.grant.web ? <span>{t('可以上网', 'may use the web')}</span> : null}
    </p>
    {ended(row) || isOver(mission) ? null : <Paused mission={mission} row={row} now={now} />}
  </header>;
}

/** Its model cannot be used at the moment: until when, and a way to try at once. While the mission stands still nobody tries. */
function Paused({ mission, row, now }: Pick<AgentProps, 'mission' | 'row' | 'now'>) {
  const { t, locale } = useI18n();
  const { busy, act } = useAct();
  const pause = pauseOf(mission, row.seat);
  if (!pause) return null;
  const [zh, en] = pausedName(pause);
  const still = standstill(mission) !== null;
  const left = still || pause.until === null ? null : span(Date.parse(pause.until) - now, locale);
  return <p className="fleet-insp-meta">
    <Status kind="block">{left === null ? t(`${zh} 用不了`, `${en} cannot be used`) : t(`${zh} 用不了，${left}后自己再试`, `${en} cannot be used. Next try in ${left}`)}</Status>
    {still ? null : <button type="button" className="btn-reset fleet-act" disabled={busy} onClick={() => void act(() => fleetApi.resumeRunner(mission.id, pauseKey(pause)))}>{t('现在就试', 'Try now')}</button>}
  </p>;
}

const FEW_MESSAGES = 5;
type Mail = AgentDetail['messages'];
function MailList({ mission, mail, older, onPick }: { mission: MissionState; mail: Mail; older: number; onPick(id: string): void }) {
  const { t, locale } = useI18n();
  const [all, setAll] = useState(false);
  const shown = all ? mail : mail.slice(0, FEW_MESSAGES);
  return <>
    <ul className="fleet-lines">{shown.map(message => <li key={message.id} data-owner={message.from === 'owner' || undefined}>
      <small><AgentLink mission={mission} id={message.from} onPick={onPick} /> {t(...MESSAGE_WORDS[message.kind])} <AgentLink mission={mission} id={message.to} onPick={onPick} /><time dateTime={message.at}>{clock(message.at, locale)}</time></small>
      <p>{message.plain}</p>
      {message.body && message.body !== message.plain ? <Clamped text={message.body} lines={2} /> : null}
      {message.ifNoAnswer ? <small>{t(`没人回答，它就：${message.ifNoAnswer}`, `Without an answer: ${message.ifNoAnswer}`)}</small> : null}
    </li>)}</ul>
    {mail.length > shown.length ? <button type="button" className="btn-reset fleet-act" onClick={() => setAll(true)}>{older ? t(`最近 ${mail.length} 条`, `Last ${mail.length}`) : t(`全部 ${mail.length} 条`, `All ${mail.length}`)}</button>
      : older ? <p className="fleet-more">{t(`更早的 ${grouped(older)} 条在任务的记录里，这里没有显示`, `${grouped(older)} earlier ones are in the record of the mission and not shown here`)}</p> : null}
  </>;
}

function Agent(props: AgentProps) {
  const { mission, row, asking, now, onPick } = props;
  const { t, locale } = useI18n();
  const { busy, act } = useAct();
  const detail = useDetail(mission, row);
  const whole = t('整个项目', 'the whole project');
  const tickets = openTickets(mission).filter(ticket => ticket.agentId === row.id);
  // The ones for which the picture draws a ring around it.
  const alerts = openAlerts(mission).filter(alert => alert.level !== 'note' && alert.agentIds.includes(row.id));
  const mail: Mail = detail
    ? [...detail.messages].reverse()
    : mission.messages.filter(message => message.from === row.id || message.to === row.id).map(message => ({ ...message, body: null })).reverse();
  const older = detail?.older ?? 0;
  const steps = detail ? [...detail.steps].reverse() : [];
  const refusals = detail?.refusals ?? mission.refusals.filter(refusal => refusal.agentId === row.id);
  return <div className="fleet-insp">
    <Head {...props} />
    <div className="fleet-insp-body">
      {tickets.map((ticket, index) => <TicketCard key={ticket.id} mission={mission} ticket={ticket} now={now} main={index === 0} onPick={onPick} />)}
      {alerts.length ? <Section title={t('告警', 'Alerts')}><ul className="fleet-lines">{alerts.map(alert => <AlertLine key={alert.id} mission={mission} alert={alert} now={now} onPick={onPick} />)}</ul></Section> : null}
      <Section title={t('你的原话', 'Your words')}><Clamped text={mission.request.text} lines={2} /></Section>
      {row.parentId === null ? null : <Section title={t('它的任务', 'Its task')}>
        <Clamped text={detail ? withoutMarks(detail.brief, whole) : row.goal} lines={5} />
        {row.added.length ? <div className="fleet-added"><h4>{t('上级自己加的，你没有要过', 'Added on the way down, not by you')}</h4><ul>{row.added.map((item, index) => <li key={index}>{item}</li>)}</ul></div> : null}
      </Section>}
      <Facts mission={mission} row={row} />
      <GateProblems row={row} />
      <OwnWords row={row} result={detail?.result ?? null} />
      {refusals.length ? <Section title={t('被挡下的', 'Refused by the program')} count={refusals.length}>
        <ul className="fleet-lines">{refusals.map(refusal => <li key={refusal.id}><p><span className="mono">{refusal.op} {refusal.target}</span></p><small>{t(...REFUSAL_WORDS[refusal.class])}</small></li>)}</ul>
      </Section> : null}
      {mail.length ? <Section title={t('消息', 'Messages')} count={mail.length + older}><MailList mission={mission} mail={mail} older={older} onPick={onPick} /></Section> : null}
      {row.children.length ? <Section title={t('下级', 'Its own agents')} count={row.children.length}>
        <ul className="fleet-people">{row.children.flatMap(id => mission.agents[id] ?? []).map(child => <li key={child.id}>
          <Status kind={stateSign(child, asking, mission.status)} hideWord>{stateWord(child, asking, mission.status, t)}</Status><AgentLink mission={mission} id={child.id} onPick={onPick} />
        </li>)}</ul>
      </Section> : null}
      {steps.length ? <details className="fleet-fold"><summary>{t(`每一步（${steps.length}）`, `Every step (${steps.length})`)}</summary>
        <ol className="fleet-steps">{steps.map(step => <li key={step.n} data-failed={step.status !== 'ok' || undefined}>
          <span className="mono">{step.n}</span><p>{step.failure?.message ?? step.said}</p><small className="mono">{short(step.tokens, locale)} · {seconds(step.ms, locale)}</small>
        </li>)}</ol>
      </details> : null}
    </div>
    {ended(row) || isOver(mission) ? null : <div className="fleet-foot"><SayBox label={t('写给它', 'Write to it')} placeholder={t('写给它…', 'Write to it…')} button={t('发送', 'Send')} disabled={busy} onSend={text => act(() => fleetApi.say(mission.id, row.id, text))} /></div>}
  </div>;
}

export function FleetInspector({ id, ...props }: Omit<AgentProps, 'row'> & { id: string }) {
  const { t } = useI18n();
  const row = props.mission.agents[id];
  return row ? <Agent key={id} {...props} row={row} /> : <div className="fleet-insp"><p className="fleet-calm">{t('没有这个成员。', 'There is no such agent.')}</p></div>;
}
