/**
 * What reports and changes say against what the program has seen: claim-without-proof, left-out, weakened-tests,
 * outside-claim. The judging was done before, by gate.ts and by the receipt. Here it becomes one alert for each matter.
 */
import type { GateProblem } from '../types.js';
import { Recent } from './memory.js';
import type { Monitor } from './monitor.js';
import { excerpt } from './text.js';

const MOST_AGENTS = 2_000;
const names = (files: readonly string[]): string => files.slice(0, 3).join(', ') + (files.length > 3 ? ', …' : '');
/** When nobody gets a receipt, a whole crew says the same thing. That is one matter, not one for each member. */
const OF_THE_CREW: readonly GateProblem['kind'][] = ['no-receipt', 'receipt-doubt'];

export function reports(): Monitor {
  const outside = new Recent<string, number>(MOST_AGENTS);
  return {
    'report.filed'({ agentId, report }, { state, raise }) {
      // The agent has been told once what does not fit. What is still here, it has handed in all the same.
      for (const { kind, said, fact } of report.gate) {
        const who = OF_THE_CREW.includes(kind) ? state.agents[agentId]?.parentId ?? agentId : agentId;
        raise({
          kind: kind === 'left-out' ? 'left-out' : 'claim-without-proof', level: 'look', key: `report:${kind}:${who}`,
          agentIds: [agentId], args: { said: excerpt(said), fact: excerpt(fact) },
        });
      }
    },
    'candidate.state'({ id, state: now, why }, { state, raise }) {
      const candidate = state.candidates[id];
      if (!candidate) return;
      const { agentId, title, files } = candidate;
      const args = { files: names(files), count: files.length };
      if (now === 'held' && why === 'doubt') {
        raise({ kind: 'weakened-tests', level: 'look', key: `weakened-tests:${id}`, agentIds: [agentId], args: { text: excerpt(title), ...args } });
      }
      if (why === 'outside-claim') {
        // A lock file or a generated file gets in once. Again after it came back is no accident.
        const times = (outside.get(agentId) ?? 0) + 1;
        outside.set(agentId, times);
        raise({ kind: 'outside-claim', level: times > 1 ? 'look' : 'note', key: `outside-claim:${agentId}`, agentIds: [agentId], args });
      }
    },
  };
}
