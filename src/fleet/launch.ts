/** One step from outside: the folder it works in, the order for the runner, and what its result counts as. */
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { notice as tellServer } from '../core/files.js';
import { RUNNER_FAILURES, type EngineClock, type FleetWorkspace, type StepFailure, type StepRequest, type StepResult, type StepRunner } from './contracts.js';
import { priceOf } from './order.js';
import { stepOutputJsonSchema, stepOutputSchema, type StepOutput } from './output.js';
import { say } from './say.js';
import { MAX_OUTPUT, LAST_WORDS, type Means } from './schedule.js';
import { left } from './state.js';
import type { HostTools } from './tools.js';
import type { AgentRow, MissionState, RunnerKind, Seat, StepStatus, ToolDigest } from './types.js';

export interface Folder { path: string | null; access: StepRequest['access']; /** Spoiled: a program may still be at work in it, so nobody else may get it. */ release(spoiled?: boolean): void }
export interface Launch {
  stepId: string; tools: HostTools; request: StepRequest;
  /** Why this is the last step of the agent, or null. */
  last: Means | null;
  /** It was told that some of its work could not be handed down, and answers to that now. */
  afterRefusal: boolean;
}

/**
 * What an agent may use now: what is left of its own, and never more than the mission has. A limit that the person has
 * lowered does not take back what was handed down before, but it holds for everybody at once.
 */
export function mayUse(state: MissionState, id: string): { tokens: number; usd: number | null; /** The mission has less than the agent would. */ isShort: boolean } {
  const { limits, totals } = state;
  const own = left(state, id);
  const tokens = Math.max(0, limits.tokens - totals.tokens);
  const usd = limits.usd === null ? null : Math.max(0, limits.usd - totals.usd);
  const lessMoney = usd !== null && (own.usd === null || usd < own.usd);
  return { tokens: Math.min(own.tokens, tokens), usd: lessMoney ? usd : own.usd, isShort: tokens < own.tokens || lessMoney };
}

const STEP_MS = 20 * 60_000;
/** What one step may use while the mission is wrapping up, whatever is left. Enough for the longest prompt, a look at a file and the whole answer. */
export const FINISH_TOKENS = 60_000;
/** In bytes: as long as prompts.ts lets one become. */
const LONGEST_PROMPT = 72 * 1024;
/** A program that was told to end gets this long. After that nobody waits for it any more. */
export const DEAF_MS = 60_000;

/** For work on files that can be repeated. What a program holds open, or a lock of git, is often gone a moment later. */
export async function steadily<T>(work: () => Promise<T>): Promise<T> {
  for (const wait of [100, 500]) {
    try { return await work(); } catch { await pause(wait); }
  }
  return work();
}

/**
 * Brings the folder of an author to where the trunk is. When that does not work the author goes on from where it is: a
 * conflict that it could not be shown comes back with the next landing.
 */
export async function renew(workspace: FleetWorkspace, agentId: string): ReturnType<FleetWorkspace['refresh']> {
  try {
    return await steadily(() => workspace.refresh(agentId));
  } catch (error) {
    tellServer(`集群成员 ${agentId} 的文件夹没有更新，它接着用原来的：${(error as Error).message}`);
    return { state: 'clean', files: [] };
  }
}

/** Writers have a folder of their own. A checker looks at exactly the change that is to land, everybody else at what has landed. */
export async function folderFor(state: MissionState, agent: AgentRow, workspace: FleetWorkspace | null): Promise<Folder> {
  const release = () => undefined;
  if (!workspace) return { path: null, access: 'none', release };
  if (isWriter(agent)) return { path: (await workspace.slot(agent.id)).folder, access: 'write', release };
  const change = agent.checks && state.candidates[agent.checks];
  const room = change ? await workspace.viewing(change.commit) : await workspace.reading();
  return { path: room.folder, access: 'read', release: spoiled => { room.release(spoiled); } };
}

export const isWriter = (agent: AgentRow): boolean => agent.role === 'worker' && agent.grant.write;

export function requestFor(input: {
  state: MissionState; agent: AgentRow; stepId: string; stepRoot: string; folder: Folder;
  system: string; prompt: string; tools: HostTools; signal: AbortSignal;
}): StepRequest {
  const { state, agent, stepId, folder, system, prompt, tools, signal } = input;
  const logDir = path.join(input.stepRoot, stepId);
  const finishing = state.status === 'finishing';
  const room = Math.floor(mayUse(state, agent.id).tokens - (system.length + prompt.length) / 3);
  return {
    missionId: state.id, agentId: agent.id, stepId, role: agent.role, language: state.language, seat: agent.seat,
    system, prompt, schema: stepOutputJsonSchema(), access: folder.access, web: agent.grant.web,
    tools: tools.definitions, callTool: (name, args) => tools.call(name, args), cwd: folder.path ?? logDir, logDir,
    timeoutMs: STEP_MS, maxOutputTokens: finishing ? MAX_OUTPUT : Math.min(MAX_OUTPUT, Math.max(LAST_WORDS / 4, room)),
    mayspend: (tokens, usd) => {
      const rest = mayUse(state, agent.id);
      if (finishing) return tokens <= FINISH_TOKENS;
      return tokens <= rest.tokens && (usd === null || rest.usd === null || usd <= rest.usd);
    },
    signal,
  };
}

/** A step of which nobody knows how it went, and whether something of it still runs. */
const unknownEnd = (status: 'failed' | 'cancelled', message: string): StepResult => ({
  status, text: '', json: null, usage: null, usd: null, basis: 'unknown', failure: { kind: status === 'failed' ? 'unknown' : 'cancelled', message }, exitConfirmed: false, tools: [],
});

/** A runner should not throw, and it should end when it is told to. One that does neither must not hold up the mission. */
export async function runStep(runner: StepRunner, request: StepRequest, clock: EngineClock): Promise<StepResult> {
  const { signal, language } = request;
  let patience: { cancel(): void } | undefined;
  let told = (): void => undefined;
  const deaf = new Promise<StepResult>(resolve => {
    told = () => {
      patience = clock.setTimeout(() => { resolve(unknownEnd('cancelled', say(language, '它没有听从停止，已经不再等它', 'It did not stop when it was told to, so nobody waits for it any more'))); }, DEAF_MS);
    };
  });
  signal.addEventListener('abort', told, { once: true });
  if (signal.aborted) told();
  try {
    return await Promise.race([runner.run(request), deaf]);
  } catch (error) {
    return unknownEnd('failed', error instanceof Error ? error.message : String(error));
  } finally {
    patience?.cancel();
    signal.removeEventListener('abort', told);
  }
}

type Cost = Pick<StepResult, 'usage' | 'usd' | 'basis'>;
interface Call {
  state: MissionState; seat: Seat; runners: ReadonlyMap<RunnerKind, StepRunner>;
  status: StepStatus;
  /** Its length in bytes. Left out when nobody knows it any more. */
  prompt?: number;
  /** The most tokens that the answer could have. */
  answer: number;
}

/** What a step is charged with: what its runner says, or an estimate when that does not know it. */
export function costOf(result: StepResult, call: Omit<Call, 'status'>): Cost {
  const { usage, usd, basis, status } = result;
  if (usage || nothingUsed(result)) return { usage, usd, basis };
  const guess = estimate({ ...call, status });
  return { ...guess, usd: usd ?? guess.usd };
}

/**
 * If a step of unknown cost counted as nothing, the dearest of all would be free, those that were cut off after a long
 * time, and no limit would ever be reached. So the prompt counts once, and the whole answer that was allowed. The truth
 * lies on either side of that: less when the step was cut off early, more when a program worked with tools, because it
 * reads everything again after each call. One that ran out of its time has surely not used less than an ordinary step of
 * this mission.
 */
export function estimate({ state: { totals }, seat, runners, status, prompt = LONGEST_PROMPT, answer }: Call): Cost {
  const input = Math.ceil(prompt / 3);
  const price = priceOf(runners, seat);
  const ordinary = (sum: number): number => status === 'timed_out' && totals.steps ? sum / totals.steps : 0;
  return {
    usage: { input: Math.max(input, Math.round(ordinary(totals.tokens)) - answer), cachedInput: 0, cacheWrite: 0, output: answer, reasoning: 0 },
    usd: price && Math.max(ordinary(totals.usd), (input * price.input + answer * price.output) / 1e6),
    basis: 'unknown',
  };
}

/**
 * The runner says so, or it left nothing at all and its account or its program is to blame, so it never got to work. One
 * whose account was used up after it had worked for a while has left something.
 */
function nothingUsed(result: StepResult): boolean {
  const { status, usd, failure, tools, exitConfirmed } = result;
  if (usd === 0) return true;
  if (!wasDead(result) || tools.length) return false;
  return (failure !== null && isRunnersFault(failure.kind)) || (status === 'failed' && exitConfirmed);
}

export interface Verdict { status: StepStatus; output: StepOutput | null; failure: { kind: StepFailure; message: string; retryAfterMs?: number } | null }

/** What the program makes of a result: only an answer that can be read is one. `aborted`: we ended it ourselves. */
export function judge(result: StepResult, aborted: boolean): Verdict {
  if (result.status === 'ok') {
    const parsed = stepOutputSchema.safeParse(result.json);
    if (parsed.success) return { status: 'ok', output: parsed.data, failure: null };
    const message = parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.') || '(answer)'}: ${issue.message}`).join('\n');
    return { status: 'failed', output: null, failure: { kind: 'invalid_output', message } };
  }
  const failure = result.failure ?? { kind: result.status === 'timed_out' ? 'timeout' as const : 'unknown' as const, message: '' };
  // A runner that cancels without being asked has failed; otherwise it could go on like that for ever.
  return { status: result.status === 'cancelled' && !aborted ? 'failed' : result.status, output: null, failure };
}

export const isRunnersFault = (kind: StepFailure): boolean => RUNNER_FAILURES.includes(kind);

/** Nothing was used and nothing came back, so the program behind the runner probably never worked. */
export const wasDead = ({ usage, text, json }: StepResult): boolean => !(usage && usage.input + usage.output) && !text.trim() && json == null;

/** Tool calls that the runner saw itself and those that went through the program are different ones. All in one event, so not without end. */
export const digestsOf = (result: StepResult, tools: HostTools): ToolDigest[] => [...result.tools, ...tools.digests()].slice(0, 400);
