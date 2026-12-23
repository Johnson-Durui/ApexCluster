import type { ModelSpec } from '../providers/types.js';
import { resolveSeat, type ApiChatBinding, type ModelBinding, type Roster, type SeatChange } from './roster.js';

const price = (model: ModelSpec) => Math.log(model.pricing?.outputPerMTok ?? 1);

/**
 * The shipped team names models of three vendors, so it could not even greet somebody with the key of one. Its seats stay,
 * and where the model does not work on this computer, the working model that is closest in price sits down: price is the
 * only measure of class in the registry. This is settled when the server starts, before a chat exists, and the page names
 * every change. A team that the owner wrote down is an order and must not come through here.
 */
export function fillSeats(api: ApiChatBinding): ApiChatBinding {
  const changes: SeatChange[] = [];
  const seats: Roster['seats'] = api.roster.seats.map(seat => {
    const works = (binding: ModelBinding) => api.resolveDriver({ ...resolveSeat(api.roster, seat.id)!, binding }).capability.available;
    if (Object.values(seat.bindings).every(works)) return seat;
    const working = [...api.registry.values()].filter(model => works({ model: model.id, effort: model.efforts[0]!, delegation: 'none' }));
    if (!working.length) return seat;
    const fill = (binding: ModelBinding): ModelBinding => {
      if (works(binding)) return binding;
      const wanted = api.registry.get(binding.model)!;
      const distance = (model: ModelSpec) => Math.abs(price(model) - price(wanted));
      const model = working.reduce((best, next) => {
        const gain = distance(best) - distance(next);
        return gain > 1e-9 || (gain > -1e-9 && price(next) < price(best)) ? next : best;
      });
      const effort = wanted.efforts.slice(0, wanted.efforts.indexOf(binding.effort) + 1).findLast(level => model.efforts.includes(level));
      return { ...binding, model: model.id, effort: effort ?? model.efforts[0]! };
    };
    const bindings = { ...seat.bindings, default: fill(seat.bindings.default) };
    for (const [phase, binding] of Object.entries(seat.bindings)) Object.assign(bindings, { [phase]: fill(binding) });
    changes.push({ seatId: seat.id, from: seat.bindings.default.model, to: bindings.default.model });
    // The stand-in may come from the same vendor as the others.
    return { ...seat, bindings, strengths: seat.strengths.replace('跨家族', '') };
  });
  return changes.length ? { ...api, roster: { ...api.roster, seats }, seatChanges: changes } : api;
}
