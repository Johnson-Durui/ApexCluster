/**
 * The result of a mission as one Markdown file. The words of the lead come first and the records of the program below
 * them, so that whoever gets the file can tell what was claimed from what was seen.
 */
import type { Blobs } from './contracts.js';
import { landedFacts, leftBehind } from './final.js';
import { clean } from './prompt-text.js';
import { say } from './say.js';
import { testsLine } from './tests-line.js';
import type { CandidateRow, HostFacts, MissionState, MissionStatus, ReportRow, TicketRow } from './types.js';

type Say = (zh: string, en: string) => string;
type Words = readonly [zh: string, en: string];
const STATUS: Record<MissionStatus, Words> = {
  running: ['正在运行', 'running'], paused: ['已暂停', 'paused'], finishing: ['正在收尾', 'wrapping up'], stopping: ['正在停止', 'being stopped'],
  interrupted: ['被中断', 'interrupted'], finished: ['已结束', 'finished'], stopped: ['被停止', 'stopped'], failed: ['没有成功', 'failed'],
};
const OUTCOME: Record<ReportRow['outcome'], Words> = {
  completed: ['负责人说：全部完成。', 'The lead says: completed.'],
  partial: ['负责人说：完成了一部分。', 'The lead says: partly completed.'],
  failed: ['负责人说：没有做成。', 'The lead says: not achieved.'],
};
const VERDICT: Record<NonNullable<HostFacts['verdict']>, Words> = {
  passed: ['检查通过', 'checks passed'], failed: ['检查没有通过', 'checks failed'], doubt: ['有疑问', 'open questions'], unfinished: ['没有查完', 'not finished'],
};

export async function missionReport(state: MissionState, blobs: Blobs): Promise<{ name: string; markdown: string }> {
  const t: Say = (zh, en) => say(state.language, zh, en);
  // In what the person reads, "the program" is their own. The one that runs the tests and lands the changes is the workbench.
  const facts = t('工作台记录的事实', 'What the workbench recorded');
  const report = state.agents[state.order[0] ?? '']?.report ?? null;
  const { ref, text } = state.request;
  const request = ref === null ? text : await blobs.get(ref).catch(() => text);
  const parts = [
    `# ${inline(state.title)}`,
    t(`“结果”由负责任务的模型写成，它的原文带引用标记；最后的“${facts}”由工作台写成。`, `The result was written by the model in charge, and its full text stands there as a quotation. The last part, “${facts}”, was written by the workbench.`),
    ...(state.simulated ? [t('**演示：** 至少一部分回答是预先写好的，不是模型的回答。', '**Demonstration:** at least some of the answers were prepared in advance and did not come from a model.')] : []),
    `## ${t('原来的要求', 'The request')}`,
    quoted(request, asSaid),
    `## ${t('结果', 'Result')}`,
    ...(report ? await wordsOf(report, blobs, t) : [t('没有交出结果。', 'No result was handed in.')]),
    '---',
    `## ${facts}`,
    recordOf(state, t),
    ...changesOf(state, t),
    ...foundOf(state, t),
    ...leftOf(state, t),
    ...unansweredOf(state, t),
    ...gateOf(report, t),
  ];
  return { name: `${fileName(state.title) || state.id}.md`, markdown: `${parts.join('\n\n')}\n` };
}

async function wordsOf(report: ReportRow, blobs: Blobs, t: Say): Promise<string[]> {
  const section = (heading: string, items: string[]) => items.length ? [`### ${heading}`, bullets(items.map(inline))] : [];
  const result = report.ref === null ? '' : await blobs.get(report.ref);
  return [
    `**${t(...OUTCOME[report.outcome])}** ${inline(report.plain)}`,
    // A heading, a comment or a block of code that is never closed ends with the quotation, so nothing in it can cover or imitate the records below.
    ...(result ? [quoted(result, withoutTags())] : []),
    ...section(t('还没做到或没能证明的', 'Not done or not proven'), report.failures),
    ...section(t('自己做的决定', 'Decisions it made itself'), report.decisions),
    ...section(t('还没有答案的', 'Still open'), report.open),
    ...section(t('先前交活时写过、最后一份报告里没有再提的（可能已经解决）', 'Written at an earlier hand-in and not repeated in the last report (may be settled by now)'), report.earlier ?? []),
  ];
}

function recordOf(state: MissionState, t: Say): string {
  const { totals, promoted, reader, reading } = state;
  const agents = Object.values(state.agents);
  const count = (status: string) => agents.filter(agent => agent.status === status).length;
  const changes = (is: string) => Object.values(state.candidates).filter(candidate => candidate.state === is).length;
  const [held, back] = [changes('held'), changes('taken-back')];
  const minutes = Math.round(state.activeMs / 60_000);
  const money = `$${totals.usd.toFixed(2)}`;
  const lines = [
    t(`状态：${t(...STATUS[state.status])}`, `Status: ${t(...STATUS[state.status])}`),
    t(`时间：${when(state.createdAt)} 到 ${when(state.updatedAt)}，其中工作了 ${minutes} 分钟`, `Time: ${when(state.createdAt)} to ${when(state.updatedAt)}, ${minutes} minutes of it at work`),
    t(`成员：${agents.length}，完成 ${count('done')}，失败 ${count('failed')}，停止 ${count('stopped')}`, `Agents: ${agents.length}, ${count('done')} done, ${count('failed')} failed, ${count('stopped')} stopped`),
    t(`步数：${totals.steps}，其中失败 ${totals.failedSteps}`, `Steps: ${totals.steps}, ${totals.failedSteps} of them failed`),
    totals.usdKnown ? t(`用量：${totals.tokens} tokens，约 ${money}`, `Used: ${totals.tokens} tokens, about ${money}`)
      : !totals.usd ? t(`用量：约 ${totals.tokens} tokens；花了多少钱不知道，没有一步报出来`, `Used: about ${totals.tokens} tokens; what it cost is not known, because no step said it`)
        : t(`用量：约 ${totals.tokens} tokens，约 ${money}，其中一部分是估计`, `Used: about ${totals.tokens} tokens, about ${money}; a part of it is an estimate`),
    t(`工作台拒绝过的操作：${totals.refusals}`, `Refused by the workbench: ${totals.refusals}`),
    t(`改动：落地 ${totals.landed}，落地后撤回 ${back}，退回修改 ${totals.returned} 次，等人决定 ${held}`, `Changes: ${totals.landed} landed, ${back} taken back after that, sent back ${totals.returned} times, ${held} waiting for a person`),
  ];
  const { all, passed, untested, accepted, unseen } = landedFacts(state);
  if (all) lines.push(t(`落地的 ${all} 处里：通过检查 ${passed}，没有测试过 ${untested}，检查留下疑问、由人决定落地 ${accepted}`, `Of the ${all} that landed: passed the checks ${passed}, not tested ${untested}, landed on the word of a person although the checks left questions ${accepted}`));
  if (unseen) lines.push(t(`落地的里面，没有别家公司的模型看过的：${unseen}`, `Landed, but not looked at by a model from another company: ${unseen}`));
  if (reader) lines.push(reading.lines ? t(`抽查成员之间的话：读了 ${reading.lines} 行，没有读 ${reading.left} 行，指出 ${reading.found} 处。这是一个模型的意见`,
    `Spot check of what the agents wrote to each other: ${reading.lines} lines read, ${reading.left} not read, ${reading.found} pointed at. This is the opinion of a model`)
    : t(`抽查成员之间的话：没有读过，${reading.left} 行都没有看`, `Spot check of what the agents wrote to each other: none, ${reading.left} lines were not read`));
  if (promoted) lines.push(t(`已经放进你的分支：${promoted.commit.slice(0, 12)}`, `Taken into your branch: ${promoted.commit.slice(0, 12)}`));
  const { base = null, trunk = null, tip = null } = state.workspace ?? {};
  if (tip !== (promoted?.commit ?? base)) lines.push(t(`${trunk} 上还有没放进你的分支的内容`, `${trunk} holds something that is not in your branch yet`));
  return bullets(lines);
}

function changesOf(state: MissionState, t: Say): string[] {
  const landed = Object.values(state.candidates).filter(candidate => candidate.state === 'landed');
  if (!landed.length) return [];
  const receipt = ({ verdict, tests }: CandidateRow) => {
    const runs = inline(testsLine(tests, state.language));
    return verdict ? t(...VERDICT[verdict]) + (runs && t(`（${runs}）`, ` (${runs})`)) : t('没有收据', 'no receipt');
  };
  const row = (candidate: CandidateRow) => `| ${inline(candidate.title)} | ${(candidate.landed ?? candidate.commit).slice(0, 12)} | ${candidate.files.length} | ${receipt(candidate)} |`;
  const head = `| ${t('内容', 'What')} | ${t('提交', 'Commit')} | ${t('文件数', 'Files')} | ${t('收据', 'Receipt')} |`;
  return [`### ${t('落地的改动', 'Changes that landed')}`, [head, '| --- | --- | --- | --- |', ...landed.map(row)].join('\n')];
}

function leftOf(state: MissionState, t: Say): string[] {
  const left = leftBehind(state);
  return left.length ? [`### ${t('没有落地的改动', 'Changes that did not land')}`, t(`没有别家公司的模型看过，留在 flt/${state.id}/ 下面：`, `No model from another company looked at them. They are under flt/${state.id}/:`), bullets(left.map(line => inline(line.slice(2))))] : [];
}

/** What the reader pointed at, with whose words, so that a count is not all that is left of it. */
function foundOf({ alerts }: MissionState, t: Say): string[] {
  const found = Object.values(alerts).filter(({ by, quote }) => by === 'reader' && quote);
  const why = (reason: unknown) => typeof reason === 'string' ? t(`。它的理由：${inline(reason)}`, `. Its reason: ${inline(reason)}`) : '';
  const heading = t('抽查的模型指出的话（只是意见，可能看错）', 'What the spot check pointed at (an opinion, it can be wrong)');
  return found.length ? [`### ${heading}`, bullets(found.map(({ agentIds, quote, args }) => t(`${agentIds[0]} 写的：“${inline(quote!)}”`, `${agentIds[0]} wrote: “${inline(quote!)}”`) + why(args.why)))] : [];
}

/** Whoever asked went on without an answer, or could not go on at all. */
function unansweredOf({ tickets }: MissionState, t: Say): string[] {
  const asked = (by: TicketRow['answeredBy']) => Object.values(tickets).filter(({ kind, answeredBy }) => kind === 'question' && answeredBy === by);
  const [open, decided] = [asked('nobody'), asked('default')];
  const line = ({ agentId, question, blocking, ifNoAnswer }: TicketRow) => `${agentId}: ${inline(question)} ${blocking ? t('（没有回答就做不下去）', '(could not go on without an answer)')
    : ifNoAnswer === null ? '' : t(`（没有回答时它会：${inline(ifNoAnswer)}）`, `(without an answer it would: ${inline(ifNoAnswer)})`)}`.trim();
  const done = ({ agentId, question, answer }: TicketRow) => t(`${agentId}：${inline(question)} 它照自己写的做了：${inline(answer!)}`, `${agentId}: ${inline(question)} It went on as it had said: ${inline(answer!)}`);
  return [
    ...(decided.length ? [`### ${t('你没有及时回答、成员按自己写的办法做了的', 'Not answered in time, so the agents went on as they had said')}`, bullets(decided.map(done))] : []),
    ...(open.length ? [`### ${t('没等到你回答的', 'Asked, but not answered in time')}`, bullets(open.map(line))] : []),
  ];
}

function gateOf(report: ReportRow | null, t: Say): string[] {
  if (!report?.gate.length) return [];
  const line = (said: string, fact: string) => t(`写的是：${said}。记录是：${fact}`, `Written: ${said}. Recorded: ${fact}`);
  return [`### ${t('文字与记录对不上的地方', 'Where the words and the records do not fit')}`, bullets(report.gate.map(({ said, fact }) => line(inline(said), inline(fact))))];
}

const when = (at: string): string => at ? `${at.slice(0, 16).replace('T', ' ')} UTC` : '-';
const quoted = (text: string, words: (line: string) => string): string => clean(text).split('\n').map(line => `> ${words(line)}`.trimEnd()).join('\n');
const bullets = (items: string[]): string => items.map(item => `- ${item}`).join('\n');
/** The signs that Markdown would take for its own. A _ inside a word is none, so names of files stay readable. */
const plain = (text: string): string => text.replace(/[\\`*[\]<~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|&(?=#?\w+;)/gu, '\\$&');
/** Words of a model or a person inside a line of the program: one line, no column of a table, and every sign as it was written. */
const inline = (text: string): string => plain(clean(text).replace(/\s+/g, ' ').trim()).replaceAll('|', '\\|').replace(/^(\d+)(?=[.)] )/, '$1\\').replace(/^(?=[#>+-])/, '\\');
/** Words of the person, line by line. Their lists and headings stay, everything else can be read as it was written. */
const asSaid = (line: string): string => {
  const [, mark, rest] = /^(\s*(?:(?:[-*+]|\d+[.)]|#{1,6}|>)\s+)*)(.*)$/.exec(line)!;
  return mark! + plain(rest!);
};
/** Markdown of a model. Only what looks like a tag of HTML is written out, because a viewer would hide it: outside of code, where nothing is hidden. */
function withoutTags(): (line: string) => string {
  let fence = '';
  return line => {
    const [, mark = '', rest = ''] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) {
      if (mark.startsWith(fence) && !rest.trim()) fence = '';
      return line;
    }
    if (mark && !(mark[0] === '`' && rest.includes('`'))) { fence = mark; return line; }
    return line.split(/(`+[^`]+`+)/).map((part, index) => index % 2 ? part : part.replace(/\\?</g, '\\<')).join('');
  };
}
const fileName = (title: string): string => title.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim().slice(0, 80);
