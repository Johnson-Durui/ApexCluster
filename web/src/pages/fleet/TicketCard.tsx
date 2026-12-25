// One decision that is the person's to make, answered where it stands, and what happens without an answer.
import { useState } from 'react';
import { Status } from '../../components/ui';
import { fleetApi, type MissionState, type TicketRow } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { optionWords, raiseWords, silence, ticketWords } from './alertWords';
import { AgentLink } from './AgentLink';
import { askBefore } from './askWords';
import { since } from './fleetWords';
import { AskFirst } from './MissionControls';
import { SayBox } from './SayBox';
import { useAct } from './useAct';

/** Between its first sentence and its last a failure holds what git or a check wrote, and at the end the command to type. */
function Question({ ticket: { kind, about, question } }: { ticket: TicketRow }) {
  const lines = question.split('\n');
  if (kind !== 'final' || about !== 'own' || !lines.at(-1)!.startsWith('git ')) return <p className="fleet-ticket-question">{question}</p>;
  return <div className="fleet-ticket-question"><p>{lines[0]}</p><pre>{lines.slice(1, -2).join('\n')}</pre><p>{lines.at(-2)}</p><pre>{lines.at(-1)}</pre></div>;
}

/**
 * main: the first card. Only one filled button and, where there are options, one empty field may ask for the eye. A
 * button is filled only where one answer is the way on: among real choices it would look like advice.
 */
export function TicketCard({ mission, ticket, now, main, onPick }: { mission: MissionState; ticket: TicketRow; now: number; main: boolean; onPick(id: string): void }) {
  const { t, locale } = useI18n();
  const { busy, act } = useAct();
  const [sent, setSent] = useState(false);
  const [own, setOwn] = useState(false);
  const field = ticket.kind === 'question' && (main || own || !ticket.options.length);
  const answer = async (text: string) => {
    const taken = await act(() => fleetApi.answer(mission.id, ticket.id, text));
    setSent(taken);
    return taken;
  };
  const waiting = busy || sent;
  const about = t(...ticketWords(ticket, mission.pauses[ticket.about ?? '']));
  const receiptId = ticket.about ? mission.candidates[ticket.about]?.receiptId : null;
  return <div className="gate-wrap fleet-ticket" data-ticket={ticket.id}>
    <section className="decision-card sm" aria-label={about}>
      <div className="decision-in">
        <header>
          <Status kind="you">{ticket.kind === 'question' && ticket.agentId
            ? <><AgentLink mission={mission} id={ticket.agentId} onPick={onPick} quoted />{t('', ' ')}{about}</>
            : about}</Status>
          <time dateTime={ticket.at}>{since(ticket.at, now, locale)}</time>
        </header>
        <Question ticket={ticket} />
        {receiptId ? <a className="anchor-link" href={fleetApi.receiptUrl(mission.id, receiptId)} target="_blank" rel="noreferrer">{t('看测试收据', 'See the test receipt')}</a> : null}
        {ticket.options.length ? <div className="fleet-options">
          {ticket.options.map((option, index) => {
            const look = `btn gate${main && index === 0 && (ticket.kind === 'final' || ticket.kind === 'runner') ? '' : ' outline'}`;
            const ask = askBefore(mission, ticket, option);
            if (ask) return <AskFirst key={option} ask={ask} buttonClassName={look} disabled={waiting} onYes={() => answer(option)} />;
            const words = ticket.kind === 'budget' && option === 'raise' ? raiseWords(mission, ticket.about, now) : optionWords(ticket, option);
            return words ? <button key={option} type="button" disabled={waiting} className={look} onClick={() => void answer(option)}>{t(...words)}</button> : null;
          })}
          {ticket.kind === 'question' && !field ? <button type="button" className="btn-reset fleet-act" onClick={() => setOwn(true)}>{t('自己写', 'My own words')}</button> : null}
        </div> : null}
        {field ? <SayBox focus={own} label={t('你的回答', 'Your answer')} placeholder={ticket.options.length ? t('或者自己写…', 'Or in your own words…') : t('写下你的回答…', 'Write your answer…')} button={t('回答', 'Answer')} disabled={waiting} onSend={answer} /> : null}
        <small className="fleet-silence">{t(...silence(ticket, mission, now))}</small>
      </div>
    </section>
  </div>;
}
