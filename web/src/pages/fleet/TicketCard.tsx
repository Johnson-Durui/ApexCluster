// One decision that is the person's to make, answered where it stands, and what happens without an answer.
import { useState } from 'react';
import { Status } from '../../components/ui';
import { fleetApi, type MissionState, type TicketRow } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { optionWords, silence, ticketWords } from './alertWords';
import { AgentLink } from './AgentLink';
import { since } from './fleetWords';
import { SayBox } from './SayBox';
import { useAct } from './useAct';

/** main: the first card. Only one filled button and, where there are options, one empty field may ask for the eye. */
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
            ? <><AgentLink mission={mission} id={ticket.agentId} onPick={onPick} /> {about}</>
            : about}</Status>
          <time dateTime={ticket.at}>{since(ticket.at, now, locale)}</time>
        </header>
        <p className="fleet-ticket-question">{ticket.question}</p>
        {receiptId ? <a className="anchor-link" href={fleetApi.receiptUrl(mission.id, receiptId)} target="_blank" rel="noreferrer">{t('看收据', 'See the receipt')}</a> : null}
        {ticket.options.length ? <div className="fleet-options">
          {ticket.options.map((option, index) => <button key={option} type="button" disabled={waiting} className={`btn gate${main && index === 0 ? '' : ' outline'}`} onClick={() => void answer(option)}>{t(...optionWords(ticket, option))}</button>)}
          {ticket.kind === 'question' && !field ? <button type="button" className="btn-reset fleet-act" onClick={() => setOwn(true)}>{t('自己写', 'My own words')}</button> : null}
        </div> : null}
        {field ? <SayBox focus={own} label={t('你的回答', 'Your answer')} placeholder={ticket.options.length ? t('或者自己写…', 'Or in your own words…') : t('写下你的回答…', 'Write your answer…')} button={t('回答', 'Answer')} disabled={waiting} onSend={answer} /> : null}
        <small className="fleet-silence">{t(...silence(ticket, now))}</small>
      </div>
    </section>
  </div>;
}
