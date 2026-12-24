// Four answers on one line: who waits for me, is it going well, what did it achieve, what does it cost.
import type { ReactNode } from 'react';
import { STATUS_GLYPH, type StatusKind } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import type { MissionState } from '../../lib/fleet-api';
import { grouped, many, openTickets, since, span, spent } from './fleetWords';
import { canPromote, countAgents, isOver, pulseOf, type AgentCounts } from './pulse';

export function BandCell({ value, word, note, kind, tone, children }: { value?: ReactNode; word: string; note?: string | string[]; kind?: StatusKind; tone?: 'you' | 'bad' | 'quiet'; children?: ReactNode }) {
  return <div className={`fleet-cell${tone ? ` is-${tone}` : ''}`}>
    {value === undefined ? null : <b className="fleet-num numeral">{value}</b>}
    <div className="fleet-cell-words">
      <strong>{kind ? <i className={`st ${kind}`} aria-hidden="true">{STATUS_GLYPH[kind]}</i> : null}{word}</strong>
      {note ? <small>{[note].flat().filter(Boolean).map(part => <span key={part}>{part}</span>)}</small> : null}
    </div>
    {children}
  </div>;
}

/** In Chinese a number keeps a gap to the sign before it, a word does not. */
const apart = (words: string): string => /^\d/.test(words) ? ` ${words}` : words;

/** The whole mission as one thin line: done, failed, at work, and what is still to come. */
function Progress({ counts, total }: { counts: AgentCounts; total: number }) {
  const parts: [string, number][] = [['ok', counts.done], ['err', counts.failed], ['stop', counts.stopped], ['run', counts.running], ['wait', counts.waiting + counts.ready]];
  return <div className="fleet-progress" aria-hidden="true">
    {parts.map(([name, count]) => count ? <i key={name} data-part={name} style={{ flexGrow: count / total }} /> : null)}
  </div>;
}

export function FleetBand({ mission, now, onOpen }: { mission: MissionState; now: number; onOpen(tab: 'you' | 'alerts' | 'landed'): void }) {
  const { t, locale } = useI18n();
  const tickets = openTickets(mission);
  const oldest = tickets.reduce<string | null>((found, ticket) => found === null || ticket.at < found ? ticket.at : found, null);
  const counts = countAgents(mission);
  const pulse = pulseOf(mission, counts);
  const over = isOver(mission);
  const total = mission.order.length;
  const agents = [
    t(`${grouped(total)} 个成员`, many(total, 'agent')),
    over ? '' : mission.status === 'interrupted' ? t(`${counts.running} 个停在半路`, `${counts.running} cut off`) : t(`${counts.running} 个在做`, `${counts.running} at work`),
    t(`${grouped(counts.done)} 个做完`, `${grouped(counts.done)} done`),
    counts.failed ? t(`${counts.failed} 个没做成`, `${counts.failed} failed`) : '',
  ];

  const candidates = Object.values(mission.candidates);
  const onTheWay = candidates.filter(item => item.state === 'checking' || item.state === 'queued' || item.state === 'testing').length;
  const writes = candidates.length > 0 || !!mission.workspace?.base;
  const reports = mission.order.filter(id => mission.agents[id]?.report).length;
  const achieved = writes
    ? [onTheWay ? t(`${onTheWay} 处在检查`, `${onTheWay} being checked`) : '', mission.totals.returned ? t(`退回过 ${mission.totals.returned} 次`, `${mission.totals.returned} sent back`) : '', mission.promoted && !canPromote(mission) ? t('已经进你的分支', 'in your branch') : '']
    : [t('只读，没有改文件', 'Read only, no files changed')];

  const cost = spent(mission.totals, locale);
  const { limits, totals } = mission;
  const share = Math.max(totals.tokens / limits.tokens, limits.usd ? totals.usd / limits.usd : 0);
  const spending = [
    t(`上限的 ${Math.round(share * 100)}%`, `${Math.round(share * 100)}% of the limit`),
    span(mission.activeMs, locale),
  ];

  return <section className="fleet-band" aria-label={t('任务概况', 'The mission at a glance')}>
    <button type="button" className="btn-reset fleet-band-open" onClick={() => onOpen('you')}>
      <BandCell value={tickets.length} kind={tickets.length ? 'you' : undefined} tone={tickets.length ? 'you' : 'quiet'} word={t('等你处理', 'Waiting for you')}
        note={!oldest ? t('没有事等你', 'Nothing right now') : tickets.length === 1 ? t(`等了${apart(since(oldest, now, locale))}`, `for ${since(oldest, now, locale)}`) : t(`最久的等了${apart(since(oldest, now, locale))}`, `the oldest for ${since(oldest, now, locale)}`)} />
    </button>
    <button type="button" className="btn-reset fleet-band-open" onClick={() => onOpen('alerts')}>
      <BandCell kind={pulse.kind} word={t(...pulse.words)} note={agents}><Progress counts={counts} total={Math.max(1, total)} /></BandCell>
    </button>
    <button type="button" className="btn-reset fleet-band-open" onClick={() => onOpen('landed')}>
      <BandCell value={writes ? mission.totals.landed : reports} word={writes ? t('处改动已落地', mission.totals.landed === 1 ? 'change landed' : 'changes landed') : t('份结果', reports === 1 ? 'result' : 'results')} note={achieved} />
    </button>
    <BandCell value={cost.value} tone={share >= 0.9 && !over ? 'bad' : undefined} word={cost.unit || t('花费', 'spent')} note={spending} />
  </section>;
}
