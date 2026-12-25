/**
 * The way of a change after its author says that it is done: a look by another family, the lane of the workspace with
 * its checks, and then on the trunk, back to the author, or in front of a person. Where a change stands is in the
 * state, so after a restart the way goes on from there.
 */
import { notice as tellServer } from '../core/files.js';
import { HttpError } from '../orchestrator/errors.js';
import type { Blobs, FleetWorkspace, Landing } from './contracts.js';
import { askFinal } from './final.js';
import { renew, steadily } from './launch.js';
import type { Ledger } from './ledger.js';
import { lookAt, type Look } from './look.js';
import { GOAL_CHARS } from './opening.js';
import { inline, quote } from './prompt-text.js';
import { reviewBrief } from './prompts.js';
import { say } from './say.js';
import { ended } from './state.js';
import { cut } from './turn.js';
import { OVER, type AgentRow, type CandidateRow, type FleetEventData, type MissionState, type TicketRow } from './types.js';
import { openTickets } from './waits.js';

const DETAIL_CHARS = 6_000;
/** Names of files in one event. The rest is in the commit. */
const MOST_FILES = 400;
/** While its change is in one of these an author waits. */
const UNDER_WAY: readonly CandidateRow['state'][] = ['checking', 'queued', 'testing', 'held'];
/** What the two questions are about that concern the whole mission and not one change. */
const NO_LOOK = 'review';
const BLOCKED = 'trunk';
/** The commits of the person, in `goingBack` and in the last question. */
const OWN = 'own';

export type Change = NonNullable<Awaited<ReturnType<FleetWorkspace['checkpoint']>>>;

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
    ledger.write({ type: 'candidate.made', by: author.id, data: { id, agentId: author.id, title: author.title, commit: change.commit, files: change.files.slice(0, MOST_FILES) } });
    await this.check(this.state.candidates[id]!, change);
  }

  /** Hands the next change to the workspace. Called whenever something has changed. */
  async next(): Promise<void> {
    await this.seeToUnseen();
    const waiting = Object.values(this.state.candidates).filter(row => row.state === 'queued' && !this.inHand.has(row.id));
    for (const row of waiting) if (this.host.owesStep(row.agentId)) await this.giveBack(row, 'owner', this.readFirst());
    if (this.busy) return;
    const candidate = waiting.find(row => row.state === 'queued');
    if (!candidate) return;
    const { id, agentId, title, commit } = candidate;
    const { place, title: name, grant: { paths } } = this.state.agents[agentId]!;
    this.run(candidate, workspace => workspace.land({ id, agentId, author: `${place} ${name}`, title, commit, paths }, () => { if (candidate.state === 'queued') this.mark(id, 'testing'); }, () => !this.host.owesStep(agentId)));
  }

  private readFirst(): string {
    return say(this.state.language, '在它落地之前，用户又说了话，你还没有读到。请先读，改掉该改的，再交一次。', 'Before it could land, the owner said something that you have not read. Read it first, change what has to change, then hand in again.');
  }

  /** The agent that looked at a change has ended. */
  async reviewed(checker: AgentRow): Promise<void> {
    const candidate = this.state.candidates[checker.checks!];
    if (candidate?.state !== 'checking') return;
    const verdict = checker.status === 'done' ? checker.report!.verdict : 'none';
    if (verdict === 'pass') this.queue(candidate, checker.id);
    else if (verdict === 'fail') await this.giveBack(candidate, 'review', await this.words(checker), checker.id);
    else this.hold(candidate, 'review', say(this.state.language, `${checker.id} 没有给出结论，所以没有人看过这份修改`, `${checker.id} came to no verdict, so nobody has looked at this change`), {});
  }

  /** What the person decided about a change that could not land by itself. */
  async decide(candidateId: string, answer: string): Promise<void> {
    const candidate = this.state.candidates[candidateId];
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

  /** Undoes a landed change. The checks take their time, so this only starts it. */
  takeBack(candidateId: string): void {
    const { ledger, workspace, background, exclusive } = this.host;
    const candidate = this.state.candidates[candidateId];
    if (!candidate) throw new HttpError(404, '没有这份修改');
    if (this.goingBack.has(candidateId)) throw new HttpError(409, '正在撤回这份修改，检查完就有结果');
    if (candidate.state !== 'landed') throw new HttpError(409, '只有已经落地的修改才能撤回');
    this.goingBack.add(candidateId);
    const refused = (detail: string) => ledger.write({
      type: 'ticket.opened', by: 'program', data: {
        id: `t${this.state.next.ticket}`, kind: 'landing', agentId: null, about: candidateId, options: ['ok'], ifNoAnswer: null, until: null, blocking: false,
        question: say(this.state.language, `${inline(candidate.title)}没有撤回：`, `${inline(candidate.title)} was not taken back: `) + cut(detail, DETAIL_CHARS),
      },
    });
    background(async () => {
      await workspace.prepare(); // the folders may be gone when the mission is over
      // The stop may have come meanwhile, and what prepare() has opened would let it through.
      const landing = this.cutOff.has(candidateId) ? null : await workspace.takeBack(candidateId, candidate.landed!);
      await exclusive(() => {
        const stopped = this.over(candidateId);
        if (landing?.state !== 'landed') { refused(stopped ?? landing!.detail); return; }
        this.mark(candidateId, 'taken-back', { why: 'owner' });
        ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: landing.commit! } });
        const lead = this.state.agents[this.state.order[0]!]!;
        // The last question names the number of changes, so it has to be asked anew.
        if (this.state.status === 'finished') askFinal(ledger);
        if (!ended(lead)) ledger.notice(lead.id, 'owner', say(this.state.language, `用户撤回了 ${candidate.agentId} 的修改 ${candidate.id} ${inline(candidate.title)}`, `The owner took back ${candidate.id} ${inline(candidate.title)}, a change of ${candidate.agentId}`));
      });
    }, error => { refused(this.over(candidateId) ?? (error as Error).message); });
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
      const reason = cut(stopped ?? detail, DETAIL_CHARS);
      ask(`${branch} 上有新提交，和任务的改动合在一起时没有成功：\n${reason}\n${advice}`, `Your new commits on ${branch} and the work of the mission could not be put together:\n${reason}\n${next}`, OWN);
    };
    background(async () => {
      const { state, commit: tip, verdict, detail } = await workspace.takeIn(commit);
      await exclusive(() => {
        if (state !== 'landed') { failed(detail); return; }
        this.over(OWN);
        ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: tip! } });
        const [checks, checked] = verdict === 'passed' ? ['检查通过了', 'the checks passed']
          : verdict ? [`检查留下了这些疑问：\n${cut(detail, DETAIL_CHARS)}\n`, `the checks left these questions:\n${cut(detail, DETAIL_CHARS)}\n`] : ['没有需要跑的检查', 'there was nothing to check'];
        ask(`你的新提交已经在任务的分支 ${trunk} 上，${checks}。现在合进 ${branch} 吗？`, `Your new commits are in the branch of the mission, ${trunk}, and ${checked}. Bring it all into ${branch} now?`);
      });
    }, error => { failed((error as Error).message); });
  }

  /** The author has ended without its change: nobody would take it back if it failed now. */
  abandon(agentId: string): void {
    for (const candidate of Object.values(this.state.candidates)) {
      if (candidate.agentId !== agentId || !UNDER_WAY.includes(candidate.state) || this.inHand.has(candidate.id)) continue;
      this.mark(candidate.id, 'dropped');
      const checker = this.checkerOf(candidate.id);
      if (checker && !ended(checker)) this.host.wind(checker.id, 'stopped', 'dropped');
      for (const ticket of openTickets(this.state)) if (ticket.about === candidate.id) this.host.ledger.write({ type: 'ticket.answered', by: 'program', data: { id: ticket.id, answer: 'drop', by: 'default' } });
    }
  }

  /** Git knows what is on the trunk. What the program could not write down any more, because it ended, is written now. */
  async catchUp(from: string, tip: string): Promise<void> {
    for (const { candidateId, takenBack, landing } of await this.host.workspace.landedSince(from)) {
      const state = this.state.candidates[candidateId]?.state;
      if (takenBack && state === 'landed') this.mark(candidateId, 'taken-back', { why: 'owner' });
      else if (!takenBack && state && state !== 'landed' && state !== 'taken-back') this.mark(candidateId, 'landed', { ...paperOf(landing), landed: landing.commit! });
    }
    this.host.ledger.write({ type: 'mission.workspace', by: 'program', data: { tip } });
  }

  /**
   * After a restart: every author whose change was on its way goes on from where the events end. The program may have
   * ended between any two events, so the change says where they stand and not the status of the author.
   */
  async recover(): Promise<void> {
    const { ledger, workspace, conclude } = this.host;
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
        case 'queued': case 'testing': this.queue(candidate); break;
        case 'held': {
          if (this.isUnseen(candidate) || openTickets(this.state).some(ticket => ticket.about === candidate.id)) break;
          this.hold(candidate, candidate.why, say(this.state.language, '程序在写下原因之前中断了', 'the program ended before it wrote down why'), {});
          break;
        }
        case 'landed': case 'dropped': case 'taken-back': await conclude(id); break;
        case 'checking': {
          const checker = this.checkerOf(candidate.id);
          if (checker) {
            ledger.status(id, 'waiting', { wait: { for: 'check', until: null } });
            if (ended(checker)) await this.reviewed(checker);
            break;
          }
          const change = await workspace.checkpoint(id, author.title);
          if (change) await this.check(candidate, change);
          else await conclude(id);
          break;
        }
        // Sent back, but the program ended before the author was told.
        case 'returned': case undefined: ledger.status(id, 'ready');
      }
    }
  }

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
    const { ledger, conclude, isStopping } = this.host;
    const author = this.state.agents[candidate.agentId]!;
    const paper = paperOf(landing);
    if (state === 'landed') {
      this.mark(candidate.id, 'landed', { ...paper, landed: commit! });
      ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: commit! } });
    }
    const gone = ended(author) || isStopping(author.id);
    if (state === 'dropped' || (gone && state !== 'landed')) this.mark(candidate.id, 'dropped', { why });
    if (gone) return;
    if (state === 'returned') await this.giveBack(candidate, why, why === 'owner' ? this.readFirst() : detail, undefined, paper);
    else if (state === 'held') this.hold(candidate, why, detail, paper);
    else await conclude(author.id);
  }

  private async giveBack(candidate: CandidateRow, why: CandidateRow['why'], detail: string, checkedBy?: string, paper: object = {}): Promise<void> {
    const { ledger, workspace, wind } = this.host;
    const { language, limits } = this.state;
    this.mark(candidate.id, 'returned', { ...paper, why, ...(checkedBy ? { checkedBy } : {}) });
    const author = this.state.agents[candidate.agentId]!;
    if (ended(author)) return;
    if (author.returns > limits.returns) { wind(author.id, 'failed', 'returns'); return; }
    const fresh = await renew(workspace, author.id);
    const conflict = fresh.state === 'conflict'
      ? say(language, `\n这些文件里有冲突标记，请先解决：${fresh.files.join('、')}`, `\nThese files hold conflict markers, solve them first: ${fresh.files.join(', ')}`) : '';
    // The person or the program speaks here. Everything else holds the words of a checker, or what a check printed.
    const text = why === 'owner' ? say(language, `你的修改还没有落地。${detail}`, `Your change has not landed. ${detail}`)
      : `${say(language, `你的修改没有落地（${why ?? 'error'}，第 ${author.returns} 次，最多 ${limits.returns} 次）。改好后再交一次。`,
        `Your change did not land (${why ?? 'error'}, time ${author.returns} of ${limits.returns}). Correct it and hand it in again.`)}\n${quote(cut(detail, DETAIL_CHARS), 4 * DETAIL_CHARS).text}`;
    ledger.notice(author.id, 'returned', text + conflict);
    ledger.status(author.id, 'ready');
  }

  private hold(candidate: CandidateRow, why: CandidateRow['why'], detail: string, paper: object): void {
    this.park(candidate, why, paper);
    const question = say(this.state.language, `${inline(candidate.title)}不能自动落地：`, `${inline(candidate.title)} cannot land by itself: `) + cut(detail, DETAIL_CHARS);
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

  /** A mission that wants a look by another family lands nothing without it, unless the person says so. */
  private async check(candidate: CandidateRow, change: Change): Promise<void> {
    const look = this.state.review === 'other-family' ? lookAt(this.state, this.state.agents[candidate.agentId]!) : null;
    if (!look) this.queue(candidate);
    else if ('payer' in look) await this.look(candidate, change, look);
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
      if ('payer' in look) {
        const change = await steadily(() => host.workspace.checkpoint(author.id, author.title));
        if (change) await this.look(candidate, change, look);
        else this.queue(candidate); // the trunk holds all of it by now, and the workspace will say so
        continue;
      }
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
    const reason = missing === 'model' ? say(state.language, '没有另一家公司的模型可用', 'there is no model from another company') : say(state.language, '它们上级手里的额度不够', 'those above them have too little budget left');
    this.askOwner({ kind: 'doubt', agentId: null, options: ['land', 'set aside'], about: NO_LOOK, question: say(state.language,
      `你要求每处改动先由另一家公司的模型看过，现在做不到：${reason}。照样落地，还是不落地？以后的改动也照这个回答。`,
      `You asked that a model from another company looks at each change first. That is not possible now: ${reason}. Land them all the same, or not? Later changes follow the same answer.`) });
  }

  private async look(candidate: CandidateRow, { files, patch }: Change, { seat, payer, tokens, usd }: Look): Promise<void> {
    const { state, host: { ledger, blobs } } = this;
    const author = state.agents[candidate.agentId]!;
    if (candidate.state !== 'checking') this.mark(candidate.id, 'checking');
    const brief = reviewBrief({ task: await blobs.get(author.briefRef), patch, files }, state.language);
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

  private async words(checker: AgentRow): Promise<string> {
    const { plain, ref, failures } = checker.report!;
    const whole = ref ? await this.host.blobs.get(ref).catch(() => '') : ''; // the short text is enough to go on
    return [plain, ...failures, whole].filter(Boolean).join('\n');
  }
}

const paperOf = ({ receiptId, verdict, files }: Landing) => ({ ...(receiptId ? { receiptId } : {}), verdict, files: files.slice(0, MOST_FILES) });
