/**
 * The one place where the engine writes. Every event is shown to the monitors after it happened, and what they find is
 * written too. It also remembers the few things that only the events know, so that they are the same after a restart.
 */
import { notice as tellServer } from '../core/files.js';
import type { AlertInput, MissionLog, Monitors } from './contracts.js';
import { Talk } from './reading.js';
import type { Actor, AgentStatus, AlertRow, FleetEvent, FleetEventInput, MissionState, Notice, WaitFor } from './types.js';

/** What a step of an agent left in the events and not in the state. */
export interface Trace {
  /** Files it opened, as far as the program could see. */
  files: ReadonlySet<string>;
  toolFailures: number;
  /** The whole answer of its last step. The report in it is needed again after a change has landed. */
  outputRef: string | null;
  /** Its last step ended with an answer. Until the agent has a new status that answer may be carried out only in part. */
  answered: boolean;
  /** Its last step began after everybody was asked to wrap up. */
  wrapsUp: boolean;
  /** How many such steps it has made. One that cost nothing, or that we cut off ourselves, does not count. */
  wrapUps: number;
  /** Nobody could tell whether the program of its last step has ended. */
  loose: boolean;
  /** Who ordered its end. */
  stoppedBy: Actor | null;
  /** It has been told that its report and the facts do not fit. That happens once. */
  gated: boolean;
  /** It wanted to end and has been told which questions to the person are still open. That happens once, too. */
  reminded: boolean;
}
const NOTHING: Trace = { files: new Set(), toolFailures: 0, outputRef: null, answered: false, wrapsUp: false, wrapUps: 0, loose: false, stoppedBy: null, gated: false, reminded: false };

export class Ledger {
  /** Which alert a matter has. */
  private readonly alerts = new Map<string, string>();
  private readonly traces = new Map<string, Trace>();
  /** The person asked everybody to wrap up. A pause in between does not take that back. */
  finishing = false;
  /** What the owner has said, and what waits for the reader. Without a reader nothing waits. */
  talk = new Talk();

  constructor(readonly log: MissionLog, private readonly monitors: Monitors) {}

  get state(): MissionState { return this.log.state; }

  /** `body` is the long text behind the event, for the monitors. */
  write(input: FleetEventInput, body?: string): FleetEvent {
    const event = this.log.append(input);
    this.remember(event);
    this.raise(() => this.monitors.observe(event, this.state, body === undefined ? {} : { body }));
    return event;
  }

  status(id: string, status: AgentStatus, more: { wait?: { for: WaitFor; until: string | null }; why?: string } = {}): void {
    this.write({ type: 'agent.status', by: 'program', data: { id, status, ...more } });
  }

  notice(id: string, kind: Notice['kind'], text: string): void {
    this.write({ type: 'agent.notice', by: 'program', data: { id, notice: { kind, text } } });
  }

  tick(now: number): void { this.raise(() => this.monitors.tick(this.state, now)); }

  trace(id: string): Trace { return this.traces.get(id) ?? NOTHING; }

  /** Reads the events again after a restart. */
  recall(): void {
    this.traces.clear();
    this.talk = new Talk();
    for (let since = 0, more = true; more;) {
      const page = this.log.page(since);
      for (const event of page.items) this.remember(event);
      since = page.next;
      more = page.hasMore;
    }
  }

  private remember(event: FleetEvent): void {
    if (this.state.reader || event.by === 'owner') this.talk.hear(event);
    if (event.type === 'alert.raised') this.alerts.set(event.data.key, event.data.id);
    if (event.type === 'mission.status' && ['running', 'finishing'].includes(event.data.status)) this.finishing = event.data.status === 'finishing';
    if (event.type === 'agent.notice' && event.data.notice.kind === 'gate') this.traces.set(event.data.id, { ...this.trace(event.data.id), gated: true });
    if (event.type === 'agent.notice' && event.data.notice.kind === 'question') this.traces.set(event.data.id, { ...this.trace(event.data.id), reminded: true });
    if (event.type === 'agent.stopping') this.traces.set(event.data.id, { ...this.trace(event.data.id), stoppedBy: event.by });
    if (event.type === 'step.started') this.traces.set(event.data.agentId, { ...this.trace(event.data.agentId), answered: false, wrapsUp: this.finishing });
    if (event.type !== 'step.ended') return;
    const { agentId, tools, outputRef, status, usage, exitConfirmed } = event.data;
    const before = this.trace(agentId);
    this.traces.set(agentId, {
      ...before,
      files: new Set([...before.files, ...tools.filter(tool => tool.op === 'read' && tool.ok).map(tool => tool.target)]),
      toolFailures: tools.reduce((sum, tool) => sum + (tool.ok ? 0 : tool.times), before.toolFailures),
      outputRef, answered: status === 'ok', loose: !exitConfirmed, wrapUps: before.wrapUps + (before.wrapsUp && usage && status !== 'cancelled' ? 1 : 0),
    });
  }

  /** The monitors only look. One that breaks must not take the mission with it. */
  private raise(look: () => AlertInput[]): void {
    let found: AlertInput[] = [];
    try { found = look(); } catch (error) { tellServer(`集群的一个监视器出错了，任务继续：${(error as Error).message}`); }
    const cause = [this.log.lastSeq];
    for (const alert of found) this.alert(alert, { by: 'program', quote: null, cause });
  }

  /** The same matter again makes the alert that is there heavier, not a second one. */
  alert(alert: AlertInput, { by, quote, cause }: Pick<AlertRow, 'by' | 'quote' | 'cause'>): void {
    const id = this.alerts.get(alert.key);
    if (id && this.state.alerts[id]) this.log.append({ type: 'alert.again', by: 'program', data: { id, agentIds: alert.agentIds, cause } });
    else this.remember(this.log.append({ type: 'alert.raised', by: 'program', data: { id: `w${this.state.next.alert}`, ...alert, by, quote, cause } }));
  }
}
