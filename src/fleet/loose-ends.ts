/**
 * Words that have not reached anybody yet: of the person to an agent, and of an agent to the person. None of them may
 * be lost in silence. An agent that is done makes one more step for what it has not read, and when it cannot make one,
 * the words go to the next one above. What is still open when the mission ends is shown to the person.
 */
import type { Blobs } from './contracts.js';
import type { Ledger } from './ledger.js';
import { LEAD } from './opening.js';
import { inline } from './prompt-text.js';
import { say } from './say.js';
import type { MessageRow, MissionState, Notice } from './types.js';
import { openTickets } from './waits.js';

/** Notices that pass on what the person has said or done. Each can be understood by whoever gets it in the end. */
const NEWS: readonly Notice['kind'][] = ['owner', 'rule'];
/** Lines of one question to the person. */
const MOST = 8;

const mailTo = (state: MissionState, id: string): MessageRow[] => {
  const { unread } = state.agents[id]!;
  return state.messages.filter(row => row.from === 'owner' && unread.includes(row.id));
};
const newsFor = (state: MissionState, id: string): string[] => state.agents[id]!.notices.filter(({ kind }) => NEWS.includes(kind)).map(({ text }) => text);

export const hasUnread = (state: MissionState, id: string): boolean => mailTo(state, id).length + newsFor(state, id).length > 0;

/** What an agent that ends has not read, in words for the one above. */
export async function unreadWords(state: MissionState, id: string, blobs: Blobs): Promise<string[]> {
  const who = `${id} ${inline(state.agents[id]!.title)}`;
  const mail = await Promise.all(mailTo(state, id).map(async ({ plain, bodyRef }) => {
    const text = bodyRef ? await blobs.get(bodyRef).catch(() => plain) : plain;
    return say(state.language, `用户写给 ${who} 的话，它到结束都没有读到：\n${text}`, `The owner wrote this to ${who}, which ended without reading it:\n${text}`);
  }));
  return [...mail, ...newsFor(state, id)];
}

/** Questions to the person without whose answer somebody could not go on. */
export const blockingQuestions = (state: MissionState): string[] => openTickets(state).filter(({ kind, blocking }) => kind === 'question' && blocking).map(({ id, agentId, question }) => {
  const who = `${agentId} ${inline(state.agents[agentId!]!.title)}`;
  return say(state.language, `${who} 问（${id}）：${inline(question, 2_000)}`, `${who} asks (${id}): ${inline(question, 2_000)}`);
});

/** Nobody will read an answer any more. Closes what is open and tells the person what that leaves behind. */
export function closeQuestions(ledger: Ledger): void {
  const { state } = ledger;
  const { language } = state;
  // Whoever stops a mission, or sees it fail, knows that nobody goes on. A result looks as if nothing were missing.
  const undecided = state.agents[LEAD]!.status === 'done' ? blockingQuestions(state) : [];
  const unread = [...mailTo(state, LEAD).map(({ plain }) => plain), ...newsFor(state, LEAD)].map(text => inline(text, 600));
  for (const { id } of openTickets(state)) {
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
