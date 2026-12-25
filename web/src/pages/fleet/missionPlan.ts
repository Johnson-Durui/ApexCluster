// What stands behind the dialog for a new mission: the four sizes, who pays, what it may cost, and what is sent.
import type { FleetSetup, Limits, MissionOrder, Profile, RunnerInfo, Seat } from '../../lib/fleet-api';
import type { Locale } from '../../lib/i18n';
import { titleOf } from '../../lib/labels';
import { grouped, many, usd, type Pair } from './fleetWords';

export type SizeId = 'small' | 'medium' | 'large' | 'huge';
export const SIZE_WORDS: Record<SizeId, Pair> = { small: ['小', 'Small'], medium: ['中', 'Medium'], large: ['大', 'Large'], huge: ['特大', 'Huge'] };

/** Everything else, and always the limit in money, is what the server gives. */
const OWN: Record<Exclude<SizeId, 'large'>, Partial<Limits>> = {
  small: { agents: 12, depth: 1, running: 4, tokens: 600_000, minutes: 60 },
  medium: { agents: 60, depth: 2, running: 8, tokens: 2_500_000, minutes: 120 },
  huge: { agents: 1_000, depth: 4, children: 12, running: 16, tokens: 25_000_000, minutes: 480 },
};
/** The large size is what the server gives by itself. The smaller ones never go beyond it, the huge one never beyond the hard limits. */
export function sizeLimits(size: SizeId, base: Limits, hard: Limits): Limits {
  if (size === 'large') return base;
  const limits = { ...base };
  for (const key of ['agents', 'depth', 'children', 'running', 'tokens', 'minutes'] as const) {
    const own = OWN[size][key] ?? base[key];
    limits[key] = size === 'huge' ? Math.min(hard[key], Math.max(base[key], own)) : Math.min(base[key], own);
  }
  return limits;
}

export const LIMIT_WORDS: Record<keyof Limits, Pair> = {
  agents: ['一共最多几个成员', 'Agents in all'],
  depth: ['总负责人下面几层', 'Levels below the lead'],
  children: ['一个负责人最多带几个', 'Agents below one manager'],
  running: ['最多几个同时做', 'At work at the same time'],
  steps: ['一个成员最多几步', 'Steps of one agent'],
  tokens: ['一共最多几个 token', 'Tokens in all'],
  usd: ['最多花几美元', 'Dollars at most'],
  minutes: ['最多做几分钟', 'Minutes of work'],
  messages: ['一个成员最多发几条消息', 'Messages of one agent'],
  returns: ['一处改动最多退回几次', 'Times a change may come back'],
};
export const LIMIT_KEYS = Object.keys(LIMIT_WORDS) as (keyof Limits)[];
/** The fields that do not fit what the server takes. */
export const wrongLimits = (limits: Limits, hard: Limits): (keyof Limits)[] => LIMIT_KEYS.filter(key => {
  const value = limits[key];
  if (value === null) return key !== 'usd';
  return !(value > 0) || value > (hard[key] ?? Infinity) || (key !== 'usd' && !Number.isInteger(value));
});

export const ROLES = ['lead', 'manager', 'worker', 'checker'] as const;
const runnerOf = (runners: RunnerInfo[], seat: Seat) => runners.find(runner => runner.kind === seat.runner);

/** The runner has its own limit over all missions, so the honest number can be smaller than the one asked for. */
export function atOnce(limits: Limits, profile: Profile, runners: RunnerInfo[]): number {
  const kinds = new Set(ROLES.map(role => profile[role].runner));
  const room = runners.filter(runner => kinds.has(runner.kind)).reduce((sum, runner) => sum + runner.concurrency, 0);
  return Math.min(limits.running, limits.agents, room || limits.running);
}

export type Payer = RunnerInfo['paidBy'];
export const payers = (profile: Profile, runners: RunnerInfo[]): Payer[] => [...new Set(ROLES.flatMap(role => runnerOf(runners, profile[role])?.paidBy ?? []))];

/** The button that starts names what it takes. Where nothing can be written it says that too: a person who wants files changed turns back here. */
export function startWords(paid: readonly Payer[], readOnly: boolean): Pair {
  const money = paid.includes('api-key');
  const quota = paid.includes('subscription');
  const [zh, en] = money && quota ? ['，会花钱，也用额度', '. This costs money and quota'] : money ? ['，这会花钱', '. This costs money'] : quota ? ['，这会用掉额度', '. This uses your quota'] : ['', ''];
  return [`开始${readOnly ? '（只读）' : ''}${zh}`, `Start${readOnly ? ' (read only)' : ''}${en}`];
}

/** An assumption: one token in five is written by the model, the others are read. The page calls the result a rough guess. */
const WRITTEN = 0.2;
/** If all tokens go to the dearest model that is paid by key. null: no such model, or one without a price. */
export function roughCost(limits: Limits, profile: Profile, runners: RunnerInfo[]): number | null {
  let dearest: number | null = null;
  for (const role of ROLES) {
    const runner = runnerOf(runners, profile[role]);
    if (runner?.paidBy !== 'api-key') continue;
    const model = runner.models.find(item => item.id === profile[role].model);
    if (!model || model.inputPerMillion === null || model.outputPerMillion === null) return null;
    dearest = Math.max(dearest ?? 0, model.inputPerMillion * (1 - WRITTEN) + model.outputPerMillion * WRITTEN);
  }
  if (dearest === null) return null;
  const cost = dearest * limits.tokens / 1_000_000;
  return limits.usd === null ? cost : Math.min(cost, limits.usd);
}
/** Cents would look like a price. */
export function guess(cost: number): Pair {
  const value = cost < 1 ? usd(cost) : `$${grouped(Math.round(cost))}`;
  return [`约 ${value}`, `about ${value}`];
}

export const seatKey = (seat: Pick<Seat, 'runner' | 'model'>) => `${seat.runner}|${seat.model}`;
export function seatFrom(key: string, runners: RunnerInfo[]): Seat | null {
  const [kind, ...rest] = key.split('|');
  const runner = runners.find(item => item.kind === kind);
  const model = runner?.models.find(item => item.id === rest.join('|'));
  return runner && model ? { runner: runner.kind, model: model.id, effort: model.defaultEffort, family: model.family } : null;
}
/** Two vendors at hand: only then can somebody else look at a change. */
export const canReview = (runners: RunnerInfo[]): boolean => new Set(runners.filter(runner => runner.ok).flatMap(runner => runner.models.map(model => model.family))).size > 1;

/** Agents can change files only in a git repository, and only with a commit there that they can begin with. */
export const canWrite = ({ git, committed }: Pick<FleetSetup, 'git' | 'committed'>): boolean => git === true && committed !== false;

/** What the person should know about a folder before anything costs money. */
export function folderWords({ git, committed, uncommitted }: Pick<FleetSetup, 'git' | 'committed' | 'uncommitted'>): Pair | null {
  if (git === null) return null;
  if (!git) return ['不是 git 仓库：成员只能读，不能改。', 'Not a git repository: agents can read, but not change anything.'];
  if (committed === false) return ['在 git 里还没有提交过：成员只能读，不能改。先提交一次就能改。', 'No git commit yet: agents can only read. Commit once, and they can change files.'];
  return uncommitted ? [`有 ${uncommitted} 个文件没有提交，成员看不到这些改动。最好先提交。`, `${many(uncommitted, 'file')} not committed. The agents will not see those changes, so better commit first.`] : null;
}
export const NO_CHECKS: Pair = ['没有选测试命令，改动不会被测试。', 'No test command is chosen, so no change is tested.'];

/** The reader sits on the seat of the checkers. */
export const canRead = (profile: Profile, runners: RunnerInfo[]): boolean => runnerOf(runners, profile.checker)?.ok === true;

export interface Plan {
  request: string;
  workspaceId: string | null;
  checks: string[];
  review: boolean;
  web: boolean;
  reader: boolean;
  profile: Profile;
  limits: Limits;
}
export function orderOf(plan: Plan, setup: Pick<FleetSetup, 'git' | 'committed'>, locale: Locale, clientRequestId: string): MissionOrder {
  const writes = plan.workspaceId !== null && canWrite(setup);
  return {
    title: titleOf(plan.request),
    request: plan.request,
    language: locale,
    workspaceId: plan.workspaceId,
    checks: writes ? plan.checks : [],
    review: writes && plan.review ? 'other-family' : 'none',
    web: plan.web,
    reader: plan.reader,
    profile: plan.profile,
    limits: plan.limits,
    confirmCost: true,
    clientRequestId,
  };
}

const DRAFT = 'fleet:draft';
/** The words survive a closed dialog and a look at another page. */
export function readDraft(): string {
  try { return sessionStorage.getItem(DRAFT) ?? ''; } catch { return ''; }
}
export function keepDraft(text: string): void {
  try {
    if (text) sessionStorage.setItem(DRAFT, text);
    else sessionStorage.removeItem(DRAFT);
  } catch { /* without a store the words live as long as the dialog */ }
}
