/** dead-launches and unknown-exit: the program an agent runs in does not start, or does not end. */
import { RUNNER_FAILURES } from '../contracts.js';
import type { RunnerKind } from '../types.js';
import type { Monitor } from './monitor.js';

const IN_A_ROW = 4;
/** These have a reason that a person already sees, or were ended on purpose. */
const EXPLAINED: readonly string[] = [...RUNNER_FAILURES, 'cancelled', 'budget'];

export function launches(): Monitor {
  const dead = new Map<RunnerKind, number>();
  return {
    'step.ended'({ id, agentId, status, usage, outputRef, failure, exitConfirmed }, { state, raise }) {
      const runner = state.agents[agentId]?.seat.runner;
      if (!runner) return;
      if (!exitConfirmed) raise({ kind: 'unknown-exit', level: 'act', key: `unknown-exit:${id}`, agentIds: [agentId], args: { tool: runner } });
      if (status === 'cancelled' || (failure && EXPLAINED.includes(failure.kind))) return;
      if (usage || outputRef) {
        dead.set(runner, 0);
        return;
      }
      const count = (dead.get(runner) ?? 0) + 1;
      dead.set(runner, count);
      if (count >= IN_A_ROW) raise({ kind: 'dead-launches', level: 'look', key: `dead-launches:${runner}`, agentIds: [agentId], args: { tool: runner, count } });
    },
  };
}
