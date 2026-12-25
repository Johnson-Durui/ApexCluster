// Words and numbers of the fleet page, in both languages. A pair goes straight into t(...pair).
import type { AgentRole, CandidateRow, CandidateState, MessageKind, MissionState, MissionStatus, PauseRow, RefusalClass, ReportRow, RunnerKind, Seat, TestRun, TicketRow } from '../../../../src/fleet/types';
import { short } from '../../../../src/fleet/say';
import type { StatusKind } from '../../components/ui';
import type { Locale } from '../../lib/i18n';
import { vendorName } from '../../lib/vendors';
import type { MarkKind } from './fleetModel';

/** The program writes its own questions with the same numbers. */
export { short };

export type Pair = readonly [zh: string, en: string];
export interface StateWords { kind: StatusKind; words: Pair }

export const ROLE_WORDS: Record<AgentRole, Pair> = {
  lead: ['总负责人', 'Lead'],
  manager: ['负责人', 'Manager'],
  worker: ['成员', 'Worker'],
  checker: ['检查', 'Checker'],
};

/** The glyph for a mark of the field, so that list, inspector and picture say the same. */
export const MARK_STATUS: Record<MarkKind, StatusKind> = { run: 'run', you: 'you', err: 'err', cut: 'queue', hand: 'queue', ready: 'queue', wait: 'child', ok: 'ok', stop: 'stop' };

export const MISSION_WORDS: Record<MissionStatus, StateWords> = {
  running: { kind: 'run', words: ['进行中', 'Running'] },
  paused: { kind: 'stop', words: ['已暂停', 'Paused'] },
  finishing: { kind: 'run', words: ['正在收尾', 'Wrapping up'] },
  stopping: { kind: 'stop', words: ['正在停止', 'Stopping'] },
  interrupted: { kind: 'block', words: ['中断了', 'Interrupted'] },
  finished: { kind: 'ok', words: ['做完了', 'Finished'] },
  stopped: { kind: 'stop', words: ['已停止', 'Stopped'] },
  failed: { kind: 'err', words: ['没做成', 'Failed'] },
};

/** How much of it was done, in the words of the report that was handed in: for a mission and for one agent. */
export const OUTCOME_WORDS: Record<ReportRow['outcome'], StateWords> = {
  completed: { kind: 'ok', words: ['做完了', 'Finished'] },
  partial: { kind: 'block', words: ['只做完一部分', 'Partly done'] },
  failed: { kind: 'err', words: ['没做成', 'Failed'] },
};

const CANDIDATE_WORDS: Record<CandidateState, StateWords> = {
  // First the test commands run, then another model looks at it.
  checking: { kind: 'queue', words: ['在检查', 'Being checked'] },
  queued: { kind: 'queue', words: ['排队落地', 'In line to land'] },
  testing: { kind: 'run', words: ['在跑检查', 'Checks are running'] },
  landed: { kind: 'ok', words: ['已落地', 'Landed'] },
  returned: { kind: 'err', words: ['退回重做', 'Sent back'] },
  held: { kind: 'you', words: ['等你定', 'Waits for you'] },
  dropped: { kind: 'stop', words: ['没有采用', 'Not used'] },
  'taken-back': { kind: 'stop', words: ['已撤回', 'Taken back'] },
};
/** Changes that somebody or the program still looks at. */
export const ON_THE_WAY: readonly CandidateState[] = ['checking', 'queued', 'testing'];
/** The person has ordered it back, and it is still in the branch: the checks run first. */
export const goesBack = ({ state, why }: Pick<CandidateRow, 'state' | 'why'>): boolean => state === 'landed' && why === 'owner';
/** Where a change stands. When the program has ended in the middle, no check runs. */
export function candidateWords({ state, why }: Pick<CandidateRow, 'state' | 'why'>, status: MissionStatus): StateWords {
  if (goesBack({ state, why })) return { kind: 'queue', words: status === 'interrupted' ? ['还没撤回', 'Not taken back yet'] : ['正在撤回', 'Being taken back'] };
  return status === 'interrupted' && ON_THE_WAY.includes(state) ? { kind: 'queue', words: ['还没查完', 'Not checked yet'] } : CANDIDATE_WORDS[state];
}
/** "58/58": the tests that the receipt has counted, all commands together. null: no command printed a number that can be read. */
export function countedTests(tests: readonly TestRun[] | undefined): string | null {
  const counted = (tests ?? []).filter(run => run.total !== null);
  const sum = (key: 'passed' | 'total') => counted.reduce((all, run) => all + (run[key] ?? 0), 0);
  return counted.length ? `${sum('passed')}/${sum('total')}` : null;
}

const CANDIDATE_WHY: Record<NonNullable<CandidateRow['why']>, Pair> = {
  conflict: ['和别人的改动撞上了', 'Conflicts with other work'],
  'outside-claim': ['改了不归它管的文件', 'Changes files that are not its own'],
  checks: ['检查没有通过', 'The checks failed'],
  names: ['文件名不能用', 'A file name cannot be used'],
  doubt: ['收据上有疑问', 'The receipt has an open question'],
  review: ['检查的人不同意', 'The checker did not agree'],
  owner: ['你的决定', 'Your decision'],
  error: ['程序出错', 'The program failed'],
};
/** Why a change stands where it stands. Held for a review that nobody made, it is not one that a checker refused. */
export function candidateWhy({ state, why, checkedBy }: CandidateRow, review: MissionState['review']): Pair | null {
  if (!checkedBy && (state === 'landed' ? review === 'other-family' : why === 'review')) return ['没有别家公司的模型看过', "No other company's model saw it"];
  // Sent back by the person, or its author has to read first what the person wrote to it.
  if (why === 'owner' && state === 'returned') return ['因为你的话', 'Because of your words'];
  return why && state !== 'landed' ? CANDIDATE_WHY[why] : null;
}

export const MESSAGE_WORDS: Record<MessageKind, Pair> = {
  question: ['问', 'asks'],
  answer: ['回答', 'answers'],
  handoff: ['交给', 'hands over to'],
  inform: ['告诉', 'tells'],
  dispute: ['不同意', 'disagrees with'],
  correction: ['更正给', 'corrects a word to'],
};

export const REFUSAL_WORDS: Record<RefusalClass, Pair> = {
  role: ['不是它的角色能做的', 'Not part of its role'],
  limit: ['到了上限', 'A limit is reached'],
  budget: ['额度不够', 'Not enough budget'],
  grant: ['没给它这个权限', 'It was not given this right'],
  claimed: ['归别人管', 'Belongs to somebody else'],
  protected: ['受保护，谁都不能动', 'Protected, nobody may touch it'],
  'owner-no': ['你说过不行', 'You said no'],
  address: ['不能写给这个成员', 'It may not write to that agent'],
};

const WHY_WORDS: Record<string, Pair> = {
  unreadable: ['它的回答读不懂', 'Its answers could not be read'],
  timeout: ['超时', 'It took too long'],
  refusal: ['模型不肯做', 'The model refused'],
  model_mismatch: ['来的不是选定的模型', 'Another model answered'],
  process_error: ['进程出错', 'The process failed'],
  budget: ['额度用完了', 'The budget is used up'],
  steps: ['步数用完了', 'No steps left'],
  finish: ['任务收尾时还没做完', 'Not done when the mission wrapped up'],
  returns: ['退回太多次', 'Sent back too often'],
  'unknown-exit': ['不知道进程停了没有', 'Its process may still run'],
  unknown: ['原因不明', 'For an unknown reason'],
  owner: ['是你停的', 'You did this'],
  parent: ['上级停的', 'Stopped by the one above'],
  lead: ['总负责人停的', 'Stopped by the lead'],
  upstream: ['它等的那一块没做成', 'The work it waited for failed'],
  mission: ['任务停了', 'The mission was stopped'],
  dropped: ['改动没有采用', 'Its change was not used'],
  unseen: ['没有别家公司的模型看过，按你说的不落地', "No other company's model saw it, and you chose not to land it"],
};
/** The reason that the program wrote down. A failed mission names the reason of its lead behind "lead:". */
export function whyWords(why: string): Pair {
  const code = why.replace(/^lead: /, '');
  const program = /^program: (.+)$/s.exec(code)?.[1];
  if (program) return [`程序出错：${program}`, `The program failed: ${program}`];
  return WHY_WORDS[code] ?? [code, code];
}

export const RUNNER_WORDS: Record<RunnerKind, Pair> = {
  api: ['API', 'API'],
  'claude-code': ['Claude Code', 'Claude Code'],
  codex: ['Codex', 'Codex'],
  scripted: ['预先写好的回答', 'Prepared answers'],
};
/** What stands still in a pause: one model, all models of a vendor, or a whole program. */
export const pausedName = ({ runner, family, model }: Pick<PauseRow, 'runner' | 'family' | 'model'>): Pair => {
  const name = model ?? (family === null ? null : vendorName(family));
  return name === null ? RUNNER_WORDS[runner] : [name, name];
};
/** Prepared answers have no vendor behind them, so their name is said once. */
export const seatName = ({ family, model }: Pick<Seat, 'model' | 'family'>): string => family === model ? model : `${vendorName(family)} · ${model}`;

/** 1,000: from four digits on a number is read in groups. */
export const grouped = (value: number): string => value.toLocaleString('en-US');

/** "1 file", "2 files", "2 tries". */
export const many = (count: number, one: string, more = `${one}s`): string => `${grouped(count)} ${count === 1 ? one : more}`;

export const usd = (value: number): string => `$${value.toFixed(value > 0 && value < 0.1 ? 3 : 2)}`;

type Sums = Pick<MissionState['totals'], 'usd' | 'usdKnown' | 'tokens'>;
/** Where a call did not say what it used, the program has estimated it, and a sum that holds such a part says so. */
const about = ({ usdKnown }: Pick<Sums, 'usdKnown'>, locale: Locale): string => usdKnown ? '' : locale === 'zh' ? '约 ' : 'about ';
export const tokensOf = (totals: Pick<Sums, 'usdKnown' | 'tokens'>, locale: Locale): string => about(totals, locale) + short(totals.tokens, locale);
/** Where there is no sum of money, the tokens speak. */
export function spent(totals: Sums, locale: Locale): { value: string; unit: string } {
  if (totals.usd > 0) return { value: about(totals, locale) + usd(totals.usd), unit: '' };
  return { value: tokensOf(totals, locale), unit: locale === 'zh' ? 'token' : 'tokens' };
}

/** Beside the money of a prepared example: nobody has paid it, and a sum without a word would say that somebody has. */
export const FOR_REAL: Pair = ['真跑的话约花这么多', 'what this would cost for real'];

export function span(ms: number, locale: Locale): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (locale === 'zh') {
    if (minutes < 1) return '不到 1 分钟';
    if (hours < 1) return `${minutes} 分钟`;
    if (days < 1) return minutes % 60 ? `${hours} 小时 ${minutes % 60} 分` : `${hours} 小时`;
    return hours % 24 ? `${days} 天 ${hours % 24} 小时` : `${days} 天`;
  }
  if (minutes < 1) return 'under 1 min';
  if (hours < 1) return `${minutes} min`;
  if (days < 1) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
}

/** What the branch of the person is called. Between Chinese words a name keeps a gap on both sides, so a sentence that begins or ends with it is trimmed. */
export const ownBranch = ({ workspace }: Pick<MissionState, 'workspace'>): Pair => workspace?.branch ? [` ${workspace.branch} `, workspace.branch] : ['你的分支', 'your branch'];

/** How long one step took. */
export const seconds = (ms: number, locale: Locale): string => ms < 60_000
  ? `${Math.round(ms / 1000)} ${locale === 'zh' ? '秒' : 's'}`
  : span(ms, locale);

export const since = (iso: string, now: number, locale: Locale): string => span(now - Date.parse(iso), locale);

/** How long ago, in one unit: nobody needs the minutes of yesterday. */
export function ago(iso: string, now: number, locale: Locale): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return locale === 'zh' ? '刚刚' : 'just now';
  const [count, zh, en] = minutes < 60 ? [minutes, '分钟', 'min'] : minutes < 1_440 ? [Math.floor(minutes / 60), '小时', 'h'] : [Math.floor(minutes / 1_440), '天', 'd'];
  return locale === 'zh' ? `${count} ${zh}前` : `${count} ${en} ago`;
}

export const clock = (iso: string, locale: Locale): string =>
  new Date(iso).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

/** Open questions, what holds work up first, then the oldest. */
export const openTickets = (state: MissionState): TicketRow[] => Object.values(state.tickets)
  .filter(ticket => ticket.answer === null)
  .sort((a, b) => Number(b.blocking) - Number(a.blocking) || a.at.localeCompare(b.at));

/** "2.1 登录接口": the place finds it in the tree, the title says what it does. */
export function agentName(state: MissionState, id: string, locale: Locale): string {
  const zh = locale === 'zh';
  if (id === 'owner') return zh ? '你' : 'You';
  if (id === 'program') return zh ? '程序' : 'The program';
  const row = state.agents[id];
  if (!row) return id;
  return row.parentId === null ? ROLE_WORDS.lead[zh ? 0 : 1] : `${row.place} ${row.title}`;
}
/** In the middle of a sentence. A title is a sentence of its own now and then, so it stands in quotation marks. */
export function quotedName(state: MissionState, id: string, locale: Locale): string {
  const row = state.agents[id];
  if (!row || row.parentId === null) return agentName(state, id, locale);
  return locale === 'zh' ? `「${row.title}」` : `“${row.title}”`;
}
