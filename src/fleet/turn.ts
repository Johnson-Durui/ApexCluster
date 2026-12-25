/**
 * What one answer of an agent comes to. The model says what it wants, and this decides what of it happens: accepted
 * things become events, everything else becomes a refusal that says what would work. Which way the agent goes next
 * (wait, go on, hand in) is not decided here but in engine.ts, on the state that these events have made.
 */
import type { Blobs } from './contracts.js';
import { GOAL_CHARS } from './opening.js';
import type { DelegateItem, StepOutput } from './output.js';
import { mayMessage, planDelegation, type Refused } from './policy.js';
import { bytes, inline, quotedBytes } from './prompt-text.js';
import { TASK_ROOM } from './prompt-parts.js';
import { briefOf } from './prompts.js';
import { isOwnersOwn, ownersQuote } from './rule-origin.js';
import { say } from './say.js';
import { ended } from './state.js';
import type { AgentRow, FleetEventInput, HostFacts, GateProblem, MissionState, ReportRow } from './types.js';
import { defaultFor, openTickets, OWNER_MS } from './waits.js';

/** One answer cannot flood a mission. What goes beyond comes back to its author, word for word, and is not dropped in silence. */
const MOST = { messages: 12, board: 8, terms: 8, rules: 4, askOwner: 8, delegate: 32, stop: 32 } as const;
const PLAIN_CHARS = 600;
const ITEM_CHARS = 300;
/** A question to the person, or what happens without an answer. */
const OWNER_CHARS = 2_000;
const OPTIONS = 10;
/** One letter to another agent, as it stands in a prompt. With this it always fits into one. */
const LETTER_BYTES = 10 * 1024;
/** One entry of a report. All lists of a report travel in one event, which has a largest size. */
const ENTRY_CHARS = 600;
const LIST_ITEMS = 20;
/** What comes back to an author at once. */
const BACK_BYTES = 8 * 1024;

export interface Turn {
  state: MissionState;
  agentId: string;
  output: StepOutput;
  blobs: Blobs;
  now: number;
  /** Everything the person has said in this mission. A quote that is not in it is not a quote. */
  ownersWords(): Promise<string>;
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
  const { fit } = byLength(state, output);
  return fit.length > 0 && planDelegation(state, agentId, fit).accepted.length > 0;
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
  write({ type: 'agent.notice', by: 'program', data: { id: agentId, notice: { kind: 'refused', text: `${refused.op} ${inline(refused.target)}: ${refused.text}` } } });
}

/** For a refusal that the agent has already been told, as the answer to its tool call. */
export function recordRefusal(state: MissionState, agentId: string, { op, target, class: kind, text }: Refused, write: Turn['write']): void {
  write({ type: 'refusal.recorded', by: 'program', data: { id: `x${state.next.refusal}`, agentId, op, target: cut(target, ITEM_CHARS), class: kind, text: cut(text, PLAIN_CHARS) } });
}

/** Texts that were not carried out, for the one who wrote them: an agent does not remember what it said in its last step. */
function givenBack({ language }: MissionState, texts: readonly string[]): string {
  let room = BACK_BYTES;
  const lines: string[] = [];
  for (const line of texts.map(text => `- ${inline(text, BACK_BYTES / 2)}`)) {
    if (bytes(line) > room) break;
    lines.push(line);
    room -= bytes(line);
  }
  const more = texts.length - lines.length;
  return [...lines, ...(more ? [say(language, `- 还有 ${more} 条，这里放不下`, `- ${more} more, which do not fit here`)] : [])].join('\n');
}

/** The first ones of a list. The others go back, all in one refusal. */
function withinReason<T>(turn: Turn, items: T[], most: number, op: string, textOf: (item: T) => string): T[] {
  if (items.length > most) {
    const text = say(turn.state.language, `一步里最多 ${most} 条，下面这些没有执行。需要的话下一步再写：`, `At most ${most} in one step. These were not carried out; write them again in the next step if they are needed:`);
    refuse(turn, { op, target: `${items.length - most} / ${items.length}`, class: 'limit', text: `${text}\n${givenBack(turn.state, items.slice(most).map(textOf))}` });
  }
  return items.slice(0, most);
}

/** Whole or not at all: a text that lost its end can say the opposite. */
function tooLong(turn: Turn, op: string, name: string, text: string, most: number): boolean {
  const { length } = text.trim();
  if (length <= most) return false;
  refuse(turn, { op, target: cut(name, 80), class: 'limit', text: say(turn.state.language, `这段话有 ${length} 个字符，最多 ${most} 个，所以没有执行。请写短，或者分成几段：`, `This text has ${length} characters and may have ${most}, so nothing was done with it. Write it shorter or in several parts:`) + `\n${givenBack(turn.state, [text])}` });
  return true;
}

function addTerms(turn: Turn): void {
  const { state, agentId, output, write } = turn;
  for (const { term, meaning } of withinReason(turn, output.terms, MOST.terms, 'terms', item => `${item.term}: ${item.meaning}`)) {
    const word = cut(term, 60);
    const known = Object.hasOwn(state.terms, word) ? state.terms[word]! : null;
    if (!word || known?.meaning === meaning.trim() || tooLong(turn, 'terms', word, meaning, ITEM_CHARS)) continue;
    if (known && keepsItsWord(state, known.agentId, agentId)) {
      const text = say(state.language, `这个词已经有意思了：${inline(known.meaning, 1_000)}。请照这个意思用，或者换一个词`, `This word already means: ${inline(known.meaning, 1_000)}. Use it that way or take another word`);
      refuse(turn, { op: 'terms', target: word, class: 'claimed', text });
      continue;
    }
    write({ type: 'term.added', by: agentId, data: { term: word, meaning: meaning.trim(), agentId } });
  }
}

/** Whoever explained a word first keeps it, but not against those above, and not once it was stopped or has failed. */
function keepsItsWord({ agents }: MissionState, first: string, other: string): boolean {
  const author = agents[first];
  if (first === other || !author || author.status === 'stopped' || author.status === 'failed') return false;
  for (let row: AgentRow | undefined = author; row; row = agents[row.parentId ?? '']) if (row.id === other) return false;
  return true;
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
  const words = await turn.ownersWords();
  for (const { text, reason, quote } of withinReason(turn, output.rules, MOST.rules, 'rules', item => item.text)) {
    const rule = text.trim();
    if (!rule || tooLong(turn, 'rules', rule, rule, PLAIN_CHARS)) continue;
    const own = isOwnersOwn(rule, words);
    // A copy of a rule that the owner has set would go on when the owner takes that one back.
    if (own && Object.values(state.rules).some(({ status, origin, scope, text: other }) => status === 'active' && origin.kind === 'owner' && isOwnersOwn(rule, other) && above(state, agentId).includes(scope))) continue;
    const origin = own
      ? { kind: 'owner' as const, quote: rule }
      : { kind: 'agent' as const, agentId, reason: cut(reason, PLAIN_CHARS), quote: cut(ownersQuote(quote, words) ?? '', PLAIN_CHARS) || null };
    write({ type: 'rule.added', by: agentId, data: { id: `r${state.next.rule}`, text: rule, origin, scope: agentId, expiresAt: null } });
  }
}

/** The agent, those above it, and null for the whole mission: where a rule may end that binds it. */
function above({ agents }: MissionState, id: string): (string | null)[] {
  const chain: (string | null)[] = [null];
  for (let row = agents[id]; row; row = agents[row.parentId ?? '']) chain.push(row.id);
  return chain;
}

async function postFacts(turn: Turn): Promise<void> {
  const { state, agentId, output, blobs, write } = turn;
  for (const { plain, detail, evidence } of withinReason(turn, output.board, MOST.board, 'board', item => item.plain)) {
    if (!plain.trim()) continue;
    const body = behind(plain, detail);
    const detailRef = body ? await blobs.put(body) : null;
    const data = { id: `b${state.next.board}`, agentId, plain: cut(plain, PLAIN_CHARS), detailRef, evidence: cutList(evidence, state) };
    write({ type: 'board.posted', by: agentId, data }, body);
  }
}

/** The long text behind a short one. A sentence that is too long for the short place stands there whole. */
function behind(plain: string, body: string): string {
  const [head, rest] = [plain.trim(), body.trim()];
  if (head.length <= PLAIN_CHARS) return rest === head ? '' : rest;
  return rest.includes(head) || !rest ? rest || head : `${head}\n\n${rest}`;
}

async function sendMessages(turn: Turn): Promise<void> {
  const { state, agentId, output, blobs, write } = turn;
  const full: string[] = [];
  const textOf = ({ to, plain, body }: StepOutput['messages'][number]) => `-> ${to}: ${plain || body}`;
  for (const message of withinReason(turn, output.messages, MOST.messages, 'message', textOf)) {
    const allowed = mayMessage(state, agentId, message.to);
    if (!allowed.ok) { refuse(turn, allowed.refused); continue; }
    const { to } = allowed;
    // Above the lead is the person. No limit keeps a question from the person.
    if (to === 'owner' && message.kind === 'question') {
      const question = message.body.includes(message.plain) ? message.body : `${message.plain}\n${message.body}`;
      askOwner(turn, [{ question, options: [], ifNoAnswer: message.ifNoAnswer, blocking: false }]);
      continue;
    }
    if (state.agents[agentId]!.sent >= state.limits.messages) { full.push(textOf(message)); continue; }
    const plain = cut(message.plain || message.body, PLAIN_CHARS);
    if (!plain) continue;
    const body = behind(message.plain || message.body, message.body);
    const size = quotedBytes(body);
    if (to !== 'owner' && size > LETTER_BYTES) {
      const text = say(state.language, `这封信有 ${Math.ceil(size / 1024)} KB，对方一次最多看得到 ${LETTER_BYTES / 1024} KB，所以没有发出去。请写短，或者分成几封。信的开头是：${inline(plain, 1_000)}`,
        `This letter has ${Math.ceil(size / 1024)} KB, and the reader can be shown ${LETTER_BYTES / 1024} KB at a time, so it was not sent. Write it shorter or in several letters. It begins: ${inline(plain, 1_000)}`);
      refuse(turn, { op: 'message', target: to, class: 'limit', text });
      continue;
    }
    const before = answeredMessage(state, agentId, to, message);
    const bodyRef = body ? await blobs.put(body) : null;
    write({
      type: 'message.sent', by: agentId, data: {
        id: `m${state.next.message}`, from: agentId, to, kind: message.kind, plain, bodyRef, replyTo: before?.id ?? null,
        ifNoAnswer: message.kind === 'question' ? cut(message.ifNoAnswer ?? '', PLAIN_CHARS) || defaultFor(state) : null,
        hop: before ? before.hop + 1 : 0,
      },
    }, body || plain);
  }
  if (!full.length) return;
  const text = say(state.language, `你已经发了 ${state.limits.messages} 条消息，这是上限。下面这些没有发出去，请写进报告或 board：`, `You have sent ${state.limits.messages} messages, which is the limit. These were not sent; use your report or the board:`);
  refuse(turn, { op: 'message', target: String(full.length), class: 'limit', text: `${text}\n${givenBack(state, full)}` });
}

/**
 * The message this one replies to. An answer that forgot to say so belongs to the open question that its writer has
 * read, when there is only one. With several, or with one that came in the meantime, nobody can tell which was meant.
 */
function answeredMessage(state: MissionState, from: string, to: string, message: StepOutput['messages'][number]) {
  const received = state.messages.filter(row => row.to === from && row.from === to);
  const named = received.find(row => row.id === message.replyTo);
  if (named || message.kind !== 'answer') return named;
  const answered = new Set(state.messages.filter(row => row.from === from && row.kind === 'answer').map(row => row.replyTo));
  const open = received.filter(row => row.kind === 'question' && row.read && !answered.has(row.id));
  return open.length === 1 ? open[0] : undefined;
}

function askOwner(turn: Turn, questions: StepOutput['askOwner']): void {
  const { state, agentId, now, write } = turn;
  for (const { question, options, ifNoAnswer, blocking } of withinReason(turn, questions, MOST.askOwner, 'askOwner', item => item.question)) {
    const text = question.trim();
    if (!text || openTickets(state).some(ticket => ticket.agentId === agentId && ticket.question === text)) continue;
    const otherwise = ifNoAnswer?.trim() || null;
    const choices = options.map(option => option.trim()).filter(Boolean);
    if (tooLong(turn, 'askOwner', text, text, OWNER_CHARS) || tooLong(turn, 'askOwner', text, otherwise ?? '', OWNER_CHARS)) continue;
    if (choices.length > OPTIONS || choices.some(option => option.length > ITEM_CHARS)) {
      const why = say(state.language, `最多 ${OPTIONS} 个选项，每个最多 ${ITEM_CHARS} 个字符，所以这个问题没有送给用户。把细节写进问题里，选项写短：`, `At most ${OPTIONS} options with ${ITEM_CHARS} characters each, so the owner was not asked. Put the details into the question and keep the options short:`);
      refuse(turn, { op: 'askOwner', target: cut(text, 80), class: 'limit', text: `${why}\n${givenBack(state, [text, ...choices])}` });
      continue;
    }
    write({
      type: 'ticket.opened', by: agentId, data: {
        id: `t${state.next.ticket}`, kind: 'question', agentId, question: text, options: choices,
        ifNoAnswer: otherwise, until: otherwise && new Date(now + OWNER_MS).toISOString(), blocking, about: null,
      },
    });
  }
}

const briefFor = ({ title, goal, doneWhen, added, paths }: DelegateItem, forAll: string, state: MissionState): string => briefOf({ title, goal, forAll, doneWhen, added, paths }, state.language);

/** A task that its agent could not be shown whole is not handed out, and neither is what waits for it. */
function byLength(state: MissionState, { delegate: items, forAll }: Pick<StepOutput, 'delegate' | 'forAll'>): { fit: DelegateItem[]; long: { item: DelegateItem; size: number }[]; behindThem: DelegateItem[] } {
  const long = items.map(item => ({ item, size: quotedBytes(briefFor(item, forAll, state)) })).filter(({ size }) => size > TASK_ROOM);
  const gone = new Set(long.map(({ item }) => item));
  const keys = new Set([...gone].map(({ key }) => key));
  for (let before = -1; before < gone.size;) {
    before = gone.size;
    for (const item of items) if (!gone.has(item) && item.after.some(key => keys.has(key))) { gone.add(item); keys.add(item.key); }
  }
  return { fit: items.filter(item => !gone.has(item)), long, behindThem: [...gone].slice(long.length) };
}

async function delegate(turn: Turn, items: DelegateItem[]): Promise<boolean> {
  const { state, agentId, output: { forAll }, blobs, write } = turn;
  if (!items.length) return false;
  const asked = withinReason(turn, items, MOST.delegate, 'delegate', item => item.title);
  const { fit, long, behindThem } = byLength(state, { delegate: asked, forAll });
  const { accepted, refused } = planDelegation(state, agentId, fit);
  const briefs = await Promise.all(accepted.map(async ({ item, data }) => {
    const text = briefFor({ ...item, title: data.title, added: data.added, paths: data.grant.paths }, forAll, state);
    return { text, ref: await blobs.put(text) };
  }));
  accepted.forEach(({ item, data }, index) => {
    const { text, ref } = briefs[index]!;
    const shown = { title: cut(data.title, 200), goal: cut(item.goal, GOAL_CHARS), added: cutList(data.added, state) };
    write({ type: 'agent.created', by: agentId, data: { ...data, ...shown, briefRef: ref } }, text);
  });
  const kb = (size: number) => Math.ceil(size / 1024);
  const shared = forAll.trim() ? say(state.language, `，其中 \`forAll\` 占 ${kb(quotedBytes(forAll))} KB`, `, ${kb(quotedBytes(forAll))} KB of it \`forAll\``) : '';
  for (const { item, size } of long) {
    refuse(turn, { op: 'delegate', target: item.key || cut(item.title, 80), class: 'limit', text: say(state.language,
      `这份任务有 ${kb(size)} KB${shared}，对方最多看得到 ${kb(TASK_ROOM)} KB（约 5,000 个汉字），所以没有派出去。几份任务都一样的话只在 \`forAll\` 里写一次，文件里已经有的只写在哪里看，或者把它分成几份`,
      `This task has ${kb(size)} KB${shared}. The agent can be shown ${kb(TASK_ROOM)} KB, so it was not handed out. Write what several tasks share once in \`forAll\`, name the file for what stands in a file already, or divide it`) });
  }
  for (const item of behindThem) refuse(turn, { op: 'delegate', target: item.key || cut(item.title, 80), class: 'address', text: say(state.language, '它要等的那一项太长，没有派出去。把那一项写短，再一起交上来', 'It should wait for one that was too long and was not handed out. Shorten that one and hand in both again') });
  for (const item of refused) refuse(turn, item);
  return refused.length + long.length + behindThem.length > 0 || asked.length < items.length;
}

function childrenToStop(turn: Turn): string[] {
  const { state, agentId, output } = turn;
  return withinReason(turn, [...new Set(output.stop)], MOST.stop, 'stop', id => id).filter(id => {
    const child = state.agents[id];
    if (child?.parentId === agentId) return !ended(child);
    const text = say(state.language, '你只能停止自己直接派出的下级', 'You can only stop agents that you created yourself');
    refuse(turn, { op: 'stop', target: id, class: 'address', text });
    return false;
  });
}

/** A text that lost its end says so, and where the whole of it stands. */
function shortened(text: string, most: number, language: MissionState['language']): string {
  const missing = text.trim().length - most;
  return missing <= 0 ? text.trim() : `${cut(text, most)}${say(language, `（后面还有 ${missing} 个字符，见这一步的完整回答）`, ` (${missing} more characters, see the full answer of this step)`)}`;
}

/** Lists of a report. The whole of them is in the answer of the step, which is kept. */
function cutList(items: string[], { language }: Pick<MissionState, 'language'>): string[] {
  const kept = items.map(item => shortened(item, ENTRY_CHARS, language)).filter(Boolean);
  if (kept.length <= LIST_ITEMS) return kept;
  const more = kept.length - LIST_ITEMS + 1;
  return [...kept.slice(0, LIST_ITEMS - 1), say(language, `……还有 ${more} 条，见这一步的完整回答`, `... and ${more} more, see the full answer of this step`)];
}

/** The report as it is kept: the agent's words, the program's facts, and where they do not fit. */
export function reportRow(said: NonNullable<StepOutput['report']>, ref: string | null, facts: HostFacts, gate: GateProblem[], state: Pick<MissionState, 'language'>): ReportRow {
  return {
    outcome: said.outcome, plain: shortened(said.plain, PLAIN_CHARS * 2, state.language), ref, verdict: said.verdict,
    claims: said.claims.slice(0, LIST_ITEMS * 2).map(claim => ({ ...claim, text: cut(claim.text, ITEM_CHARS) })),
    failures: cutList(said.failures, state), decisions: cutList(said.decisions, state), open: cutList(said.open, state), facts, gate,
  };
}
