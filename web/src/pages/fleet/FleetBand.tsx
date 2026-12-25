// Four answers on one line: who waits for me, is it going well, what did it achieve, what does it cost.
import type { ReactNode } from 'react';
import { costsNothing } from '../../../../src/fleet/state';
import { STATUS_GLYPH, type StatusKind } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import type { MissionState } from '../../lib/fleet-api';
import { FOR_REAL, grouped, many, ON_THE_WAY, openTickets, ownBranch, since, span, spent } from './fleetWords';
import { atLimit, canPromote, countAgents, isOver, nearestLimit, PRESS_GO_ON, pulseOf, standstill, workWords, type AgentCounts } from './pulse';

/** "about" is no part of the number, so it does not stand as large as one. */
export function Figure({ value }: { value: ReactNode }) {
  const [, rough, figure] = (typeof value === 'string' && /^(约 |about )(.+)$/.exec(value)) || [];
  return rough ? <><span className="fleet-rough">{rough}</span>{figure}</> : value;
}

export function BandCell({ value, word, note, kind, tone, children }: { value?: ReactNode; word: string; note?: string | string[]; kind?: StatusKind; tone?: 'you' | 'bad' | 'quiet'; children?: ReactNode }) {
  return <div className={`fleet-cell${tone ? ` is-${tone}` : ''}`}>
    {value === undefined ? null : <b className="fleet-num numeral"><Figure value={value} /></b>}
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
  const still = standstill(mission);
  const total = mission.order.length;
  // It costs a step more, so whoever goes on should know it.
  const again = mission.status === 'interrupted' ? t('，那一步要重做', ', with a step to redo') : '';
  const agents = [
    t(`${grouped(total)} 个成员`, many(total, 'agent')),
    over || (still && !counts.running) ? '' : t(...workWords(mission.status, counts.running)) + again,
    t(`${grouped(counts.done)} 个做完`, `${grouped(counts.done)} done`),
    // "Finished" names them itself.
    counts.failed && pulse.kind !== 'ok' ? t(`${counts.failed} 个没做成`, `${counts.failed} failed`) : '',
  ];

  const candidates = Object.values(mission.candidates);
  const onTheWay = candidates.filter(item => ON_THE_WAY.includes(item.state)).length;
  const checked = mission.checks.length > 0 || candidates.some(item => item.state === 'checking');
  const checking = !checked ? t(`${onTheWay} 处在排队`, `${onTheWay} in line`)
    : mission.status === 'interrupted' ? t(`${onTheWay} 处还没查完`, `${onTheWay} not checked yet`) : t(`${onTheWay} 处在检查`, `${onTheWay} being checked`);
  // Ready means landed in the branch of the mission. Whoever reads that has to see here whether it is in his own.
  const [zh, en] = ownBranch(mission);
  const inMine = !canPromote(mission) ? mission.promoted ? t(`已经进${zh}`.trim(), `in ${en}`) : ''
    : mission.promoted ? t(`${zh}还没跟上`.trim(), `${en} is behind`) : t(`还没进${zh}`.trim(), `not in ${en} yet`);
  const writes = candidates.length > 0 || !!mission.workspace?.base;
  const reports = mission.order.filter(id => mission.agents[id]?.report).length;
  const achieved = writes
    ? [inMine, onTheWay ? checking : '']
    : [t('只读，没有改文件', 'Read only, no files changed')];

  const cost = spent(mission.totals, locale);
  const { share, words: limit } = nearestLimit(mission);
  const worked = span(mission.activeMs, locale);
  const example = costsNothing(mission);
  const spending = [t(...limit), t(`做了${apart(worked)}`, `${worked} of work`)];

  return <section className="fleet-band" aria-label={t('任务概况', 'The mission at a glance')}>
    <button type="button" className="btn-reset fleet-band-open" onClick={() => onOpen('you')}>
      {still && !oldest && !atLimit(mission) ? <BandCell kind="you" tone="you" word={t(...PRESS_GO_ON)} /> : <BandCell value={tickets.length} kind={tickets.length ? 'you' : undefined} tone={tickets.length ? 'you' : 'quiet'} word={t('等你处理', 'Waiting for you')}
        note={!oldest ? t(...still ?? ['没有事等你', 'Nothing right now']) : tickets.length === 1 ? t(`等了${apart(since(oldest, now, locale))}`, `for ${since(oldest, now, locale)}`) : t(`最久的等了${apart(since(oldest, now, locale))}`, `the oldest for ${since(oldest, now, locale)}`)} />}
    </button>
    <button type="button" className="btn-reset fleet-band-open" onClick={() => onOpen('alerts')}>
      <BandCell kind={pulse.kind} word={t(...pulse.words)} note={agents}><Progress counts={counts} total={Math.max(1, total)} /></BandCell>
    </button>
    <button type="button" className="btn-reset fleet-band-open" onClick={() => onOpen('landed')}>
      <BandCell value={writes ? mission.totals.landed : reports} word={writes ? t('处改动做好了', mission.totals.landed === 1 ? 'change ready' : 'changes ready') : t('份结果', reports === 1 ? 'result' : 'results')} note={achieved} />
    </button>
    <BandCell value={cost.value} tone={example ? 'quiet' : share >= 0.9 && !over ? 'bad' : undefined} word={cost.unit || (example ? t(...FOR_REAL) : t('花费', 'spent'))} note={spending} />
  </section>;
}
