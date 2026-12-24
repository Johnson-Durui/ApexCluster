/** The agents at work: who starts, what an answer changes, and how an agent ends. */
import { notice as tellServer } from '../core/files.js';
import type { Blobs, FleetWorkspace, StepResult, StepRunner } from './contracts.js';
import { checkReport, factsOf } from './gate.js';
import type { Change, Lane } from './landing.js';
import { digestsOf, folderFor, isRunnersFault, isWriter, judge, renew, requestFor, runStep, steadily, wasDead, type Folder, type Launch, type Verdict } from './launch.js';
import type { Ledger } from './ledger.js';
import { LEAD } from './opening.js';
import type { StepOutput } from './output.js';
import { DEAD_LAUNCHES, Pauses } from './pauses.js';
import type { RunnerPool } from './pool.js';
import { CLI } from './prompt-parts.js';
import { buildPrompt } from './prompts.js';
import { ownersWords } from './reading.js';
import { say } from './say.js';
import { LAST_WORDS, purse, Turns } from './schedule.js';
import { ended, left, livingChildren, pauseOf, subtree } from './state.js';
import { createHostTools } from './tools.js';
import { applyStep, cut, leavesSomething, recordRefusal, refuse, reportRow, type Turn } from './turn.js';
import type { AgentRow, GateProblem, HostFacts, MissionState, RunnerKind } from './types.js';
import { waitFor } from './waits.js';

/** An answer that cannot be read, or a step without an end, is tried again this often. */
const RETRIES = 2;
/** Refused tool calls of one step that are written down one by one. */
const MOST_REFUSED = 20;

/** What the agents need from the engine. */
export interface CrewHost {
  readonly ledger: Ledger;
  readonly blobs: Blobs;
  readonly runners: ReadonlyMap<RunnerKind, StepRunner>;
  readonly pool: RunnerPool;
  readonly workspace: FleetWorkspace | null;
  readonly stepRoot: string;
  /** The program is ending: nothing new, and what is cut off is not the fault of an agent. */
  readonly leaving: boolean;
  now(): number;
  wake(): void;
  /** One after the other. Undefined: the mission is closed and nothing was done. */
  exclusive<T>(work: () => Promise<T> | T): Promise<T | undefined>;
  background(work: () => Promise<void>, broken: (error: unknown) => void): void;
  halt(error: unknown): void;
  /** The reader is at work. */
  readonly reading: boolean;
  /** The lead has failed or is to be stopped, and with it everybody else. */
  leadEnding(): void;
  /** The lead has no money for another step. The person decides what becomes of the mission. */
  leadIsBroke(): void;
  leadEnded(): void;
}

interface Stop { status: 'failed' | 'stopped'; why: string; ended: Promise<void>; resolve(): void }

export class Crew {
  readonly pauses: Pauses;
  /** Set by the engine right after both exist. Null without files. */
  lane: Lane | null = null;
  private readonly running = new Map<string, AbortController>();
  private readonly stops = new Map<string, Stop>();
  private readonly turns = new Turns();
  /** The last commit of each writer, to see whether a step changed anything. */
  private readonly commits = new Map<string, string>();

  constructor(private readonly host: CrewHost) {
    this.pauses = new Pauses(host.ledger, () => host.now());
  }

  get busy(): number { return this.running.size; }
  private get state(): MissionState { return this.host.ledger.state; }

  isRunning(id: string): boolean { return this.running.has(id); }

  /** It, or somebody above it, is being stopped. */
  isStopping(id: string): boolean {
    for (let row: AgentRow | undefined = this.state.agents[id]; row; row = this.state.agents[row.parentId ?? '']) if (this.stops.has(row.id)) return true;
    return false;
  }

  abortAll(): void { for (const controller of this.running.values()) controller.abort(); }

  /** Nobody waits for the end of a stop that will not come any more. */
  letGo(): void { for (const stop of this.stops.values()) stop.resolve(); }

  /** Starts steps until a limit is reached or nobody is ready. */
  fill(): void {
    const full = new Set<RunnerKind>();
    const may = (agent: AgentRow) => !this.running.has(agent.id) && !full.has(agent.seat.runner) && !pauseOf(this.state, agent.seat) && !this.isStopping(agent.id);
    while (this.running.size < this.state.limits.running) {
      const agent = this.turns.next(this.state, may);
      if (!agent) return;
      const { runner } = agent.seat;
      const release = this.host.runners.has(runner) ? this.host.pool.take(runner) : () => undefined;
      if (!release) { full.add(runner); continue; }
      this.turns.took(this.state, agent.id);
      this.step(agent.id, release).catch(error => this.host.halt(error));
    }
  }

  private async step(id: string, release: () => void): Promise<void> {
    const { host } = this;
    const controller = new AbortController();
    this.running.set(id, controller);
    let folder: Folder | undefined;
    try {
      folder = await steadily(() => folderFor(this.state, this.state.agents[id]!, host.workspace));
      const place = folder;
      const launch = await host.exclusive(() => this.prepare(id, place, controller.signal));
      if (launch) await this.carryOut(id, launch, release, controller.signal);
    } catch (error) {
      if (host.ledger.log.failure || (error as NodeJS.ErrnoException).code === 'ENOSPC') throw error;
      await host.exclusive(() => { void this.wind(id, 'failed', `program: ${cut((error as Error).message, 300)}`); });
    } finally {
      folder?.release();
      this.running.delete(id);
      release();
      host.wake();
    }
  }

  private async carryOut(id: string, launch: Launch, release: () => void, signal: AbortSignal): Promise<void> {
    const { host } = this;
    await host.ledger.log.flushed();
    const began = host.now();
    const agent = this.state.agents[id]!;
    const result = await runStep(host.runners.get(agent.seat.runner)!, launch.request);
    const ms = host.now() - began;
    release();
    let change: Change | null = null;
    let lost: unknown = null;
    if (launch.request.access === 'write' && result.exitConfirmed) {
      try { change = await steadily(() => host.workspace!.checkpoint(id, agent.title)); } catch (error) { lost = error; }
    }
    // The step has happened and has its price, also when its files could not be saved.
    await host.exclusive(() => this.take(id, launch, result, change, { ms, aborted: signal.aborted, lost: lost !== null }));
    if (lost) throw lost;
  }

  /** Everything up to the call, or null when the agent may not or cannot start after all. */
  private async prepare(id: string, folder: Folder, signal: AbortSignal): Promise<Launch | null> {
    const { state, host: { ledger, blobs, runners, stepRoot, leaving } } = this;
    const agent = state.agents[id]!;
    const going = state.status === 'running' || state.status === 'finishing';
    if (!going || leaving || signal.aborted || agent.status !== 'ready' || pauseOf(state, agent.seat) || this.isStopping(id)) return null;
    const { ok, reason } = runners.get(agent.seat.runner)?.available(agent.seat) ?? { ok: false, reason: '' };
    if (!ok) { this.pauses.pause(agent.seat, 'not_installed', reason ?? agent.seat.model); return null; }

    const words = { state, agentId: id, blobs };
    let text = await buildPrompt({ ...words, last: false });
    const money = purse(state, id, Buffer.byteLength(text.system) + Buffer.byteLength(text.prompt));
    if (money.kind === 'empty') { this.broke(id); return null; }
    const last = money.kind === 'last' ? money.why : null;
    if (last) {
      if (last !== 'finish' && !agent.notices.some(notice => notice.kind === 'budget')) ledger.notice(id, 'budget', this.wrapUp(last));
      text = await buildPrompt({ ...words, last: true });
    }
    const tools = createHostTools({ ...words, folder: folder.path, access: folder.access });
    const promptRef = await blobs.put(`${text.system}\n\n${text.prompt}`);
    const stepId = `s${state.next.step}`;
    const afterRefusal = agent.notices.some(notice => notice.kind === 'refused');
    ledger.write({ type: 'step.started', by: 'program', data: { id: stepId, agentId: id, n: agent.steps + 1, promptRef, read: text.read } });
    return { stepId, tools, last, afterRefusal, request: requestFor({ state, agent, stepId, stepRoot, folder, system: text.system, prompt: text.prompt, tools, signal }) };
  }

  private wrapUp(why: 'budget' | 'steps'): string {
    return why === 'steps'
      ? say(this.state.language, '这是你的最后一步。请交出已有的结果，没做的写进 open', 'This is your last step. Hand in what you have and put what was not done under open')
      : say(this.state.language, '你的预算只够这一步。请交出已有的结果，没做的写进 open', 'Your budget is enough for this one step. Hand in what you have and put what was not done under open');
  }

  /** Writes down what a step came to, and lets the agent go on from there. */
  private async take(id: string, launch: Launch, result: StepResult, change: Change | null, { ms, aborted, lost }: { ms: number; aborted: boolean; lost: boolean }): Promise<void> {
    const { state, host: { ledger, blobs } } = this;
    const { seat } = state.agents[id]!;
    const verdict = judge(result, aborted);
    const { output, failure } = verdict;
    const stopping = this.isStopping(id);
    const text = output || result.json != null ? JSON.stringify(output ?? result.json) : result.text;
    const outputRef = text.trim() ? await blobs.put(text) : null;
    const notesRef = output?.notes.trim() ? await blobs.put(output.notes) : null;
    const wrote = change !== null && change.commit !== this.commits.get(id);
    if (change) this.commits.set(id, change.commit);
    const { seq } = ledger.write({
      type: 'step.ended', by: 'program', data: {
        id: launch.stepId, agentId: id, status: verdict.status, usage: result.usage, usd: result.usd, basis: result.basis, ms, exitConfirmed: result.exitConfirmed,
        failure: failure && { kind: failure.kind, message: cut(failure.message, 2_000) }, said: cut(output?.summary ?? '', 600) || null, notesRef, outputRef,
        tools: digestsOf(result, launch.tools), progress: wrote || (output !== null && !stopping && leavesSomething(state, id, output)),
      },
    });
    const turn: Omit<Turn, 'output'> = {
      state, agentId: id, blobs, now: this.host.now(), ownersWords: () => ownersWords({ state, owner: ledger.talk.owner, blobs }),
      write: (event, body) => { ledger.write({ ...event, cause: seq }, body); },
    };
    for (const refused of launch.tools.refused().slice(0, MOST_REFUSED)) recordRefusal(state, id, refused, turn.write);
    if (!isRunnersFault(failure?.kind ?? 'unknown') && !aborted) this.pauses.count(seat, wasDead(result), failure?.message ?? '');

    if (lost) return;
    if (!result.exitConfirmed) void this.wind(id, 'failed', 'unknown-exit');
    else if (stopping) for (const item of output?.delegate ?? []) refuse(turn, { op: 'delegate', target: item.title, class: 'owner-no', text: say(state.language, '你已经被停止，不再增加下级', 'You have been stopped, so no new agents are created') });
    else if (output) await this.follow({ ...turn, output }, launch, change);
    else if (aborted) this.putBack(id);
    else this.missed(id, launch, verdict, wasDead(result));
  }

  /** Steps that were still running when the program ended before. Nobody knows what they cost, or whether a program that they had started has ended too. */
  closeSteps(): void {
    for (const { id, seat, shown } of Object.values(this.state.agents)) {
      if (!shown || this.running.has(id)) continue;
      this.host.ledger.write({
        type: 'step.ended', by: 'program', data: {
          id: shown.step, agentId: id, status: 'cancelled', usage: null, usd: null, basis: 'unknown', ms: 0, exitConfirmed: !CLI.includes(seat.runner),
          failure: { kind: 'cancelled', message: say(this.state.language, '程序在这一步中间结束了', 'The program ended during this step') }, said: null, notesRef: null, outputRef: null, tools: [], progress: false,
        },
      });
      this.putBack(id);
    }
  }

  /** The step was cut off and nobody is to blame. What it read and was told comes again. */
  putBack(id: string): void {
    const { ledger } = this.host;
    ledger.notice(id, 'interrupted', ledger.trace(id).answered
      ? say(this.state.language, '程序在执行你上一步的回答时中断了：一部分已经执行，一部分没有。请先看一下你的下级、消息和 board，只补上缺的', 'The program ended while it carried out your last answer: some of it has happened and some has not. Look at your agents, messages and the board first, and add only what is missing')
      : say(this.state.language, '上一步没有跑完，它的回答没有收到。文件可能已经改了一部分，请先看一下现在的样子', 'Your last step was cut off and its answer was lost. Files may be half changed, so look at them first'));
    ledger.status(id, 'ready');
  }

  private missed(id: string, { last }: Launch, { status, failure }: Verdict, dead: boolean): void {
    const { state, host: { ledger } } = this;
    const agent = state.agents[id]!;
    const { kind, message, retryAfterMs } = failure!;
    if (isRunnersFault(kind)) this.pauses.pause(agent.seat, kind, message, retryAfterMs);
    else if (status === 'budget_pause' || kind === 'budget') {
      if (last) { this.broke(id); return; }
      ledger.notice(id, 'budget', this.wrapUp('budget'));
    } else if (agent.misses > (dead ? DEAD_LAUNCHES : RETRIES)) {
      void this.wind(id, 'failed', kind === 'invalid_output' ? 'unreadable' : kind);
      return;
    } else {
      const what = kind === 'invalid_output' ? say(state.language, '你的回答读不出来，什么都没有执行。请按规定的格式再答一次', 'Your answer could not be read and nothing of it was carried out. Answer again in the given form')
        : say(state.language, `上一步没有成功（${kind}）。请再做一次，步子小一些`, `Your last step did not work (${kind}). Do it again, in a smaller step`);
      ledger.notice(id, 'retry', `${what}\n${cut(message, 1_000)}`.trim());
    }
    ledger.status(id, 'ready');
  }

  /** Without money an agent has failed. But everything hangs on the lead, so there the mission waits for the person, and the lead tries again after that. */
  private broke(id: string): void {
    const { state, host } = this;
    if (id !== LEAD || !['running', 'paused'].includes(state.status)) { void this.wind(id, 'failed', 'budget'); return; }
    if (state.agents[id]!.status === 'running') host.ledger.status(id, 'ready');
    host.leadIsBroke();
  }

  private async follow(turn: Turn, launch: Launch, change: Change | null): Promise<void> {
    const { state, host: { ledger } } = this;
    const { agentId: id, output, now } = turn;
    const { stop, delegationRefused } = await applyStep(turn);
    for (const child of stop) void this.wind(child, 'stopped', 'parent');
    if (stop.length) await this.finishStops();

    const alive = livingChildren(state, id).length > 0;
    if (output.next === 'done' && !alive && output.report) { await this.handIn(id, output, change); return; }
    if (launch.last === 'budget' && !alive) { this.broke(id); return; }
    if (launch.last && !alive) { void this.wind(id, 'failed', launch.last); return; }
    if (output.next === 'done') {
      ledger.notice(id, 'retry', alive ? say(state.language, '你还有下级在工作，所以不能结束。等它们完成，或用 stop 停止不需要的', 'You still have agents at work, so you cannot be done. Wait for them, or stop those you do not need')
        : say(state.language, 'next 是 done 时必须有 report', 'With next "done" a report is needed'));
    }
    const wait = output.next === 'continue' && !launch.last ? null : waitFor(state, id, now);
    // A plan with a hole is worth one more step at once, but not one after the other.
    const mend = delegationRefused && !launch.afterRefusal && !launch.last;
    if (wait && !mend) ledger.status(id, 'waiting', { wait });
    else {
      if (output.next === 'wait' && !wait) ledger.notice(id, 'retry', say(state.language, '没有什么可等的：没有工作中的下级，也没有等着回答的问题。请继续，或交报告', 'There is nothing to wait for: no agents at work and no open question. Go on, or hand in your report'));
      ledger.status(id, 'ready');
    }
  }

  private async handIn(id: string, output: StepOutput, change: Change | null): Promise<void> {
    const { state, host: { ledger } } = this;
    const agent = state.agents[id]!;
    if (agent.checks && output.report!.verdict === 'none' && !ledger.trace(id).gated) {
      ledger.notice(id, 'gate', say(state.language, '你是来检查一份修改的。请在 report.verdict 里写 pass 或 fail', 'You were asked to check a change. Say pass or fail in report.verdict'));
      ledger.status(id, 'ready');
    } else if (change && this.lane) await this.lane.submit(agent, change);
    else await this.conclude(id);
  }

  /** Files the report of an agent whose work is done and, for a writer, on the trunk. */
  async conclude(id: string): Promise<void> {
    const { state, host: { ledger, blobs, workspace } } = this;
    const agent = state.agents[id]!;
    const trace = ledger.trace(id);
    const said = trace.outputRef && (JSON.parse(await blobs.get(trace.outputRef)) as StepOutput).report;
    if (!said) { this.putBack(id); return; }
    // Codex works through its own shell and does not say what it opened.
    const filesRead = agent.seat.runner === 'codex' && !trace.files.size ? null : trace.files.size;
    const facts: HostFacts = { ...factsOf(state, id), filesRead, toolFailures: trace.toolFailures };
    const wrote = Object.values(state.candidates).some(row => row.agentId === id && (row.state === 'landed' || row.state === 'dropped'));
    const gate = checkReport({ outcome: said.outcome, plain: said.plain, claims: said.claims, failures: said.failures }, facts, { result: said.result, wrote });
    if (gate.length && !trace.gated && left(state, id).tokens >= LAST_WORDS && agent.spent.steps < state.limits.steps) {
      if (isWriter(agent) && workspace) await renew(workspace, id);
      ledger.notice(id, 'gate', this.sideBySide(gate));
      ledger.status(id, 'ready');
      return;
    }
    const ref = said.result.trim() ? await blobs.put(said.result) : null;
    ledger.write({ type: 'report.filed', by: id, data: { agentId: id, report: reportRow(said, ref, facts, gate, state) } }, said.result);
    await this.end(id, 'done', null, false);
  }

  private sideBySide(gate: GateProblem[]): string {
    const { language } = this.state;
    const head = say(language, '你的报告和程序看到的事实对不上。请改正报告，或把缺的做完。下一次会原样归档：', 'Your report does not fit what the program saw. Correct the report or do what is missing. Next time it is filed as it is:');
    return [head, ...gate.map(({ said, fact }) => say(language, `- 你写：${said}；事实：${fact}`, `- You wrote: ${said}; fact: ${fact}`))].join('\n');
  }

  /** Ends an agent and everybody below it as soon as their steps have ended. Resolves when that has happened. */
  wind(id: string, status: Stop['status'], why: string): Promise<void> {
    const agent = this.state.agents[id];
    if (!agent || ended(agent)) return Promise.resolve();
    let stop = this.stops.get(id);
    if (!stop) {
      let resolve = (): void => undefined;
      const over = new Promise<void>(done => { resolve = done; });
      stop = { status, why, ended: over, resolve };
      this.stops.set(id, stop);
      for (const below of subtree(this.state, id)) this.running.get(below)?.abort();
      if (id === LEAD) this.host.leadEnding();
      this.host.wake();
    }
    return stop.ended;
  }

  /** Writes the end of those whose steps are over, children first, so that what they have left goes up. */
  async finishStops(): Promise<void> {
    for (const [root, stop] of this.stops) {
      const ids = subtree(this.state, root);
      // The end of the mission also waits for the checks that are running, and for the reader.
      if (ids.some(id => this.running.has(id)) || (root === LEAD && (this.lane?.busy || this.host.reading))) continue;
      for (const id of ids.reverse()) {
        if (id === root) await this.end(id, stop.status, stop.why, true);
        else await this.end(id, 'stopped', 'parent', false);
      }
      this.stops.delete(root);
      stop.resolve();
    }
  }

  private async end(id: string, status: 'done' | 'failed' | 'stopped', why: string | null, tellParent: boolean): Promise<void> {
    const { state, host } = this;
    const agent = state.agents[id]!;
    if (ended(agent)) return;
    const { ledger, workspace } = host;
    const unheard = state.messages.filter(row => row.from === 'owner' && agent.unread.includes(row.id));
    ledger.status(id, status, why ? { why } : {});
    for (const rule of Object.values(state.rules)) {
      if (rule.status === 'active' && rule.origin.kind === 'agent' && rule.origin.agentId === id) ledger.write({ type: 'rule.ended', by: 'program', data: { id: rule.id, status: 'expired' } });
    }
    if (status !== 'done') this.lane?.abandon(id);
    if (agent.checks) await this.lane?.reviewed(agent);
    // Something may still run in the folder of an agent whose exit is unknown.
    if (isWriter(agent) && agent.steps && why !== 'unknown-exit') {
      host.background(() => workspace!.drop(id), error => { tellServer(`集群成员 ${id} 的文件夹没有收拾好：${(error as Error).message}`); });
    }
    const parent = state.agents[agent.parentId ?? ''];
    if (parent && !ended(parent)) {
      // How a check went is told to the author, and to the person when nothing came of it.
      if (tellParent && !agent.checks && why !== 'parent' && why !== 'finish') ledger.notice(parent.id, 'child', this.bad(agent, why!));
      for (const { plain } of unheard) ledger.notice(parent.id, 'owner', say(state.language, `用户写给 ${id} 的话，它已经结束，没有读到：${plain}`, `The owner wrote this to ${id}, which had ended and did not read it: ${plain}`));
    }
    if (id === LEAD) host.leadEnded();
    host.wake();
  }

  private bad({ id, title, status, said }: AgentRow, why: string): string {
    const { language } = this.state;
    const reason = REASONS[why];
    const head = status === 'failed' ? say(language, `${id}“${title}”失败了`, `${id} "${title}" failed`) : say(language, `${id}“${title}”被停止了`, `${id} "${title}" was stopped`);
    const tail = said ? say(language, `它最后说：${said}`, `Its last words: ${said}`) : '';
    return `${head}: ${reason ? say(language, ...reason) : why}. ${tail}`.trim();
  }
}

/** For the agent above. A reason that is missing here is shown as it is. */
const REASONS: Record<string, [string, string]> = {
  unreadable: ['它的回答多次读不出来', 'its answers could not be read, several times'],
  timeout: ['它的步骤多次超时', 'its steps ran out of time, several times'],
  budget: ['预算用完了', 'its budget is used up'],
  steps: ['步数用完了', 'it has used all its steps'],
  returns: ['它的修改退回太多次', 'its change came back too often'],
  'unknown-exit': ['不能确认它的程序已经结束，它的文件夹不再使用', 'nobody can tell whether its program has ended, so its folder is not used again'],
  owner: ['用户停止了它', 'the owner stopped it'],
  upstream: ['它要等的那一项没有完成', 'an agent it had to wait for did not finish'],
  dropped: ['用户放弃了它的修改', 'the owner dropped its change'],
};
