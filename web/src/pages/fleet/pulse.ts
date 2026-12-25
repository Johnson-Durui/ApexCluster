// Is it going well? One answer from the facts of the program, worst thing first. Nothing here reads what an agent says.
import { ENDED, OVER, type AgentStatus, type MissionState, type MissionStatus, type ReportRow } from '../../../../src/fleet/types';
import { loudAlerts } from './fleetModel';
import { grouped, many, MISSION_WORDS, openTickets, OUTCOME_WORDS, pausedName, type Pair, type StateWords } from './fleetWords';

export type AgentCounts = Record<AgentStatus, number>;

export function countAgents(state: MissionState): AgentCounts {
  const counts: AgentCounts = { ready: 0, running: 0, waiting: 0, done: 0, failed: 0, stopped: 0 };
  for (const id of state.order) {
    const row = state.agents[id];
    if (row) counts[row.status] += 1;
  }
  return counts;
}

/** When the program has died, its agents are still written down as running, but nobody works. */
export const atWork = (status: MissionStatus, running: number): number => status === 'interrupted' ? 0 : running;

/** How many are at it, said as it is: a pause lets a step that runs come to its end, and the end of the program cuts it off. */
export function workWords(status: MissionStatus, running: number): Pair {
  const count = grouped(running);
  if (status === 'interrupted') return [`${count} 个停在半路`, `${count} cut off`];
  if (status === 'paused') return [`${count} 个做完手上这步就停`, `${count} finishing ${running === 1 ? 'its' : 'their'} current step`];
  return [`${count} 个在做`, `${count} at work`];
}

interface Standing {
  status: MissionStatus;
  running: number;
  /** What the lead says of the whole. A list that does not know it leaves it out. */
  outcome?: ReportRow['outcome'] | null;
}
/** The state of a mission, for the title bar, the band and the list. A step that still runs costs money, so that is no pause yet. */
export function missionWords({ status, running, outcome }: Standing): StateWords {
  if (status === 'paused' && running) return { kind: 'stop', words: ['正在暂停', 'Pausing'] };
  return status === 'finished' && outcome ? OUTCOME_WORDS[outcome] : MISSION_WORDS[status];
}
/** The same for one open mission, with the number of those that failed: "finished" alone would hide them. */
export function headline(state: MissionState, counts: AgentCounts = countAgents(state)): StateWords {
  const found = missionWords({ status: state.status, running: counts.running, outcome: state.agents[state.order[0] ?? '']?.report?.outcome });
  return found.kind === 'ok' && counts.failed ? { kind: 'ok', words: [`做完了，${counts.failed} 个没做成`, `Finished, ${counts.failed} failed`] } : found;
}

type Halt = Pick<MissionState, 'status' | 'why'>;
/** The limit stopped it. Going on would stop at the same limit; a higher one lets it go on by itself. */
export const atLimit = ({ status, why }: Halt): boolean => status === 'paused' && why === 'budget';

/** The same in the few words of a cell, where no question is open. */
export const PRESS_GO_ON: Pair = ['等你按「继续」', 'Press “Go on”'];
/** What the person has to do before anything goes on. null: it goes on by itself. */
export function standstill({ status, why }: Halt): Pair | null {
  if (atLimit({ status, why })) return ['任务停着，先定好上限才会接着做', 'Nothing moves until you settle the limit'];
  // A question about a model that is paused has a button of the same name in Chinese, and that one lets no mission go on.
  return status === 'paused' || status === 'interrupted' ? ['任务停着，按最上面的「继续」才会接着做', 'Nothing moves until you press “Go on” at the top'] : null;
}

/** Each of the three limits stops a mission. The one that is nearest, how much of it is used, and what it is called. */
export function nearestLimit({ totals, limits, activeMs }: Pick<MissionState, 'totals' | 'limits' | 'activeMs'>): { share: number; words: Pair } {
  const shares: [share: number, zh: string, en: string][] = [
    // Beside a number of tokens the word is there already.
    totals.usd > 0 ? [totals.tokens / limits.tokens, 'token 上限', 'token limit'] : [totals.tokens / limits.tokens, '上限', 'the limit'],
    [limits.usd ? totals.usd / limits.usd : 0, `$${limits.usd} 上限`, `$${limits.usd} limit`],
    [activeMs / 60_000 / limits.minutes, '时间上限', 'time limit'],
  ];
  const [share, zh, en] = shares.reduce((most, next) => next[0] > most[0] ? next : most);
  const part = `${Math.round(share * 100)}%`;
  return { share, words: [`${zh}的 ${part}`, `${part} of ${en}`] };
}

/** Fewer failures than this say nothing about the whole. */
const FEW = 3;

export function pulseOf(state: MissionState, counts: AgentCounts = countAgents(state)): StateWords {
  // The title bar says that it was interrupted, so here is room for why.
  if (state.status === 'interrupted') return { kind: 'block', words: state.why ? ['程序出错，停着', 'The program failed'] : ['程序关过，停着', 'The program was closed'] };
  if (state.status !== 'running') return headline(state, counts);
  const still = counts.running === 0;
  const paused = Object.values(state.pauses).map(pausedName);
  const names = [paused.map(name => name[0]).join('、'), paused.map(name => name[1]).join(', ')] as const;
  if (still && paused.length) return { kind: 'block', words: [`停着，${names[0]} 用不了`, `Stands still without ${names[1]}`] };
  // Nobody works, but the program does: what these checks let through is what others may be waiting for.
  if (still && Object.values(state.candidates).some(item => item.state === 'queued' || item.state === 'testing')) return { kind: 'run', words: ['正在跑检查', 'Running the checks'] };
  if (still && !counts.ready && openTickets(state).some(ticket => ticket.blocking)) return { kind: 'you', words: ['停着，等你回答', 'Waits for your answer'] };
  const loud = loudAlerts(state.alerts);
  // The number of the tab that opens with a click on these words.
  if (loud.some(alert => alert.level === 'act')) return { kind: 'block', words: [`有 ${loud.length} 条告警要看`, `${many(loud.length, 'alert')} to look at`] };
  const ended = ENDED.reduce((sum, status) => sum + counts[status], 0);
  if (counts.failed >= FEW && counts.failed * 4 > ended) return { kind: 'err', words: ['失败的偏多', 'Many are failing'] };
  // The lead is done, and the mission ends when the reader has seen the last lines.
  if (still && state.reading.open && state.agents[state.order[0] ?? '']?.status === 'done') return { kind: 'run', words: ['快好了，在读最后的消息', 'Nearly done, reading the last lines'] };
  if (still) return { kind: 'queue', words: ['在排队', 'Waits for its turn'] };
  if (paused.length) return { kind: 'stop', words: [`${names[0]} 停着，别的照常`, `Goes on without ${names[1]}`] };
  return { kind: 'run', words: ['正常进行', 'Going well'] };
}

/**
 * Something is in the branch of the mission and not in that of the person, by the same rule as on the server. Once
 * something was brought in, taking it back is a change that is missing there too.
 */
export const canPromote = ({ workspace, promoted, totals }: Pick<MissionState, 'workspace' | 'promoted' | 'totals'>): boolean =>
  (totals.landed > 0 || !!promoted) && workspace?.tip !== (promoted?.commit ?? workspace?.base);

export const isOver = (state: Pick<MissionState, 'status'>): boolean => OVER.includes(state.status);
