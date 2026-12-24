/**
 * What an agent reads before a step: who it is and how the work goes (system), and everything it needs now (prompt).
 * An agent remembers nothing between steps, so the prompt is put together anew each time from the state of the mission.
 */
import type { Blobs } from './contracts.js';
import {
  CLI, askedPart, boardPart, childrenPart, leftPart, mailPart, noticesPart, notesPart, nowPart, ownerPart, placePart, requestPart, resultsPart,
  rulesPart, taskPart, termsPart, type View,
} from './prompt-parts.js';
import { bytes, clean, inline, listing, passage, together } from './prompt-text.js';
import { systemPrompt } from './prompt-words.js';
import { say } from './say.js';
import type { Language, MissionState } from './types.js';

const KB = 1024;
/** System and prompt together. */
const WHOLE = 60 * KB;
/** The order in which the agent reads. */
const ORDER = ['request', 'task', 'place', 'rules', 'terms', 'owner', 'notices', 'mail', 'asked', 'children', 'results', 'board', 'notes', 'left', 'now'] as const;
type Part = typeof ORDER[number];
/** The most that each part may take. A CLI cannot ask for the rest of the request, so it gets more of it at once. */
const MOST: Record<Part, number> = {
  request: 12 * KB, task: 8 * KB, place: 4 * KB, rules: 5 * KB, terms: 2 * KB, owner: 14 * KB, notices: 6 * KB, mail: 8 * KB, asked: 2 * KB,
  children: 7 * KB, results: 24 * KB, board: 4 * KB, notes: 8 * KB, left: 4 * KB, now: 2 * KB,
};
const REQUEST_FOR_CLI = 28 * KB;
/** The material of a check holds the whole patch. */
const REVIEW = 30 * KB;
/** Kept free of the request, so that a very long one leaves room for the task, notes and mail. */
const AFTER_REQUEST = 16 * KB;

export async function buildPrompt(input: { state: MissionState; agentId: string; blobs: Blobs; last: boolean }): Promise<{ system: string; prompt: string; read: string[] }> {
  const { state, agentId, blobs, last } = input;
  const row = state.agents[agentId]!;
  const { language } = state;
  const hostTools = !CLI.includes(row.seat.runner);
  const view: View = { state, row, blobs, hostTools, last, t: (zh, en) => say(language, zh, en) };
  const system = systemPrompt({ role: row.role, language, writes: row.role === 'worker' && row.grant.write, hostTools });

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
  const owner = await ownerPart(view, most('owner'));
  put('owner', owner.text);
  put('rules', rulesPart(view, most('rules')));
  put('notices', noticesPart(view, most('notices')));
  put('request', await requestPart(view, Math.min(most('request', hostTools ? MOST.request : REQUEST_FOR_CLI), room - AFTER_REQUEST)));
  put('task', await taskPart(view, most('task', row.checks ? REVIEW : MOST.task)));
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

  return { system, prompt: ORDER.flatMap(part => parts.get(part) ?? []).join('\n\n'), read: [...owner.shown, ...mail.shown] };
}

/** The task as the child reads it. Everything in it is what the delegator said; the program shows rights and paths once more itself. */
export function briefOf(plan: { title: string; goal: string; doneWhen: string[]; added: string[]; paths: string[] }, language: Language): string {
  const t = (zh: string, en: string) => say(language, zh, en);
  const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ').trim();
  const list = (heading: string, items: string[]) => {
    const lines = items.map(oneLine).filter(Boolean).map(item => `- ${item}`);
    return lines.length ? [`${heading}\n${lines.join('\n')}`] : [];
  };
  return [
    `# ${oneLine(plan.title)}`,
    clean(plan.goal).trim(),
    ...list(t('## 完成标准', '## Done when'), plan.doneWhen),
    ...list(t('## 归它改的文件', '## Files it may change'), plan.paths),
    ...list(t('## 用户没有要求、由上级加上的', '## Added by the parent, not asked for by the owner'), plan.added),
  ].filter(Boolean).join('\n\n');
}

/** What a checker gets for a change: the task of the author, the files, and as much of the patch as fits. The rest it reads in the folder. */
export function reviewBrief(input: { task: string; patch: string; files: string[] }, language: Language): string {
  const t = (zh: string, en: string) => say(language, zh, en);
  const intro = t(
    '# 检查一份改动\n作者写完了，改动还没有合入。当前文件夹就是作者的文件夹，改动已经在里面。请按作者接到的任务逐条核对，结论写在 `verdict` 里。',
    '# Check a change\nThe author has finished, and the change has not landed yet. The current folder is the author\'s, with the change in it. Go through the task the author was given, point by point, and give your answer in `verdict`.',
  );
  const task = passage({ head: t('## 作者接到的任务', '## The task of the author'), text: clean(input.task).trim() }, 8 * KB, t('（后面的部分放不下了。）', '(The rest did not fit.)'));
  const files = listing(
    t(`## 改到的文件（${input.files.length} 个）`, `## Changed files (${input.files.length})`), input.files.map(file => `- ${inline(file)}`), 3 * KB,
    missing => t(`- 还有 ${missing} 个`, `- ${missing} more`),
  ).text;
  const heading = t('## 补丁', '## The patch');
  const pieces = clean(input.patch).split(/^(?=diff --git )/m).filter(piece => piece.trim());
  const passages = pieces.map((text, index) => ({ head: t(`### 第 ${index + 1} 段，共 ${pieces.length} 段`, `### Part ${index + 1} of ${pieces.length}`), text: text.trimEnd() }));
  const missing = t('（还有一些文件的改动没有放进来，请直接看文件。）', '(The changes of some files are not included. Look at the files themselves.)');
  const compose = (room: number): string => {
    const shown = together(passages, room, t('（这个文件的改动没有显示完，请直接看文件。）', '(This part goes on. Look at the file itself.)'), 500);
    return [intro, task, files, [heading, ...shown, ...(shown.length < pieces.length ? [missing] : [])].join('\n')].filter(Boolean).join('\n\n');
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
