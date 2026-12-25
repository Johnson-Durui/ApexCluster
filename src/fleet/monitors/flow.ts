/** message-storm and no-progress: much is said or spent, and nothing comes of it. */
import type { AgentRow, MissionState } from '../types.js';
import { Recent } from './memory.js';
import { minutesBetween, type Monitor, type Raise } from './monitor.js';

const MOST_AGENTS = 4_000;
/** Messages between two agents, both ways, since one of them last left something behind. */
const STORM = 12;
/** Replies to replies to replies, since one of the two last left something behind. */
const DEEP = 10;
/** Steps in a row without a file, a report, a child, an answer or a fact on the board. Reading a big project takes a few. */
const IDLE_STEPS = 4;
/** An agent that waits for something that is already over is woken by the program at once, but not before this look. */
const FORGOTTEN_MINUTES = 5;
const STANDSTILL_MINUTES = 60;
const STANDSTILL_STEPS = 10;

export function flow(): Monitor {
  /** When an agent last left something that others can use. */
  const lastWork = new Recent<string, number>(MOST_AGENTS);
  const talks = new Recent<string, { count: number; since: number; hop: number }>(MOST_AGENTS);
  const wasted = new Recent<string, number>(MOST_AGENTS);
  const reported = new Recent<string, true>(MOST_AGENTS);
  /** Since when an agent has been waiting for nothing. */
  const forgotten = new Recent<string, number>(MOST_AGENTS);
  let steps = 0;
  let moved = 0;

  const worked = (id: string, seq: number, at: string) => {
    lastWork.set(id, seq);
    steps = 0;
    moved = Date.parse(at);
  };
  /** What time shows is still there at the next look, ten seconds later. */
  const once = (key: string, tell: () => void) => {
    if (reported.get(key)) return;
    reported.set(key, true);
    tell();
  };

  return {
    'message.sent'({ from, to, hop }, { event, raise }) {
      if (from === 'owner' || to === 'owner') return;
      const pair = [from, to].sort().join('+');
      const talk = talks.getOr(pair, () => ({ count: 0, since: event.seq, hop: 0 }));
      if (Math.max(lastWork.get(from) ?? 0, lastWork.get(to) ?? 0) > talk.since) {
        talk.count = 0;
        talk.since = event.seq;
        talk.hop = hop;
      }
      talk.count += 1;
      const deep = hop - talk.hop;
      if (talk.count < STORM && deep < DEEP) return;
      raise({ kind: 'message-storm', level: 'look', key: `message-storm:${pair}`, agentIds: [from, to], args: { count: Math.max(talk.count, deep + 1), people: 2 } });
    },
    'agent.created'({ parentId }, { event }) {
      if (parentId) worked(parentId, event.seq, event.at);
    },
    'candidate.made'({ agentId }, { event }) {
      worked(agentId, event.seq, event.at);
    },
    'board.posted'({ agentId }, { event }) {
      worked(agentId, event.seq, event.at);
    },
    'report.filed'({ agentId }, { event }) {
      worked(agentId, event.seq, event.at);
    },
    'step.ended'({ agentId, status, progress, usage, tools }, { event, state, raise }) {
      const agent = state.agents[agentId];
      if (tools.some(({ op, ok }) => ok && (op === 'write' || op === 'delete'))) worked(agentId, event.seq, event.at);
      if (!agent || status !== 'ok') return;
      steps += 1;
      if (progress) {
        wasted.delete(agentId);
        steps = 0;
        moved = Date.parse(event.at);
        return;
      }
      const tokens = (wasted.get(agentId) ?? 0) + (usage ? usage.input + usage.output : 0);
      wasted.set(agentId, tokens);
      if (agent.idle < IDLE_STEPS) return;
      raise({ kind: 'no-progress', level: 'look', key: `no-progress:${agentId}`, agentIds: [agentId], args: { count: agent.idle, tokens } });
    },
    'mission.status'(_data, { event }) {
      moved = Date.parse(event.at);
    },
    tick(state, now, raise) {
      if (state.status !== 'running') return;
      for (const id of state.order) {
        const agent = state.agents[id]!;
        if (agent.status !== 'waiting' || !agent.wait || !waitsForNothing(state, agent, now)) {
          forgotten.delete(id);
          continue;
        }
        const minutes = minutesBetween(forgotten.getOr(id, () => now), now);
        if (minutes < FORGOTTEN_MINUTES) continue;
        const key = `no-progress:${id}:${agent.wait.since}`;
        once(key, () => raise({ kind: 'no-progress', level: 'look', key, agentIds: [id], args: { minutes } }));
      }
      standstill(state, now, raise);
    },
  };

  /** Steps are paid for all the time, and the whole mission has nothing to show for them. */
  function standstill(state: MissionState, now: number, raise: Raise): void {
    if (!moved) moved = now;
    const minutes = minutesBetween(moved, now);
    if (minutes < STANDSTILL_MINUTES || steps < STANDSTILL_STEPS) return;
    const key = `no-progress:mission:${moved}`;
    once(key, () => raise({ kind: 'no-progress', level: 'look', key, agentIds: state.order.slice(0, 1), args: { minutes } }));
  }
}

const OPEN = ['checking', 'queued', 'testing', 'held'];

/** The reason to wait is gone. The engine wakes such an agent, so this only shows when that went wrong. */
function waitsForNothing(state: MissionState, { id, wait, children, after }: AgentRow, now: number): boolean {
  const living = (ids: readonly string[]) => ids.some(other => ['ready', 'running', 'waiting'].includes(state.agents[other]?.status ?? ''));
  if (wait!.until !== null) return Date.parse(wait!.until) < now;
  switch (wait!.for) {
    case 'children': return !living(children);
    case 'siblings': return !living(after);
    case 'owner': return !Object.values(state.tickets).some(ticket => ticket.agentId === id && ticket.answer === null);
    // A question always has a date, see above.
    case 'mail': return false;
    case 'check':
    case 'landing': return !Object.values(state.candidates).some(candidate => candidate.agentId === id && OPEN.includes(candidate.state));
  }
}
