/**
 * What an agent reads before a step: who it is and how the work goes (system), and everything it needs now (prompt).
 * An agent remembers nothing between steps, so the prompt is put together anew each time from the state of the mission.
 */
import type { Blobs } from './contracts.js';
import {
  CLI, askedPart, boardPart, childrenPart, leftPart, mailPart, noticesPart, notesPart, nowPart, ownerPart, placePart, requestPart, resultsPart,
  RULES_ROOM, rulesPart, TASK_ROOM, taskPart, termsPart, type View,
} from './prompt-parts.js';
import { beginning, bytes, clean, inline, laidOpen, listing, passage, together } from './prompt-text.js';
import { systemPrompt } from './prompt-words.js';
import { say } from './say.js';
import type { Language, MissionState } from './types.js';

const KB = 1024;
/** System and prompt together. */
const WHOLE = 72 * KB;
/** The order in which the agent reads. */
const ORDER = ['request', 'task', 'place', 'rules', 'terms', 'owner', 'notices', 'mail', 'asked', 'children', 'results', 'board', 'notes', 'left', 'now'] as const;
type Part = typeof ORDER[number];
/** The most that each part may take. A CLI cannot ask for the rest of the request, so it gets more of it at once. */
const MOST: Record<Part, number> = {
  request: 12 * KB, task: TASK_ROOM + KB, place: 4 * KB, rules: RULES_ROOM, terms: 2 * KB, owner: 14 * KB, notices: 20 * KB, mail: 12 * KB, asked: 3 * KB,
  children: 12 * KB, results: 24 * KB, board: 4 * KB, notes: 10 * KB, left: 4 * KB, now: 2 * KB,
};
const REQUEST_FOR_CLI = 28 * KB;
/** The material of a check: the task of the author, the files, and as much of the patch as fits. */
const REVIEW = 40 * KB;
/** Kept free of the request, so that a very long one leaves room for notes and mail. */
const AFTER_REQUEST = 16 * KB;
/** Kept free for the request by everything that is put in before it. */
const LEAST_REQUEST = 8 * KB;
/** Kept free for new words of the owner while the notes of the program are put in. */
const LEAST_OWNER = 6 * KB;

/** `read`: the messages that stand in the prompt. `notices`: how many of the agent's notices do, from the first one. What does not fit comes with the next step. */
export interface Prompt { system: string; prompt: string; read: string[]; notices: number }

export async function buildPrompt(input: { state: MissionState; agentId: string; blobs: Blobs; last: boolean }): Promise<Prompt> {
  const { state, agentId, blobs, last } = input;
  const row = state.agents[agentId]!;
  const { language } = state;
  const hostTools = !CLI.includes(row.seat.runner);
  const view: View = { state, row, blobs, hostTools, last, t: (zh, en) => say(language, zh, en) };
  const system = systemPrompt({ role: row.role, language, writes: row.role === 'worker' && row.grant.write, hostTools, compares: row.checks !== null });

  const parts = new Map<Part, string>();
  let room = WHOLE - bytes(system);
  const put = (part: Part, text: string): void => {
    if (!text) return;
    parts.set(part, text);
    room -= bytes(text) + 2;
  };
  const most = (part: Part, limit = MOST[part]): number => Math.min(limit, room - 2);

  // What matters most is put in first; if the room runs out, it is missing at the other end.
  const unread = state.messages.filter(message => row.unread.includes(message.id));
  const news = { owner: unread.some(message => message.from === 'owner'), questions: unread.filter(message => message.kind === 'question').length };
  put('now', nowPart(view, news));
  put('left', leftPart(view, most('left')));
  if (!row.checks) put('task', await taskPart(view, most('task')));
  put('rules', rulesPart(view, most('rules')));
  const notices = noticesPart(view, Math.min(most('notices'), room - LEAST_REQUEST - LEAST_OWNER));
  put('notices', notices.text);
  const owner = await ownerPart(view, Math.min(most('owner'), room - LEAST_REQUEST));
  put('owner', owner.text);
  put('request', await requestPart(view, Math.min(most('request', hostTools ? MOST.request : REQUEST_FOR_CLI), Math.max(LEAST_REQUEST, room - AFTER_REQUEST))));
  if (row.checks) put('task', await taskPart(view, most('task', REVIEW)));
  put('notes', await notesPart(view, most('notes')));
  const mail = await mailPart(view, most('mail'));
  put('mail', mail.text);
  put('children', childrenPart(view, most('children')));
  put('place', placePart(view, most('place')));
  put('asked', askedPart(view, most('asked')));
  put('results', await resultsPart(view, most('results')));
  const subject = [row.title, parts.get('task') ?? '', row.parentId === null ? state.request.text : ''].join('\n');
  put('board', boardPart(view, most('board'), subject));
  put('terms', termsPart(view, most('terms'), [...parts.values()].join('\n')));

  return { system, prompt: ORDER.flatMap(part => parts.get(part) ?? []).join('\n\n'), read: [...owner.shown, ...mail.shown], notices: notices.shown };
}

/**
 * The task as the child reads it. Everything in it is what the delegator said; the program shows rights and paths once
 * more itself. `forAll` stands word for word in every task that was handed out in the same step.
 */
export function briefOf(plan: { title: string; goal: string; forAll?: string; doneWhen: string[]; added: string[]; paths: string[] }, language: Language): string {
  const t = (zh: string, en: string) => say(language, zh, en);
  const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ').trim();
  const list = (heading: string, items: string[]) => {
    const lines = items.map(oneLine).filter(Boolean).map(item => `- ${item}`);
    return lines.length ? [`${heading}\n${lines.join('\n')}`] : [];
  };
  const shared = clean(plan.forAll ?? '').trim();
  return [
    `# ${oneLine(plan.title)}`,
    clean(plan.goal).trim(),
    ...(shared ? [`${t('## 大家共用的约定（同一批的每份任务里都是这几句）', '## What all of you share (the same words stand in every task of this batch)')}\n${shared}`] : []),
    ...list(t('## 完成标准', '## Done when'), plan.doneWhen),
    ...list(t('## 归它改的文件', '## Files it may change'), plan.paths),
    ...list(t('## 用户没有要求、由上级加上的', '## Added by the parent, not asked for by the owner'), plan.added),
  ].filter(Boolean).join('\n\n');
}

export interface ReviewInput {
  task: string; patch: string; files: string[];
  /** What the program has run on this change before the look, in one line for people. '': the mission names no checks. null: they could not run. */
  ran?: string | null;
  /** What was said about the version before, when this one is a correction. */
  before?: string | null;
}

/**
 * What a checker gets for a change: the task of the author, letter for letter as the author read it, the files, and as
 * much of the patch as fits. The rest it reads in the folder.
 */
export function reviewBrief(input: ReviewInput, language: Language): string {
  const t = (zh: string, en: string) => say(language, zh, en);
  const intro = t(
    '# 检查一份改动\n作者写完了，改动还没有合入。当前文件夹里的项目已经带上这份改动，和合入以后一样。先拿用户的原话和他后来说的话逐句核对，再按作者接到的任务逐条核对。任务是上级写的，可能写错：它和用户的话对不上时，以用户的话为准，这也算真正的问题；抄下用户的那句话，写明作者该怎么改。改动以前能用、现在不行，而用户没有要求的，也一样。结论写在 `verdict` 里。',
    '# Check a change\nThe author has finished, and the change has not landed yet. The current folder holds the project with this change in it, as it will be after landing. Go through what the owner asked for and said later, sentence by sentence, then through the task the author was given. The parent wrote that task and it can be wrong: where it does not fit the owner\'s words, the owner\'s words count, and that is a real problem too. Copy the owner\'s sentence and say what the author should do instead. The same goes for whatever worked before the change and no longer does, unless the owner asked for that. Give your answer in `verdict`.',
  );
  const tests = input.ran
    ? t(`程序已经在这份改动上运行过检查：${inline(input.ran, KB)}。不用照着测试再推一遍，去找测试没有测到的。`, `The program has run the checks on this change: ${inline(input.ran, KB)}. Do not follow the tests by hand; look for what they do not test.`)
    : input.ran === '' ? t('这个任务没有指定检查命令，所以没有收据。这不是不通过的理由，也不是写 "none" 的理由。', 'No checks were named for this mission, so there is no receipt. That is no reason to fail the change or to answer "none".')
      : t('检查这次没有能运行，合入之前程序会再试，通过了才合入。没有收据不是不通过的理由，也不是写 "none" 的理由。', 'The checks could not run this time. The program tries again before landing, and the change only lands when they pass. That there is no receipt is no reason to fail the change or to answer "none".');
  const given = beginning(clean(input.task).trim(), TASK_ROOM);
  const task = [
    passage({ head: t('## 作者接到的任务', '## The task of the author'), text: given.text }, Infinity, ''),
    // Only in missions from before tasks had a largest size.
    ...(given.cut ? [t('（任务还有后面的部分，这里放不下，作者也没有看到。不能因此退回。）', '(The task goes on. It did not fit here, and the author was not shown it either, so do not send the change back for it.)')] : []),
  ].join('\n');
  const before = input.before ? passage({
    head: t('## 上一次检查\n这份改动被退回过。下面是上次写的。先看指出的问题是否真的改好，再看新改的地方有没有带来新问题。', '## The last check\nThis change was sent back before. This is what was written then. See first whether those problems are really solved, then whether the new changes bring new ones.'),
    text: clean(input.before).trim(),
  }, 6 * KB, t('（后面还有，没有放进来。）', '(There is more, which is not included.)')) : '';
  const files = listing(
    t(`## 改到的文件（${input.files.length} 个）`, `## Changed files (${input.files.length})`), input.files.map(file => `- ${inline(laidOpen(file))}`), 3 * KB,
    missing => t(`- 还有 ${missing} 个`, `- ${missing} more`),
  ).text;
  const patch = laidOpen(input.patch);
  const hidden = patch.includes('<U+') ? `\n${t('像 <U+200B> 这样的，是文件里一个看不见的字符，程序把它的编号写了出来。没有人要求的，要当作问题。', 'Something like <U+200B> is a character in the file that nobody can see; the program has written out its number. Where nobody asked for it, it is a problem.')}` : '';
  const heading = t('## 补丁', '## The patch') + hidden;
  const pieces = patch.split(/^(?=diff --git )/m).filter(piece => piece.trim());
  const passages = pieces.map((text, index) => ({ head: t(`### 第 ${index + 1} 段，共 ${pieces.length} 段`, `### Part ${index + 1} of ${pieces.length}`), text: text.trimEnd() }));
  const missing = t('（还有一些文件的改动没有放进来，请直接看文件。）', '(The changes of some files are not included. Look at the files themselves.)');
  const compose = (room: number): string => {
    const shown = together(passages, room, t('（这个文件的改动没有显示完，请直接看文件。）', '(This part goes on. Look at the file itself.)'), 500);
    return [intro, tests, task, before, files, [heading, ...shown, ...(shown.length < pieces.length ? [missing] : [])].join('\n')].filter(Boolean).join('\n\n');
  };
  let room = REVIEW - bytes(compose(0));
  let brief = compose(room);
  // The prompt quotes all of this once more, which takes two bytes for each line.
  while (room > 0 && bytes(brief) + 2 * brief.split('\n').length > REVIEW - KB) {
    room -= KB;
    brief = compose(room);
  }
  return brief;
}
