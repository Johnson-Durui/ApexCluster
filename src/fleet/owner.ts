/** What the person can do in a mission, apart from starting and stopping it. Every word of this has authority. */
import { HttpError } from '../orchestrator/errors.js';
import type { Blobs, FleetWorkspace } from './contracts.js';
import type { Lane } from './landing.js';
import type { Ledger } from './ledger.js';
import { clampLimits } from './policy.js';
import { say } from './say.js';
import { reachedLimit } from './schedule.js';
import { ended } from './state.js';
import { cut } from './turn.js';
import { OVER, type AgentRow, type Limits, type MissionState, type TicketRow } from './types.js';
import { openTickets } from './waits.js';

const PLAIN_CHARS = 600;

export interface OwnerHost {
  readonly ledger: Ledger;
  readonly blobs: Blobs;
  readonly workspace: FleetWorkspace | null;
  readonly lane: Lane | null;
  now(): number;
  /** Lets the mission run on after a pause. */
  goOn(): Promise<void>;
  finish(): Promise<void>;
  stop(): Promise<void>;
  resumeRunner(key: string, by: 'owner'): void;
}

export class OwnerDesk {
  constructor(private readonly host: OwnerHost) {}

  private get state(): MissionState { return this.host.ledger.state; }

  async answer(ticketId: string, answer: string): Promise<void> {
    const ticket = this.state.tickets[ticketId];
    if (!ticket) throw new HttpError(404, '没有这个问题');
    if (ticket.answer !== null) throw new HttpError(409, '这个问题已经回答过了');
    if (ticket.kind !== 'question' && !ticket.options.includes(answer)) throw new HttpError(409, `请从这几项里选：${ticket.options.join('、')}`);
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
      case 'runner': { host.resumeRunner(ticket.about!, 'owner'); return; }
      case 'doubt': { if (state.candidates[ticket.about!]) await host.lane?.decide(ticket.about!, answer); return; }
      case 'final': { if (answer === 'promote') await this.promote(); return; }
      case 'landing': case 'alert': return;
    }
  }

  /** The one who asked may have ended. Then the answer goes to the next one above that still works. */
  private tellAsker(ticket: TicketRow, answer: string): void {
    let reader: AgentRow | undefined = this.state.agents[ticket.agentId ?? ''];
    while (reader && ended(reader)) reader = this.state.agents[reader.parentId ?? ''];
    if (!reader) return;
    const from = reader.id === ticket.agentId ? '' : say(this.state.language, `（${ticket.agentId} 问的，它已经结束）`, ` (asked by ${ticket.agentId}, which has ended)`);
    this.host.ledger.notice(reader.id, 'owner', say(this.state.language, `用户回答了“${ticket.question}”${from}：${answer}`, `The owner answered "${ticket.question}"${from}: ${answer}`));
  }

  async say(to: string, text: string): Promise<void> {
    const { state, host: { ledger, blobs } } = this;
    const reader = Object.hasOwn(state.agents, to) ? state.agents[to]! : undefined;
    if (!reader) throw new HttpError(404, '没有这个成员');
    if (OVER.includes(state.status) || ended(reader)) throw new HttpError(409, '它已经结束，不会再读消息。请写给它的负责人');
    const plain = cut(text, PLAIN_CHARS);
    if (!plain) throw new HttpError(400, '消息不能为空');
    const bodyRef = plain === text.trim() ? null : await blobs.put(text);
    ledger.write({ type: 'message.sent', by: 'owner', data: { id: `m${state.next.message}`, from: 'owner', to, kind: 'inform', plain, bodyRef, replyTo: null, ifNoAnswer: null, hop: 0 } }, text);
  }

  addRule(text: string, scope: string | null): void {
    const { state, host: { ledger } } = this;
    if (scope !== null && !Object.hasOwn(state.agents, scope)) throw new HttpError(404, '没有这个成员');
    const rule = cut(text, PLAIN_CHARS);
    if (!rule) throw new HttpError(400, '规则不能为空');
    ledger.write({ type: 'rule.added', by: 'owner', data: { id: `r${state.next.rule}`, text: rule, origin: { kind: 'owner', quote: rule }, scope, expiresAt: null } });
  }

  revokeRule(id: string): void {
    const { state, host: { ledger } } = this;
    const rule = state.rules[id];
    if (!rule) throw new HttpError(404, '没有这条规则');
    if (rule.status !== 'active') return;
    ledger.write({ type: 'rule.ended', by: 'owner', data: { id, status: 'revoked' } });
    const author = rule.origin.kind === 'agent' ? state.agents[rule.origin.agentId] : undefined;
    if (author && !ended(author)) ledger.notice(author.id, 'rule', say(state.language, `用户取消了你定的规则“${rule.text}”。不要再这样要求`, `The owner revoked your rule "${rule.text}". Do not ask for it again`));
  }

  async setLimits(patch: Partial<Limits>): Promise<void> {
    const { state, host } = this;
    const wanted = clampLimits(patch, state.limits);
    const changed = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => value !== state.limits[key as keyof Limits]));
    if (!Object.keys(changed).length) return;
    host.ledger.write({ type: 'mission.limits', by: 'owner', data: { limits: changed } });
    if (reachedLimit(state, host.now())) return;
    for (const ticket of openTickets(state)) if (ticket.kind === 'budget') host.ledger.write({ type: 'ticket.answered', by: 'owner', data: { id: ticket.id, answer: 'raise', by: 'owner' } });
    // A pause that the person asked for stays until the person ends it.
    if (state.status === 'paused' && state.why === 'budget') await host.goOn();
  }

  private async raise(key: 'tokens' | 'usd' | 'minutes'): Promise<void> {
    const before = this.state.limits[key];
    await this.setLimits({ [key]: key === 'usd' ? before! * 1.5 : Math.ceil(before! * 1.5) });
    if (this.state.limits[key] === before) throw new HttpError(409, '已经是最高的上限了。可以让它收尾，或停止');
  }

  closeAlert(id: string): void {
    const alert = this.state.alerts[id];
    if (!alert) throw new HttpError(404, '没有这条告警');
    if (!alert.closed) this.host.ledger.write({ type: 'alert.closed', by: 'owner', data: { id } });
  }

  /** Moves the branch of the person forward. Git refuses when that would lose anything, and its words are passed on. */
  async promote(): Promise<void> {
    const { state, host: { ledger, workspace } } = this;
    // Once something was promoted, taking it back is a change that the person may want there too.
    if (!workspace || !(state.totals.landed || state.promoted)) throw new HttpError(409, '还没有已经落地的修改');
    await ledger.log.flushed();
    let commit: string;
    try { ({ commit } = await workspace.promote()); } catch (error) {
      throw error instanceof HttpError ? error : new HttpError(409, (error as Error).message);
    }
    if (commit !== state.workspace?.tip) ledger.write({ type: 'mission.workspace', by: 'program', data: { tip: commit } });
    ledger.write({ type: 'mission.promoted', by: 'owner', data: { commit } });
    for (const ticket of openTickets(state)) if (ticket.kind === 'final') ledger.write({ type: 'ticket.answered', by: 'owner', data: { id: ticket.id, answer: 'promote', by: 'owner' } });
  }
}
