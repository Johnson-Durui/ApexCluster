/** One step from outside: the folder it works in, the order for the runner, and what its result counts as. */
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { notice as tellServer } from '../core/files.js';
import { RUNNER_FAILURES, type FleetWorkspace, type StepFailure, type StepRequest, type StepResult, type StepRunner } from './contracts.js';
import { stepOutputJsonSchema, stepOutputSchema, type StepOutput } from './output.js';
import { MAX_OUTPUT, LAST_WORDS } from './schedule.js';
import { left } from './state.js';
import type { HostTools } from './tools.js';
import type { AgentRow, MissionState, StepStatus, ToolDigest } from './types.js';

export interface Folder { path: string | null; access: StepRequest['access']; release(): void }
export interface Launch {
  stepId: string; tools: HostTools; request: StepRequest;
  /** Why this is the last step of the agent, or null. */
  last: 'budget' | 'steps' | 'finish' | null;
  /** It was told that some of its work could not be handed down, and answers to that now. */
  afterRefusal: boolean;
}

const STEP_MS = 20 * 60_000;
/** What one step may use while the mission is wrapping up, even if its money is gone. */
const FINISH_TOKENS = 60_000;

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

/** Writers have a folder of their own. A checker looks at the folder of the one it checks, everybody else at what has landed. */
export async function folderFor(state: MissionState, agent: AgentRow, workspace: FleetWorkspace | null): Promise<Folder> {
  const release = () => undefined;
  if (!workspace) return { path: null, access: 'none', release };
  if (isWriter(agent)) return { path: (await workspace.slot(agent.id)).folder, access: 'write', release };
  const author = agent.checks && state.candidates[agent.checks]?.agentId;
  if (author) return { path: (await workspace.slot(author)).folder, access: 'read', release };
  const reading = await workspace.reading();
  return { path: reading.folder, access: 'read', release: () => reading.release() };
}

export const isWriter = (agent: AgentRow): boolean => agent.role === 'worker' && agent.grant.write;

export function requestFor(input: {
  state: MissionState; agent: AgentRow; stepId: string; stepRoot: string; folder: Folder;
  system: string; prompt: string; tools: HostTools; signal: AbortSignal;
}): StepRequest {
  const { state, agent, stepId, folder, system, prompt, tools, signal } = input;
  const logDir = path.join(input.stepRoot, stepId);
  const finishing = state.status === 'finishing';
  const room = Math.floor(left(state, agent.id).tokens - (system.length + prompt.length) / 3);
  return {
    missionId: state.id, agentId: agent.id, stepId, role: agent.role, language: state.language, seat: agent.seat,
    system, prompt, schema: stepOutputJsonSchema(), access: folder.access, web: agent.grant.web,
    tools: tools.definitions, callTool: (name, args) => tools.call(name, args), cwd: folder.path ?? logDir, logDir,
    timeoutMs: STEP_MS, maxOutputTokens: finishing ? MAX_OUTPUT : Math.min(MAX_OUTPUT, Math.max(LAST_WORDS / 4, room)),
    mayspend: (tokens, usd) => {
      const rest = left(state, agent.id);
      if (finishing) return tokens <= Math.max(FINISH_TOKENS, rest.tokens);
      return tokens <= rest.tokens && (usd === null || rest.usd === null || usd <= rest.usd);
    },
    signal,
  };
}

/** A runner should not throw. When one does, nobody knows whether something of it still runs. */
export async function runStep(runner: StepRunner, request: StepRequest): Promise<StepResult> {
  try {
    return await runner.run(request);
  } catch (error) {
    const failure = { kind: 'unknown' as const, message: error instanceof Error ? error.message : String(error) };
    return { status: 'failed', text: '', json: null, usage: null, usd: null, basis: 'unknown', failure, exitConfirmed: false, tools: [] };
  }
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
