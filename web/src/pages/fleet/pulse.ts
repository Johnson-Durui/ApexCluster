// Is it going well? One answer from the facts of the program, worst thing first. Nothing here reads what an agent says.
import { ENDED, OVER, type AgentStatus, type MissionState, type MissionStatus } from '../../../../src/fleet/types';
import { MISSION_WORDS, openTickets, type StateWords } from './fleetWords';

export interface Pulse extends StateWords { tone: 'calm' | 'you' | 'bad' }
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

export function pulseOf(state: MissionState, counts: AgentCounts = countAgents(state)): Pulse {
  if (state.status !== 'running') {
    const tone = state.status === 'failed' || state.status === 'interrupted' ? 'bad' : 'calm';
    return { ...MISSION_WORDS[state.status], tone };
  }
  const still = counts.running === 0;
  if (still && Object.keys(state.pauses).length) return { kind: 'block', words: ['停着，模型用不了', 'No model to work with'], tone: 'bad' };
  if (still && !counts.ready && openTickets(state).some(ticket => ticket.blocking)) return { kind: 'you', words: ['停着，等你回答', 'Waits for your answer'], tone: 'you' };
  if (Object.values(state.alerts).some(alert => alert.level === 'act' && !alert.closed)) return { kind: 'block', words: ['有异常，要你看一眼', 'Something is odd'], tone: 'bad' };
  const ended = ENDED.reduce((sum, status) => sum + counts[status], 0);
  if (counts.failed >= FEW && counts.failed * 4 > ended) return { kind: 'err', words: ['失败的偏多', 'Many are failing'], tone: 'bad' };
  if (still) return { kind: 'queue', words: ['在排队', 'Waits for its turn'], tone: 'calm' };
  return { kind: 'run', words: ['正常进行', 'Going well'], tone: 'calm' };
}

export const isOver = (state: Pick<MissionState, 'status'>): boolean => OVER.includes(state.status);
