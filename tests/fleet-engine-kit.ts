/** One mission in memory: log, texts, clock, files and models are replaced, everything between them is the real thing. */
import { mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type {
  Blobs, EngineClock, FleetWorkspace, Landing, MissionLog, Monitors, RunnerInfo, StepFailure, StepRequest, StepResult, StepRunner,
} from '../src/fleet/contracts.js';
import { MissionEngine } from '../src/fleet/engine.js';
import { openingEvents, type MissionOrder } from '../src/fleet/opening.js';
import { quietStep, type DelegateItem, type StepOutput } from '../src/fleet/output.js';
import { RunnerPool } from '../src/fleet/pool.js';
import type { Finding } from '../src/fleet/reader-output.js';
import { applyEvent, emptyMission } from '../src/fleet/state.js';
import {
  DEFAULT_LIMITS, type AgentRow, type FleetEvent, type FleetEventInput, type FleetEventType, type Limits, type MissionState, type Profile, type RunnerKind,
} from '../src/fleet/types.js';
import { tempDir } from './helpers.js';

export class FakeClock implements EngineClock {
  time = Date.parse('2026-12-25T00:00:00.000Z');
  private timers: { at: number; fn: () => void }[] = [];
  /** How long each timer was set for: nothing may come back faster than a second. */
  readonly waits: number[] = [];

  now(): number { return this.time; }

  setTimeout(fn: () => void, ms: number): { cancel(): void } {
    const timer = { at: this.time + ms, fn };
    this.waits.push(ms);
    this.timers.push(timer);
    return { cancel: () => { this.timers = this.timers.filter(item => item !== timer); } };
  }

  get pending(): number { return this.timers.length; }

  /** Goes forward and fires what is due by then. */
  pass(ms: number): void {
    this.time += ms;
    const due = this.timers.filter(timer => timer.at <= this.time).sort((a, b) => a.at - b.at);
    this.timers = this.timers.filter(timer => !due.includes(timer));
    for (const timer of due) timer.fn();
  }
}

export class MemoryLog implements MissionLog {
  readonly events: FleetEvent[] = [];
  readonly state: MissionState;
  durableSeq = 0;
  failure: Error | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly clock: FakeClock, before: readonly FleetEvent[] = []) {
    this.state = emptyMission('m-test');
    for (const event of before) this.take(structuredClone(event));
    this.durableSeq = this.lastSeq;
  }

  get lastSeq(): number { return this.events.length; }

  append(input: FleetEventInput): FleetEvent {
    if (this.failure) throw this.failure;
    const event = { ...input, seq: this.lastSeq + 1, at: new Date(this.clock.now()).toISOString() } as FleetEvent;
    this.take(event);
    return event;
  }

  async commit(...inputs: FleetEventInput[]): Promise<FleetEvent[]> {
    const events = inputs.map(input => this.append(input));
    await this.flushed();
    return events;
  }

  async flushed(): Promise<void> {
    await Promise.resolve();
    if (this.failure) throw this.failure;
    this.durableSeq = this.lastSeq;
    for (const wake of this.listeners) wake();
  }

  page(since: number, limit = 500) {
    const items = this.events.slice(since, Math.min(since + limit, this.durableSeq));
    const next = since + items.length;
    return { items, next, hasMore: next < this.durableSeq };
  }

  subscribe(wake: () => void): () => void {
    this.listeners.add(wake);
    return () => { this.listeners.delete(wake); };
  }

  async close(): Promise<void> { this.listeners.clear(); }

  /** The disk refuses the next write. */
  fail(message: string): void {
    this.failure = new Error(message);
    for (const wake of this.listeners) wake();
  }

  private take(event: FleetEvent): void {
    this.events.push(event);
    applyEvent(this.state, event);
  }
}

export function memoryBlobs(): Blobs & { texts: Map<string, string> } {
  const texts = new Map<string, string>();
  const refs = new Map<string, string>();
  return {
    texts,
    async put(text) {
      const ref = refs.get(text) ?? `blob-${refs.size + 1}`;
      refs.set(text, ref);
      texts.set(ref, text);
      return ref;
    },
    async get(ref) {
      const text = texts.get(ref);
      if (text === undefined) throw new Error(`no blob ${ref}`);
      return text;
    },
  };
}

const landing = (state: Landing['state'], more: Partial<Landing> = {}): Landing => ({ state, why: null, files: [], commit: null, receiptId: null, verdict: null, detail: '', ...more });

/** Changes are only names here. A test says what a writer changed and what becomes of each landing. The folders exist, but stay empty. */
export class FakeWorkspace implements FleetWorkspace {
  readonly root = realpathSync(tempDir('fleet-engine-'));
  info = { id: 'w', label: 'shop', path: '/shop', base: 'base', branch: 'main', trunk: 'flt/m-test/trunk', tip: 'base' };
  readonly calls: string[] = [];
  onBlocked: FleetWorkspace['onBlocked'];
  /** What differs from the trunk, by agent. */
  readonly changed = new Map<string, string[]>();
  /** Taken one after the other; when it is empty everything lands. */
  outcomes: (Partial<Landing> & { state: Landing['state'] })[] = [];
  /** When set, a landing waits for it: the checks are running. */
  checksRun: Promise<void> | undefined;
  conflict: string[] = [];
  /** Folders for reading that nobody has given back yet. */
  readers = 0;
  private commits = 0;
  private cut: (() => void) | undefined;

  async prepare() { this.calls.push('prepare'); return this.info; }
  async reading() { this.readers += 1; return { folder: this.folder('read'), commit: this.info.tip, release: () => { this.readers -= 1; } }; }
  async viewing(commit: string) { this.calls.push(`view ${commit}`); this.readers += 1; return { folder: this.folder('view'), release: () => { this.readers -= 1; } }; }
  async slot(agentId: string) { return { folder: this.folder(agentId), branch: `flt/m-test/${agentId}` }; }

  folder(name: string): string {
    const folder = path.join(this.root, name);
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  async checkpoint(agentId: string) {
    const files = this.changed.get(agentId);
    return files?.length ? this.changeOf(`${agentId}-${files.join('+')}`) : null;
  }

  async changeOf(commit: string) {
    const files = commit.replace(/^[a-z]\d+-/, '').split('+');
    return { commit, files, patch: files.map(file => `diff --git a/${file} b/${file}\n+change`).join('\n') };
  }

  async refresh(agentId: string) {
    this.calls.push(`refresh ${agentId}`);
    return this.conflict.length ? { state: 'conflict' as const, files: this.conflict } : { state: 'clean' as const, files: [] };
  }

  async startOver(agentId: string) { this.calls.push(`start over ${agentId}`); this.changed.delete(agentId); }
  async drop(agentId: string) { this.calls.push(`drop ${agentId}`); }

  /** Taken one after the other; when it is empty every test passes. A look by another family comes after it. */
  tests: (Partial<Landing> & { state: Landing['state'] })[] = [];
  async test(candidate: Parameters<FleetWorkspace['test']>[0]): Promise<Landing> {
    this.calls.push(`test ${candidate.id}`);
    const { state, ...more } = this.tests.shift() ?? { state: 'tested' as const };
    const { files } = await this.changeOf(candidate.commit);
    return landing(state, { files, receiptId: `test-${candidate.id}`, verdict: 'passed', ...more });
  }

  async cancel(candidateId: string) { this.calls.push(`cancel ${candidateId}`); this.cut?.(); }

  async land(candidate: Parameters<FleetWorkspace['land']>[0], onTesting: () => void, mayLand?: () => boolean): Promise<Landing> {
    this.calls.push(`land ${candidate.id}`);
    onTesting();
    return this.outcome(candidate.agentId, mayLand);
  }

  async accept(candidateId: string) { this.calls.push(`accept ${candidateId}`); return this.outcome(null); }
  async takeBack(candidateId: string) { this.calls.push(`take back ${candidateId}`); return this.outcome(null); }
  /** What the trunk got and the program could not write down any more. */
  unwritten: Awaited<ReturnType<FleetWorkspace['landedSince']>> = [];
  async landedSince() { return this.unwritten; }
  /** Commits of the person that the trunk does not have, up to this one. */
  ahead: string | null = null;
  async promote() { this.calls.push('promote'); return this.ahead ? { ahead: this.ahead } : { commit: this.info.tip }; }
  async takeIn(commit: string) { this.calls.push(`take in ${commit}`); const landing = await this.outcome(null); if (landing.state === 'landed') this.ahead = null; return landing; }
  receipt() { return null; }
  async dispose(remove: boolean) { this.calls.push(`dispose ${remove}`); this.cut?.(); }

  private async outcome(agentId: string | null, mayLand = () => true): Promise<Landing> {
    if (this.checksRun) {
      const cut = new Promise<'cut'>(resolve => { this.cut = () => { resolve('cut'); }; });
      if (await Promise.race([this.checksRun, cut]) === 'cut') return landing('dropped', { why: 'error' });
    }
    const { state, ...more } = this.outcomes.shift() ?? { state: 'landed' as const };
    if (state !== 'landed') return landing(state, more);
    if (!mayLand()) return landing('returned', { why: 'owner' });
    this.info = { ...this.info, tip: `trunk-${++this.commits}` };
    const files = this.changed.get(agentId ?? '') ?? [];
    if (agentId) this.changed.delete(agentId);
    return landing(state, { commit: this.info.tip, files, receiptId: `receipt-${this.commits}`, verdict: 'passed', ...more });
  }
}

export interface Step { id: string; title: string; n: number; agent: AgentRow; state: MissionState; request: StepRequest }
type Reply = Partial<StepOutput> | StepResult;
export type Script = (step: Step) => Reply | Promise<Reply>;
/** What the reader answers: its findings, or how it went wrong. */
export type Reads = (request: StepRequest) => Finding[] | StepResult | Promise<Finding[] | StepResult>;

const USED = { input: 900, cachedInput: 0, cacheWrite: 0, output: 100, reasoning: 0 };
export const result = (over: Partial<StepResult>): StepResult => ({
  status: 'ok', text: 'text', json: null, usage: USED, usd: 0.001, basis: 'simulated', failure: null, exitConfirmed: true, tools: [], ...over,
});
export const failure = (kind: StepFailure, more: Partial<StepResult> & { retryAfterMs?: number } = {}): StepResult => {
  const { retryAfterMs, ...rest } = more;
  const status = kind === 'timeout' ? 'timed_out' : kind === 'cancelled' ? 'cancelled' : 'failed';
  return result({ status, text: '', usage: null, usd: null, failure: { kind, message: `${kind} happened`, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) }, ...rest });
};

/** An answer with a report, so that the agent is done. */
export const done = (plain = 'It is done.', over: Partial<NonNullable<StepOutput['report']>> = {}): Partial<StepOutput> => ({
  summary: plain, next: 'done', report: { outcome: 'completed', plain, result: plain, verdict: 'none', claims: [], failures: [], decisions: [], open: [], ...over },
});
export const task = (title: string, over: Partial<DelegateItem> = {}): DelegateItem => ({
  key: title, title, goal: `Do ${title}.`, role: 'worker', write: false, paths: [], doneWhen: [], added: [], after: [], share: 0, ...over,
});
export const writer = (title: string, paths: string[], over: Partial<DelegateItem> = {}): DelegateItem => task(title, { write: true, paths, ...over });
export const question = (to: string, plain: string, over: Partial<StepOutput['messages'][number]> = {}): StepOutput['messages'][number] => ({
  to, kind: 'question', plain, body: '', replyTo: null, ifNoAnswer: null, ...over,
});

export class FakeRunner implements StepRunner {
  running = 0;
  peak = 0;
  readonly requests: StepRequest[] = [];
  ready: { ok: boolean; reason?: string } = { ok: true };
  /** How often the person has said that a limit is gone. */
  told = 0;
  /** Goes on answering although it was told to stop, like a model whose last words are already on the way. */
  stubborn = false;

  constructor(readonly kind: RunnerKind, readonly concurrency: number, private readonly script: Script, private readonly state: () => MissionState, private readonly reads: Reads = () => []) {}

  info(): RunnerInfo { return { kind: this.kind, ok: true, paidBy: 'nothing', models: [], concurrency: this.concurrency }; }
  available() { return this.ready; }
  tryAgain(): void { this.told += 1; }

  async run(request: StepRequest): Promise<StepResult> {
    this.requests.push(request);
    this.running += 1;
    this.peak = Math.max(this.peak, this.running);
    try {
      const cut = new Promise<StepResult>(resolve => {
        if (!this.stubborn) request.signal.addEventListener('abort', () => { resolve(failure('cancelled')); }, { once: true });
      });
      return await Promise.race([cut, request.agentId === 'reader' ? this.read(request) : this.step(request)]);
    } finally { this.running -= 1; }
  }

  private async step(request: StepRequest): Promise<StepResult> {
    const state = this.state();
    const agent = state.agents[request.agentId]!;
    const reply = await this.script({ id: agent.id, title: agent.title, n: agent.steps, agent, state, request });
    return 'status' in reply ? reply : result({ json: quietStep(reply) });
  }

  private async read(request: StepRequest): Promise<StepResult> {
    const reply = await this.reads(request);
    return 'status' in reply ? reply : result({ json: { findings: reply } });
  }
}

export const quietMonitors: Monitors = { observe: () => [], tick: () => [] };
const seat = (family: string, runner: RunnerKind = 'scripted') => ({ runner, model: `${family}-model`, effort: 'high', family });
export const PROFILE: Profile = { lead: seat('north'), manager: seat('north'), worker: seat('north'), checker: seat('south') };

export interface MissionOptions {
  script: Script;
  /** The mission has a reader that answers like this. */
  reads?: Reads;
  limits?: Partial<Limits>;
  order?: Partial<MissionOrder>;
  workspace?: FakeWorkspace;
  concurrency?: number;
  monitors?: Monitors;
  /** Runners beside the scripted one, with the same script. */
  others?: RunnerKind[];
  /** A mission that ran before: its events and texts. */
  before?: { events: readonly FleetEvent[]; blobs: Blobs; clock: FakeClock };
}

export async function openMission(options: MissionOptions) {
  const clock = options.before?.clock ?? new FakeClock();
  const log = new MemoryLog(clock, options.before?.events);
  const blobs = options.before?.blobs ?? memoryBlobs();
  const { workspace = null } = options;
  const make = (kind: RunnerKind) => new FakeRunner(kind, options.concurrency ?? 64, options.script, () => log.state, options.reads);
  const runner = make('scripted');
  const runners = new Map<RunnerKind, FakeRunner>([['scripted', runner], ...(options.others ?? []).map((kind): [RunnerKind, FakeRunner] => [kind, make(kind)])]);
  if (!options.before) {
    const request = 'Tidy up the shop. Never touch the price list.';
    const order: MissionOrder = {
      title: 'Lead', request, language: 'en', workspace: workspace && workspace.info, checks: [], review: 'none', web: false, reader: options.reads ? PROFILE.checker : null, profile: PROFILE,
      limits: { ...DEFAULT_LIMITS, ...options.limits }, simulated: true, ...options.order,
    };
    await log.commit(...openingEvents(order, { request: { ref: await blobs.put(request), hash: 'hash' }, brief: await blobs.put(request) }));
  }
  const engine = new MissionEngine({ log, blobs, runners, pool: new RunnerPool(runners), workspace, monitors: options.monitors ?? quietMonitors, clock, stepRoot: '/steps' });
  const { state } = log;
  return {
    engine, log, blobs, clock, runner, runners, workspace, state,
    async run() { engine.start(); await engine.settled(); },
    /** Lets time pass and waits until everything that follows from it has happened. */
    async pass(ms: number) { clock.pass(ms); await engine.settled(); },
    agent(title: string): AgentRow {
      const found = Object.values(state.agents).find(row => row.title === title);
      if (!found) throw new Error(`nobody is called ${title}`);
      return found;
    },
    status: (title: string) => Object.values(state.agents).find(row => row.title === title)?.status,
    agents: () => Object.values(state.agents),
    events<T extends FleetEventType>(type: T) { return log.events.filter((event): event is Extract<FleetEvent, { type: T }> => event.type === type); },
    tickets: () => Object.values(state.tickets).filter(ticket => ticket.answer === null),
  };
}

/** Finds the answer of an agent by its title. Who has no entry is done at once. */
export const play = (parts: Record<string, Script>): Script => step => parts[step.title]?.(step) ?? done();

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

/** Long enough for everything that could happen now. */
export async function breathe(): Promise<void> {
  for (let turn = 0; turn < 50; turn++) await new Promise<void>(resolve => { setImmediate(resolve); });
}

/** For a step that must be under way: lets other work go on until something is true. */
export async function until(what: () => boolean): Promise<void> {
  for (let turn = 0; turn < 10_000; turn++) {
    if (what()) return;
    await new Promise<void>(resolve => { setImmediate(resolve); });
  }
  throw new Error('it never happened');
}
