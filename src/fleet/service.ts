/**
 * All missions of this workbench: which are open, which are running, and what becomes of them when the program ends or
 * starts again. The constructor touches nothing on the disk, because it also runs for headless sessions and in many tests.
 */
import { createHash, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { isHeld, notice } from '../core/files.js';
import { HttpError } from '../orchestrator/errors.js';
import { agentView } from './agent-view.js';
import { openBlobs } from './blobs.js';
import type { FleetConfig } from './config.js';
import type { Blobs, FleetWorkspace, Monitors, StepRunner } from './contracts.js';
import { digestOf } from './digest.js';
import type { EngineDeps, MissionEngine } from './engine.js';
import { ordersOpen } from './landing.js';
import { openMissionLog, type FleetLog } from './log.js';
import { MissionIndex, type MissionEntry } from './mission-index.js';
import { missionReport } from './mission-report.js';
import { inTurn, myTurn } from './my-turn.js';
import { openingEvents, type MissionOrder } from './opening.js';
import { assertPriced, checkedProfile, holds, type MissionInput } from './order.js';
import { clampLimits } from './policy.js';
import { RunnerPool } from './pool.js';
import { suggestProfile } from './runners/index.js';
import { summarize } from './state.js';
import { HARD_LIMITS, OVER, type Language, type MissionState, type MissionStatus, type MissionSummary, type RunnerKind } from './types.js';

const INTERRUPTED = { type: 'mission.status', by: 'program', data: { status: 'interrupted', why: null } } as const;
/** Something of these is under way, or was when the program ended. */
const LIVE: readonly MissionStatus[] = ['running', 'finishing', 'stopping'];
const IDLE_MS = 5 * 60_000;
const SWEEP_MS = 60_000;
/** "Stop everything" answers after this at the latest; what has not ended by then goes on ending. */
const HALT_MS = 10_000;
/** When the program ends, everything that comes after the steps of a mission gets at least this long: its folders, its log, what all missions share. */
const PARTING_MS = 1_000;

export interface WorkspaceChoice { id: string; label: string; path: string }
export type Engine = Pick<MissionEngine, 'start' | 'control' | 'answer' | 'say' | 'addRule' | 'revokeRule' | 'setLimits'
  | 'resumeRunner' | 'closeAlert' | 'promote' | 'takeBack' | 'landing' | 'settled' | 'shutdown'>;

/** Something the person does with one mission. */
export interface Act {
  /** Looks at the state first and throws when it is not possible. */
  check?(state: MissionState): void;
  /** Work goes on because of it, so the folder must be there and still be open to us. Stopping never needs it. */
  goesOn?: boolean;
  run(engine: Engine): Promise<void>;
}

/** What the service puts together for its missions. Tests bring their own. */
export interface FleetParts {
  config: FleetConfig;
  runners: ReadonlyMap<RunnerKind, StepRunner>;
  /** Folders that the person has opened for the workbench and not taken back. */
  workspaces(): WorkspaceChoice[];
  /** base null: agents read the folder itself, because there is no commit to make a copy of. */
  describe(folder: string): Promise<{ git: boolean; base: string | null; uncommitted: number; checks: string[] }>;
  /** `tip`: the last commit of the trunk that the log knows. Missing for a new mission. */
  openWorkspace(order: { missionId: string; source: WorkspaceChoice & { tip?: string | null }; checks: string[]; language: Language }): FleetWorkspace;
  createMonitors(): Monitors;
  createEngine(deps: EngineDeps): Engine;
  /** Ends what the workspaces share. */
  dispose(): Promise<void>;
}

/** By what the same order is known when it comes again. */
type Asked = Pick<MissionEntry, 'clientRequestId' | 'order'>;

/** An open mission. */
interface Mission {
  readonly id: string;
  readonly asked: Asked;
  readonly log: FleetLog;
  readonly blobs: Blobs;
  readonly workspace: FleetWorkspace | null;
  /** Made when it is needed: most missions are only opened to be read. */
  engine: Engine | null;
  /** There may be checkouts to clear away. */
  checkouts: boolean;
  /** Requests and pages that use it now. */
  users: number;
  usedAt: number;
  /** Orders that are being carried out and because of which work goes on. */
  goingOn: number;
}

export class FleetService {
  private readonly missions = new Map<string, Mission>();
  private readonly closing = new Map<string, Promise<void>>();
  private readonly requests = new Map<string, { order: string; made: Promise<string> }>();
  private readonly index: MissionIndex;
  private readonly pool: RunnerPool;
  /** How often everything was stopped. An order from before the last time must not start anything afterwards. */
  private halts = 0;
  private stopping = false;
  private sweep: NodeJS.Timeout | undefined;

  constructor(private readonly parts: FleetParts) {
    this.index = new MissionIndex(parts.config.root);
    this.pool = new RunnerPool(parts.runners);
  }

  /** Missions with work under way. The desktop asks before it ends the program. */
  get activeCount(): number {
    return [...this.missions.values()].filter(({ log }) => !log.failure && LIVE.includes(log.state.status)).length;
  }

  list(): MissionSummary[] {
    return [...this.index.entries.keys()].map(id => this.summaryOf(id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  summary(): { running: number; tickets: number; alerts: number } {
    const missions = this.list();
    const sum = (key: 'tickets' | 'alerts') => missions.reduce((total, mission) => total + mission[key], 0);
    return { running: missions.filter(({ status }) => LIVE.includes(status)).length, tickets: sum('tickets'), alerts: sum('alerts') };
  }

  async setup(workspaceId?: string) {
    const runners = [...this.parts.runners.values()].map(runner => runner.info());
    const source = workspaceId === undefined ? null : await told(this.parts.describe(this.source(workspaceId).path));
    return {
      runners, profile: suggestProfile(runners), workspaces: this.parts.workspaces(),
      checks: source?.checks ?? [], git: source?.git ?? null, committed: source && source.base !== null, uncommitted: source?.uncommitted ?? 0, limits: this.parts.config.limits, hard: HARD_LIMITS,
    };
  }

  async create(input: MissionInput): Promise<{ state: MissionState; seq: number }> {
    const { clientRequestId, confirmCost: _agreed, ...wanted } = input;
    const order = createHash('sha256').update(JSON.stringify(wanted)).digest('hex');
    const same = (earlier: string | undefined) => {
      if (earlier !== undefined && earlier !== order) throw new HttpError(409, '这一份和刚才交的内容不一样，而那一份已经建成任务了。这一份没有建。请先看一下任务列表，还需要的话重新打开新建窗口再交一次');
    };
    const [id, entry] = [...this.index.entries].find(([, item]) => item.clientRequestId === clientRequestId) ?? [];
    if (id) { same(entry!.order); return this.snapshot(id); }
    let request = this.requests.get(clientRequestId);
    if (request) same(request.order);
    else {
      // Only while it is being made. Afterwards the index knows it, and one that failed may be asked for again.
      request = { order, made: this.build(input, { clientRequestId, order }).finally(() => { this.requests.delete(clientRequestId); }) };
      this.requests.set(clientRequestId, request);
    }
    return this.snapshot(await request.made);
  }

  /** The state and the number it belongs to. A stream that begins after `seq` misses nothing. */
  snapshot(id: string): Promise<{ state: MissionState; seq: number }> {
    return this.use(id, async ({ log }) => {
      const view = { state: structuredClone(log.state), seq: log.lastSeq };
      await log.flushed(view.seq);
      return view;
    });
  }

  events(id: string, since: number, limit: number) { return this.use(id, ({ log }) => log.page(since, limit)); }
  digest(id: string) { return this.use(id, ({ log }) => digestOf(log.state, Date.now())); }
  agent(id: string, agentId: string) { return this.use(id, ({ log, blobs }) => agentView(log, blobs, agentId)); }
  blob(id: string, ref: string) { return this.use(id, ({ blobs }) => blobs.get(ref)); }
  report(id: string) { return this.use(id, ({ log, blobs }) => missionReport(log.state, blobs)); }

  receipt(id: string, receiptId: string): Promise<{ html: Buffer; name: string }> {
    return this.use(id, ({ workspace }) => {
      const receipt = workspace?.receipt(receiptId);
      if (!receipt) throw new HttpError(404, '没有这张收据');
      return receipt;
    });
  }

  /** For a page that follows a mission: it stays open until release. */
  async hold(id: string): Promise<{ log: FleetLog; release(): void }> {
    const mission = await this.open(id);
    mission.users++;
    return { log: mission.log, release: () => release(mission) };
  }

  act(id: string, { check, goesOn = false, run }: Act): Promise<{ seq: number }> {
    const began = this.halts;
    return this.use(id, async mission => {
      const { log, workspace } = mission;
      check?.(log.state);
      if (this.index.halted.has(id) && !OVER.includes(log.state.status)) throw new HttpError(409, '已经按了全部停止，这个任务正在停下');
      if (goesOn && workspace) {
        this.source(workspace.info.id);
        await told(workspace.prepare());
        mission.checkouts = true;
      }
      this.assertGoing(began);
      const engine = this.engineOf(mission);
      if (goesOn) mission.goingOn++;
      try { await run(engine); } finally { if (goesOn) mission.goingOn--; }
      // What it began may take longer than the answer, also in a mission that is over: a change is taken back only after its checks.
      mission.users++;
      void engine.settled().finally(() => release(mission));
      const seq = log.lastSeq;
      await log.flushed(seq);
      return { seq };
    });
  }

  /** Stops first and writes second, so that it also works when the disk is full. The answer names every mission in which something was under way. */
  async halt(): Promise<MissionSummary[]> {
    this.halts++;
    const caught = [...this.missions.values()].filter(({ engine, log, goingOn }) => {
      const { status } = log.state;
      // One that is just being resumed still calls itself interrupted, and in one that is over a change may be on its way back.
      return engine && (engine.landing || (!OVER.includes(status) && (status !== 'interrupted' || goingOn > 0)));
    });
    const stops = caught.map(({ engine }) => engine!.control('stop'));
    // Paused, and nobody has touched them since the program began. Nothing runs there, but they are not to go on either.
    const resting = this.list().filter(({ id, status }) => status === 'paused' && !this.missions.get(id)?.engine).map(({ id }) => id);
    const ids = [...caught.map(({ id }) => id), ...resting];
    this.index.setHalted([...this.index.halted, ...ids]);
    stops.push(...resting.map(id => this.use(id, mission => this.settle(mission)))); // which ends what is on that list
    const all = Promise.allSettled(stops).then(results => {
      for (const result of results) if (result.status === 'rejected') notice(`全部停止时有一个任务没有停好：${messageOf(result.reason)}`);
      this.settleHalted();
    });
    let patience: NodeJS.Timeout | undefined;
    await Promise.race([all, new Promise<void>(resolve => { patience = setTimeout(resolve, HALT_MS); })]);
    clearTimeout(patience);
    return ids.map(id => this.summaryOf(id));
  }

  /**
   * After the start: what was running is interrupted, and only a person lets it go on. Never rejects, because it is
   * called while the server begins to listen; one damaged mission does not keep the others from being read.
   */
  async recover(): Promise<void> {
    try {
      for (const [id, { summary }] of this.index.entries) {
        if (this.stopping) return;
        if (!summary.problem && !wasAtWork(summary) && !this.index.halted.has(id) && !this.index.isBehind(id)) continue;
        try { await this.use(id, ({ log }) => log.flushed()); } catch { /* the reason stands in the list */ }
      }
      this.settleHalted();
    } catch (error) {
      notice(`集群的任务没有全部读出来：${messageOf(error)}`);
    }
  }

  /** Closes what nobody looks at and where nothing can happen without a person. */
  async closeIdle(now = Date.now()): Promise<void> {
    const idle = [...this.missions.values()].filter(({ users, usedAt, engine, log }) => {
      const { status } = log.state;
      return !users && now - usedAt > IDLE_MS && (log.failure !== undefined || OVER.includes(status) || status === 'interrupted' || (status === 'paused' && !engine));
    });
    for (const result of await Promise.allSettled(idle.map(mission => this.close(mission)))) {
      if (result.status === 'rejected') notice(`集群的一个任务没有关好：${messageOf(result.reason)}`);
    }
  }

  /** Takes about this long at most, whatever hangs. What is left behind is named, and the next start goes on from the log. */
  async shutdown(timeoutMs = 8_000): Promise<void> {
    this.stopping = true;
    clearInterval(this.sweep);
    const until = Date.now() + timeoutMs;
    // Orders that are just being taken see that the program ends, and clear away what they had begun.
    const orders = Promise.allSettled([...this.requests.values()].map(({ made }) => made));
    const results = await Promise.allSettled([...this.missions.values()].map(mission => this.close(mission, timeoutMs)));
    await this.patiently(orders, until, '有一个新任务还没有建好');
    await this.patiently(this.parts.dispose(), until, '收据的程序没有结束');
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  /** While the program ends, nothing that hangs may keep it open. At any other time this waits for as long as it takes. */
  private async patiently(work: Promise<unknown>, until: number, left: string): Promise<void> {
    if (!this.stopping) { await work; return; }
    let patience: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>(resolve => { patience = setTimeout(() => { resolve('late'); }, Math.max(PARTING_MS, until - Date.now())); });
    try { if (await Promise.race([work, late]) === 'late') notice(`集群关闭时没有等完：${left}`); } finally { clearTimeout(patience); }
  }

  /** Nothing starts in a program that is ending, or on an order from before everything was stopped. */
  private assertGoing(began = this.halts): void {
    if (this.stopping) throw new HttpError(503, '工作台正在停止');
    if (began !== this.halts) throw new HttpError(409, '刚刚按了全部停止，这一步没有执行');
  }

  private source(id: string): WorkspaceChoice {
    const source = this.parts.workspaces().find(item => item.id === id);
    if (!source) throw new HttpError(404, '没有这个文件夹，或者它的授权已经收回');
    return source;
  }

  private async build(input: MissionInput, asked: Asked): Promise<string> {
    const began = this.halts;
    this.assertGoing();
    const profile = checkedProfile(this.parts.runners, input);
    const limits = clampLimits(input.limits, this.parts.config.limits);
    assertPriced(this.parts.runners, profile, limits);
    const { title, request, language, checks, review, web, reader } = input;
    const source = input.workspaceId === null ? null : this.source(input.workspaceId);
    if (source && holds(source.path, this.parts.config.root) && !(await told(this.parts.describe(source.path))).base) {
      throw new HttpError(409, '集群的记录就放在这个文件夹里，而它没有 Git 提交，成员会直接读到这些记录。请换一个文件夹，或者先提交一次');
    }
    const id = `m-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(4).toString('hex')}`;
    const workspace = source && this.parts.openWorkspace({ missionId: id, source, checks, language });
    let mission: Mission | undefined;
    try {
      const order: MissionOrder = {
        title, request, language, checks, review, web, reader: reader ? profile.checker : null, profile, workspace: workspace && await told(workspace.prepare()),
        limits, simulated: Object.values(profile).some(({ runner }) => runner === 'scripted'),
      };
      this.assertGoing(began);
      mission = this.enter(id, asked, openMissionLog(this.index.folder(id), id), workspace);
      const { blobs, log } = mission;
      const ref = await blobs.put(request); // the brief of the lead too: it answers for the whole request
      await log.commit(...openingEvents(order, { request: { ref, hash: createHash('sha256').update(request).digest('hex') }, brief: ref }));
      await myTurn();
      this.save(mission);
      this.assertGoing(began);
      this.engineOf(mission);
      return id;
    } catch (error) {
      if (mission) {
        if (!mission.log.failure && LIVE.includes(mission.log.state.status)) mission.log.append(INTERRUPTED);
        await this.close(mission).catch(() => undefined);
      }
      else await workspace?.dispose(true).catch(() => undefined);
      if (!mission?.log.durableSeq) rmSync(this.index.folder(id), { recursive: true, force: true });
      throw error;
    }
  }

  private async open(id: string): Promise<Mission> {
    const entry = this.index.entries.get(id);
    if (!entry) throw new HttpError(404, '没有这个任务');
    await this.closing.get(id)?.catch(() => undefined);
    this.assertGoing();
    const there = this.missions.get(id);
    // A log that could not be written takes nothing more. A new one starts from what is on the disk.
    if (there?.log.failure && !there.users) {
      await this.close(there).catch(() => undefined);
      return this.open(id);
    }
    if (there) return there;
    try {
      const log = openMissionLog(this.index.folder(id), id);
      if (!log.durableSeq) throw new Error('里面没有任何记录');
      const { workspace, checks, language } = log.state;
      const mission = this.enter(id, entry, log, workspace && this.parts.openWorkspace({ missionId: id, source: workspace, checks, language }));
      await this.settle(mission);
      await myTurn();
      this.save(mission);
      return mission;
    } catch (error) {
      // A file that is held for a moment is no property of the mission. Whoever opens it next tries again.
      if (!isHeld(error)) entry.summary.problem = messageOf(error);
      throw new HttpError(409, `这个任务的记录打不开：${messageOf(error)}`);
    }
  }

  private enter(id: string, { clientRequestId, order }: Asked, log: FleetLog, workspace: FleetWorkspace | null): Mission {
    const mission: Mission = {
      id, asked: { clientRequestId, order }, log, blobs: openBlobs(path.join(this.index.folder(id), 'blobs')), workspace,
      // One without any event is new, and its workspace was prepared a moment ago.
      engine: null, checkouts: !log.lastSeq || !OVER.includes(log.state.status), users: 0, usedAt: Date.now(), goingOn: 0,
    };
    let shown = standing(log.state);
    log.subscribe(() => {
      const now = standing(log.state);
      if (shown === now) return;
      shown = now;
      inTurn(() => this.save(mission));
    });
    this.missions.set(id, mission);
    this.sweep ??= setInterval(() => void this.closeIdle(), SWEEP_MS).unref();
    return mission;
  }

  /** Nobody in this program runs a mission that was just opened, whatever its last record says. */
  private async settle(mission: Mission): Promise<void> {
    const { id, log } = mission;
    const { state } = log;
    if (OVER.includes(state.status)) {
      // The person had ordered a change back when the program ended. The engine sees to it as soon as it starts.
      if (ordersOpen(state).length) {
        mission.checkouts = true;
        this.engineOf(mission);
      }
      return;
    }
    if (state.status === 'stopping' || this.index.halted.has(id)) {
      try { await this.engineOf(mission).control('stop'); } catch (error) { notice(`集群的任务 ${id} 没有停好：${messageOf(error)}`); }
    } else if (LIVE.includes(state.status) || (state.status === 'paused' && (state.reading.open || Object.values(state.agents).some(({ status }) => status === 'running')))) {
      log.append(INTERRUPTED);
    }
  }

  private engineOf(mission: Mission): Engine {
    if (mission.engine) return mission.engine;
    const { id, log, blobs, workspace } = mission;
    const { runners, createEngine, createMonitors } = this.parts;
    const engine = createEngine({ log, blobs, runners, pool: this.pool, workspace, monitors: createMonitors(), stepRoot: path.join(this.index.folder(id), 'steps') });
    engine.start();
    return mission.engine = engine;
  }

  private async use<T>(id: string, work: (mission: Mission) => Promise<T> | T): Promise<T> {
    const mission = await this.open(id);
    mission.users++;
    try { return await work(mission); } finally { release(mission); }
  }

  private close(mission: Mission, timeoutMs = 8_000): Promise<void> {
    let closing = this.closing.get(mission.id);
    if (!closing) {
      closing = this.end(mission, timeoutMs).finally(() => {
        this.missions.delete(mission.id);
        this.closing.delete(mission.id);
      });
      this.closing.set(mission.id, closing);
    }
    return closing;
  }

  /** The engine ends its steps first; the log is closed last, because everything else still writes into it. */
  private async end(mission: Mission, timeoutMs: number): Promise<void> {
    const { id, log, workspace, engine } = mission;
    const until = Date.now() + timeoutMs;
    const clearAway = async (over: boolean) => {
      if (over) await workspace!.prepare(); // one that was only opened does not know what there is to clear away
      await workspace!.dispose(over);
    };
    try {
      await engine?.shutdown(timeoutMs);
      if (workspace && mission.checkouts) {
        try { await this.patiently(clearAway(OVER.includes(log.state.status)), until, `任务 ${id} 的文件夹`); } catch (error) {
          notice(`集群的任务 ${id} 的文件夹没有收拾好：${messageOf(error)}`);
        }
      }
    } finally {
      await this.patiently(log.close(), until, `任务 ${id} 的记录`);
      await myTurn();
      this.save(mission);
    }
  }

  private save({ asked, log }: Mission): void {
    // One whose first events never reached the disk does not exist.
    if (!log.durableSeq) return;
    // An order to take a change back that is still open: without the number the next start reads the record and sees to it.
    const seq = ordersOpen(log.state).length ? undefined : log.lastSeq;
    this.index.save({ ...asked, summary: summaryFrom(log), seq }, this.stopping);
  }

  private summaryOf(id: string): MissionSummary {
    const log = this.missions.get(id)?.log;
    if (log) return { ...summaryFrom(log), ...(log.failure ? { problem: log.failure.message } : {}) };
    const { summary } = this.index.entries.get(id)!;
    return wasAtWork(summary) ? { ...summary, status: 'interrupted', running: 0 } : summary;
  }

  /** What has ended meanwhile does not have to be remembered any longer. */
  private settleHalted(): void {
    const { entries, halted } = this.index;
    this.index.setHalted([...halted].filter(id => entries.has(id) && !OVER.includes(this.summaryOf(id).status)));
  }
}

/** A mission that is paused may still have steps that come to their end. */
const wasAtWork = ({ status, running }: MissionSummary): boolean => LIVE.includes(status) || running > 0;

/** A mission whose record can no longer be written has stopped, whatever its last state in memory says. */
function summaryFrom({ state, failure }: FleetLog): MissionSummary {
  const summary = summarize(state);
  return failure && !OVER.includes(summary.status) ? { ...summary, status: 'interrupted', running: 0 } : summary;
}

/** What the list must know right after a crash: how a mission stands, and whether it needs a person. */
function standing({ status, tickets, alerts }: MissionState): string {
  const open = Object.values(tickets).filter(ticket => ticket.answer === null).length;
  return [status, open, Object.values(alerts).filter(alert => !alert.closed && alert.level === 'act').length].join();
}

function release(mission: Mission): void {
  mission.users--;
  mission.usedAt = Date.now();
}

/** Git and the folder of the person refuse for many reasons. The reason is for the person, not a mistake of the server. */
async function told<T>(work: Promise<T>): Promise<T> {
  try { return await work; } catch (error) { throw error instanceof HttpError ? error : new HttpError(409, messageOf(error)); }
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
