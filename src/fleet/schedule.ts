/** Who gets the next free place, and whether there is money for it. */
import type { AgentRow, MissionState } from './types.js';
import type { Trace } from './ledger.js';
import { branchOf, left, workedMs } from './state.js';

/** An agent with less than this cannot even say what it has done. */
export const LAST_WORDS = 8_000;
export const MAX_OUTPUT = 16_000;
/** After this many starts elsewhere a branch comes first, whatever kind of work the others have. */
const OVERDUE = 40;

/** Work that came back goes first: others wait for it. Then crews whose people are done, then new work. */
function urgency(agent: AgentRow, answers: ReadonlySet<string>): number {
  const back = agent.notices.some(notice => ['returned', 'gate', 'owner', 'default'].includes(notice.kind));
  if (back || agent.unread.some(id => answers.has(id))) return 0;
  return agent.steps > 0 && agent.children.length ? 1 : 2;
}

/** Remembers when each branch was served last, so that a large one cannot starve a small one. */
export class Turns {
  private readonly served = new Map<string, number>();
  private count = 0;

  next(state: MissionState, may: (agent: AgentRow) => boolean): AgentRow | null {
    let best: { agent: AgentRow; order: number[] } | null = null;
    // Collected once. Looking through the messages for each of a thousand agents would hold up everything else.
    const answers = new Set(state.messages.filter(row => row.kind === 'answer').map(row => row.id));
    for (const id of state.order) {
      const agent = state.agents[id]!;
      if (agent.status !== 'ready' || !may(agent)) continue;
      const served = this.served.get(branchOf(state, id)) ?? 0;
      const order = [this.count - served > OVERDUE ? 0 : 1, urgency(agent, answers), served];
      if (!best || isBefore(order, best.order)) best = { agent, order };
    }
    return best?.agent ?? null;
  }

  took(state: MissionState, id: string): void { this.served.set(branchOf(state, id), ++this.count); }
}

function isBefore(a: number[], b: number[]): boolean {
  const at = a.findIndex((value, index) => value !== b[index]);
  return at >= 0 && a[at]! < b[at]!;
}

/** What an agent has come to the end of. */
export type Means = 'budget' | 'steps' | 'finish';
export type Purse = { kind: 'enough' } | { kind: 'last' | 'empty'; why: Means };

/**
 * May this agent make a step with a prompt of this length? `last`: only one more, to hand in what it has.
 *
 * What a mission may still use after "finish", whatever its agents say: everybody who is alive, and every checker of a
 * change that is handed in, makes at most two more steps, the second one only when the first brought no answer, and
 * none of them may use more than FINISH_TOKENS. A command line program cannot be asked in the middle of a step, so for
 * those only the number of steps is certain.
 */
export function purse(state: MissionState, id: string, promptBytes: number, { wrapUps, answered }: Pick<Trace, 'wrapUps' | 'answered'>): Purse {
  const agent = state.agents[id]!;
  if (agent.spent.steps >= state.limits.steps) return { kind: 'empty', why: 'steps' };
  if (state.status === 'finishing') return { kind: wrapUps === 0 || (wrapUps === 1 && !answered) ? 'last' : 'empty', why: 'finish' };
  const { tokens, usd } = left(state, id);
  const { totals } = state;
  const price = totals.tokens ? totals.usd / totals.tokens : 0;
  if (tokens < LAST_WORDS || (usd !== null && (usd <= 0 || usd < LAST_WORDS * price))) return { kind: 'empty', why: 'budget' };
  if (hasOneStep(state, agent)) return { kind: 'last', why: 'steps' };
  // One that was told to wrap up does so, unless its budget has been raised since.
  const warned = agent.notices.some(notice => notice.kind === 'budget');
  const need = (promptBytes / 3 + MAX_OUTPUT) * (warned ? 4 : 1);
  return tokens < need || (usd !== null && usd < need * price) ? { kind: 'last', why: 'budget' } : { kind: 'enough' };
}

/** The next step of this agent is its last one, whatever its budget is. */
export const hasOneStep = ({ status, limits }: MissionState, { spent }: AgentRow): boolean => status === 'finishing' || spent.steps + 1 >= limits.steps;

/** Which limit of the whole mission has been reached. */
export function reachedLimit(state: MissionState, now: number): 'tokens' | 'usd' | 'minutes' | null {
  const { limits, totals } = state;
  if (totals.tokens >= limits.tokens) return 'tokens';
  if (limits.usd !== null && totals.usd >= limits.usd) return 'usd';
  return workedMs(state, now) >= limits.minutes * 60_000 ? 'minutes' : null;
}
