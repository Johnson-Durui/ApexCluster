// Is it going well? One answer from the facts of the program, worst thing first. Nothing here reads what an agent says.
import { ENDED, OVER, type AgentStatus, type MissionState, type MissionStatus } from '../../../../src/fleet/types';
import { MISSION_WORDS, openTickets, pausedName, type StateWords } from './fleetWords';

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

/** Fewer failures than this say nothing about the whole. */
const FEW = 3;

export function pulseOf(state: MissionState, counts: AgentCounts = countAgents(state)): StateWords {
  if (state.status !== 'running') return MISSION_WORDS[state.status];
  const still = counts.running === 0;
  const paused = Object.values(state.pauses).map(pausedName);
  const names = [paused.map(name => name[0]).join('、'), paused.map(name => name[1]).join(', ')] as const;
  if (still && paused.length) return { kind: 'block', words: [`停着，${names[0]} 用不了`, `Stands still without ${names[1]}`] };
  // Nobody works, but the program does: what these checks let through is what others may be waiting for.
  if (still && Object.values(state.candidates).some(item => item.state === 'queued' || item.state === 'testing')) return { kind: 'run', words: ['正在跑检查', 'Running the checks'] };
  if (still && !counts.ready && openTickets(state).some(ticket => ticket.blocking)) return { kind: 'you', words: ['停着，等你回答', 'Waits for your answer'] };
  if (Object.values(state.alerts).some(alert => alert.level === 'act' && !alert.closed)) return { kind: 'block', words: ['有异常，要你看一眼', 'Something is odd'] };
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
