/**
 * The way of a change after its author says that it is done: the checks, a look by another family when the mission asks
 * for one, and then on the trunk, back to the author, or in front of a person. The checks come first: they cost seconds
 * and the look costs minutes. Where a change stands is in the state, so after a restart the way goes on from there.
 */
import { notice as tellServer } from '../core/files.js';
import { HttpError } from '../orchestrator/errors.js';
import type { Blobs, ChangeOrder, FleetWorkspace, Landing } from './contracts.js';
import { askFinal } from './final.js';
import { someNames } from './gate.js';
import { renew, steadily } from './launch.js';
import type { Ledger } from './ledger.js';
import { lookAt, type Look } from './look.js';
import { readBeforeLanding } from './notice-words.js';
import { GOAL_CHARS } from './opening.js';
import type { StepOutput } from './output.js';
import { inline, quote } from './prompt-text.js';
import { reviewBrief } from './prompts.js';
import { fitted } from './lane.js';
import { say } from './say.js';
import { ended } from './state.js';
import { testsLine } from './tests-line.js';
import { cut } from './turn.js';
import { OVER, type AgentRow, type CandidateRow, type FleetEventData, type MissionState, type TicketRow } from './types.js';
import { listener, openTickets } from './waits.js';

const DETAIL_CHARS = 6_000;
/** What a checker writes is longer than what a check prints, and its author cannot read the rest anywhere else. */
const WORDS_CHARS = 16_000;
/** While its change is in one of these an author waits. */
const UNDER_WAY: readonly CandidateRow['state'][] = ['checking', 'queued', 'testing', 'held'];
/** What the two questions are about that concern the whole mission and not one change. */
const NO_LOOK = 'review';
const BLOCKED = 'trunk';
/** The commits of the person, in `goingBack` and in the last question. */
const OWN = 'own';

export type Change = NonNullable<Awaited<ReturnType<FleetWorkspace['checkpoint']>>>;

/**
 * Changes that the person has ordered back and that are not back yet. The order stands in the log from its first moment,
 * so it outlives the program: it is the only reason that a landed change can have.
 */
export const ordersOpen = ({ candidates }: Pick<MissionState, 'candidates'>): CandidateRow[] => Object.values(candidates).filter(({ state, why }) => state === 'landed' && why === 'owner');

/** What the lane needs from the engine. */
export interface LaneHost {
  readonly ledger: Ledger;
  readonly blobs: Blobs;
  readonly workspace: FleetWorkspace;
  /** One after the other with everything else that changes the mission. Nothing in here may be called from inside it. */
  exclusive(work: () => Promise<void> | void): Promise<void>;
  /** Work beside the steps. The engine waits for it, and an error ends only what it belongs to. */
  background(work: () => Promise<void>, broken: (error: unknown) => void): void;
  /** Everything the author made is on the trunk, or there is nothing to land. */
  conclude(agentId: string): Promise<void>;
  /** Ends the agent and everybody below it as soon as their steps have ended. */
  wind(agentId: string, status: 'failed' | 'stopped', why: string): void;
  isStopping(agentId: string): boolean;
  /** The person has said something to the author that it has not read, and it can still make a step for that. */
  owesStep(agentId: string): boolean;
  /** The change came back and its author has been told why. Decides whether it goes on or its parent is asked first. */
  sentBack?(agentId: string): Promise<void>;
  /** The program is ending. */
  readonly leaving: boolean;
}

export class Lane {
  /** What the workspace is busy with. What comes of it is written when it is done, whoever has ended by then. */
  private readonly inHand = new Set<string>();
  /** Changes that are being taken back, and commits of the person that are coming in. */
  private readonly goingBack = new Set<string>();
  /** Those of them that were stopped. */
  private readonly cutOff = new Set<string>();

  constructor(private readonly host: LaneHost) {
    host.workspace.onBlocked = folder => { host.background(() => host.exclusive(() => { this.blocked(folder); }), () => undefined); };
  }

  /** One change at a time. What waits is not handed to the workspace yet, so it can still be dropped. */
  get busy(): boolean { return this.inHand.size + this.goingBack.size > 0; }
  get takingIn(): boolean { return this.goingBack.has(OWN); }
  private get state(): MissionState { return this.host.ledger.state; }

  /** Ends the checks that run, and with them whatever is on its way. The trunk stays where it is. */
  stop(): void {
    if (!this.busy) return;
    for (const id of this.goingBack) this.cutOff.add(id);
    this.host.background(() => this.host.workspace.dispose(false), error => { tellServer(`集群的检查没有停好：${(error as Error).message}`); });
  }

  async submit(author: AgentRow, change: Change): Promise<void> {
    const { ledger } = this.host;
    const id = `c${this.state.next.candidate}`;
    ledger.write({ type: 'candidate.made', by: author.id, data: { id, agentId: author.id, title: author.title, commit: change.commit, files: someNames(change.files) } });
    const candidate = this.state.candidates[id]!;
    if (candidate.state === 'queued') this.queue(candidate);
    else ledger.status(author.id, 'waiting', { wait: { for: 'check', until: null } });
  }

  /** Hands the next change to the workspace. Called whenever something has changed. */
  async next(): Promise<void> {
    await this.seeToUnseen();
    const waiting = Object.values(this.state.candidates).filter(row => (row.state === 'queued' || this.isUntested(row)) && !this.inHand.has(row.id));
    for (const row of waiting) if (this.host.owesStep(row.agentId)) await this.giveBack(row, 'owner', this.readFirst());
    if (this.busy) return;
    // What has been looked at goes first: the longer it waits, the more often the trunk has moved and the checks run again.
    const candidate = waiting.find(row => row.state === 'queued') ?? waiting.find(row => this.isUntested(row));
    if (!candidate) return;
    const { id, agentId, title, commit, receiptId } = candidate;
    const { place, title: name, grant: { paths } } = this.state.agents[agentId]!;
    const order: ChangeOrder = { id, agentId, author: `${place} ${name}`, title, commit, paths, receiptId };
    const mayLand = () => !this.host.owesStep(agentId) && !this.isGone(agentId);
    this.run(candidate, workspace => candidate.state === 'queued'
      ? workspace.land(order, () => { if (candidate.state === 'queued') this.mark(id, 'testing'); }, mayLand) : workspace.test(order, mayLand));
  }

  /** The mission wants a look at it, and before that the checks run. */
  private isUntested({ id, state }: CandidateRow): boolean { return state === 'checking' && !this.checkerOf(id); }

  /** Its author has ended or is being stopped, so nobody answers for the change any more. */
  private isGone(agentId: string): boolean { return ended(this.state.agents[agentId]!) || this.host.isStopping(agentId); }

  private readFirst(): string { return readBeforeLanding(this.state.language); }

  /** The agent that looked at a change has ended. */
  async reviewed(checker: AgentRow): Promise<void> {
    const candidate = this.state.candidates[checker.checks!];
    if (candidate?.state !== 'checking') return;
    const said = await this.saidBy(checker);
    if (said?.verdict === 'pass') {
      this.queue(candidate, checker.id);
      this.passOn(candidate, checker, said);
    } else if (said?.verdict === 'fail') await this.giveBack(candidate, 'review', this.words(said), checker.id);
    else this.hold(candidate, 'review', say(this.state.language, `${checker.id} 没有给出结论，所以没有人看过这份修改`, `${checker.id} came to no verdict, so nobody has looked at this change`), {});
  }

  /** What the person decided about a change that could not land by itself. */
  async decide(candidateId: string, answer: string): Promise<void> {
    const candidate = this.state.candidates[candidateId];
    // The program ended while it was being sent back, and that went on without the person.
    if (candidate?.state === 'returned' && answer === 'send back') return;
    if (candidate?.state !== 'held') throw new HttpError(409, '这份修改已经不在等待决定了');
    if (answer === 'send back') await this.giveBack(candidate, 'owner', say(this.state.language, '用户看过之后退回了它。改好后再交一次。', 'The owner looked at it and sent it back. Correct it and hand it in again.'));
    else if (answer === 'drop') {
      this.mark(candidate.id, 'dropped', { why: 'owner' });
      this.host.wind(candidate.agentId, 'stopped', 'dropped');
    } else if (candidate.why === 'review') this.queue(candidate);
    else {
      this.mark(candidate.id, 'testing');
      this.run(candidate, workspace => workspace.accept(candidate.id));
    }
  }

  /**
   * Undoes a landed change. The checks take their time, so this only starts it. The order is on the record before git
   * moves anything: whatever ends the program now, the next start knows of it.
   */
  takeBack(candidateId: string): void {
    const { ledger, workspace, background, exclusive } = this.host;
    const candidate = this.state.candidates[candidateId];
    if (!candidate) throw new HttpError(404, '没有这份修改');
    if (this.goingBack.has(candidateId)) throw new HttpError(409, '正在撤回这份修改，检查完就有结果');
    if (candidate.state !== 'landed') throw new HttpError(409, '只有已经落地的修改才能撤回');
    this.goingBack.add(candidateId);
    ledger.write({ type: 'candidate.state', by: 'owner', data: { id: candidateId, state: 'landed', why: 'owner' } });
    background(async () => {
      await ledger.log.flushed();
      await workspace.prepare(); // the folders may be gone when the mission is over
      // The stop may have come meanwhile, and what prepare() has opened would let it through.
      const landing = this.cutOff.has(candidateId) ? null : await workspace.takeBack(candidateId, candidate.landed!);
      await exclusive(() => {
        const stopped = this.over(candidateId);
        if (landing?.state !== 'landed') { this.staysOn(candidate, stopped ?? landing!.detail); return; }
        this.mark(candidateId, 'taken-back', { why: 'owner' });
        ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: landing.commit! } });
        this.isBack([{ candidate, detail: landing.detail }]);
      });
    }, error => { this.staysOn(candidate, this.over(candidateId) ?? (error as Error).message); });
  }

  /** The order to take it back came to nothing. It is closed, and the person hears why. */
  private staysOn(candidate: CandidateRow, detail: string): void {
    this.mark(candidate.id, 'landed');
    this.tellOwner(candidate, say(this.state.language, `${inline(candidate.title)}没有撤回：`, `${inline(candidate.title)} was not taken back: `) + detail);
  }

  /** What has been taken back, and what the checks found when it was gone. */
  private isBack(all: { candidate: CandidateRow; detail: string }[]): void {
    const { language, status, agents, order } = this.state;
    for (const { candidate, detail } of all) {
      if (detail) this.tellOwner(candidate, say(language, `${inline(candidate.title)}已经撤回。没有了它，检查留下了这些疑问：`, `${inline(candidate.title)} has been taken back. Without it the checks leave these questions: `) + detail);
    }
    if (!all.length) return;
    // The last question names the number of changes, so it has to be asked anew.
    if (status === 'finished') askFinal(this.host.ledger);
    const lead = agents[order[0]!]!;
    for (const { candidate: { id, agentId, title } } of ended(lead) ? [] : all) {
      this.host.ledger.notice(lead.id, 'owner', say(language, `用户撤回了 ${agentId} 的修改 ${id} ${inline(title)}`, `The owner took back ${id} ${inline(title)}, a change of ${agentId}`));
    }
  }

  private tellOwner({ id }: CandidateRow, question: string): void {
    this.host.ledger.write({ type: 'ticket.opened', by: 'program', data: {
      id: `t${this.state.next.ticket}`, kind: 'landing', agentId: null, about: id, options: ['ok'], ifNoAnswer: null, until: null, blocking: false, question: fitted(question, DETAIL_CHARS, this.state.language),
    } });
  }

  /**
   * After a start: orders to take a change back that the log still holds open. Git says which of them it has carried out.
   * For the others the person hears that nothing has happened. When git cannot be asked they stay open for the next start.
   */
  async finishOrders(): Promise<void> {
    const open = () => ordersOpen(this.state).filter(({ id }) => !this.goingBack.has(id));
    if (!open().length) return;
    try {
      const { tip } = await this.host.workspace.prepare();
      const known = this.state.workspace?.tip ?? this.state.workspace?.base;
      if (tip && known && tip !== known) await this.catchUp(known, tip);
    } catch (error) {
      tellServer(`集群的任务“${this.state.title}”没有核对撤回的结果：${(error as Error).message}`);
      return;
    }
    for (const candidate of open()) this.staysOn(candidate, say(this.state.language, '还没有做完，程序就关闭了。还要撤回的话，请再按一次。', 'the program was closed before it was done. If you still want it, press “Take back” again.'));
  }

  /** Takes it off the list of what is on its way. If it was stopped, this says so. */
  private over(id: string): string | null {
    this.goingBack.delete(id);
    // One that was stopped at the door does not look any more whether the way is free.
    if (!this.busy) this.blocked(null);
    return this.cutOff.delete(id) ? say(this.state.language, '它被停止了，主干没有变。', 'it was stopped, and the trunk is where it was.') : null;
  }

  /**
   * The person wants the trunk in their branch, which has commits of its own up to this one. They land like any other
   * change, and then the person is asked again. The checks take their time, so this only starts it.
   */
  takeIn(commit: string): void {
    const { ledger, workspace, background, exclusive } = this.host;
    const { language } = this.state;
    const { trunk, branch } = workspace.info;
    const ask = (chinese: string, english: string, about?: typeof OWN) => { askFinal(ledger, say(language, chinese, english), about); };
    this.goingBack.add(OWN);
    ask(`你的分支 ${branch} 上有新的提交。正在把它们合到任务的分支 ${trunk} 上，再跑一遍检查，有了结果会再问你。在那之前你的分支不会动。`,
      `Your branch ${branch} has new commits. They are being put into the branch of the mission, ${trunk}, and checked, and then you are asked again. Until then your branch stays as it is.`);
    const failed = (detail: string) => {
      const stopped = this.over(OWN);
      // The page shows the lines between the first and the last sentence as output, and the command at the end as one to copy.
      const [advice, next] = stopped ? ['要重新开始，按「再试一次」。', 'Press “Try again” to start over.']
        : [`请在 ${branch} 上改好、提交，再按「再试一次」。也可以在那里自己合并：\ngit merge ${trunk}`, `Put it right on ${branch}, commit, then press “Try again”. You can also merge there yourself:\ngit merge ${trunk}`];
      const reason = fitted(stopped ?? detail, DETAIL_CHARS, language);
      ask(`${branch} 上有新提交，和任务的改动合在一起时没有成功：\n${reason}\n${advice}`, `Your new commits on ${branch} and the work of the mission could not be put together:\n${reason}\n${next}`, OWN);
    };
    background(async () => {
      const { state, commit: tip, verdict, detail } = await workspace.takeIn(commit);
      await exclusive(() => {
        if (state !== 'landed') { failed(detail); return; }
        this.over(OWN);
        ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: tip! } });
        const [checks, checked] = verdict === 'passed' ? ['检查通过了', 'the checks passed']
          : verdict ? [`检查留下了这些疑问：\n${detail}\n`, `the checks left these questions:\n${detail}\n`] : ['没有需要跑的检查', 'there was nothing to check'];
        ask(`你的新提交已经在任务的分支 ${trunk} 上，${checks}。现在合进 ${branch} 吗？`, `Your new commits are in the branch of the mission, ${trunk}, and ${checked}. Bring it all into ${branch} now?`);
      });
    }, error => { failed((error as Error).message); });
  }

  /** The author has ended without its change: nobody would take it back if it failed now. */
  abandon(agentId: string): void {
    const { workspace, background } = this.host;
    for (const candidate of Object.values(this.state.candidates)) {
      if (candidate.agentId !== agentId || !UNDER_WAY.includes(candidate.state)) continue;
      if (this.inHand.has(candidate.id)) {
        // Its check ends now. What becomes of the change is written when the workspace has let go of it.
        background(() => workspace.cancel(candidate.id), error => { tellServer(`集群的检查没有停好：${(error as Error).message}`); });
        continue;
      }
      this.mark(candidate.id, 'dropped');
      const checker = this.checkerOf(candidate.id);
      if (checker && !ended(checker)) this.host.wind(checker.id, 'stopped', 'dropped');
      for (const ticket of openTickets(this.state)) if (ticket.about === candidate.id) this.host.ledger.write({ type: 'ticket.answered', by: 'program', data: { id: ticket.id, answer: 'drop', by: 'default' } });
    }
  }

  /** Git knows what is on the trunk. What the program could not write down any more, because it ended, is written now. */
  async catchUp(from: string, tip: string): Promise<void> {
    const back: { candidate: CandidateRow; detail: string }[] = [];
    for (const { candidateId, takenBack, landing } of await this.host.workspace.landedSince(from)) {
      const candidate = this.state.candidates[candidateId];
      if (takenBack && candidate?.state === 'landed') {
        this.mark(candidateId, 'taken-back', { why: 'owner' });
        back.push({ candidate, detail: landing.detail });
      } else if (!takenBack && candidate && candidate.state !== 'landed' && candidate.state !== 'taken-back') this.mark(candidateId, 'landed', { ...paperOf(landing), landed: landing.commit! });
    }
    this.host.ledger.write({ type: 'mission.workspace', by: 'program', data: { tip } });
    this.isBack(back);
  }

  /**
   * After a restart: every author whose change was on its way goes on from where the events end. The program may have
   * ended between any two events, so the change says where they stand and not the status of the author.
   */
  async recover(): Promise<void> {
    const { ledger, conclude } = this.host;
    // Its last answer may be gone from the disk. Then it is asked once more, and nothing is lost but a step.
    const goOn = (id: string) => conclude(id).catch(error => {
      tellServer(`集群成员 ${id} 上一步的回答读不出来，它会再答一次：${(error as Error).message}`);
      ledger.status(id, 'ready');
    });
    for (const id of this.state.order) {
      const author = this.state.agents[id]!;
      const candidate = Object.values(this.state.candidates).findLast(row => row.agentId === id);
      const underWay = candidate !== undefined && UNDER_WAY.includes(candidate.state);
      if (ended(author)) {
        if (underWay) this.abandon(id);
        continue;
      }
      if (!underWay && author.wait?.for !== 'check' && author.wait?.for !== 'landing') continue;
      switch (candidate?.state) {
        case 'queued': this.queue(candidate); break;
        case 'testing': {
          if (this.lastAsked(candidate.id)?.answer === 'accept') this.run(candidate, workspace => workspace.accept(candidate.id));
          else this.queue(candidate);
          break;
        }
        case 'held': {
          if (this.isUnseen(candidate) || openTickets(this.state).some(ticket => ticket.about === candidate.id)) break;
          this.hold(candidate, candidate.why, say(this.state.language, '程序在写下原因之前中断了', 'the program ended before it wrote down why'), {});
          break;
        }
        case 'landed': case 'dropped': await goOn(id); break;
        case 'taken-back': await this.withoutIt(candidate); break;
        case 'checking': {
          const checker = this.checkerOf(candidate.id);
          ledger.status(id, 'waiting', { wait: { for: 'check', until: null } });
          // Without one the checks begin again; see next().
          if (checker && ended(checker)) await this.reviewed(checker);
          break;
        }
        // Sent back, and the program ended on the way there. What the author has to know was written first.
        case 'returned': {
          const ticket = this.lastAsked(candidate.id);
          if (ticket?.answer === null) ledger.write({ type: 'ticket.answered', by: 'owner', data: { id: ticket.id, answer: 'send back', by: 'owner' } });
          await this.freshFolder(id);
          ledger.status(id, 'ready');
          break;
        }
        case undefined: ledger.status(id, 'ready');
      }
    }
  }

  /** The person took it back before its author had ended. The author writes its report anew, and its folder must not hold the old work any more, or that would land again. */
  private async withoutIt({ id, agentId, title }: CandidateRow): Promise<void> {
    const { ledger, workspace, wind } = this.host;
    try { await steadily(() => workspace.startOver(agentId)); } catch (error) {
      wind(agentId, 'failed', `program: ${(error as Error).message}`);
      return;
    }
    ledger.notice(agentId, 'owner', say(this.state.language, `你的修改 ${id} ${inline(title)}已经被用户撤回，主干上和你的文件夹里都没有它了。除非用户或你的上级另外要求，不要再做一遍。请照现在的情况重新写报告。`,
      `Your change ${id} ${inline(title)} was taken back by the owner. It is no longer on the trunk or in your folder. Do not make it again unless the owner or your parent asks for it. Write your report anew, for the state as it is now.`));
    ledger.status(agentId, 'ready');
  }

  /** The last question about this change, answered or not. */
  private lastAsked(candidateId: string): TicketRow | undefined { return Object.values(this.state.tickets).findLast(({ about, kind }) => about === candidateId && kind === 'doubt'); }

  private checkerOf(candidateId: string): AgentRow | undefined {
    return Object.values(this.state.agents).findLast(row => row.checks === candidateId);
  }

  private mark(id: string, state: CandidateRow['state'], more: Omit<FleetEventData<'candidate.state'>, 'id' | 'state'> = {}): void {
    this.host.ledger.write({ type: 'candidate.state', by: 'program', data: { id, state, ...more } });
  }

  private queue(candidate: CandidateRow, checkedBy?: string): void {
    if (candidate.state !== 'queued') this.mark(candidate.id, 'queued', checkedBy ? { checkedBy } : {});
    this.host.ledger.status(candidate.agentId, 'waiting', { wait: { for: 'landing', until: null } });
  }

  private run(candidate: CandidateRow, order: (workspace: FleetWorkspace) => Promise<Landing>): void {
    const { ledger, workspace, background, exclusive, wind } = this.host;
    this.inHand.add(candidate.id);
    background(async () => {
      try {
        await ledger.log.flushed(); // the trunk moves next, and that cannot be undone
        const landing = await order(workspace);
        await exclusive(() => this.settle(candidate, landing));
      } finally { this.inHand.delete(candidate.id); }
    }, error => {
      // It may be on the trunk already, and only what comes after that went wrong.
      if (UNDER_WAY.includes(candidate.state)) this.mark(candidate.id, 'dropped', { why: 'error' });
      wind(candidate.agentId, 'failed', `program: ${(error as Error).message}`);
    });
  }

  private async settle(candidate: CandidateRow, landing: Landing): Promise<void> {
    const { state, why, commit, detail } = landing;
    // Its checks were cut off by the end of the program. The next start hands it in again.
    if (this.host.leaving && state !== 'landed') return;
    const { ledger, conclude } = this.host;
    const paper = paperOf(landing);
    if (state === 'landed') {
      this.mark(candidate.id, 'landed', { ...paper, landed: commit! });
      ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: commit! } });
    }
    const gone = this.isGone(candidate.agentId);
    if (state === 'dropped' || (gone && state !== 'landed')) this.mark(candidate.id, 'dropped', { why: why === 'owner' ? null : why });
    if (gone) return;
    if (state === 'returned') await this.giveBack(candidate, why, why === 'owner' ? this.readFirst() : detail, undefined, paper);
    // Checks that could not run are no reason against a look. They are tried again before the change lands, and held then.
    else if (candidate.state === 'checking') {
      if (landing.receiptId) this.mark(candidate.id, 'checking', paper);
      await this.check(candidate, detail);
    } else if (state === 'held') this.hold(candidate, why, detail, paper);
    else await conclude(candidate.agentId);
  }

  private async giveBack(candidate: CandidateRow, why: CandidateRow['why'], detail: string, checkedBy?: string, paper: object = {}): Promise<void> {
    const { ledger, wind } = this.host;
    const { language, limits } = this.state;
    this.mark(candidate.id, 'returned', { ...paper, why, ...(checkedBy ? { checkedBy } : {}) });
    const author = this.state.agents[candidate.agentId]!;
    if (ended(author)) return;
    if (author.returns > limits.returns) { wind(author.id, 'failed', 'returns'); return; }
    const most = why === 'review' ? WORDS_CHARS : DETAIL_CHARS;
    // The person or the program speaks here. Everything else holds the words of a checker, or what a check printed.
    const text = why === 'owner' ? say(language, `你的修改还没有落地。${detail}`, `Your change has not landed. ${detail}`)
      : `${say(language, `你的修改没有落地（${why ?? 'error'}，第 ${author.returns} 次，最多 ${limits.returns} 次）。改好后再交一次。`,
        `Your change did not land (${why ?? 'error'}, time ${author.returns} of ${limits.returns}). Correct it and hand it in again.`)}\n${quote(fitted(detail, most, language), 5 * most).text}`;
    // First of all the author is told. Git takes its time after that, and the program may end meanwhile.
    ledger.notice(author.id, 'returned', text);
    await this.freshFolder(author.id);
    if (this.host.sentBack) await this.host.sentBack(author.id);
    else ledger.status(author.id, 'ready');
  }

  /** Brings the newest trunk into the folder of an author that goes on, and names the files in which it has to choose. */
  private async freshFolder(agentId: string): Promise<void> {
    const { state, files } = await renew(this.host.workspace, agentId);
    if (state === 'conflict') {
      this.host.ledger.notice(agentId, 'returned', say(this.state.language, `这些文件里有冲突标记，请先解决：${files.join('、')}`, `These files hold conflict markers, solve them first: ${files.join(', ')}`));
    }
  }

  private hold(candidate: CandidateRow, why: CandidateRow['why'], detail: string, paper: object): void {
    this.park(candidate, why, paper);
    const question = say(this.state.language, `${inline(candidate.title)}不能自动落地：`, `${inline(candidate.title)} cannot land by itself: `) + fitted(detail, DETAIL_CHARS, this.state.language);
    this.askOwner({ kind: 'doubt', agentId: candidate.agentId, question, options: ['accept', 'send back', 'drop'], about: candidate.id });
  }

  private park(candidate: CandidateRow, why: CandidateRow['why'], paper: object = {}): void {
    this.mark(candidate.id, 'held', { ...paper, why });
    this.host.ledger.status(candidate.agentId, 'waiting', { wait: { for: 'landing', until: null } });
  }

  private askOwner(ticket: Pick<TicketRow, 'kind' | 'agentId' | 'question' | 'options' | 'about'>): void {
    this.host.ledger.write({ type: 'ticket.opened', by: 'program', data: { ...ticket, id: `t${this.state.next.ticket}`, ifNoAnswer: null, until: null, blocking: ticket.agentId !== null } });
  }

  /** The last question to the person that was about this, answered or not. */
  private asked(about: string): TicketRow | undefined { return Object.values(this.state.tickets).findLast(ticket => ticket.about === about); }

  /** Nobody has to answer any more. */
  private close(ticket: TicketRow): void {
    this.host.ledger.write({ type: 'ticket.answered', by: 'program', data: { id: ticket.id, answer: say(this.state.language, '已经解决', 'solved in the meantime'), by: 'nobody' } });
  }

  /**
   * The person has the trunk checked out in this folder, so nothing can land. null: the way is free again, or nobody
   * waits for it. An "understood" would only hide that nothing lands. But when the mission is over and the program ends
   * at the door, nobody comes back to close the question, so there the person can.
   */
  private blocked(folder: string | null): void {
    const ticket = this.asked(BLOCKED);
    const open = ticket?.answer === null;
    if (!folder && open) this.close(ticket);
    if (!folder || open) return;
    const { trunk } = this.host.workspace.info;
    this.askOwner({ kind: 'landing', agentId: null, options: OVER.includes(this.state.status) ? ['ok'] : [], about: BLOCKED, question: say(this.state.language,
      `这个文件夹现在停在 ${trunk} 上：${folder}。这时往上合入修改，会让那里的文件看起来全被改回去了，所以暂时什么都不落地。在那里切换到别的分支（git switch -），这一条会自己消失。`,
      `This folder is on ${trunk} right now: ${folder}. Anything that landed would look there as if you had undone it, so nothing lands for the moment. Switch that folder to another branch (git switch -), and this goes away by itself.`) });
  }

  /** The checks have run. A mission that wants a look by another family lands nothing without it, unless the person says so. */
  private async check(candidate: CandidateRow, doubts = ''): Promise<void> {
    const look = lookAt(this.state, this.state.agents[candidate.agentId]!);
    if ('payer' in look) await this.look(candidate, look, doubts);
    else this.park(candidate, 'review');
  }

  /** It waits because there was no model or no money for the look. A look that brought no verdict is a question of its own. */
  private isUnseen({ id, state, why }: CandidateRow): boolean { return state === 'held' && why === 'review' && !this.checkerOf(id); }

  /**
   * What agents give back when they end, or a limit that is raised, can pay for a look that was not possible before. If
   * nothing does, the person decides, once for the whole mission. Everything else goes on in the meantime.
   */
  private async seeToUnseen(): Promise<void> {
    const { state, host } = this;
    const waiting = () => Object.values(state.candidates).filter(candidate => this.isUnseen(candidate));
    let missing: 'model' | 'budget' = 'budget';
    for (const candidate of waiting()) {
      const author = state.agents[candidate.agentId]!;
      const look = lookAt(state, author);
      if ('payer' in look) { await this.look(candidate, look); continue; }
      ({ missing } = look);
      const answer = this.asked(NO_LOOK)?.answer;
      if (answer === 'land') this.queue(candidate);
      else if (answer === 'set aside') {
        this.mark(candidate.id, 'dropped', { why: 'review' });
        host.wind(author.id, 'stopped', 'unseen');
      }
    }
    const ticket = this.asked(NO_LOOK);
    if (!waiting().length) {
      if (ticket?.answer === null) this.close(ticket);
      return;
    }
    // A look that is under way may leave enough for the next one.
    if (ticket?.answer === null || Object.values(state.agents).some(agent => agent.checks && !ended(agent))) return;
    const reason = missing === 'model' ? say(state.language, '没有另一家公司的模型可用', 'there is no model from another company') : say(state.language, '给它们分活的成员手里，分到的 token 不够再做一次检查', 'the agents that handed out their work have too little of their share left for another check');
    this.askOwner({ kind: 'doubt', agentId: null, options: ['land', 'set aside'], about: NO_LOOK, question: say(state.language,
      `你要求每处改动先由另一家公司的模型看过，现在做不到：${reason}。照样落地，还是不落地？以后的改动也照这个回答。`,
      `You asked that a model from another company looks at each change first. That is not possible now: ${reason}. Land them all the same, or not? Later changes follow the same answer.`) });
  }

  /** The checker gets the change as it was handed in, whatever lies in the folder of its author by now. */
  private async look(candidate: CandidateRow, { seat, payer, tokens, usd }: Look, doubts = ''): Promise<void> {
    const { state, host: { ledger, blobs, workspace } } = this;
    const author = state.agents[candidate.agentId]!;
    const change = await steadily(() => workspace.changeOf(candidate.commit));
    if (!change) { this.queue(candidate); return; } // the trunk holds all of it by now, and the workspace will say so
    if (candidate.state !== 'checking') this.mark(candidate.id, 'checking');
    const brief = reviewBrief({ task: await blobs.get(author.briefRef), patch: change.patch, files: change.files, ran: this.ranFor(candidate, doubts), before: await this.lastLook(candidate) }, state.language);
    const briefRef = await blobs.put(brief);
    const number = payer.children.length + 1;
    ledger.write({
      type: 'agent.created', by: 'program', data: {
        id: `a${state.next.agent}`, parentId: payer.id, place: payer.parentId === null ? String(number) : `${payer.place}.${number}`, depth: payer.depth + 1, role: 'checker',
        title: cut(say(state.language, `检查：${author.title}`, `Check: ${author.title}`), 200), goal: cut(brief, GOAL_CHARS), briefRef, added: [], seat, after: [], checks: candidate.id,
        grant: { write: false, paths: [], web: false, depth: 0, agents: 0, tokens, usd },
      },
    }, brief);
    ledger.status(author.id, 'waiting', { wait: { for: 'check', until: null } });
  }

  /** What the program's own checks said, in one line for the one who looks. null: they could not run. '': the mission has none. */
  private ranFor({ verdict, tests = [] }: CandidateRow, doubts: string): string | null {
    const { language, checks } = this.state;
    if (!checks.length) return '';
    if (verdict !== 'passed' && verdict !== 'doubt') return null;
    const runs = checks.map(command => {
      const counted = tests.find(run => run.command === command && run.total !== null);
      return counted ? testsLine([counted], language) : say(language, `${command}：通过`, `${command}: passed`);
    });
    const open = verdict === 'doubt' ? [say(language, `检查留下的疑问，落地前由用户决定：${fitted(doubts, 500, language) || '在收据上'}`, `questions left by the checks, which the owner decides before anything lands: ${fitted(doubts, 500, language) || 'they stand on the receipt'}`)] : [];
    return [...runs, ...open].join(say(language, '；', '; '));
  }

  /** What was said about the version before this one, when that came back from a look. */
  private async lastLook({ id, agentId }: CandidateRow): Promise<string | null> {
    const { candidates, agents } = this.state;
    const all = Object.values(candidates).filter(row => row.agentId === agentId);
    const last = all[all.findIndex(row => row.id === id) - 1];
    const checker = last?.state === 'returned' && last.why === 'review' ? agents[last.checkedBy ?? ''] : undefined;
    const said = checker && await this.saidBy(checker);
    return said ? this.words(said) : null;
  }

  /** What it has come to, also when it was stopped after its answer had arrived: its verdict was paid for and is in the log. */
  private async saidBy(checker: AgentRow): Promise<Said | null> {
    const { blobs, ledger } = this.host;
    if (checker.report) {
      const { verdict, plain, failures, open, ref } = checker.report;
      return { verdict, plain, failures, open, result: ref ? await blobs.get(ref).catch(() => '') : '' }; // the short text is enough to go on
    }
    const { outputRef, answered } = ledger.trace(checker.id);
    if (!outputRef || !answered) return null;
    try { return (JSON.parse(await blobs.get(outputRef)) as StepOutput).report; } catch { return null; }
  }

  private words({ plain, failures, open, result }: Said): string {
    const noted = open.length ? [say(this.state.language, '检查的人还记下了这些。在你的文件里能改的，这次一起改：', 'The checker also noted this. What lies in your files, put right now as well:'), ...open.map(line => `- ${line}`)] : [];
    return [plain, ...failures.map(line => `- ${line}`), ...noted, result].filter(Boolean).join('\n');
  }

  /** What a checker notes beside its yes. The author makes no further step, so it goes to the one who gave the work. */
  private passOn({ id, agentId, title }: CandidateRow, checker: AgentRow, { failures, open }: Said): void {
    const parent = listener(this.state, this.state.agents[agentId]!.parentId);
    const notes = [...failures, ...open];
    if (!parent || !notes.length) return;
    // It is no reason to wake the parent; it finds this in its next step.
    this.host.ledger.notice(parent.id, 'landed', `${say(this.state.language, `${checker.id} 看过 ${agentId} 的修改 ${id} ${inline(title)}，让它通过了，同时记下了这些：`,
      `${checker.id} looked at ${id} ${inline(title)}, a change of ${agentId}, and let it pass. It also noted this:`)}\n${quote(fitted(notes.map(line => `- ${line}`).join('\n'), DETAIL_CHARS, this.state.language), 5 * DETAIL_CHARS).text}`);
  }
}

type Said = Pick<NonNullable<StepOutput['report']>, 'verdict' | 'plain' | 'failures' | 'open' | 'result'>;

const paperOf = ({ receiptId, verdict, files, tests }: Pick<Landing, 'receiptId' | 'verdict' | 'files' | 'tests'>) => ({ ...(receiptId ? { receiptId } : {}), verdict, files: someNames(files), ...(tests?.length ? { tests } : {}) });
