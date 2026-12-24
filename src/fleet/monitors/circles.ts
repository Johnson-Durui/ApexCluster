/**
 * wait-circle: agents that wait for each other, so that none of them can ever go on.
 *
 * First everybody is taken out who can still move, or who waits for somebody who can. Whoever is left is stuck, and
 * among those a circle is looked for. So a long chain of waiting is not mistaken for one.
 */
import type { AgentRow, MissionState } from '../types.js';
import { Recent } from './memory.js';
import type { Monitor } from './monitor.js';

/** A question that has just arrived wakes its reader in a moment. */
const SETTLED_MS = 30_000;

export function circles(): Monitor {
  const reported = new Recent<string, true>(500);
  return {
    tick(state, now, raise) {
      if (state.status !== 'running') return;
      for (const circle of findCircles(state)) {
        const members = circle.map(id => state.agents[id]!);
        if (members.some(({ wait }) => now - Date.parse(wait!.since) < SETTLED_MS)) continue;
        const key = `wait-circle:${[...circle].sort().join('+')}`;
        if (reported.get(key)) continue;
        reported.set(key, true);
        const ends = members.flatMap(({ wait }) => wait!.until === null ? [] : [Date.parse(wait!.until)]);
        const minutes = ends.length ? Math.max(0, Math.ceil((Math.min(...ends) - now) / 60_000)) : null;
        // A question has a date on which its asker goes on without an answer. Without one, only a person can help.
        raise({ kind: 'wait-circle', level: minutes === null ? 'act' : 'look', key, agentIds: circle, args: { count: circle.length, ...(minutes === null ? {} : { minutes }) } });
      }
    },
  };
}

/** Whom an agent waits for. `all`: every one of them has to end; otherwise one answer is enough. */
interface Need { ids: string[]; all: boolean }

function findCircles(state: MissionState): string[][] {
  const needs = new Map<string, Need>();
  const questions = openQuestions(state);
  for (const id of state.order) {
    const need = needOf(state.agents[id]!, state, questions);
    if (need) needs.set(id, need);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [id, { ids, all }] of needs) {
      const free = (other: string) => !needs.has(other);
      if (all ? ids.every(free) : ids.some(free)) changed = needs.delete(id);
    }
  }
  const found: string[][] = [];
  const seen = new Set<string>();
  for (const start of needs.keys()) {
    const path: string[] = [];
    let id: string | undefined = start;
    while (id && !seen.has(id)) {
      seen.add(id);
      path.push(id);
      id = needs.get(id)!.ids.find(other => needs.has(other));
    }
    const from = id ? path.indexOf(id) : -1;
    if (from >= 0) found.push(path.slice(from));
  }
  return found;
}

function needOf(agent: AgentRow, state: MissionState, questions: ReadonlyMap<string, string[]>): Need | null {
  if (agent.status !== 'waiting') return null;
  const living = (ids: readonly string[]) => ids.filter(id => ['ready', 'running', 'waiting'].includes(state.agents[id]?.status ?? ''));
  switch (agent.wait?.for) {
    case 'children': return { ids: living(agent.children), all: true };
    case 'siblings': return { ids: living(agent.after), all: true };
    case 'mail': {
      const ids = living(questions.get(agent.id) ?? []);
      return ids.length ? { ids, all: false } : null;
    }
    // The owner, the checks and the lane move by themselves.
    default: return null;
  }
}

function openQuestions({ messages }: MissionState): Map<string, string[]> {
  const answered = new Set(messages.filter(({ kind }) => kind === 'answer').map(({ replyTo }) => replyTo));
  const open = new Map<string, string[]>();
  for (const { id, from, to, kind } of messages) {
    if (kind === 'question' && !answered.has(id)) open.set(from, [...open.get(from) ?? [], to]);
  }
  return open;
}
