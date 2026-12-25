/**
 * What an agent waits for, and what wakes it. Everything is read from the state, so a mission that was opened again
 * waits for the same things as before. An agent that waits holds nothing: no step, no process, no place in a line.
 */
import type { FleetEventInput, MissionState, AgentRow, MessageRow, Notice, TicketRow, WaitFor } from './types.js';
import { inline } from './prompt-text.js';
import { say } from './say.js';
import { hasOneStep } from './schedule.js';
import { ended, livingChildren } from './state.js';

/** An agent that asked another one goes on by itself after this. */
export const MAIL_MS = 15 * 60_000;
/** A person needs longer. Only for questions where the agent said what it will do without an answer. */
export const OWNER_MS = 30 * 60_000;
/** A person who answers one question often answers the next one too. For so long after an answer nobody is woken for it alone. */
export const GATHER_MS = 2 * 60_000;

/** Mail of these kinds ends any waiting: somebody needs an answer, or gives one. */
const URGENT_MAIL: readonly MessageRow['kind'][] = ['question', 'dispute', 'answer'];
/** These too when they come from the parent: it wants something else than before. */
const URGENT_FROM_ABOVE: readonly MessageRow['kind'][] = ['correction', 'handoff'];
const URGENT_NOTICES: readonly Notice['kind'][] = ['child', 'owner', 'default', 'interrupted'];

/** Who reads what is meant for this agent: itself, or the next one above that still works. */
export function listener({ agents }: MissionState, id: string | null): AgentRow | undefined {
  let row = agents[id ?? ''];
  while (row && ended(row)) row = agents[row.parentId ?? ''];
  return row;
}

const iso = (ms: number): string => new Date(ms).toISOString();

export const openTickets = (state: MissionState): TicketRow[] => Object.values(state.tickets).filter(ticket => ticket.answer === null);

/** The mail, sorted once for a look at all agents: going through it again for each of them takes longer the more there are. */
interface Post {
  /** Ids of messages that end a waiting. */
  urgent: ReadonlySet<string>;
  /** Questions without an answer, by who asked. */
  open: ReadonlyMap<string, MessageRow[]>;
}

function sortMail({ messages, agents }: MissionState): Post {
  const answered = new Set(messages.filter(row => row.kind === 'answer').map(row => row.replyTo));
  const open = new Map<string, MessageRow[]>();
  for (const row of messages) {
    if (row.kind !== 'question' || answered.has(row.id)) continue;
    const asked = open.get(row.from);
    if (asked) asked.push(row);
    else open.set(row.from, [row]);
  }
  const isUrgent = ({ from, to, kind }: MessageRow) => from === 'owner' || URGENT_MAIL.includes(kind) || (URGENT_FROM_ABOVE.includes(kind) && agents[to]?.parentId === from);
  return { urgent: new Set(messages.filter(isUrgent).map(row => row.id)), open };
}

/** What this agent asked and got no answer to. `late`: the time is up, or the one who was asked has ended, or has read a question of the program and said nothing. */
function unansweredQuestions(state: MissionState, id: string, now: number, { open }: Post): { row: MessageRow; late: boolean }[] {
  return (open.get(id) ?? []).map(row => {
    const asked = state.agents[row.to];
    return { row, late: !asked || ended(asked) || (row.byProgram && row.read) || Date.parse(row.at) + MAIL_MS <= now };
  });
}

/** What there is to wait for, or null: then waiting would never end. While the mission wraps up nobody waits for an answer. */
export function waitFor(state: MissionState, id: string, now: number, post = sortMail(state)): { for: WaitFor; until: string | null } | null {
  if (livingChildren(state, id).length) return { for: 'children', until: null };
  if (state.status === 'finishing') return null;
  const asked = unansweredQuestions(state, id, now, post).filter(({ late }) => !late).map(({ row }) => Date.parse(row.at) + MAIL_MS);
  if (asked.length) return { for: 'mail', until: iso(Math.min(...asked)) };
  const blocking = openTickets(state).filter(ticket => ticket.blocking && listener(state, ticket.agentId)?.id === id);
  if (!blocking.length) return null;
  const until = blocking.flatMap(ticket => ticket.until ?? []).sort()[0] ?? null;
  return { for: 'owner', until };
}

const hasNews = (agent: AgentRow, { urgent }: Post): boolean =>
  agent.notices.some(notice => URGENT_NOTICES.includes(notice.kind)) || agent.unread.some(id => urgent.has(id));

/**
 * Until when the answers of the person to this agent are gathered, or null: then its news count at once. Only when an
 * answer is all the news there is, and another question is still open: for one that waits for answers, one that it
 * cannot go on without. Two answers a second apart would otherwise make two steps, and the first one would plan what the
 * second one overturns.
 */
function gathering({ tickets }: MissionState, agent: AgentRow, { urgent }: Post): number | null {
  if (agent.notices.some(({ kind }) => kind !== 'owner' && URGENT_NOTICES.includes(kind)) || agent.unread.some(id => urgent.has(id))) return null;
  const own = Object.values(tickets).filter(ticket => ticket.kind === 'question' && ticket.agentId === agent.id);
  if (!own.some(ticket => ticket.answer === null && (ticket.blocking || agent.wait?.for !== 'owner'))) return null;
  const last = own.flatMap(ticket => ticket.answeredBy === 'owner' && ticket.answeredAt ? [Date.parse(ticket.answeredAt)] : []);
  return last.length ? Math.max(...last) + GATHER_MS : null;
}

/** News that are worth a step now. */
const calls = (state: MissionState, agent: AgentRow, now: number, post: Post): boolean => hasNews(agent, post) && (gathering(state, agent, post) ?? 0) <= now;

const passed = (until: string | null, now: number): boolean => until !== null && Date.parse(until) <= now;

/** Tickets whose time is up: the default is taken, and the agent is told. The one above only hears of it when it may be waiting for the answer. */
export function expiredTickets(state: MissionState, now: number): FleetEventInput[] {
  return openTickets(state).filter(ticket => ticket.ifNoAnswer !== null && passed(ticket.until, now)).flatMap((ticket): FleetEventInput[] => {
    const answered: FleetEventInput = { type: 'ticket.answered', by: 'program', data: { id: ticket.id, answer: ticket.ifNoAnswer!, by: 'default' } };
    const reader = listener(state, ticket.agentId);
    if (!reader || (reader.id !== ticket.agentId && !ticket.blocking)) return [answered];
    // The asker finds the whole question among its own. A long one must not push out what applies now.
    const [question, otherwise] = [inline(ticket.question, 300), inline(ticket.ifNoAnswer!, 2_000)];
    const text = say(state.language,
      `用户没有在约定时间内回答 ${ticket.agentId} 的问题 ${ticket.id}：${question}。按提问时写的办：${otherwise}`,
      `The owner did not answer question ${ticket.id} of ${ticket.agentId} in time: ${question}. What was written with it applies: ${otherwise}`);
    return [answered, { type: 'agent.notice', by: 'program', data: { id: reader.id, notice: { kind: 'default', text } } }];
  });
}

/** Agents that can go on, each with the notice that says why when it cannot see that itself. */
export function wakeUps(state: MissionState, now: number): FleetEventInput[] {
  const post = sortMail(state);
  return state.order.flatMap((id): FleetEventInput[] => {
    const agent = state.agents[id]!;
    if (agent.status !== 'waiting' || !agent.wait) return [];
    const ready: FleetEventInput = { type: 'agent.status', by: 'program', data: { id, status: 'ready' } };
    switch (agent.wait.for) {
      case 'siblings': return agent.after.every(other => state.agents[other]?.status === 'done') ? [ready] : [];
      // A last step is kept until everybody below has ended. News must not use it up, and nothing that it hands down would come back.
      case 'children': return !livingChildren(state, id).length || (calls(state, agent, now, post) && !hasOneStep(state, agent)) ? [ready] : [];
      case 'owner': return calls(state, agent, now, post) || !waitFor(state, id, now, post) ? [ready] : [];
      case 'mail': {
        if (hasNews(agent, post)) return [ready];
        const over = passed(agent.wait.until, now) || waitFor(state, id, now, post)?.for !== 'mail';
        return over ? [{ type: 'agent.notice', by: 'program', data: { id, notice: noAnswer(state, id, now, post) } }, ready] : [];
      }
      // The lane wakes these: landing.ts.
      case 'landing': case 'check': return [];
    }
  });
}

/** Agents that wait for somebody who will never be done. */
export function strandedAgents(state: MissionState): string[] {
  const lost = (id: string) => { const row = state.agents[id]; return !row || (ended(row) && row.status !== 'done'); };
  return state.order.filter(id => state.agents[id]!.wait?.for === 'siblings' && state.agents[id]!.after.some(lost));
}

/** Everything the agent asked that nobody answered in time, with what it said it would do. */
function noAnswer(state: MissionState, id: string, now: number, post: Post): Notice {
  const late = unansweredQuestions(state, id, now, post).filter(question => question.late).slice(-5);
  const lines = late.map(({ row }) => `${row.to}: ${inline(row.plain, 2_000)} -> ${inline(row.ifNoAnswer ?? defaultFor(state), 2_000)}`);
  const head = say(state.language, '没有人及时回答你。按你写的办：', 'Nobody answered in time. Go on as you said:');
  return { kind: 'default', text: [head, ...(lines.length ? lines : [defaultFor(state)])].join('\n') };
}

/** For a question that came without one. */
export const defaultFor = (state: MissionState): string => say(state.language,
  '按你自己的判断继续，并把它写进报告的 decisions',
  'go on with your best judgement and write it under decisions');

/** The next moment at which something happens by itself, or null. */
export function nextDeadline(state: MissionState): number | null {
  const post = sortMail(state);
  const gathered = Object.values(state.agents).filter(agent => (agent.wait?.for === 'children' || agent.wait?.for === 'owner') && hasNews(agent, post) && !hasOneStep(state, agent));
  const times = [
    ...gathered.map(agent => gathering(state, agent, post)).map(at => at === null ? null : iso(at)),
    ...Object.values(state.agents).map(agent => agent.wait?.until),
    ...openTickets(state).filter(ticket => ticket.ifNoAnswer !== null).map(ticket => ticket.until),
    ...Object.values(state.pauses).map(pause => pause.until),
  ].flatMap(until => until ? [Date.parse(until)] : []);
  return times.length ? Math.min(...times) : null;
}
