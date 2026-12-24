/**
 * The result of a mission as one Markdown file. The words of the lead come first and the records of the program below
 * them, so that whoever gets the file can tell what was claimed from what was seen.
 */
import type { Blobs } from './contracts.js';
import { say } from './say.js';
import type { CandidateRow, HostFacts, MissionState, MissionStatus, ReportRow } from './types.js';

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
  const facts = t('程序记录的事实', 'What the program recorded');
  const report = state.agents[state.order[0] ?? '']?.report ?? null;
  const parts = [
    `# ${inline(state.title)}`,
    t(`“结果”由负责任务的模型写成，最后的“${facts}”由程序写成。`, `The result was written by the model in charge, the last part, “${facts}”, by the program.`),
    ...(state.simulated ? [t('**演示：** 至少一部分回答是预先写好的，不是模型的回答。', '**Demonstration:** at least some of the answers were prepared in advance and did not come from a model.')] : []),
    `## ${t('原来的要求', 'The request')}`,
    quoted(state.request.text),
    `## ${t('结果', 'Result')}`,
    ...(report ? await wordsOf(report, facts, blobs, t) : [t('没有交出结果。', 'No result was handed in.')]),
    '---',
    `## ${facts}`,
    recordOf(state, t),
    ...changesOf(state, t),
    ...gateOf(report, t),
  ];
  return { name: `${fileName(state.title) || state.id}.md`, markdown: `${parts.join('\n\n')}\n` };
}

async function wordsOf(report: ReportRow, facts: string, blobs: Blobs, t: Say): Promise<string[]> {
  const section = (heading: string, items: string[]) => items.length ? [`### ${heading}`, bullets(items.map(inline))] : [];
  const result = report.ref === null ? '' : await blobs.get(report.ref);
  // A second heading like the one of the program must not appear, or nobody could tell which is which.
  const plainly = (line: string) => line.replace(/^[\s#]+/, '').startsWith(facts) ? `> ${line}` : line;
  return [
    `**${t(...OUTCOME[report.outcome])}** ${inline(report.plain)}`,
    ...(result ? [result.split('\n').map(plainly).join('\n')] : []),
    ...section(t('没有做到的', 'What did not work'), report.failures),
    ...section(t('自己做的决定', 'Decisions it made itself'), report.decisions),
    ...section(t('还没有答案的', 'Still open'), report.open),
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
    t(`用量：${totals.tokens} tokens，约 ${money}${totals.usdKnown ? '' : '，有些步骤没有报出费用'}`, `Used: ${totals.tokens} tokens, about ${money}${totals.usdKnown ? '' : '; some steps did not report their cost'}`),
    t(`程序拒绝过的操作：${totals.refusals}`, `Refused by the program: ${totals.refusals}`),
    t(`改动：落地 ${totals.landed}，落地后撤回 ${back}，退回修改 ${totals.returned} 次，等人决定 ${held}`, `Changes: ${totals.landed} landed, ${back} taken back after that, sent back ${totals.returned} times, ${held} waiting for a person`),
  ];
  if (reader) lines.push(t(`抽查成员之间的话：读了 ${reading.lines} 行，没有读 ${reading.left} 行，指出 ${reading.found} 处。这是一个模型的意见`,
    `Spot check of what the agents wrote to each other: ${reading.lines} lines read, ${reading.left} not read, ${reading.found} pointed at. This is the opinion of a model`));
  if (promoted) lines.push(t(`已经放进你的分支：${promoted.commit.slice(0, 12)}`, `Taken into your branch: ${promoted.commit.slice(0, 12)}`));
  const { base = null, trunk = null, tip = null } = state.workspace ?? {};
  if (tip !== (promoted?.commit ?? base)) lines.push(t(`${trunk} 上还有没放进你的分支的内容`, `${trunk} holds something that is not in your branch yet`));
  return bullets(lines);
}

function changesOf(state: MissionState, t: Say): string[] {
  const landed = Object.values(state.candidates).filter(candidate => candidate.state === 'landed');
  if (!landed.length) return [];
  const receipt = ({ verdict }: CandidateRow) => verdict ? t(...VERDICT[verdict]) : t('没有收据', 'no receipt');
  const row = (candidate: CandidateRow) => `| ${inline(candidate.title)} | ${(candidate.landed ?? candidate.commit).slice(0, 12)} | ${candidate.files.length} | ${receipt(candidate)} |`;
  const head = `| ${t('内容', 'What')} | ${t('提交', 'Commit')} | ${t('文件数', 'Files')} | ${t('收据', 'Receipt')} |`;
  return [`### ${t('落地的改动', 'Changes that landed')}`, [head, '| --- | --- | --- | --- |', ...landed.map(row)].join('\n')];
}

function gateOf(report: ReportRow | null, t: Say): string[] {
  if (!report?.gate.length) return [];
  const line = (said: string, fact: string) => t(`写的是：${said}。记录是：${fact}`, `Written: ${said}. Recorded: ${fact}`);
  return [`### ${t('文字与记录对不上的地方', 'Where the words and the records do not fit')}`, bullets(report.gate.map(({ said, fact }) => line(inline(said), inline(fact))))];
}

const when = (at: string): string => at ? `${at.slice(0, 16).replace('T', ' ')} UTC` : '-';
const quoted = (text: string): string => text.split('\n').map(line => `> ${line}`.trimEnd()).join('\n');
const bullets = (items: string[]): string => items.map(item => `- ${item}`).join('\n');
/** Words of a model or a person inside a line of the program: one line, and no column of a table. */
const inline = (text: string): string => text.replace(/\s+/g, ' ').replaceAll('|', '\\|').trim();
const fileName = (title: string): string => title.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim().slice(0, 80);
