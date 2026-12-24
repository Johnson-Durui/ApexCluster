/**
 * What one answer of an agent comes to. The model says what it wants, and this decides what of it happens: accepted
 * things become events, everything else becomes a refusal that says what would work. Which way the agent goes next
 * (wait, go on, hand in) is not decided here but in engine.ts, on the state that these events have made.
 */
import type { Blobs } from './contracts.js';
import { GOAL_CHARS } from './opening.js';
import type { DelegateItem, StepOutput } from './output.js';
import { mayMessage, planDelegation, type Refused } from './policy.js';
import { briefOf } from './prompts.js';
import { say } from './say.js';
import { ended } from './state.js';
import type { FleetEventInput, HostFacts, GateProblem, MissionState, ReportRow } from './types.js';
import { defaultFor, openTickets, OWNER_MS } from './waits.js';

/** One answer cannot flood a mission. What goes beyond is refused, not dropped in silence. */
const MOST = { messages: 12, board: 8, terms: 8, rules: 4, askOwner: 3, delegate: 32, stop: 32 } as const;
const PLAIN_CHARS = 600;
const ITEM_CHARS = 300;
const LIST_ITEMS = 20;

export interface Turn {
  state: MissionState;
  agentId: string;
  output: StepOutput;
  blobs: Blobs;
  now: number;
  /** Applies the event at once, so that `state` is always up to date. `body` is the long text behind it. */
  write(event: FleetEventInput, body?: string): void;
}
export interface TurnResult {
  /** Children that the agent does not need any more. */
  stop: string[];
  /** Some of the work it wanted to hand down was refused, so its plan has a hole. */
  delegationRefused: boolean;
}

export function cut(text: string, most: number): string {
  const trimmed = text.trim();
  return trimmed.length > most ? `${trimmed.slice(0, most - 1)}…` : trimmed;
}

/** Whether the answer leaves something that others can use. Asked before the step is written down. */
export function leavesSomething(state: MissionState, agentId: string, output: StepOutput): boolean {
  if (output.board.length || output.report || output.messages.some(message => message.kind === 'answer')) return true;
  return output.delegate.length > 0 && planDelegation(state, agentId, output.delegate).accepted.length > 0;
}

export async function applyStep(turn: Turn): Promise<TurnResult> {
  addTerms(turn);
  await addRules(turn);
  await postFacts(turn);
  await sendMessages(turn);
  askOwner(turn, turn.output.askOwner);
  const delegationRefused = await delegate(turn, turn.output.delegate);
  return { stop: childrenToStop(turn), delegationRefused };
}

/** Writes a refusal down and tells the agent, so that it does not try the same thing again. */
export function refuse({ state, agentId, write }: Pick<Turn, 'state' | 'agentId' | 'write'>, refused: Refused): void {
  recordRefusal(state, agentId, refused, write);
  write({ type: 'agent.notice', by: 'program', data: { id: agentId, notice: { kind: 'refused', text: `${refused.op} ${cut(refused.target, 120)}: ${refused.text}` } } });
}

/** For a refusal that the agent has already been told, as the answer to its tool call. */
export function recordRefusal(state: MissionState, agentId: string, { op, target, class: kind, text }: Refused, write: Turn['write']): void {
  write({ type: 'refusal.recorded', by: 'program', data: { id: `x${state.next.refusal}`, agentId, op, target: cut(target, ITEM_CHARS), class: kind, text: cut(text, PLAIN_CHARS) } });
}

/** The first ones of a list; one refusal stands for the rest. */
function withinReason<T>(turn: Turn, items: T[], most: number, op: string): T[] {
  if (items.length > most) {
    const text = say(turn.state.language, `一步里最多 ${most} 条，后面的没有执行。需要的话下一步再写`, `At most ${most} in one step; the rest was not carried out. Write it again in the next step if it is needed`);
    refuse(turn, { op, target: `${items.length - most} / ${items.length}`, class: 'limit', text });
  }
  return items.slice(0, most);
}

function addTerms(turn: Turn): void {
  const { state, agentId, output, write } = turn;
  for (const { term, meaning } of withinReason(turn, output.terms, MOST.terms, 'terms')) {
    const word = cut(term, 60);
    const known = Object.hasOwn(state.terms, word) ? state.terms[word]! : null;
    if (!word || known?.meaning === cut(meaning, ITEM_CHARS)) continue;
    if (known && known.agentId !== agentId) {
      const text = say(state.language, `这个词已经有意思了：${known.meaning}。请照这个意思用，或者换一个词`, `This word already means: ${known.meaning}. Use it that way or take another word`);
      refuse(turn, { op: 'terms', target: word, class: 'claimed', text });
      continue;
    }
    write({ type: 'term.added', by: agentId, data: { term: word, meaning: cut(meaning, ITEM_CHARS), agentId } });
  }
}

const squeezed = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** Everything the person has written in this mission. A quote that is not in here is not a quote. */
async function ownerWords({ state, blobs }: Turn): Promise<string> {
  const refs = [state.request.ref, ...state.messages.filter(row => row.from === 'owner').map(row => row.bodyRef)].filter(ref => ref !== null);
  const texts = await Promise.all(refs.map(ref => blobs.get(ref)));
  const short = state.messages.filter(row => row.from === 'owner').map(row => row.plain);
  return squeezed([state.request.text, ...texts, ...short].join('\n'));
}

async function addRules(turn: Turn): Promise<void> {
  const { state, agentId, output, write } = turn;
  if (!output.rules.length) return;
  const { role } = state.agents[agentId]!;
  if (role === 'worker' || role === 'checker') {
    const text = say(state.language, '你下面没有人，规则没有人可管。想让别人知道一件事，写到 board', 'Nobody works below you, so a rule would bind nobody. To let others know something, put it on the board');
    refuse(turn, { op: 'rules', target: output.rules[0]!.text, class: 'role', text });
    return;
  }
  const words = await ownerWords(turn);
  for (const { text, reason, quote } of withinReason(turn, output.rules, MOST.rules, 'rules')) {
    if (!text.trim()) continue;
    const said = quote && squeezed(quote);
    const origin = said && words.includes(said)
      ? { kind: 'owner' as const, quote: cut(quote, PLAIN_CHARS) }
      : { kind: 'agent' as const, agentId, reason: cut(reason, PLAIN_CHARS) };
    write({ type: 'rule.added', by: agentId, data: { id: `r${state.next.rule}`, text: cut(text, PLAIN_CHARS), origin, scope: agentId, expiresAt: null } });
  }
}

async function postFacts(turn: Turn): Promise<void> {
  const { state, agentId, output, blobs, write } = turn;
  for (const { plain, detail, evidence } of withinReason(turn, output.board, MOST.board, 'board')) {
    if (!plain.trim()) continue;
    const detailRef = detail.trim() ? await blobs.put(detail) : null;
    const data = { id: `b${state.next.board}`, agentId, plain: cut(plain, PLAIN_CHARS), detailRef, evidence: cutList(evidence, state) };
    write({ type: 'board.posted', by: agentId, data }, detail);
  }
}

async function sendMessages(turn: Turn): Promise<void> {
  const { state, agentId, output, blobs, write } = turn;
  let full = false;
  for (const message of withinReason(turn, output.messages, MOST.messages, 'message')) {
    const allowed = mayMessage(state, agentId, message.to);
    if (!allowed.ok) { refuse(turn, allowed.refused); continue; }
    const { to } = allowed;
    // Above the lead is the person. No limit keeps a question from the person.
    if (to === 'owner' && message.kind === 'question') {
      const question = message.body.includes(message.plain) ? message.body : `${message.plain}\n${message.body}`;
      askOwner(turn, [{ question, options: [], ifNoAnswer: message.ifNoAnswer, blocking: false }]);
      continue;
    }
    if (full) continue;
    if (state.agents[agentId]!.sent >= state.limits.messages) {
      full = true;
      const text = say(state.language, `你已经发了 ${state.limits.messages} 条消息，这是上限。请写进报告或 board`, `You have sent ${state.limits.messages} messages, which is the limit. Use your report or the board`);
      refuse(turn, { op: 'message', target: to, class: 'limit', text });
      continue;
    }
    const plain = cut(message.plain || message.body, PLAIN_CHARS);
    if (!plain) continue;
    const before = answeredMessage(state, agentId, to, message);
    const bodyRef = message.body.trim() && message.body.trim() !== plain ? await blobs.put(message.body) : null;
    write({
      type: 'message.sent', by: agentId, data: {
        id: `m${state.next.message}`, from: agentId, to, kind: message.kind, plain, bodyRef, replyTo: before?.id ?? null,
        ifNoAnswer: message.kind === 'question' ? cut(message.ifNoAnswer ?? '', PLAIN_CHARS) || defaultFor(state) : null,
        hop: before ? before.hop + 1 : 0,
      },
    }, message.body || plain);
  }
}

/** The message this one replies to. An answer that forgot to say so belongs to the last open question of that agent. */
function answeredMessage(state: MissionState, from: string, to: string, message: StepOutput['messages'][number]) {
  const received = state.messages.filter(row => row.to === from && row.from === to);
  const named = received.find(row => row.id === message.replyTo);
  return named ?? (message.kind === 'answer' ? received.findLast(row => row.kind === 'question') : undefined);
}

function askOwner(turn: Turn, questions: StepOutput['askOwner']): void {
  const { state, agentId, now, write } = turn;
  for (const { question, options, ifNoAnswer, blocking } of withinReason(turn, questions, MOST.askOwner, 'askOwner')) {
    const text = cut(question, PLAIN_CHARS);
    if (!text || openTickets(state).some(ticket => ticket.agentId === agentId && ticket.question === text)) continue;
    const otherwise = cut(ifNoAnswer ?? '', PLAIN_CHARS) || null;
    write({
      type: 'ticket.opened', by: agentId, data: {
        id: `t${state.next.ticket}`, kind: 'question', agentId, question: text, options: options.slice(0, 6).map(option => cut(option, ITEM_CHARS)).filter(Boolean),
        ifNoAnswer: otherwise, until: otherwise && new Date(now + OWNER_MS).toISOString(), blocking, about: null,
      },
    });
  }
}

async function delegate(turn: Turn, items: DelegateItem[]): Promise<boolean> {
  const { state, agentId, blobs, write } = turn;
  if (!items.length) return false;
  const asked = withinReason(turn, items, MOST.delegate, 'delegate');
  const { accepted, refused } = planDelegation(state, agentId, asked);
  const briefs = await Promise.all(accepted.map(async ({ item, data }) => {
    const text = briefOf({ title: data.title, goal: item.goal, doneWhen: item.doneWhen, added: data.added, paths: data.grant.paths }, state.language);
    return { text, ref: await blobs.put(text) };
  }));
  accepted.forEach(({ item, data }, index) => {
    const { text, ref } = briefs[index]!;
    const shown = { title: cut(data.title, 200), goal: cut(item.goal, GOAL_CHARS), added: cutList(data.added, state) };
    write({ type: 'agent.created', by: agentId, data: { ...data, ...shown, briefRef: ref } }, text);
  });
  for (const item of refused) refuse(turn, item);
  return refused.length > 0 || asked.length < items.length;
}

function childrenToStop(turn: Turn): string[] {
  const { state, agentId, output } = turn;
  return withinReason(turn, [...new Set(output.stop)], MOST.stop, 'stop').filter(id => {
    const child = state.agents[id];
    if (child?.parentId === agentId) return !ended(child);
    const text = say(state.language, '你只能停止自己直接派出的下级', 'You can only stop agents that you created yourself');
    refuse(turn, { op: 'stop', target: id, class: 'address', text });
    return false;
  });
}

/** Lists of a report. The whole of them is in the answer of the step, which is kept. */
function cutList(items: string[], { language }: Pick<MissionState, 'language'>): string[] {
  const kept = items.map(item => cut(item, ITEM_CHARS)).filter(Boolean);
  if (kept.length <= LIST_ITEMS) return kept;
  const more = kept.length - LIST_ITEMS + 1;
  return [...kept.slice(0, LIST_ITEMS - 1), say(language, `……还有 ${more} 条，见这一步的完整回答`, `... and ${more} more, see the full answer of this step`)];
}

/** The report as it is kept: the agent's words, the program's facts, and where they do not fit. */
export function reportRow(said: NonNullable<StepOutput['report']>, ref: string | null, facts: HostFacts, gate: GateProblem[], state: Pick<MissionState, 'language'>): ReportRow {
  return {
    outcome: said.outcome, plain: cut(said.plain, PLAIN_CHARS * 2), ref, verdict: said.verdict,
    claims: said.claims.slice(0, LIST_ITEMS).map(claim => ({ ...claim, text: cut(claim.text, ITEM_CHARS) })),
    failures: cutList(said.failures, state), decisions: cutList(said.decisions, state), open: cutList(said.open, state), facts, gate,
  };
}
