/** How the parts of the fleet on the server see each other. The engine knows only these shapes, so tests can replace any of them. */
import type { ToolDefinition, ToolReply } from '../chat/types.js';
import type { JsonSchema } from '../core/strict-json-schema.js';
import type { Promotion } from './promote.js';
import type {
  AgentRole, AlertKind, AlertLevel, CandidateRow, CostBasis, FleetEvent, FleetEventInput, HostFacts, Language, MissionState,
  RunnerKind, Seat, StepStatus, StepUsage, TestRun, ToolDigest, WorkspaceInfo,
} from './types.js';

/** Long texts, by content. put resolves when the text is on the disk; the same text gives the same ref. */
export interface Blobs {
  put(text: string): Promise<string>;
  get(ref: string): Promise<string>;
}

export interface MissionLog {
  readonly state: MissionState;
  readonly lastSeq: number;
  readonly durableSeq: number;
  readonly failure: Error | undefined;
  append(input: FleetEventInput): FleetEvent;
  commit(...inputs: FleetEventInput[]): Promise<FleetEvent[]>;
  flushed(seq?: number): Promise<void>;
  page(since: number, limit?: number, maxBytes?: number): { items: FleetEvent[]; next: number; hasMore: boolean };
  subscribe(wake: () => void): () => void;
  close(): Promise<void>;
}

export interface StepRequest {
  missionId: string;
  /** 'reader' for a reading, which belongs to no agent. */
  agentId: string;
  stepId: string;
  role: AgentRole; language: Language;
  seat: Seat;
  system: string; prompt: string;
  /** Of output.ts, or for a reading of reader-output.ts. */
  schema: JsonSchema;
  /** none: no files. read / write: native tools of a CLI, or the host tools below for the API. */
  access: 'none' | 'read' | 'write';
  web: boolean;
  /** Only for runners that call tools through the program (API, scripted). */
  tools: ToolDefinition[];
  callTool(name: string, args: unknown): Promise<ToolReply>;
  cwd: string; logDir: string;
  timeoutMs: number; maxOutputTokens: number;
  /** Hard stop inside a step: the API runner asks before every request, the others cannot. */
  mayspend(tokens: number, usd: number | null): boolean;
  signal: AbortSignal;
}
export interface StepResult {
  status: StepStatus;
  text: string;
  /** Parsed JSON, not yet checked against the schema. */
  json: unknown;
  usage: StepUsage | null;
  usd: number | null; basis: CostBasis;
  failure: { kind: StepFailure; message: string; retryAfterMs?: number } | null;
  /** false: a process may still be running. Its agent and its folder are not used again. */
  exitConfirmed: boolean;
  /** Tool calls that the runner itself could see (CLI streams). Calls through callTool are counted by the engine. */
  tools: ToolDigest[];
}
/** The first four belong to the runner, not to the agent: the runner is paused and the step does not count. */
export type StepFailure = 'rate_limited' | 'auth_failed' | 'not_installed' | 'model_unavailable'
  | 'timeout' | 'cancelled' | 'refusal' | 'invalid_output' | 'model_mismatch' | 'process_error' | 'budget' | 'unknown';
export const RUNNER_FAILURES: readonly StepFailure[] = ['rate_limited', 'auth_failed', 'not_installed', 'model_unavailable'];

export interface ModelChoice { id: string; family: string; efforts: string[]; defaultEffort: string; inputPerMillion: number | null; outputPerMillion: number | null }
export interface RunnerInfo { kind: RunnerKind; ok: boolean; reason?: string; paidBy: 'api-key' | 'subscription' | 'nothing'; models: ModelChoice[]; concurrency: number }
export interface StepRunner {
  readonly kind: RunnerKind;
  readonly concurrency: number;
  info(): RunnerInfo;
  /** `missing`: what a no is about. Without its model a seat stands still; without the program all seats of the runner do. */
  available(seat: Seat): { ok: boolean; reason?: string; missing?: 'runner' | 'model' };
  run(request: StepRequest): Promise<StepResult>;
  /** The person wants it tried now: what the runner itself remembers of a limit does not count any more. */
  tryAgain?(): void;
}

/** Git cannot go through the folder of an author, so nothing of it was saved. All files are still there, and the author can put these paths right. */
export class FilesInTheWay extends Error {
  /** links: they lead out of the folder. names: git on Windows refuses them. The message is for the author. */
  constructor(readonly links: string[], readonly names: string[], message = `In the way of git: ${[...links, ...names].join(', ')}`) { super(message); }
}

/** The files of one mission. The user's own checkout is only touched by promote(). */
export interface FleetWorkspace {
  readonly info: WorkspaceInfo;
  /** Set by the engine. The user has the trunk checked out in this folder, so everything that wants to land waits; null: the way is free. */
  onBlocked?: ((folder: string | null) => void) | undefined;
  /** Creates the trunk branch and the folders. Safe to call again after a restart. */
  prepare(): Promise<WorkspaceInfo>;
  /** A folder with the newest landed files, for readers. Call release when the step is over. */
  reading(): Promise<{ folder: string; commit: string; release(spoiled?: boolean): void }>;
  /** The writer's own folder; the same one until drop(). */
  slot(agentId: string): Promise<{ folder: string; branch: string }>;
  /** Commits whatever is in the slot. files: everything that differs from the trunk. null: nothing changed. Throws FilesInTheWay when the author has to do something first. */
  checkpoint(agentId: string, title: string): Promise<{ commit: string; files: string[]; patch: string } | null>;
  /** The same about a commit that was handed in before, whatever has happened in the slot since. */
  changeOf(commit: string): Promise<{ commit: string; files: string[]; patch: string } | null>;
  /** A folder with exactly the files of this commit: what somebody who looks at a change has to see. Release it like one for reading. */
  viewing(commit: string): Promise<{ folder: string; release(spoiled?: boolean): void }>;
  /** Brings the newest trunk into the slot. On a conflict the files hold the usual markers. */
  refresh(agentId: string): Promise<{ state: 'same' | 'clean' | 'conflict'; files: string[] }>;
  /** The slot becomes what the trunk holds now. What was made in it stays in the history of its branch, but it is no change any more. */
  startOver(agentId: string): Promise<void>;
  /** Saves what is left in the slot and removes it. What cannot be saved is not removed: then this throws, and the message tells the person where the folder is. */
  drop(agentId: string): Promise<void>;
  /**
   * One at a time, in the order of the calls; `priority` goes first. Never rejects. `mayLand` is asked right before the
   * trunk moves; after a no the change comes back with the reason 'owner'.
   */
  land(candidate: ChangeOrder, onTesting: () => void, mayLand?: () => boolean): Promise<Landing>;
  /** The whole way of land() except its end: the trunk stays where it is, and what would have landed comes back as 'tested'. */
  test(candidate: ChangeOrder, mayLand?: () => boolean): Promise<Landing>;
  /** Nobody wants this change any more: a check of it that runs is ended. The order for it still gets its answer. */
  cancel(candidateId: string): Promise<void>;
  /** Puts back what a landed commit changed, through the same checks. */
  takeBack(candidateId: string, commit: string): Promise<Landing>;
  /** Lands a held candidate although its receipt has open questions. Only a person can ask for this. */
  accept(candidateId: string): Promise<Landing>;
  /** What the trunk got after this commit, oldest first. Git knows it even when the program ended before it could write it down. */
  landedSince(commit: string): Promise<{ candidateId: string; takenBack: boolean; landing: Landing }[]>;
  /**
   * Fast-forwards the user's branch to the trunk, or says why git would not. ahead: that branch has commits up to this
   * one that the trunk does not have. Nothing was touched, and takeIn() has to bring them in first.
   */
  promote(): Promise<Promotion>;
  /** Merges what the user has committed on their own branch into the trunk, through the same checks. That branch stays as it is. */
  takeIn(commit: string): Promise<Landing>;
  receipt(receiptId: string): { html: Buffer; name: string } | null;
  /** Lets running checks end, or ends them; removes the folders when `remove`. The trunk branch stays. */
  dispose(remove: boolean): Promise<void>;
}
export type ChangeOrder = Pick<CandidateRow, 'id' | 'agentId' | 'title' | 'commit'> & {
  author?: string; paths: string[]; priority?: boolean;
  /** Of an earlier test. It counts when the trunk has not moved since; otherwise the checks run again. */
  receiptId?: string | null;
};
export type Landing = {
  state: 'landed' | 'tested' | 'returned' | 'held' | 'dropped';
  why: CandidateRow['why'];
  files: string[]; commit: string | null;
  receiptId: string | null; verdict: HostFacts['verdict'];
  /** What the receipt counted. */
  tests?: TestRun[];
  /** For the author or the person: the end of the failed output, the conflicting files, the open marks. When something of it did not fit, it says so. */
  detail: string;
};

export interface AlertInput { kind: AlertKind; level: AlertLevel; agentIds: string[]; args: Record<string, string | number>; /** Same key: the same matter, seen again. */ key: string }
/** Reads every event after it happened. It cannot change anything; the engine writes its alerts into the log. */
export interface Monitors {
  observe(event: FleetEvent, state: MissionState, texts: { body?: string }): AlertInput[];
  /** Alerts that only show with time: waiting circles, no progress. Called about every ten seconds. */
  tick(state: MissionState, now: number): AlertInput[];
}

export interface EngineClock { now(): number; setTimeout(fn: () => void, ms: number): { cancel(): void } }
