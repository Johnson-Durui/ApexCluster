/** What the person can do in a mission, apart from starting and stopping it. Every word of this has authority. */
import { HttpError } from '../orchestrator/errors.js';
import type { Blobs, FleetWorkspace, StepRunner } from './contracts.js';
import type { Lane } from './landing.js';
import type { Ledger } from './ledger.js';
import { LEAD } from './opening.js';
import { assertPriced } from './order.js';
import { clampLimits } from './policy.js';
import { LETTER_ROOM, roomForRule } from './prompt-parts.js';
import { inline, inlineOwner, quotedBytes } from './prompt-text.js';
import { ownersWords } from './reading.js';
import { ownersQuote } from './rule-origin.js';
import { say } from './say.js';
import { reachedLimit } from './schedule.js';
import { ended, workedMs } from './state.js';
import { cut } from './turn.js';
import { OVER, type Limits, type MissionState, type RunnerKind, type TicketRow } from './types.js';
import { listener, openTickets } from './waits.js';

const PLAIN_CHARS = 600;
/** The beginning of a question, to say which one an answer belongs to. The answer needs the room. */
const WHICH = 900;

export interface OwnerHost {
  readonly ledger: Ledger;
  readonly blobs: Blobs;
  readonly runners: ReadonlyMap<RunnerKind, StepRunner>;
  readonly workspace: FleetWorkspace | null;
  readonly lane: Lane | null;
  now(): number;
  /** Lets the mission run on after a pause. */
  goOn(): Promise<void>;
  finish(): Promise<void>;
  stop(): Promise<void>;
  resumeRunner(key: string): void;
}

export class OwnerDesk {
  constructor(private readonly host: OwnerHost) {}

  private get state(): MissionState { return this.host.ledger.state; }

  async answer(ticketId: string, answer: string): Promise<void> {
    const ticket = this.state.tickets[ticketId];
    if (!ticket) throw new HttpError(404, '没有这个问题');
    if (ticket.answer !== null) throw new HttpError(409, '这个问题已经回答过了');
    if (ticket.kind !== 'question' && !ticket.options.includes(answer)) throw new HttpError(409, `请从这几项里选：${ticket.options.join('、')}`);
    if (ticket.kind === 'question') this.assertReadable(answer);
    // First the act, then the record of it: an act that is refused leaves the question open.
    await this.follow(ticket, answer);
    if (ticket.answer === null) this.host.ledger.write({ type: 'ticket.answered', by: 'owner', data: { id: ticketId, answer, by: 'owner' } });
  }

  private async follow(ticket: TicketRow, answer: string): Promise<void> {
    const { host, state } = this;
    switch (ticket.kind) {
      case 'question': { this.tellAsker(ticket, answer); return; }
      case 'budget': {
        if (answer === 'finish') await host.finish();
        else if (answer === 'stop') await host.stop();
        else await this.raise(ticket.about as 'tokens' | 'usd' | 'minutes');
        return;
      }
      case 'runner': { host.resumeRunner(ticket.about!); return; }
      case 'doubt': { if (state.candidates[ticket.about!]) await host.lane?.decide(ticket.about!, answer); return; }
      case 'final': { if (answer === 'promote') await this.promote(); return; }
      case 'landing': case 'alert': return;
    }
  }

  /** What the person writes is shown whole or not taken. A text that lost its end on the way would be worse than one that comes back. */
  private assertReadable(text: string): void {
    const size = quotedBytes(text);
    if (size <= LETTER_ROOM) return;
    const [has, most] = [Math.ceil(size / 1024), LETTER_ROOM / 1024];
    throw new HttpError(400, say(this.state.language, `这段话有 ${has} KB，成员一次最多看得到 ${most} KB（约 4,000 个汉字），所以没有收下。请分成几段发，或者放进项目的一个文件里，再告诉它看哪个文件`,
      `This text has ${has} KB, and an agent can be shown ${most} KB at a time, so it was not taken. Send it in several parts, or put it into a file of the project and say which file to read`));
  }

  /**
   * The one who asked may have ended. Then the answer goes to the next one above that still works. The record that the
   * person answered comes first and the note right behind it: whoever reads the answer can also see whose it is.
   */
  private tellAsker({ id, agentId, question }: TicketRow, answer: string): void {
    const reader = listener(this.state, agentId);
    if (!reader) throw new HttpError(409, '总负责人已经交了结果，不会再有人读到回答');
    const asked = inline(question, WHICH);
    this.host.ledger.write({ type: 'ticket.answered', by: 'owner', data: { id, answer, by: 'owner' } });
    this.host.ledger.notice(reader.id, 'owner', say(this.state.language, `用户回答了 ${agentId} 的问题 ${id}：${asked}\n回答是：${answer}`, `The owner answered question ${id} of ${agentId}: ${asked}\nThe answer is: ${answer}`));
  }

  async say(to: string, text: string): Promise<void> {
    const { state, host: { ledger, blobs } } = this;
    const reader = Object.hasOwn(state.agents, to) ? state.agents[to]! : undefined;
    if (!reader) throw new HttpError(404, '没有这个成员');
    if (OVER.includes(state.status) || ended(reader)) throw new HttpError(409, '它已经结束，不会再读消息。请写给它的负责人');
    const plain = cut(text, PLAIN_CHARS);
    if (!plain) throw new HttpError(400, '消息不能为空');
    this.assertReadable(text);
    const bodyRef = plain === text.trim() ? null : await blobs.put(text);
    ledger.write({ type: 'message.sent', by: 'owner', data: { id: `m${state.next.message}`, from: 'owner', to, kind: 'inform', plain, bodyRef, replyTo: null, ifNoAnswer: null, hop: 0 } }, text);
  }

  addRule(text: string, scope: string | null): void {
    const { state, host: { ledger } } = this;
    if (scope !== null && !Object.hasOwn(state.agents, scope)) throw new HttpError(404, '没有这个成员');
    const rule = text.trim();
    if (!rule) throw new HttpError(400, '规则不能为空');
    // Every agent it binds reads it in every step. A rule that lost its end there would still stand on the page as it was meant.
    if (rule.length > PLAIN_CHARS) {
      throw new HttpError(400, say(state.language, `这条规则有 ${rule.length} 个字，最多 ${PLAIN_CHARS} 个，所以没有收下。请分成几条，或者把长的名单放进项目的一个文件里，规则里写明看哪个文件`,
        `This rule has ${rule.length} characters and may have ${PLAIN_CHARS}, so it was not taken. Divide it into several rules, or put a long list into a file of the project and name the file in the rule`));
    }
    if (!roomForRule(state, rule, scope)) {
      throw new HttpError(409, say(state.language, '你定的规则加起来太长，成员在一步里看不全，所以这一条没有收下。请先取消或合并几条旧的',
        'Together your rules have become too long for an agent to read in one step, so this one was not taken. Revoke or combine some of the older ones first'));
    }
    const id = `r${state.next.rule}`;
    ledger.write({ type: 'rule.added', by: 'owner', data: { id, text: rule, origin: { kind: 'owner', quote: rule }, scope, expiresAt: null } });
    // Everybody it binds finds it in the next prompt. Who answers for their work must not be done before it has seen it.
    const reader = listener(state, scope ?? LEAD);
    if (reader) ledger.notice(reader.id, 'rule', say(state.language, `用户定了一条新规则 ${id}：${inlineOwner(rule, 2_000)}`, `The owner has set a new rule, ${id}: ${inlineOwner(rule, 2_000)}`));
  }

  async revokeRule(id: string): Promise<void> {
    const { state, host: { ledger } } = this;
    const rule = state.rules[id];
    if (!rule) throw new HttpError(404, '没有这条规则');
    if (rule.status !== 'active') return;
    ledger.write({ type: 'rule.ended', by: 'owner', data: { id, status: 'revoked' } });
    if (rule.origin.kind === 'owner') await this.endCopies();
    const author = rule.origin.kind === 'agent' ? state.agents[rule.origin.agentId] : undefined;
    if (!author || ended(author)) return;
    const text = inline(rule.text, 2_000);
    // "Count it as mine" sets the same rule as one of the owner and then revokes this one. The author must not read that as a no.
    const isOwners = Object.values(state.rules).some(other => other.status === 'active' && other.origin.kind === 'owner' && other.text === rule.text && other.scope === rule.scope);
    ledger.notice(author.id, 'rule', isOwners
      ? say(state.language, `用户把 ${author.id} 定的规则 ${id} 改成了自己定的，它照样有效：${text}`, `The owner made rule ${id}, which ${author.id} had set, their own. It still holds: ${text}`)
      : say(state.language, `用户取消了 ${author.id} 定的规则 ${id}：${text}。不要再这样要求`, `The owner revoked rule ${id}, which ${author.id} had set: ${text}. Do not ask for it again`));
  }

  /** Agents may have made rules out of the words of the person. When the person has taken the words back, those have nothing left to stand on. */
  private async endCopies(): Promise<void> {
    const { state, host: { ledger, blobs } } = this;
    const words = await ownersWords({ state, owner: ledger.talk.owner, blobs });
    for (const { id, status, origin } of Object.values(state.rules)) {
      if (status !== 'active' || origin.kind !== 'agent' || origin.quote === null || ownersQuote(origin.quote.replace(/…$/, ''), words)) continue;
      ledger.write({ type: 'rule.ended', by: 'owner', data: { id, status: 'revoked' } });
    }
  }

  async setLimits(patch: Partial<Limits>): Promise<void> {
    const { state, host } = this;
    const wanted = clampLimits(patch, state.limits);
    const changed = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => value !== state.limits[key as keyof Limits]));
    if (!Object.keys(changed).length) return;
    if (state.limits.usd === null) assertPriced(host.runners, state.profile, wanted);
    // Whatever is still used up is asked about by the engine. The questions are closed first: were the program killed right
    // after the raise, an open one would be answered again at the next start, and the money would be given twice.
    const reached = reachedLimit({ ...state, limits: { ...state.limits, ...changed } }, host.now());
    for (const ticket of openTickets(state)) if (ticket.kind === 'budget' && ticket.about !== reached) host.ledger.write({ type: 'ticket.answered', by: 'owner', data: { id: ticket.id, answer: 'raise', by: 'owner' } });
    host.ledger.write({ type: 'mission.limits', by: 'owner', data: { limits: changed } });
    // A pause that the person asked for stays until the person ends it.
    if (!reached && state.status === 'paused' && state.why === 'budget') await host.goOn();
  }

  /** By half. Steps that were under way have often used more than the limit by then, and half more than the limit would not be enough. */
  private async raise(key: 'tokens' | 'usd' | 'minutes'): Promise<void> {
    const { state, host } = this;
    const before = state.limits[key];
    const used = { tokens: state.totals.tokens, usd: state.totals.usd, minutes: workedMs(state, host.now()) / 60_000 }[key];
    const more = Math.max(before!, used) * 1.5;
    await this.setLimits({ [key]: key === 'usd' ? Math.ceil(more * 100) / 100 : Math.ceil(more) });
    if (this.state.limits[key] === before) throw new HttpError(409, '已经是最高的上限了。可以让它收尾，或停止');
  }

  closeAlert(id: string): void {
    const alert = this.state.alerts[id];
    if (!alert) throw new HttpError(404, '没有这条告警');
    if (!alert.closed) this.host.ledger.write({ type: 'alert.closed', by: 'owner', data: { id } });
  }

  /**
   * Moves the branch of the person forward. Git refuses when that would lose anything, and its words are passed on. New
   * commits of the person go to the trunk first, with the same checks, and then the person is asked again.
   */
  async promote(): Promise<void> {
    const { state, host: { ledger, workspace, lane } } = this;
    // Once something was promoted, taking it back is a change that the person may want there too.
    if (!workspace || !lane || !(state.totals.landed || state.promoted)) throw new HttpError(409, '还没有已经落地的修改');
    if (lane.takingIn) throw new HttpError(409, '正在把你的新提交合到任务的分支上，再跑一遍检查，有了结果会再问你');
    await ledger.log.flushed();
    let reached: Awaited<ReturnType<FleetWorkspace['promote']>>;
    try { reached = await workspace.promote(); } catch (error) {
      throw error instanceof HttpError ? error : new HttpError(409, (error as Error).message);
    }
    if ('ahead' in reached) { lane.takeIn(reached.ahead); return; }
    const { commit, left = [] } = reached;
    if (commit !== state.workspace?.tip) ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: commit } });
    ledger.write({ type: 'mission.promoted', by: 'owner', data: { commit } });
    for (const ticket of openTickets(state)) if (ticket.kind === 'final') ledger.write({ type: 'ticket.answered', by: 'owner', data: { id: ticket.id, answer: 'promote', by: 'owner' } });
    // Git calls it done although a file that had to go is still there, and the next commit of the person would bring it back.
    if (left.length) {
      const files = left.map(file => `- ${inline(file, 300)}`).join('\n');
      const question = say(state.language, `已经合进你的分支。但下面这些文件应该删掉，另一个程序正开着它们，所以还在你的文件夹里：\n${files}\n请关掉那个程序，再自己删掉它们，不然你下次提交会把它们带回来。`,
        `This is in your branch now. But these files should be gone, and another program holds them, so they are still in your folder:\n${files}\nClose that program and delete them yourself, or your next commit brings them back.`);
      ledger.write({ type: 'ticket.opened', by: 'program', data: { id: `t${state.next.ticket}`, kind: 'landing', agentId: null, question, options: ['ok'], ifNoAnswer: null, until: null, blocking: false, about: null } });
    }
  }
}
