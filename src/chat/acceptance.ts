import type { CheckStanding } from './execution.js';
import type { CheckGap, ChatRole, TurnAcceptance } from './types.js';

/** What the program knows at the end of a turn about a check by somebody other than the author. */
export interface CheckFacts {
  /** The turn changed the project, or produced a file or a report. */
  product: boolean;
  standing: CheckStanding;
  /** Steps of the lead's own plan that it could not do. */
  failedSteps: string[];
  /** Seats that may check this turn, and whether they can be asked now. */
  seats: { role: ChatRole; available: boolean }[];
  /** What the checker ran on the project, and which files changed since then: null when they could not be compared. Missing when the project was not changed. */
  runs?: { tests: 'passed' | 'failed' | 'none'; drifted: string[] | null };
}

function gapOf({ standing, runs }: CheckFacts): CheckGap | undefined {
  if (standing.kind === 'passed') return runs?.drifted?.length ? 'outdated' : undefined;
  return standing.kind === 'failed' ? undefined : standing.kind;
}

function withoutCheck(seats: CheckFacts['seats']): string {
  if (!seats.length) return '团队里没有人负责检查';
  if (!seats.some(seat => seat.available)) return `负责检查的 ${seats.map(seat => seat.role).join('、')} 现在不能用`;
  return '没有交给别人检查';
}

/** Says of a finished turn what is true, and no more. Without a product there is nothing to accept. */
export function acceptanceOf(facts: CheckFacts): TurnAcceptance | undefined {
  const checked = checkOf(facts);
  if (!facts.failedSteps.length) return checked;
  const names = facts.failedSteps.slice(0, 3).map(text => text.length > 60 ? `${text.slice(0, 59)}…` : text).join('、');
  const failed = `有步骤没有做成：${names}${facts.failedSteps.length > 3 ? ` 等 ${facts.failedSteps.length} 步` : ''}`;
  if (!checked) return { state: 'unchecked', reason: failed };
  return checked.state === 'accepted' ? { state: 'reviewed', by: checked.by, reason: failed } : { ...checked, reason: `${failed}；${checked.reason}` };
}

function checkOf(facts: CheckFacts): TurnAcceptance | undefined {
  const { product, standing, seats, runs } = facts;
  const gap = gapOf(facts);
  if (gap === 'none') return product ? { state: 'unchecked', reason: withoutCheck(seats) } : undefined;
  if (gap || standing.kind !== 'passed') return { state: 'unchecked', reason:
    gap !== 'outdated' ? { insufficient: '检查的人认为证据不够，没有下结论', unread: '检查报告没有读完并采用', unfinished: '检查没有走完' }[gap ?? 'unfinished']
      : standing.outcome === 'failed' ? '上一次检查没有通过，改过之后没有再检查' : '检查之后又有改动，没有重新检查' };
  if (runs?.drifted === null) return { state: 'unchecked', reason: '检查之后没能再核对项目里的文件' };
  const by = standing.checker.role;
  if (runs && runs.tests !== 'passed') return { state: 'reviewed', by,
    reason: runs.tests === 'failed' ? '检查时有测试没有通过' : '看过了改动，没有实际运行测试' };
  return { state: 'accepted', by };
}

/** What still keeps the turn from ending: the present state was checked and did not pass. */
export function failedCheck({ standing }: CheckFacts): string[] {
  return standing.kind === 'failed' ? ['检查没有通过。按检查报告改好，再重新送检；确实做不到时用 task_fail 说明原因。'] : [];
}

/** Larger work is asked for its check once per kind of gap. After that the lead has decided, and the turn says what is missing. */
export function checkReminder(facts: CheckFacts, told: readonly CheckGap[]): { gap: CheckGap; issues: string[] } | undefined {
  const { product, standing, seats, runs } = facts;
  const gap = gapOf(facts);
  const reachable = seats.filter(seat => seat.available).map(seat => seat.role);
  if (!gap || told.includes(gap) || (gap === 'none' && !product) || (gap !== 'unread' && !reachable.length)) return undefined;
  const send = `用 agent_submit 请 ${reachable.join(' 或 ')} 检查（mode 用 verify，purpose 用 execution_review），等它结束，读完报告并采用它的结论，再提交结果。`;
  const files = runs?.drifted ?? [];
  const drifted = files.length ? `（${files.slice(0, 3).join('、')}${files.length > 3 ? ` 等 ${files.length} 个文件` : ''}）` : '';
  const missing = {
    none: `这次的结果还没有别人检查过。${send}`,
    outdated: `检查之后又有变化${drifted}，现在的结果还没有别人检查过。${send}`,
    unfinished: `检查没有走完。${send}`,
    insufficient: `检查的人认为证据不够，没有下结论。补上它缺的证据，再送检一次。${send}`,
    unread: '检查通过了，但检查报告还没有读完并采用。先读完报告、采用它的结论，再提交结果。',
  }[gap];
  return { gap, issues: [missing, ...standing.issues, '确实不需要或做不到时，再提交一次就会结束，这一轮会如实记为“已完成，未经检查”。'] };
}
