/**
 * Runs one mission. A few steps run at the same time; everything that changes the mission happens one after the other,
 * in `exclusive`, so no two answers can take the same money, files or place. After every change `advance` looks at the
 * state and does what is due: it ends what is to be stopped, wakes who waited long enough, lands what is ready and
 * starts the next steps. It never looks again without a reason; a reason is a change, a deadline or a free runner.
 */
import { notice as tellServer } from '../core/files.js';
import { HttpError } from '../orchestrator/errors.js';
import type { Blobs, EngineClock, FleetWorkspace, MissionLog, Monitors, StepRunner } from './contracts.js';
import { Crew } from './crew.js';
import { Lane } from './landing.js';
import { Ledger } from './ledger.js';
import { LEAD } from './opening.js';
import { OwnerDesk } from './owner.js';
import type { RunnerPool } from './pool.js';
import { Reader } from './reader.js';
import { say } from './say.js';
import { reachedLimit, timeUp } from './schedule.js';
import { ended, left } from './state.js';
import { OVER, type Limits, type MissionState, type MissionStatus, type RunnerKind } from './types.js';
import { expiredTickets, nextDeadline, openTickets, strandedAgents, wakeUps } from './waits.js';

export interface EngineDeps {
  log: MissionLog;
  blobs: Blobs;
  runners: ReadonlyMap<RunnerKind, StepRunner>;
  /** Shared by all missions. */
  pool: RunnerPool;
  workspace: FleetWorkspace | null;
  monitors: Monitors;
  clock?: EngineClock;
  /** Every step gets a folder of its own in here. */
  stepRoot: string;
}

/** The monitors look at what does not happen this often, while the mission runs. */
const LOOK_MS = 10_000;
/** The engine never comes back by itself faster than this. */
const SOONEST_MS = 1_000;
const LATEST_MS = 2 ** 31 - 1;

const realClock: EngineClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const timer = setTimeout(fn, ms).unref();
    return { cancel: () => { clearTimeout(timer); } };
  },
};
const GOING: readonly MissionStatus[] = ['running', 'finishing'];

export class MissionEngine {
  private readonly log: MissionLog;
  private readonly clock: EngineClock;
  private readonly ledger: Ledger;
  private readonly crew: Crew;
  private readonly lane: Lane | null;
  private readonly reader: Reader;
  private readonly owner: OwnerDesk;
  private readonly unsubscribe: (() => void)[];
  /** The end of the line of `exclusive`. */
  private tail: Promise<unknown> = Promise.resolve();
  private readonly jobs = new Set<Promise<void>>();
  private pumping = false;
  private again = false;
  private idlers: (() => void)[] = [];
  private timer: { cancel(): void } | undefined;
  private nextLook = 0;
  /** This engine knows the past of the mission and works on it. Before that it only holds the state. */
  private begun = false;
  private leaving = false;
  private closed = false;

  constructor(private readonly deps: EngineDeps) {
    const { log, blobs, runners, pool, workspace, monitors, stepRoot } = deps;
    this.log = log;
    this.clock = deps.clock ?? realClock;
    this.ledger = new Ledger(log, monitors);
    const engine = this;
    const shared = {
      ledger: this.ledger, blobs, now: () => this.clock.now(),
      exclusive: <T>(work: () => Promise<T> | T) => this.exclusive(work),
      background: (work: () => Promise<void>, broken: (error: unknown) => void) => { this.background(work, broken); },
    };
    this.crew = new Crew({
      ...shared, runners, pool, workspace, stepRoot, get leaving() { return engine.leaving; }, get reading() { return engine.reader.busy; },
      wake: () => { this.wake(); }, halt: error => { this.halt(error); },
      leadEnding: () => { this.leadEnding(); }, leadIsBroke: () => { this.leadIsBroke(); }, leadEnded: () => { this.leadEnded(); },
    });
    this.reader = new Reader({ ...shared, runners, pool, pauses: this.crew.pauses, stepRoot, get leaving() { return engine.leaving; } });
    this.lane = this.crew.lane = workspace && new Lane({
      ...shared, workspace, exclusive: async work => { await this.exclusive(work); },
      conclude: id => this.crew.conclude(id), wind: (id, status, why) => { void this.crew.wind(id, status, why); }, isStopping: id => this.crew.isStopping(id),
    });
    this.owner = new OwnerDesk({
      ...shared, workspace, lane: this.lane,
      goOn: () => this.resume(), finish: () => this.finish(),
      stop: async () => { await this.beforeStop(); void this.stop(LEAD); }, resumeRunner: (key, by) => { this.crew.pauses.resume(key, by); },
    });
    this.unsubscribe = [
      pool.onFree(() => { this.wake(); }),
      // Steps cost money, and nothing they bring could be kept any more.
      log.subscribe(() => { if (log.failure) this.halt(log.failure); }),
    ];
  }

  private get state(): MissionState { return this.log.state; }
  private get isOver(): boolean { return OVER.includes(this.state.status); }

  /** A new mission begins. One that was under way when the program ended is only marked: it goes on when a person says so. */
  start(): void {
    const { status, order, agents, updatedAt } = this.state;
    const fresh = order.length === 1 && !agents[LEAD]!.steps;
    this.background(async () => {
      await this.exclusive(async () => {
        if (GOING.includes(status) && fresh) {
          this.ledger.recall();
          this.begun = true;
          if (this.clock.now() - Date.parse(updatedAt) < LOOK_MS) return;
          // It was ordered, and the program ended before anything had begun.
          this.setStatus('interrupted', null);
          this.setStatus(status, null);
          return;
        }
        // This comes first: the time in which the program was off is not work.
        if (GOING.includes(status)) this.setStatus('interrupted', null);
        if (this.isOver) return;
        this.closeCut();
        // With a result there is nothing to resume: only the last lines were still being read.
        if (status !== 'stopping' && !ended(agents[LEAD]!)) return;
        await this.beforeStop();
        void this.stop(LEAD);
      });
    }, error => { this.halt(error); });
  }

  /** Resolves when it is done; for a stop that is when every step has ended. */
  async control(action: 'pause' | 'resume' | 'finish' | 'stop', agentId?: string): Promise<void> {
    if (agentId !== undefined && action !== 'stop') throw new HttpError(400, '单个成员只能停止。暂停和收尾是对整个任务的');
    let over: Promise<void> | undefined;
    await this.act(async () => {
      if (this.isOver) throw new HttpError(409, '这个任务已经结束');
      if (action === 'pause') this.pause();
      else if (action === 'resume') await this.resume();
      else if (action === 'finish') await this.finish();
      else {
        await this.beforeStop();
        over = this.stop(agentId ?? LEAD);
      }
    });
    await over;
    await this.log.flushed();
  }

  answer(ticketId: string, answer: string): Promise<void> { return this.act(() => this.owner.answer(ticketId, answer)); }
  say(to: string, text: string): Promise<void> { return this.act(() => this.owner.say(to, text)); }
  addRule(text: string, scope: string | null): Promise<void> { return this.act(() => this.owner.addRule(text, scope)); }
  revokeRule(id: string): Promise<void> { return this.act(() => this.owner.revokeRule(id)); }
  setLimits(patch: Partial<Limits>): Promise<void> { return this.act(() => this.owner.setLimits(patch)); }
  resumeRunner(key: string): Promise<void> { return this.act(() => this.crew.pauses.resume(key, 'owner')); }
  closeAlert(id: string): Promise<void> { return this.act(() => this.owner.closeAlert(id)); }
  promote(): Promise<void> { return this.act(() => this.owner.promote()); }

  /** Only starts it, because the checks take their time. What comes of it is written into the mission. */
  takeBack(candidateId: string): Promise<void> {
    return this.act(() => {
      if (!this.lane) throw new HttpError(409, '这个任务没有可以撤回的修改');
      this.lane.takeBack(candidateId);
    });
  }

  /** Resolves when nothing more will happen without a person, a deadline or another mission. */
  async settled(): Promise<void> {
    while (this.pumping || this.crew.busy || this.jobs.size) await this.somethingEnded();
  }

  private somethingEnded(): Promise<void> { return new Promise(resolve => { this.idlers.push(resolve); }); }

  /** Nothing new starts, and running steps are cut off. What has not ended in time is left behind; the next start finds it. */
  async shutdown(timeoutMs: number): Promise<void> {
    if (this.closed) return;
    this.leaving = true;
    this.abortAll();
    await this.stepsEnded(timeoutMs);
    await this.exclusive(() => {
      if (this.begun && !this.log.failure && ended(this.state.agents[LEAD]!)) this.leadEnded();
      if (GOING.includes(this.state.status) && !this.log.failure) this.setStatus('interrupted', null);
      this.closed = true;
    });
    this.release();
    if (!this.log.failure) await this.log.flushed();
  }

  private async stepsEnded(timeoutMs: number): Promise<void> {
    let timer: { cancel(): void } | undefined;
    const patience = new Promise<true>(resolve => { timer = this.clock.setTimeout(() => { resolve(true); }, timeoutMs); });
    let late: true | undefined;
    while ((this.crew.busy || this.reader.busy) && !late) late = await Promise.race([patience, this.somethingEnded().then(() => undefined)]);
    timer?.cancel();
  }

  private exclusive<T>(work: () => Promise<T> | T): Promise<T | undefined> {
    const run = this.tail.then(() => this.closed ? undefined : work());
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Something the person does. An act that is not possible is told to the person and changes nothing. */
  private async act(work: () => Promise<void> | void): Promise<void> {
    if (this.log.failure) throw new HttpError(503, this.log.failure.message);
    if (this.leaving) throw new HttpError(503, '工作台正在停止');
    await this.exclusive(work);
    this.wake();
    await this.log.flushed();
  }

  private background(work: () => Promise<void>, broken: (error: unknown) => void): void {
    const job: Promise<void> = work()
      .catch(async error => { await this.exclusive(() => { broken(error); }); })
      .catch(error => { this.halt(error); })
      .finally(() => { this.jobs.delete(job); this.wake(); });
    this.jobs.add(job);
  }

  /** Looks at the mission again soon. Any number of reasons in the meantime make one look. */
  private wake(): void {
    this.again = true;
    if (this.pumping || this.closed) { this.tellIdlers(); return; }
    this.pumping = true;
    void this.pump();
  }

  private async pump(): Promise<void> {
    while (this.again) {
      this.again = false;
      try { await this.exclusive(() => this.advance()); } catch (error) { this.halt(error); }
    }
    this.pumping = false;
    this.tellIdlers();
  }

  private tellIdlers(): void { for (const tell of this.idlers.splice(0)) tell(); }

  private async advance(): Promise<void> {
    if (this.log.failure) return;
    await this.crew.finishStops();
    if (!this.begun || this.leaving) return;
    if (ended(this.state.agents[LEAD]!)) { this.leadEnded(); return; }
    if (!GOING.includes(this.state.status)) return;
    this.passTime();
    for (const id of strandedAgents(this.state)) void this.crew.wind(id, 'stopped', 'upstream');
    await this.crew.finishStops();
    for (const event of wakeUps(this.state, this.clock.now())) this.ledger.write(event);
    if (this.outOfMeans()) return;
    this.lane?.next();
    this.reader.next();
    this.crew.fill();
    this.setAlarm();
  }

  /** Deadlines that are over, and the look at what has not happened. */
  private passTime(): void {
    const now = this.clock.now();
    for (const event of expiredTickets(this.state, now)) this.ledger.write(event);
    this.crew.pauses.passTime();
    if (now < this.nextLook) return;
    this.ledger.tick(now);
    this.nextLook = now + LOOK_MS;
  }

  private setAlarm(): void {
    this.timer?.cancel();
    const now = this.clock.now();
    const next = Math.min(nextDeadline(this.state) ?? Infinity, this.nextLook, this.state.status === 'running' ? timeUp(this.state) : Infinity);
    this.timer = this.clock.setTimeout(() => { this.wake(); }, Math.min(LATEST_MS, Math.max(SOONEST_MS, next - now)));
  }

  /** At a limit of the whole mission nothing new starts, and the person decides. Wrapping up may go a little beyond it. */
  private outOfMeans(): boolean {
    const { state } = this;
    const limit = state.status === 'running' ? reachedLimit(state, this.clock.now()) : null;
    if (!limit) return false;
    this.askForMeans(limit, amount => say(state.language, `任务用到了上限（${amount}）`, `The mission has reached its limit (${amount})`));
    return true;
  }

  /** What its people hold or have used is gone for the lead, so it can run dry before the mission does. */
  private leadIsBroke(): void {
    const { state } = this;
    if (state.status !== 'running') return;
    const { tokens, usd } = left(state, LEAD);
    const scarce = state.limits.usd !== null && usd !== null && usd / state.limits.usd < tokens / state.limits.tokens ? 'usd' : 'tokens';
    this.askForMeans(scarce, amount => say(state.language, `总负责人剩下的预算不够再走一步（任务上限 ${amount}）`, `The lead does not have enough left for another step (limit of the mission: ${amount})`));
  }

  private askForMeans(limit: 'tokens' | 'usd' | 'minutes', reason: (amount: string) => string): void {
    const { state } = this;
    this.setStatus('paused', 'budget');
    if (openTickets(state).some(ticket => ticket.kind === 'budget')) return;
    const amount = { tokens: `${state.limits.tokens} tokens`, usd: `${state.limits.usd} USD`, minutes: say(state.language, `${state.limits.minutes} 分钟`, `${state.limits.minutes} minutes`) }[limit];
    const question = reason(amount) + say(state.language, '，新的步骤不再开始。可以把上限提高一半，让大家用最后一步收尾，或者停止。',
      ', so no new steps start. Raise it by half, let everybody wrap up with one last step, or stop.');
    this.ledger.write({ type: 'ticket.opened', by: 'program', data: { id: `t${state.next.ticket}`, kind: 'budget', agentId: null, question, options: ['raise', 'finish', 'stop'], ifNoAnswer: null, until: null, blocking: true, about: limit } });
  }

  private setStatus(status: MissionStatus, why: string | null, by: 'owner' | 'program' = 'program'): void {
    this.ledger.write({ type: 'mission.status', by, data: { status, why } });
    if (!GOING.includes(status)) this.timer?.cancel();
  }

  private pause(): void {
    const { status, why } = this.state;
    if (GOING.includes(status) || (status === 'paused' && why !== 'owner')) this.setStatus('paused', 'owner', 'owner');
    else if (status !== 'paused') throw new HttpError(409, '任务现在没有在运行');
  }

  private async resume(): Promise<void> {
    const { status } = this.state;
    if (GOING.includes(status)) return;
    if (status !== 'paused' && status !== 'interrupted') throw new HttpError(409, '任务正在停止');
    await this.begin();
    if (!this.isOver) this.setStatus(this.ledger.finishing ? 'finishing' : 'running', null, 'owner');
  }

  /** Takes up a mission that another run of the program left behind. */
  private async begin(): Promise<void> {
    if (this.begun) return;
    await this.log.flushed();
    this.ledger.recall();
    this.closeCut();
    const { state } = this;
    await this.catchUp();
    await this.lane?.recover();
    for (const id of state.order) if (state.agents[id]!.status === 'running' && !this.crew.isRunning(id)) this.crew.putBack(id);
    this.begun = true;
  }

  /** What was under way when the program ended before. */
  private closeCut(): void {
    this.crew.closeSteps();
    this.reader.closeCut();
  }

  private abortAll(): void {
    this.crew.abortAll();
    this.reader.abort();
  }

  private async catchUp(): Promise<void> {
    const info = await this.deps.workspace?.prepare();
    const { tip, base } = this.state.workspace ?? {};
    if (info?.tip && info.tip !== tip) await this.lane!.catchUp((tip ?? base)!, info.tip);
  }

  /** What is on the trunk must not be called dropped. But a stop has to work without the files too. */
  private async beforeStop(): Promise<void> {
    if (this.begun) return;
    try {
      await this.log.flushed();
      this.ledger.recall();
      await this.catchUp();
    } catch (error) { tellServer(`集群的任务“${this.state.title}”停止前没有核对主干：${(error as Error).message}`); }
  }

  /** No new agents, and everybody gets one more step to hand in what there is. */
  private async finish(): Promise<void> {
    const { state, ledger } = this;
    if (state.status === 'finishing') return;
    if (state.status === 'stopping' || state.status === 'interrupted') throw new HttpError(409, '任务现在没有在运行，请先继续');
    await this.begin();
    if (this.isOver) return;
    this.setStatus('finishing', 'owner', 'owner');
    for (const ticket of openTickets(state)) if (ticket.kind === 'budget') ledger.write({ type: 'ticket.answered', by: 'owner', data: { id: ticket.id, answer: 'finish', by: 'owner' } });
    for (const id of state.order) {
      const agent = state.agents[id]!;
      if (ended(agent) || agent.checks) continue;
      if (id !== LEAD && !agent.steps && agent.status !== 'running') { void this.crew.wind(id, 'stopped', 'finish'); continue; }
      ledger.notice(id, 'finish', say(state.language, '用户要整个任务收尾。请用下一步交出已有的结果', 'The owner wants the mission brought to its end. Hand in what you have with your next step'));
      if (agent.wait?.for === 'mail' || agent.wait?.for === 'owner') ledger.status(id, 'ready');
    }
  }

  private stop(agentId: string): Promise<void> {
    const agent = Object.hasOwn(this.state.agents, agentId) ? this.state.agents[agentId] : undefined;
    if (!agent) throw new HttpError(404, '没有这个成员');
    if (agentId !== LEAD) return this.crew.wind(agentId, 'stopped', 'owner');
    if (ended(agent)) {
      // Its result is there, and only the last lines were still being read.
      this.reader.stop();
      return this.readerEnded();
    }
    this.setStatus('stopping', 'owner', 'owner');
    return this.crew.wind(LEAD, 'stopped', 'owner');
  }

  private async readerEnded(): Promise<void> {
    while (this.reader.busy) await this.somethingEnded();
    try { await this.exclusive(() => { this.leadEnded(); }); } catch (error) { this.halt(error); }
  }

  /** The mission ends without a result, because the person or the lead cannot go on. */
  private leadEnding(): void {
    if (this.state.status !== 'stopping') this.setStatus('stopping', 'lead');
    this.reader.stop();
    // Checks of a change may run for minutes, and nobody needs their result any more.
    if (this.lane?.busy) this.background(() => this.deps.workspace!.dispose(false), error => { tellServer(`集群的检查没有停好：${(error as Error).message}`); });
  }

  /** Ends the mission. When the lead is done, what was said last is read first; advance() comes back here after that. */
  private leadEnded(): void {
    const { state, ledger } = this;
    const { status, why } = state.agents[LEAD]!;
    if (this.isOver) return;
    if (status === 'done') this.reader.next();
    if (this.reader.busy) return;
    this.reader.leaveOut();
    for (const ticket of openTickets(state)) {
      ledger.write({ type: 'ticket.answered', by: 'program', data: { id: ticket.id, answer: say(state.language, '任务已经结束', 'the mission has ended'), by: 'default' } });
    }
    const { workspace, promoted, totals } = state;
    if (status === 'done' && workspace && (totals.landed || promoted) && workspace.tip !== (promoted?.commit ?? workspace.base)) {
      const question = promoted ? say(state.language, `任务完成了，${workspace.trunk} 上还有没并入你的分支的内容。要并入吗？`, `The mission is done. ${workspace.trunk} holds something that is not in your branch yet. Bring it in?`) : say(state.language, `任务完成了，有 ${totals.landed} 份通过检查的修改在 ${workspace.trunk}。要并入你的分支吗？`,
        `The mission is done. ${totals.landed} checked changes are on ${workspace.trunk}. Bring them into your branch?`);
      ledger.write({ type: 'ticket.opened', by: 'program', data: { id: `t${state.next.ticket}`, kind: 'final', agentId: null, question, options: ['promote', 'leave'], ifNoAnswer: null, until: null, blocking: false, about: null } });
    }
    if (status === 'done') this.setStatus('finished', null);
    else if (status === 'failed') this.setStatus('failed', `lead: ${why}`);
    else this.setStatus('stopped', 'owner');
  }

  /** The mission cannot go on in this program: a full disk, or a mistake of ours. Its steps end, and a person can resume it. */
  private halt(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    tellServer(`集群的任务“${this.state.title}”停在半路：${message}`);
    this.begun = false;
    this.timer?.cancel();
    this.abortAll();
    this.crew.letGo();
    if (this.log.failure || this.closed || !GOING.includes(this.state.status)) return;
    try { this.setStatus('interrupted', `program: ${message}`); } catch { /* the log has failed just now; its failure is shown instead */ }
  }

  private release(): void {
    this.timer?.cancel();
    for (const end of this.unsubscribe) end();
    this.crew.letGo();
    this.tellIdlers();
  }
}
