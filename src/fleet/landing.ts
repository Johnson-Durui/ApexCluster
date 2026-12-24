/**
 * The way of a change after its author says that it is done: a look by another family, the lane of the workspace with
 * its checks, and then on the trunk, back to the author, or in front of a person. Where a change stands is in the
 * state, so after a restart the way goes on from there.
 */
import { HttpError } from '../orchestrator/errors.js';
import type { Blobs, FleetWorkspace, Landing } from './contracts.js';
import { renew } from './launch.js';
import type { Ledger } from './ledger.js';
import { GOAL_CHARS } from './opening.js';
import { reviewBrief } from './prompts.js';
import { say } from './say.js';
import { LAST_WORDS } from './schedule.js';
import { ended, left } from './state.js';
import { cut } from './turn.js';
import type { AgentRow, CandidateRow, FleetEventData, MissionState, Seat } from './types.js';
import { openTickets } from './waits.js';

/** What a check may cost at most. It is taken out of what the parent of the author has left. */
const REVIEW_TOKENS = 100_000;
const DETAIL_CHARS = 6_000;
/** Names of files in one event. The rest is in the commit. */
const MOST_FILES = 400;
/** While its change is in one of these an author waits. */
const UNDER_WAY: readonly CandidateRow['state'][] = ['checking', 'queued', 'testing', 'held'];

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
}

export class Lane {
  /** What the workspace is busy with. What comes of it is written when it is done, whoever has ended by then. */
  private readonly inHand = new Set<string>();
  private readonly goingBack = new Set<string>();

  constructor(private readonly host: LaneHost) {}

  /** One change at a time. What waits is not handed to the workspace yet, so it can still be dropped. */
  get busy(): boolean { return this.inHand.size > 0; }
  private get state(): MissionState { return this.host.ledger.state; }

  async submit(author: AgentRow, change: Change): Promise<void> {
    const { ledger } = this.host;
    const id = `c${this.state.next.candidate}`;
    ledger.write({ type: 'candidate.made', by: author.id, data: { id, agentId: author.id, title: author.title, commit: change.commit, files: change.files.slice(0, MOST_FILES) } });
    await this.check(this.state.candidates[id]!, change);
  }

  /** Hands the next change to the workspace. Called whenever something has changed. */
  next(): void {
    if (this.busy) return;
    const candidate = Object.values(this.state.candidates).find(row => row.state === 'queued');
    if (!candidate) return;
    const { id, agentId, title, commit } = candidate;
    const { place, title: name, grant: { paths } } = this.state.agents[agentId]!;
    this.run(candidate, workspace => workspace.land({ id, agentId, author: `${place} ${name}`, title, commit, paths }, () => { if (candidate.state === 'queued') this.mark(id, 'testing'); }));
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
    if (answer === 'send back') await this.giveBack(candidate, 'owner', say(this.state.language, '用户看过之后退回了它', 'The owner looked at it and sent it back'));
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
        question: say(this.state.language, `“${candidate.title}”没有撤回：`, `"${candidate.title}" was not taken back: `) + cut(detail, DETAIL_CHARS),
      },
    });
    background(async () => {
      await workspace.prepare(); // the folders may be gone when the mission is over
      const landing = await workspace.takeBack(candidateId, candidate.landed!);
      await exclusive(() => {
        this.goingBack.delete(candidateId);
        if (landing.state !== 'landed') { refused(landing.detail); return; }
        this.mark(candidateId, 'taken-back', { why: 'owner' });
        ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: landing.commit! } });
        const lead = this.state.agents[this.state.order[0]!]!;
        if (!ended(lead)) ledger.notice(lead.id, 'owner', say(this.state.language, `用户撤回了 ${candidate.id}“${candidate.title}”（${candidate.agentId}）`, `The owner took back ${candidate.id} "${candidate.title}" (${candidate.agentId})`));
      });
    }, error => { this.goingBack.delete(candidateId); refused((error as Error).message); });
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
          if (openTickets(this.state).some(ticket => ticket.about === candidate.id)) break;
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
    if (state === 'returned') await this.giveBack(candidate, why, detail, undefined, paper);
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
    const head = say(language, `你的修改没有落地（${why ?? 'error'}，第 ${author.returns} 次，最多 ${limits.returns} 次）。改好后再交一次。`,
      `Your change did not land (${why ?? 'error'}, time ${author.returns} of ${limits.returns}). Correct it and hand it in again.`);
    ledger.notice(author.id, 'returned', `${head}\n${cut(detail, DETAIL_CHARS)}${conflict}`);
    ledger.status(author.id, 'ready');
  }

  private hold(candidate: CandidateRow, why: CandidateRow['why'], detail: string, paper: object): void {
    const { ledger } = this.host;
    this.mark(candidate.id, 'held', { ...paper, why });
    ledger.status(candidate.agentId, 'waiting', { wait: { for: 'landing', until: null } });
    const question = say(this.state.language, `“${candidate.title}”不能自动落地：`, `"${candidate.title}" cannot land by itself: `) + cut(detail, DETAIL_CHARS);
    this.askOwner(candidate.agentId, question, ['accept', 'send back', 'drop'], candidate.id);
  }

  private askOwner(agentId: string | null, question: string, options: string[], about: string): void {
    this.host.ledger.write({ type: 'ticket.opened', by: 'program', data: { id: `t${this.state.next.ticket}`, kind: 'doubt', agentId, question, options, ifNoAnswer: null, until: null, blocking: agentId !== null, about } });
  }

  /** Lets somebody of another family look at it, if the mission wants that and there is somebody. */
  private async check(candidate: CandidateRow, { files, patch }: Change): Promise<void> {
    const { ledger, blobs } = this.host;
    const { state } = this;
    if (state.review === 'none') { this.queue(candidate); return; }
    const author = state.agents[candidate.agentId]!;
    const parent = state.agents[author.parentId!]!;
    const seat = otherFamily(state, author.seat.family);
    const room = left(state, parent.id);
    const problem = !seat ? say(state.language, '没有另一家的模型可以检查修改', 'There is no model of another family that could check changes')
      : room.tokens < LAST_WORDS * 2 || room.agents < 1 ? say(state.language, `${parent.id} 剩下的预算不够检查修改`, `${parent.id} does not have enough left to have changes checked`) : null;
    if (problem || !seat) {
      if (!Object.values(state.tickets).some(ticket => ticket.about === 'review')) {
        this.askOwner(null, problem + say(state.language, '。修改会不经检查直接测试和落地。', '. Changes are tested and landed without that look.'), ['ok'], 'review');
      }
      this.queue(candidate);
      return;
    }
    const brief = reviewBrief({ task: await blobs.get(author.briefRef), patch, files }, state.language);
    const briefRef = await blobs.put(brief);
    const number = parent.children.length + 1;
    ledger.write({
      type: 'agent.created', by: 'program', data: {
        id: `a${state.next.agent}`, parentId: parent.id, place: parent.parentId === null ? String(number) : `${parent.place}.${number}`, depth: parent.depth + 1, role: 'checker',
        title: cut(say(state.language, `检查：${author.title}`, `Check: ${author.title}`), 200), goal: cut(brief, GOAL_CHARS), briefRef, added: [], seat, after: [], checks: candidate.id,
        grant: { write: false, paths: [], web: false, depth: 0, agents: 0, tokens: Math.min(REVIEW_TOKENS, room.tokens), usd: room.usd === null ? null : room.usd * Math.min(1, REVIEW_TOKENS / room.tokens) },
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

function otherFamily({ profile }: MissionState, family: string): Seat | undefined {
  return [profile.checker, profile.lead, profile.manager, profile.worker].find(seat => seat.family !== family);
}
