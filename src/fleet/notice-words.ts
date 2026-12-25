/** What the program tells an agent whose report is not filed yet, and the one above when an agent has come to a bad end. */
import { inline } from './prompt-text.js';
import { say } from './say.js';
import type { AgentRow, GateProblem, Language, Notice } from './types.js';

export function readFirst(language: Language): Notice {
  return { kind: 'retry', text: say(language, '你交报告的时候，用户或你的上级又写了话给你，你还没有读到，所以这份报告先不算。请先读，改掉该改的，再交一次', 'When you handed in, the owner or your parent had written something to you that you had not read, so that report does not count yet. Read it first, change what has to change, then hand in again') };
}

/** The same for a change that is on its way to the trunk. */
export const readBeforeLanding = (language: Language): string => say(language, '在它落地之前，用户或你的上级又写了话给你，你还没有读到。请先读，改掉该改的，再交一次。',
  'Before it could land, the owner or your parent wrote something to you that you have not read. Read it first, change what has to change, then hand in again.');

/** For an agent whose report did not count: the next one takes its place, and what only the first one said would be gone. */
export const repeatThese = (language: Language, points: string[]): string => [
  say(language, '你下一份报告会代替这一份。上次写下的选择和没解决的事，现在仍然成立的，要再写一遍：', 'Your next report takes the place of this one. Choices and open points that you had written down and that still hold have to stand in it again:'),
  ...points.map(point => `- ${inline(point, 1_000)}`),
].join('\n');

/** For the one who wrote letters to an agent that has ended without reading them. */
export const neverRead = (language: Language, { id, title }: AgentRow, letters: { id: string; plain: string }[]): string => [
  say(language, `${id} ${inline(title)} 已经结束，没有读到你写给它的话。要紧的事请另派任务，或写给还在工作的人：`, `${id} ${inline(title)} has ended without reading what you wrote to it. If it still matters, hand it out as a task or write to somebody who is at work:`),
  ...letters.map(letter => `- ${letter.id}: ${inline(letter.plain, 600)}`),
].join('\n');

/** What the parent of an author is asked when a change comes back again and again. The program asks, and says so. */
export function sameAgain(language: Language, { id, title }: AgentRow, times: number, reasons: string[]): { plain: string; body: string; ifNoAnswer: string } {
  const plain = say(language, `程序代 ${id} 问：它的改动因为同一种原因第 ${times} 次被退回。是不是你任务里的某条要求该改？`, `The program asks for ${id}: its change came back for the same reason, time ${times}. Does something in your task have to change?`);
  const choices = say(language, '请用 answer 回答，选一样：把某条要求改简单（写明哪一句、改成什么）；去掉某条要求，剩下的写进报告；或者“照旧”，让它按原来的任务再改一次。',
    'Reply with an answer and choose: make a demand simpler (which sentence, and what it becomes); drop one, and leave the rest to the report; or "as before", and it corrects the change once more as the task stands.');
  const why = say(language, `${id} ${inline(title)} 被退回的原因：`, `Why ${id} ${inline(title)} was sent back:`);
  return { plain, body: [plain, choices, why, ...reasons.map(reason => `- ${inline(reason, 2_000)}`)].join('\n'), ifNoAnswer: say(language, '按现在的任务再改一次', 'it corrects the change once more as the task stands') };
}

export function stillOpen(language: Language, questions: string[]): string {
  const head = say(language, '你要结束，可是有人要等用户回答才能往下做，用户还没有回答。next 写 "wait" 就能等到回答。你不等也可以，那就把没有定下来的写进报告的 open，程序会告诉用户。',
    'You want to end, but these questions to the owner have to be answered before somebody can go on, and they are not. With next "wait" you wait for the answer. If you do not wait, put under open in your report what was not decided; the program will tell the owner.');
  return [head, ...questions.map(line => `- ${line}`)].join('\n');
}

export function sideBySide(language: Language, gate: GateProblem[]): string {
  const head = say(language, '你的报告和程序看到的事实对不上。请改正报告，或把缺的做完。下一次会原样归档：', 'Your report does not fit what the program saw. Correct the report or do what is missing. Next time it is filed as it is:');
  return [head, ...gate.map(({ said, fact }) => say(language, `- 你写：${inline(said, 1_000)}；事实：${inline(fact, 1_000)}`, `- You wrote: ${inline(said, 1_000)}; fact: ${inline(fact, 1_000)}`))].join('\n');
}

/** For the agent above. A reason that is missing here is shown as it is. */
const REASONS: Record<string, [string, string]> = {
  unreadable: ['它的回答多次读不出来', 'its answers could not be read, several times'],
  timeout: ['它的步骤多次超时', 'its steps ran out of time, several times'],
  budget: ['预算用完了', 'its budget is used up'],
  steps: ['步数用完了', 'it has used all its steps'],
  returns: ['它的修改退回太多次', 'its change came back too often'],
  'unknown-exit': ['不能确认它的程序已经结束，它的文件夹不再使用', 'nobody can tell whether its program has ended, so its folder is not used again'],
  owner: ['用户停止了它', 'the owner stopped it'],
  upstream: ['它要等的那一项没有完成', 'an agent it had to wait for did not finish'],
  dropped: ['用户放弃了它的修改', 'the owner dropped its change'],
  unseen: ['没有别家的模型能看它的修改，用户决定不落地，修改留在它自己的分支上', 'no model of another family could look at its change, and the owner decided that it stays on its own branch and does not land'],
  unknown: ['原因不明', 'the reason is not known'],
};

export function badEnd(language: Language, { id, title, status, said }: AgentRow, why: string): string {
  const reason = REASONS[why];
  const head = status === 'failed' ? say(language, `${id} ${inline(title)} 失败了`, `${id} ${inline(title)} failed`) : say(language, `${id} ${inline(title)} 被停止了`, `${id} ${inline(title)} was stopped`);
  const tail = said ? say(language, `它最后说：${inline(said, 1_000)}`, `Its last words: ${inline(said, 1_000)}`) : '';
  return `${head}: ${reason ? say(language, ...reason) : inline(why, 1_000)}. ${tail}`.trim();
}
