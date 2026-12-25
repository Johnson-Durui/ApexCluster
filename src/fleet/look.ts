/** The look that a model of another family takes at a change: who does it, and out of whose budget. */
import { CHECK_TOKENS } from './policy.js';
import { left } from './state.js';
import type { AgentRow, MissionState, Seat } from './types.js';

/** What one look may cost at most. */
const MOST_TOKENS = 100_000;

export interface Look { seat: Seat; payer: AgentRow; tokens: number; usd: number | null }

/**
 * The parent of the author pays, or the next one above that can. It keeps half of what it has: other changes have to be
 * looked at in the meantime, and it still needs something itself. What a look does not use comes back.
 */
export function lookAt(state: MissionState, author: AgentRow): Look | { missing: 'model' | 'budget' } {
  const { checker, lead, manager, worker } = state.profile;
  const seat = [checker, lead, manager, worker].find(({ family }) => family !== author.seat.family);
  if (!seat) return { missing: 'model' };
  for (let payer = state.agents[author.parentId!]; payer; payer = state.agents[payer.parentId ?? '']) {
    const room = left(state, payer.id);
    if (room.tokens < CHECK_TOKENS || room.agents < 1 || room.usd === 0) continue;
    const tokens = Math.min(MOST_TOKENS, Math.max(CHECK_TOKENS, Math.floor(room.tokens / 2)));
    return { seat, payer, tokens, usd: room.usd === null ? null : room.usd * tokens / room.tokens };
  }
  return { missing: 'budget' };
}
