/**
 * The last question of a mission: shall its work go into the branch of the person? There is one at a time, and it is
 * about the newest state. The branch of the person never moves without a yes to it.
 */
import type { Ledger } from './ledger.js';
import { inline } from './prompt-text.js';
import { say } from './say.js';
import { testsLine } from './tests-line.js';
import type { CandidateRow, MissionState } from './types.js';
import { openTickets } from './waits.js';

/** Asks it anew. With another text when there is news that the usual one does not hold. `about`: 'own' when the commits of the person could not come in. */
export function askFinal(ledger: Ledger, question = usualQuestion(ledger.state), about: 'own' | null = null): void {
  const { state } = ledger;
  for (const { id, kind } of openTickets(state)) {
    if (kind === 'final') ledger.write({ type: 'ticket.answered', by: 'program', data: { id, answer: say(state.language, '情况变了，重新问', 'something has changed, so it is asked again'), by: 'nobody' } });
  }
  if (question) ledger.write({ type: 'ticket.opened', by: 'program', data: { id: `t${state.next.ticket}`, kind: 'final', agentId: null, question, options: ['promote', 'leave'], ifNoAnswer: null, until: null, blocking: false, about } });
}

/** What the records say about the changes on the trunk. Nobody may read "checked" where nothing was. */
export function landedFacts({ candidates, review }: MissionState): { all: number; passed: number; untested: number; accepted: number; unseen: number } {
  const landed = Object.values(candidates).filter(({ state }) => state === 'landed');
  const count = (is: (row: CandidateRow) => boolean) => landed.filter(is).length;
  return {
    all: landed.length, passed: count(({ verdict }) => verdict === 'passed'), untested: count(({ verdict }) => verdict === null),
    // Checks that left questions. Such a change lands only when the person says so.
    accepted: count(({ verdict }) => verdict !== null && verdict !== 'passed'),
    unseen: review === 'other-family' ? count(({ checkedBy }) => checkedBy === null) : 0,
  };
}

/** null: everything that has landed is in the branch of the person already, or nothing has. */
function usualQuestion(state: MissionState): string | null {
  const { workspace, promoted, totals } = state;
  if (!workspace || !(totals.landed || promoted) || workspace.tip === (promoted?.commit ?? workspace.base)) return null;
  return [...promoted ? [] : inItsWords(state), bringIn(state, workspace.trunk!) + leftOnBranches(state)].join('\n');
}

const POINTS = 8;
/** What the lead says was done and what it left open, before the person says yes to it. The words are its own and are marked so. */
function inItsWords({ language, agents }: MissionState): string[] {
  const report = Object.values(agents).find(({ parentId }) => parentId === null)?.report;
  if (!report) return [];
  const t = (zh: string, en: string) => say(language, zh, en);
  const points = (head: string, all: string[]) => all.length ? [head, ...all.slice(0, POINTS).map(point => `- ${inline(point)}`),
    ...all.length > POINTS ? [t(`- 还有 ${all.length - POINTS} 条，在它的报告里`, `- ${all.length - POINTS} more, in its report`)] : []] : [];
  return [
    ...report.plain.trim() ? [t(`负责人说做了什么：${inline(report.plain, 700)}`, `What was done, in the words of the lead: ${inline(report.plain, 700)}`)] : [],
    ...points(t('它说没做成或跳过的：', 'What it says failed or was left out:'), report.failures),
    ...points(t('它留给你决定、还没定的：', 'What it left open for you to decide:'), report.open),
  ];
}

/** Changes that no other family could look at, and that the person did not want without that. */
export const leftBehind = ({ candidates }: MissionState): string[] =>
  Object.values(candidates).filter(({ state, why }) => state === 'dropped' && why === 'review').map(({ title, agentId }) => `- ${agentId} ${inline(title)}`);

function leftOnBranches(state: MissionState): string {
  const left = leftBehind(state).join('\n');
  return left && say(state.language, `\n没有别家公司的模型看过，所以没有落地，留在 flt/${state.id}/ 下面：\n${left}`,
    `\nNo model from another company looked at these, so they did not land. They are under flt/${state.id}/:\n${left}`);
}

function bringIn(state: MissionState, trunk: string): string {
  const { language, promoted, workspace, candidates } = state;
  const { all, passed, untested, accepted, unseen } = landedFacts(state);
  const { branch } = workspace!;
  const main = say(language, branch ? ` ${branch} ` : '你的分支', branch ?? 'your branch');
  const ask = say(language, `合进${main}吗？合进去，你文件夹里的文件会跟着变；先放着，它们就留在这个分支上，以后也能合。`,
    `Bring this into ${main}? If you do, the files in your folder change with it. If not, it all stays on that branch and can still come in later.`);
  // The last checks ran on everything that is on the trunk.
  const tests = Object.values(candidates).find(({ landed }) => landed !== null && landed === workspace!.tip)?.tests?.filter(({ total }) => total !== null);
  const ran = testsLine(tests, language);
  if (promoted) return say(language, `任务的分支 ${trunk} 上还有${main}里没有的内容。${ask}`, `The branch of the mission, ${trunk}, holds something that is not in ${main} yet. ${ask}`);
  const changes = all === 1 ? '1 change' : `${all} changes`;
  const head = passed === all ? say(language, `${all} 处改动通过了检查，在任务的分支 ${trunk} 上。`, `The branch of the mission, ${trunk}, holds ${changes} that passed the checks.`)
    : untested === all ? say(language, `${all} 处改动没有测试过，在任务的分支 ${trunk} 上。`, `The branch of the mission, ${trunk}, holds ${changes}, not tested.`)
      : say(language, `${all} 处改动在任务的分支 ${trunk} 上，其中 ${passed} 处通过了检查。`, `The branch of the mission, ${trunk}, holds ${changes}; ${passed} of them passed the checks.`);
  const rest = [
    ran && say(language, `最后一次检查，${ran}。`, `The last checks, ${ran}.`),
    untested && untested < all ? say(language, `没有测试过的：${untested} 处。`, `Not tested: ${untested}.`) : '',
    accepted ? say(language, `检查留下了疑问、由你决定落地的：${accepted} 处。`, `Landed on your word although the checks left questions: ${accepted}.`) : '',
    unseen ? say(language, `没有别家公司的模型看过的：${unseen} 处。`, `Not looked at by a model from another company: ${unseen}.`) : '',
  ].filter(Boolean);
  return [head, ...rest, ask].join(language === 'zh' ? '' : ' ');
}
