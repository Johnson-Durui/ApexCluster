/** The agents at work: who starts, what an answer changes, and how an agent ends. */
import { notice as tellServer } from '../core/files.js';
import { FilesInTheWay, type Blobs, type EngineClock, type FleetWorkspace, type StepResult, type StepRunner } from './contracts.js';
import { checkReport, factsOf } from './gate.js';
import type { Change, Lane } from './landing.js';
import {
  costOf, digestsOf, estimate, folderFor, isRunnersFault, isWriter, judge, mayUse, renew, requestFor, runStep, steadily, wasDead, type Folder, type Launch, type Verdict,
} from './launch.js';
import type { Ledger } from './ledger.js';
import { blockingQuestions, earlierPoints, hasUnread, lettersTo, unreadWords } from './loose-ends.js';
import { badEnd, neverRead, readFirst, repeatThese, sameAgain, sideBySide, stillOpen } from './notice-words.js';
import { LEAD } from './opening.js';
import type { StepOutput } from './output.js';
import { DEAD_LAUNCHES, Pauses } from './pauses.js';
import type { RunnerPool } from './pool.js';
import { CLI } from './prompt-parts.js';
import { inline } from './prompt-text.js';
import { buildPrompt } from './prompts.js';
import { ownersWords } from './reading.js';
import { say } from './say.js';
import { hasOneStep, LAST_WORDS, MAX_OUTPUT, purse, Turns, type Means } from './schedule.js';
import { ended, left, livingChildren, pauseOf, subtree } from './state.js';
import { createHostTools } from './tools.js';
import { applyStep, cut, leavesSomething, recordRefusal, refuse, reportRow, type Turn } from './turn.js';
import type { AgentRow, GateProblem, HostFacts, MissionState, Notice, RunnerKind } from './types.js';
import { listener, waitFor } from './waits.js';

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
  readonly clock: EngineClock;
  wake(): void;
  /** One after the other. Undefined: the mission is closed and nothing was done. */
  exclusive<T>(work: () => Promise<T> | T): Promise<T | undefined>;
  background(work: () => Promise<void>, broken: (error: unknown) => void): void;
  halt(error: unknown): void;
  /** The reader is at work. */
  readonly reading: boolean;
  /** The lead has failed or is to be stopped, and with it everybody else. */
  leadEnding(): void;
  /** The lead or the whole mission has no money for another step. The person decides what becomes of the mission. */
  isBroke(who: 'lead' | 'mission'): void;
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
  /** Authors that were asked to put their folder in order. Those that did not have failed the next time. */
  private readonly asked = new Set<string>();
  /** New writers whose folder is being made. They hold no place at a runner, so they are counted here: git would write too many folders at once. */
  private readonly making = new Set<string>();

  constructor(private readonly host: CrewHost) {
    this.pauses = new Pauses(host.ledger, () => host.clock.now());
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
    const may = (agent: AgentRow) => !this.running.has(agent.id) && !full.has(agent.seat.runner) && !pauseOf(this.state, agent.seat) && !this.isStopping(agent.id)
      && !(isNew(agent) && this.making.size >= (this.host.runners.get(agent.seat.runner)?.concurrency ?? 1));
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
    const { signal } = controller;
    this.running.set(id, controller);
    let folder: Folder | undefined;
    try {
      const agent = this.state.agents[id]!;
      // Making a folder can take minutes in a large project, and no program is at work meanwhile: somebody else may have the place.
      const first = isNew(agent);
      if (first) { this.making.add(id); release(); }
      const own = folder = await steadily(() => folderFor(this.state, agent, host.workspace));
      if (first) {
        this.making.delete(id);
        host.wake();
        release = await this.nextPlace(agent.seat.runner, signal);
      }
      const launch = await host.exclusive(() => this.prepare(id, own, signal));
      if (launch) await this.carryOut(id, launch, release, signal);
    } catch (error) {
      if (host.ledger.log.failure || (error as NodeJS.ErrnoException).code === 'ENOSPC') throw error;
      const why = `program: ${cut((error as Error).message, 300)}`;
      await host.exclusive(() => {
        this.closeStep(this.state.agents[id]!, why, true);
        void this.wind(id, 'failed', why);
      });
    } finally {
      folder?.release(host.ledger.trace(id).loose);
      this.making.delete(id);
      this.running.delete(id);
      release();
      host.wake();
    }
  }

  /** Waits for a place at the runner. Whoever is cut off meanwhile needs none: it does not start. */
  private nextPlace(runner: RunnerKind, signal: AbortSignal): Promise<() => void> {
    const { pool, runners } = this.host;
    const none = () => undefined;
    const take = () => runners.has(runner) && !signal.aborted ? pool.take(runner) : none;
    return new Promise(resolve => {
      const got = take();
      if (got) { resolve(got); return; }
      const look = () => {
        const place = take();
        if (!place) return;
        unsubscribe();
        signal.removeEventListener('abort', look);
        resolve(place);
      };
      const unsubscribe = pool.onFree(look);
      signal.addEventListener('abort', look);
    });
  }

  private async carryOut(id: string, launch: Launch, release: () => void, signal: AbortSignal): Promise<void> {
    const { host } = this;
    await host.ledger.log.flushed();
    const began = host.clock.now();
    const agent = this.state.agents[id]!;
    const result = await runStep(host.runners.get(agent.seat.runner)!, launch.request, host.clock);
    const ms = host.clock.now() - began;
    release();
    let change: Change | null = null;
    let lost: unknown = null;
    if (launch.request.access === 'write' && result.exitConfirmed) {
      try {
        change = await steadily(() => host.workspace!.checkpoint(id, agent.title));
        this.asked.delete(id);
      } catch (error) { lost = error; }
    }
    // The step has happened and has its price, also when its files could not be saved.
    await host.exclusive(() => this.take(id, launch, result, change, { ms, aborted: signal.aborted, lost: lost !== null }));
    if (lost instanceof FilesInTheWay && !this.asked.has(id)) await host.exclusive(() => this.askForOrder(id, lost));
    else if (lost) throw lost;
  }

  /** Nothing of its folder could be saved, and only the author can change that. Its answer has to wait for it. */
  private askForOrder(id: string, { message }: FilesInTheWay): void {
    if (this.isStopping(id)) return;
    this.asked.add(id);
    this.again(id, { kind: 'retry', text: say(this.state.language,
      `你上一步写的文件没能存下来，所以那次的回答也没有执行。文件都还在你的文件夹里。请先处理好下面的问题，再答一次。\n${message}`,
      `The files of your last step could not be saved, so that answer was not carried out either. All files are still in your folder. Put this right first, then answer again.\n${message}`) });
  }

  /** What it handed in does not count yet, and this says why. */
  private again(id: string, { kind, text }: Notice): void {
    this.host.ledger.notice(id, kind, text);
    this.host.ledger.status(id, 'ready');
  }

  /** Everything up to the call, or null when the agent may not or cannot start after all. */
  private async prepare(id: string, folder: Folder, signal: AbortSignal): Promise<Launch | null> {
    const { state, host: { ledger, blobs, runners, stepRoot, leaving } } = this;
    const agent = state.agents[id]!;
    const going = state.status === 'running' || state.status === 'finishing';
    if (!going || leaving || signal.aborted || agent.status !== 'ready' || pauseOf(state, agent.seat) || this.isStopping(id)) return null;
    const { ok, reason, missing } = runners.get(agent.seat.runner)?.available(agent.seat) ?? { ok: false, reason: '', missing: 'runner' as const };
    if (!ok) { this.pauses.pause(agent.seat, missing === 'model' ? 'model_unavailable' : 'not_installed', reason ?? agent.seat.model); return null; }
    if (hasOneStep(state, agent) && livingChildren(state, id).length) { ledger.status(id, 'waiting', { wait: { for: 'children', until: null } }); return null; }

    const words = { state, agentId: id, blobs };
    let text = await buildPrompt({ ...words, last: false });
    const means = purse(state, id, bytesOf(text), ledger.trace(id));
    if (means.kind === 'empty') { this.broke(id, means.why); return null; }
    const last = means.kind === 'last' ? means.why : null;
    if (last) {
      if (last !== 'finish' && !agent.notices.some(notice => notice.kind === 'budget')) ledger.notice(id, 'budget', this.wrapUp(last));
      text = await buildPrompt({ ...words, last: true });
    }
    const tools = createHostTools({ ...words, folder: folder.path, access: folder.access });
    const promptRef = await blobs.put(`${text.system}\n\n${text.prompt}`);
    const stepId = `s${state.next.step}`;
    const afterRefusal = agent.notices.some(notice => notice.kind === 'refused');
    ledger.write({ type: 'step.started', by: 'program', data: { id: stepId, agentId: id, n: agent.steps + 1, promptRef, read: text.read, notices: text.notices } });
    return { stepId, tools, last, afterRefusal, request: requestFor({ state, agent, stepId, stepRoot, folder, system: text.system, prompt: text.prompt, tools, signal }) };
  }

  private wrapUp(why: Means): string {
    return why === 'steps'
      ? say(this.state.language, '这是你的最后一步。先把自己的任务尽量做完，再交报告，没做的写进 open', 'This is your last step. Finish what you can of your task, then hand in your report and put what was not done under open')
      : say(this.state.language, '你的预算只够这一步。先在剩下的 token 之内把自己的任务尽量做完，再交报告，没做的写进 open', 'Your budget is enough for this one step. Finish what you can of your task within it, then hand in your report and put what was not done under open');
  }

  /** Writes down what a step came to, and lets the agent go on from there. */
  private async take(id: string, launch: Launch, result: StepResult, change: Change | null, { ms, aborted, lost }: { ms: number; aborted: boolean; lost: boolean }): Promise<void> {
    const { state, host: { ledger, blobs, runners } } = this;
    const { request } = launch;
    const { seat } = state.agents[id]!;
    let unsaved: unknown = null;
    const keep = async (text: string): Promise<string | null> => {
      try { return text.trim() ? await blobs.put(text) : null; } catch (error) { unsaved ??= error; return null; }
    };
    let verdict = judge(result, aborted);
    const { output } = verdict;
    const stopping = this.isStopping(id);
    const outputRef = await keep(output || result.json != null ? JSON.stringify(output ?? result.json) : result.text);
    const notesRef = await keep(output?.notes ?? '');
    // Without its words it was a step without an answer. But it has its price, and that must not be lost with them.
    if (unsaved) verdict = { status: 'failed', output: null, failure: { kind: 'unknown', message: (unsaved as Error).message } };
    const { failure } = verdict;
    const wrote = change !== null && change.commit !== this.commits.get(id);
    if (change) this.commits.set(id, change.commit);
    const { seq } = ledger.write({
      type: 'step.ended', by: 'program', data: {
        id: launch.stepId, agentId: id, status: verdict.status, ...costOf(result, { state, seat, runners, prompt: bytesOf(request), answer: request.maxOutputTokens }), ms, exitConfirmed: result.exitConfirmed,
        failure: failure && { kind: failure.kind, message: cut(failure.message, 2_000) }, said: cut(output?.summary ?? '', 600) || null, notesRef, outputRef,
        tools: digestsOf(result, launch.tools), progress: wrote || (output !== null && !stopping && leavesSomething(state, id, output)),
      },
    });
    if (unsaved) throw unsaved;
    const turn: Omit<Turn, 'output'> = {
      state, agentId: id, blobs, now: this.host.clock.now(), ownersWords: () => ownersWords({ state, owner: ledger.talk.owner, blobs }),
      write: (event, body) => { ledger.write({ ...event, cause: seq }, body); },
    };
    for (const refused of launch.tools.refused().slice(0, MOST_REFUSED)) recordRefusal(state, id, refused, turn.write);
    if (!isRunnersFault(failure?.kind ?? 'unknown') && !aborted) this.pauses.count(seat, wasDead(result), failure?.message ?? '');

    if (lost) return;
    // The person may have raised the limit while it worked. Then this was not its last step, although it was told so.
    if (launch.last === 'budget' && purse(state, id, bytesOf(request), ledger.trace(id)).kind === 'enough') launch.last = null;
    // While the workbench closes nobody waits long for a program. Where no folder of its own can be spoiled, that costs no agent its place.
    if (!result.exitConfirmed && !(this.host.leaving && !isWriter(state.agents[id]!))) void this.wind(id, 'failed', 'unknown-exit');
    else if (stopping) for (const item of output?.delegate ?? []) refuse(turn, { op: 'delegate', target: item.title, class: 'owner-no', text: say(state.language, '你已经被停止，不再增加下级', 'You have been stopped, so no new agents are created') });
    else if (output) await this.follow({ ...turn, output }, launch, change);
    else if (aborted) this.putBack(id);
    else this.missed(id, launch, verdict, wasDead(result));
  }

  /** Steps that were still running when the program ended before. A program that they had started may have outlived it. */
  closeSteps(): void {
    for (const agent of Object.values(this.state.agents)) {
      if (!agent.shown || this.running.has(agent.id)) continue;
      const sure = !CLI.includes(agent.seat.runner);
      this.closeStep(agent, say(this.state.language, '程序在这一步中间结束了', 'The program ended during this step'), sure);
      // What it had started may still write in its folder, so nobody works there again.
      if (!sure && isWriter(agent) && !agent.stopping) void this.wind(agent.id, 'failed', 'unknown-exit');
      else this.putBack(agent.id);
    }
  }

  /** Every step that has begun gets an end, also when nobody knows any more what it came to. Without one the mission would count as at work for ever. */
  private closeStep({ id, seat, shown }: AgentRow, message: string, exitConfirmed: boolean): void {
    if (!shown) return;
    const { state, host: { ledger, runners } } = this;
    ledger.write({
      type: 'step.ended', by: 'program', data: {
        id: shown.step, agentId: id, status: 'cancelled', ...estimate({ state, seat, runners, status: 'cancelled', answer: MAX_OUTPUT }), ms: 0, exitConfirmed,
        failure: { kind: 'cancelled', message }, said: null, notesRef: null, outputRef: null, tools: [], progress: false,
      },
    });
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
      // It has enough itself: the person has lowered the limit of the mission, and decides what follows from that.
      if (state.status === 'running' && mayUse(state, id).isShort) { ledger.status(id, 'ready'); this.host.isBroke('mission'); return; }
      if (last) { this.broke(id, last); return; }
      ledger.notice(id, 'budget', this.wrapUp('budget'));
    } else if (agent.misses > (dead ? DEAD_LAUNCHES : RETRIES)) {
      void this.wind(id, 'failed', kind === 'invalid_output' ? 'unreadable' : kind);
      return;
    } else {
      const what = kind === 'invalid_output' ? say(state.language, '你的回答读不出来，什么都没有执行。请按规定的格式再答一次', 'Your answer could not be read and nothing of it was carried out. Answer again in the given form')
        : say(state.language, `上一步没有成功（${kind}）。请再做一次，步子小一些`, `Your last step did not work (${kind}). Do it again, in a smaller step`);
      ledger.notice(id, 'retry', message.trim() ? `${what}\n${inline(message, 1_000)}` : what);
    }
    ledger.status(id, 'ready');
  }

  /** Without means an agent has failed. But everything hangs on the lead, so when that has no money the mission waits for the person, and the lead tries again after that. */
  private broke(id: string, why: Means): void {
    const { state, host } = this;
    if (id !== LEAD || why !== 'budget' || !['running', 'paused'].includes(state.status)) { void this.wind(id, 'failed', why); return; }
    if (state.agents[id]!.status === 'running') host.ledger.status(id, 'ready');
    host.isBroke('lead');
  }

  private async follow(turn: Turn, launch: Launch, change: Change | null): Promise<void> {
    const { state, host: { ledger } } = this;
    const { agentId: id, output, now } = turn;
    const { stop, delegationRefused } = await applyStep({ ...turn, output: this.withoutSequel(turn, launch.last) });
    if (delegationRefused && (output.messages.length || output.board.length)) {
      ledger.notice(id, 'refused', say(state.language, '同一个回答里的消息和 board 已经发出去了。写了“已经派人去做”而其实没有派成的，请马上更正',
        'The letters and board entries of the same answer have gone out. Where they say that somebody is at work and nobody is, correct that now'));
    }
    for (const child of stop) void this.wind(child, 'stopped', 'parent');
    if (stop.length) await this.finishStops();

    const alive = livingChildren(state, id).length > 0;
    if (output.next === 'done' && !alive && output.report) { await this.handIn(id, output, change); return; }
    if (launch.last === 'budget' && !alive) { this.broke(id, 'budget'); return; }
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
      if (output.next === 'wait' && !wait && !ledger.finishing) ledger.notice(id, 'retry', say(state.language, '没有什么可等的：没有工作中的下级，也没有等着回答的问题。请继续，或交报告', 'There is nothing to wait for: no agents at work and no open question. Go on, or hand in your report'));
      ledger.status(id, 'ready');
    }
  }

  /**
   * What an answer asks for that nobody could take up any more is refused, and the rest of it counts: after its last
   * step an agent reads no reports, and while the mission wraps up nobody gets a step to answer a question.
   */
  private withoutSequel(turn: Turn, last: Means | null): StepOutput {
    const { state, output } = turn;
    const { finishing } = this.host.ledger;
    if (!last && !finishing) return output;
    const questions = finishing ? output.messages.filter(({ kind }) => kind === 'question') : [];
    const toOwner = finishing ? output.askOwner : [];
    for (const { title } of output.delegate) {
      refuse(turn, { op: 'delegate', target: title, class: 'limit', text: say(state.language, '你没有下一步来读它的报告了，所以不再增加智能体。请用已有的结果写报告，没做的写进 open',
        'You have no further step in which you could read its report, so no new agents are added. Write your report from what there is, and put what was not done under open') });
    }
    for (const [op, text] of [...questions.map(({ plain }) => ['message', plain]), ...toOwner.map(({ question }) => ['askOwner', question])] as const) {
      refuse(turn, { op: op!, target: text!, class: 'limit', text: say(state.language, '任务正在收尾，没有人会再回答。请自己决定并写进报告的 decisions，或者写进 open',
        'The mission is being brought to its end, so nobody will answer any more. Decide yourself and say so under decisions in your report, or put it under open') });
    }
    return { ...output, delegate: [], askOwner: finishing ? [] : output.askOwner, messages: output.messages.filter(message => !questions.includes(message)) };
  }

  private async handIn(id: string, output: StepOutput, change: Change | null): Promise<void> {
    const { state, host: { ledger } } = this;
    const agent = state.agents[id]!;
    if (agent.checks && output.report!.verdict === 'none' && !ledger.trace(id).gated) {
      await this.handBack(id, { kind: 'gate', text: say(state.language, '你是来检查一份修改的。请在 report.verdict 里写 pass 或 fail', 'You were asked to check a change. Say pass or fail in report.verdict') });
    } else if (this.owesStep(id)) await this.handBack(id, readFirst(state.language));
    else if (change && this.lane) await this.lane.submit(agent, change);
    else await this.conclude(id);
  }

  /** The report of its last step does not count yet. The next one takes its place, so the author is told what must not get lost with it. */
  private async handBack(id: string, { kind, text }: Notice): Promise<void> {
    this.host.ledger.notice(id, kind, text);
    await this.remindOf(id, kind);
    this.host.ledger.status(id, 'ready');
  }

  private async remindOf(id: string, kind: Notice['kind']): Promise<void> {
    const { state, host: { ledger, blobs } } = this;
    const points = await earlierPoints(state, id, blobs);
    if (points.length) ledger.notice(id, kind, repeatThese(state.language, points));
  }

  /** The change of this author came back, and it has been told why. It goes on, or its parent is asked first. */
  async sentBack(id: string): Promise<void> {
    await this.remindOf(id, 'returned');
    await this.askParent(this.state.agents[id]!);
    const wait = this.host.ledger.finishing ? null : waitFor(this.state, id, this.host.clock.now());
    if (wait?.for === 'mail') this.host.ledger.status(id, 'waiting', { wait });
    else this.host.ledger.status(id, 'ready');
  }

  /**
   * From the second time on for the same reason the fault may lie in the task, and only the one who wrote it can change
   * that. The program asks in the name of the author and says so. Without an answer the author goes on after a while.
   */
  private async askParent(author: AgentRow): Promise<void> {
    const { state, host: { ledger, blobs } } = this;
    const parent = state.agents[author.parentId ?? ''];
    const back = Object.values(state.candidates).filter(row => row.agentId === author.id && row.state === 'returned');
    const same = back.filter(row => row.why === back.at(-1)!.why);
    if (same.length < 2 || !['review', 'checks'].includes(same[0]!.why!) || !parent || ended(parent) || hasOneStep(state, parent)) return;
    const looks = same.flatMap(({ id }) => Object.values(state.agents).findLast(row => row.checks === id)?.report ?? []).map(({ plain, failures }) => [plain, ...failures].join('\n'));
    const reasons = looks.length ? looks : author.notices.filter(({ kind }) => kind === 'returned').slice(0, 1).map(({ text }) => text);
    const { plain, body, ifNoAnswer } = sameAgain(state.language, author, same.length, reasons);
    ledger.write({
      type: 'message.sent', by: 'program', data: { id: `m${state.next.message}`, from: author.id, to: parent.id, kind: 'question', plain, bodyRef: await blobs.put(body), replyTo: null, ifNoAnswer, hop: 0 },
    }, body);
  }

  /** The person or its parent has written something to it that it has not read, and it can still make a step for that. */
  owesStep(id: string): boolean {
    return hasUnread(this.state, id) && purse(this.state, id, 0, this.host.ledger.trace(id)).kind !== 'empty';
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
    // A checker changes nothing itself. What it says about files is about the change that it looked at.
    const seen = agent.checks ? { ...facts, files: state.candidates[agent.checks]?.files ?? [] } : facts;
    const gate = checkReport({ outcome: said.outcome, plain: said.plain, claims: said.claims, failures: said.failures }, seen, { result: said.result, wrote });
    const notYet = this.notYet(agent, gate);
    if (notYet) {
      if (isWriter(agent) && workspace) await renew(workspace, id);
      await this.handBack(id, notYet);
      return;
    }
    const ref = said.result.trim() ? await blobs.put(said.result) : null;
    const earlier = await earlierPoints(state, id, blobs, [...said.decisions, ...said.open, ...said.failures, said.plain, said.result]);
    const report = { ...reportRow(said, ref, facts, gate, state), ...earlier.length ? { earlier } : {} };
    ledger.write({ type: 'report.filed', by: id, data: { agentId: id, report } }, said.result);
    await this.end(id, 'done', null, false);
  }

  /** Why a report is not filed yet. Apart from new words of the person each reason comes only once, or nobody would ever be done. */
  private notYet(agent: AgentRow, gate: GateProblem[]): Notice | null {
    const { state, host: { ledger } } = this;
    const { language } = state;
    const { id, spent } = agent;
    const { gated, reminded } = ledger.trace(id);
    if (this.owesStep(id)) return readFirst(language);
    // While the mission wraps up nobody can wait for an answer.
    const open = id === LEAD && !reminded && !ledger.finishing && purse(state, id, 0, ledger.trace(id)).kind !== 'empty' ? blockingQuestions(state) : [];
    if (open.length) return { kind: 'question', text: stillOpen(language, open) };
    // A checker would have to do the whole look again for a number that says nothing about the change. The difference is filed beside its report.
    const worthIt = gate.some(({ kind }) => !agent.checks || kind !== 'count');
    const { tokens, usd } = left(state, id);
    if (worthIt && !gated && !ledger.finishing && tokens >= LAST_WORDS && usd !== 0 && spent.steps < state.limits.steps) return { kind: 'gate', text: sideBySide(language, gate) };
    return null;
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
      // On the record before anything has ended: if the program is killed in between, the next start goes on with the stop.
      if (!agent.stopping) this.host.ledger.write({ type: 'agent.stopping', by: why === 'owner' ? 'owner' : why === 'parent' ? agent.parentId! : 'program', data: { id } });
      for (const below of subtree(this.state, id)) this.running.get(below)?.abort();
      if (id === LEAD) this.host.leadEnding();
      this.host.wake();
    }
    return stop.ended;
  }

  /** After a restart: ends those whose stop was ordered and not finished before. */
  stopAgain(): void {
    for (const agent of Object.values(this.state.agents)) if (agent.stopping) void this.stopAsBefore(agent);
  }

  /** Goes on with a stop that another run of the program had begun. */
  stopAsBefore({ id }: AgentRow): Promise<void> {
    const { stoppedBy, loose } = this.host.ledger.trace(id);
    if (stoppedBy === 'program') return this.wind(id, 'failed', loose ? 'unknown-exit' : 'unknown');
    return this.wind(id, 'stopped', stoppedBy === 'owner' ? 'owner' : 'parent');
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
    const unread = await unreadWords(state, id, host.blobs);
    ledger.status(id, status, why ? { why } : {});
    for (const rule of Object.values(state.rules)) {
      if (rule.status === 'active' && rule.origin.kind === 'agent' && rule.origin.agentId === id) ledger.write({ type: 'rule.ended', by: 'program', data: { id: rule.id, status: 'expired' } });
    }
    if (status !== 'done') this.lane?.abandon(id);
    if (agent.checks) await this.lane?.reviewed(agent);
    // Something may still run in the folder. It is cleared away with the mission.
    if (isWriter(agent) && agent.steps && !ledger.trace(id).loose) {
      host.background(() => steadily(() => workspace!.drop(id)), error => {
        const { message } = error as Error;
        tellServer(`集群成员 ${id} 的文件夹没有收拾好：${message}`);
        // Its last files are nowhere else, and the message says where they lie.
        ledger.write({ type: 'ticket.opened', by: 'program', data: { id: `t${state.next.ticket}`, kind: 'alert', agentId: null, question: message, options: ['ok'], ifNoAnswer: null, until: null, blocking: false, about: id } });
      });
    }
    const parent = listener(state, agent.parentId);
    if (parent) {
      // How a check went is told to the author, and to the person when nothing came of it.
      if (tellParent && !agent.checks && why !== 'parent' && why !== 'finish') ledger.notice(parent.id, 'child', badEnd(state.language, agent, why!));
      for (const words of unread) ledger.notice(parent.id, 'owner', words);
    }
    // Letters of agents that it has not read. Only what somebody wanted of it is worth a step of the one who wrote.
    for (const [from, letters] of lettersTo(state, id)) {
      const writer = state.agents[from];
      if (!writer || ended(writer) || this.isStopping(from) || (from === agent.parentId && why === 'parent')) continue;
      ledger.notice(from, letters.some(({ kind }) => ['correction', 'handoff', 'dispute'].includes(kind)) ? 'default' : 'refused', neverRead(state.language, agent, letters));
    }
    if (id === LEAD) host.leadEnded();
    host.wake();
  }
}

/** Its folder is still to be made. */
const isNew = (agent: AgentRow): boolean => isWriter(agent) && !agent.steps;

const bytesOf = ({ system, prompt }: { system: string; prompt: string }): number => Buffer.byteLength(system) + Buffer.byteLength(prompt);
