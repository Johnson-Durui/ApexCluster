/**
 * Words that have not reached anybody yet: of the person to an agent, of an agent to the person, and of one agent to
 * another. None of them may be lost in silence. An agent that is done makes one more step for what the person or its
 * parent wants of it. When it cannot make one, words of the person go to the next one above, and letters of agents back
 * to whoever wrote them. What is still open when the mission ends is shown to the person.
 */
import type { Blobs } from './contracts.js';
import type { Ledger } from './ledger.js';
import { LEAD } from './opening.js';
import type { StepOutput } from './output.js';
import { inline } from './prompt-text.js';
import { say } from './say.js';
import type { MessageKind, MessageRow, MissionState, Notice } from './types.js';
import { openTickets } from './waits.js';

/** Notices that pass on what the person has said or done. Each can be understood by whoever gets it in the end. */
const NEWS: readonly Notice['kind'][] = ['owner', 'rule'];
/** With these a parent wants something else of its child than before. */
const ORDERS: readonly MessageKind[] = ['correction', 'handoff'];
const MOST_POINTS = 20;
/** Lines of one question to the person. */
const MOST = 8;

const mailTo = (state: MissionState, id: string): MessageRow[] => {
  const { unread } = state.agents[id]!;
  return state.messages.filter(row => row.from === 'owner' && unread.includes(row.id));
};
const newsFor = (state: MissionState, id: string): string[] => state.agents[id]!.notices.filter(({ kind }) => NEWS.includes(kind)).map(({ text }) => text);

/** Asked for every author whose change waits, so the few unread ones are looked at and not the whole mail. */
export function hasUnread(state: MissionState, id: string): boolean {
  const { unread, parentId } = state.agents[id]!;
  return newsFor(state, id).length > 0 || (unread.length > 0 && state.messages.some(row => unread.includes(row.id) && (row.from === 'owner' || (row.from === parentId && ORDERS.includes(row.kind)))));
}

/** Letters of agents that this one has not read, by who wrote them. */
export function lettersTo(state: MissionState, id: string): Map<string, MessageRow[]> {
  const { unread } = state.agents[id]!;
  const letters = new Map<string, MessageRow[]>();
  if (!unread.length) return letters;
  for (const row of state.messages) if (row.from !== 'owner' && unread.includes(row.id)) letters.set(row.from, [...letters.get(row.from) ?? [], row]);
  return letters;
}

/** What an agent that ends has not read, in words for the one above. */
export async function unreadWords(state: MissionState, id: string, blobs: Blobs): Promise<string[]> {
  const who = `${id} ${inline(state.agents[id]!.title)}`;
  const mail = await Promise.all(mailTo(state, id).map(async ({ plain, bodyRef }) => {
    const text = bodyRef ? await blobs.get(bodyRef).catch(() => plain) : plain;
    return say(state.language, `用户写给 ${who} 的话，它到结束都没有读到：\n${text}`, `The owner wrote this to ${who}, which ended without reading it:\n${text}`);
  }));
  return [...mail, ...newsFor(state, id)];
}

/**
 * Choices and open points of reports that did not count, the newest first, without those that stand in `now` too. An
 * agent that hands in again tends to write only what is new, and what the first report said would be lost.
 */
export async function earlierPoints(state: MissionState, id: string, blobs: Blobs, now: string[] = []): Promise<string[]> {
  const points: string[] = [];
  for (const ref of [...state.agents[id]!.drafts ?? []].reverse()) {
    const text = await blobs.get(ref).catch(() => null); // the newer reports are enough to go on
    const report = text === null ? null : (JSON.parse(text) as StepOutput).report;
    for (const point of report ? [...report.decisions, ...report.open] : []) {
      if (point.trim() && ![...now, ...points].some(other => isAlike(point, other))) points.push(point.trim());
    }
  }
  const more = points.length - MOST_POINTS;
  return more <= 0 ? points : [...points.slice(0, MOST_POINTS), say(state.language, `……还有 ${more} 条，见它更早的回答`, `... and ${more} more, see its earlier answers`)];
}

/** Said again in nearly the same words: one holds the other, or they share most pairs of letters. */
function isAlike(a: string, b: string): boolean {
  const [one, other] = [a, b].map(text => text.toLowerCase().replace(/[\s\p{P}]+/gu, '')) as [string, string];
  if (!one || !other || one.includes(other) || other.includes(one)) return true;
  const pairs = (text: string) => new Set(Array.from({ length: text.length - 1 }, (_, index) => text.slice(index, index + 2)));
  const [mine, theirs] = [pairs(one), pairs(other)];
  return 2 * [...mine].filter(pair => theirs.has(pair)).length > 0.6 * (mine.size + theirs.size);
}

/** Questions to the person without whose answer somebody could not go on. */
export const blockingQuestions = (state: MissionState): string[] => openTickets(state).filter(({ kind, blocking }) => kind === 'question' && blocking).map(({ id, agentId, question }) => {
  const who = `${agentId} ${inline(state.agents[agentId!]!.title)}`;
  return say(state.language, `${who} 问（${id}）：${inline(question, 2_000)}`, `${who} asks (${id}): ${inline(question, 2_000)}`);
});

/**
 * Nobody will read an answer any more. Closes what is open and tells the person what that leaves behind. That a change
 * was not taken back is no question of an agent: it is the answer to an order of the person, and stays until it is read.
 */
export function closeQuestions(ledger: Ledger): void {
  const { state } = ledger;
  const { language } = state;
  // Whoever stops a mission, or sees it fail, knows that nobody goes on. A result looks as if nothing were missing.
  const undecided = state.agents[LEAD]!.status === 'done' ? blockingQuestions(state) : [];
  const unread = [...mailTo(state, LEAD).map(({ plain }) => plain), ...newsFor(state, LEAD)].map(text => inline(text, 600));
  for (const { id, kind, about } of openTickets(state)) {
    if (kind === 'landing' && about !== null && Object.hasOwn(state.candidates, about)) continue;
    ledger.write({ type: 'ticket.answered', by: 'program', data: { id, answer: say(language, '任务已经结束', 'the mission has ended'), by: 'nobody' } });
  }
  tell(ledger, say(language, '总负责人交了结果，但是有成员要等你回答才能往下做，而你还没有回答：', 'The lead has handed in its result, although these questions had to be answered by you first and were not:'), undecided);
  tell(ledger, say(language, '你说的这些话，直到任务结束也没有人读到：', 'The mission has ended, and nobody has read these words of yours:'), unread);
}

function tell(ledger: Ledger, head: string, lines: string[]): void {
  const { state } = ledger;
  if (!lines.length) return;
  const more = lines.length > MOST ? [say(state.language, `- 还有 ${lines.length - MOST} 条`, `- and ${lines.length - MOST} more`)] : [];
  const question = [head, ...lines.slice(0, MOST).map(line => `- ${line}`), ...more].join('\n');
  ledger.write({ type: 'ticket.opened', by: 'program', data: { id: `t${state.next.ticket}`, kind: 'alert', agentId: null, question, options: ['ok'], ifNoAnswer: null, until: null, blocking: false, about: null } });
}
