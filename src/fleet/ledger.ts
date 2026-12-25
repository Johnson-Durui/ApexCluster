/**
 * The one place where the engine writes. Every event is shown to the monitors after it happened, and what they find is
 * written too. It also remembers the few things that only the events know, so that they are the same after a restart.
 */
import { notice as tellServer } from '../core/files.js';
import type { AlertInput, MissionLog, Monitors } from './contracts.js';
import { HINTS, WEIGHT } from './monitors/index.js';
import { isLine, Talk } from './reading.js';
import type { Actor, AgentStatus, AlertKind, AlertRow, FleetEvent, FleetEventInput, MissionState, Notice, WaitFor } from './types.js';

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

/** About words that travel. Whoever has closed such an alert knows them, and hearing them once more tells nothing new. */
const KNOWN_BY_NOW: ReadonlySet<AlertKind> = new Set(['jargon', 'copied-line']);

export class Ledger {
  /** Which alert a matter has. */
  private readonly alerts = new Map<string, string>();
  /** What the monitors made of the wording of a line, by the number of its event, until the line has been read. */
  private readonly hints = new Map<number, AlertInput[]>();
  /** The monitors were made after the events up to this one, and have not seen them. */
  private unseen: number;
  private readonly traces = new Map<string, Trace>();
  /** The person asked everybody to wrap up. A pause in between does not take that back. */
  finishing = false;
  /** What the owner has said, and what waits for the reader. Without a reader nothing waits. */
  talk = new Talk();

  constructor(readonly log: MissionLog, private readonly monitors: Monitors) { this.unseen = log.lastSeq; }

  get state(): MissionState { return this.log.state; }

  /** `body` is the long text behind the event, for the monitors. */
  write(input: FleetEventInput, body?: string): FleetEvent {
    const event = this.log.append(input);
    this.remember(event);
    this.raise(this.look(() => this.monitors.observe(event, this.state, body === undefined ? {} : { body })), event);
    return event;
  }

  status(id: string, status: AgentStatus, more: { wait?: { for: WaitFor; until: string | null }; why?: string } = {}): void {
    this.write({ type: 'agent.status', by: 'program', data: { id, status, ...more } });
  }

  notice(id: string, kind: Notice['kind'], text: string): void {
    this.write({ type: 'agent.notice', by: 'program', data: { id, notice: { kind, text } } });
  }

  tick(now: number): void { this.raise(this.look(() => this.monitors.tick(this.state, now))); }

  trace(id: string): Trace { return this.traces.get(id) ?? NOTHING; }

  /**
   * Reads the events again after a restart. The monitors hear of what they have not seen, so that they know what the
   * person has said and what was counted before. What they find in it is in the log already.
   */
  recall(): void {
    this.traces.clear();
    this.talk = new Talk();
    for (let since = 0, more = true; more;) {
      const page = this.log.page(since);
      for (const event of page.items) {
        this.remember(event);
        if (event.seq > this.unseen) continue;
        for (const alert of this.look(() => this.monitors.observe(event, this.state, {}))) this.hold(alert, event);
      }
      since = page.next;
      more = page.hasMore;
    }
    this.unseen = 0;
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
  private look(look: () => AlertInput[]): AlertInput[] {
    try { return look(); } catch (error) {
      tellServer(`集群的一个监视器出错了，任务继续：${(error as Error).message}`);
      return [];
    }
  }

  private raise(found: AlertInput[], event?: FleetEvent): void {
    const cause = [this.log.lastSeq];
    for (const alert of found) {
      if (HINTS.has(alert.kind)) this.hint(alert, cause, event);
      else this.alert(alert, { by: 'program', quote: null, cause });
    }
  }

  /**
   * Stands in the log and is closed there at once, so nobody is shown it. Only what the reader says of the line can make
   * an alert of it. Once it has, the same words from somebody else need no second opinion.
   */
  private hint(alert: AlertInput, cause: number[], event: FleetEvent | undefined): void {
    this.hold(alert, event);
    const known = this.known(alert.key);
    if (known && known.level !== 'note') { this.alert({ ...alert, level: known.level }, { by: 'program', quote: null, cause }); return; }
    if (known) { this.again(known, alert, cause); return; }
    const { id } = this.add({ ...alert, level: 'note' }, { by: 'program', quote: null, cause });
    this.log.append({ type: 'alert.closed', by: 'program', data: { id } });
  }

  private hold(alert: AlertInput, event: FleetEvent | undefined): void {
    if (!this.state.reader || !event || !HINTS.has(alert.kind) || !isLine(event)) return;
    this.hints.set(event.seq, [...this.hintsAt(event.seq), alert]);
  }

  hintsAt(seq: number): readonly AlertInput[] { return this.hints.get(seq) ?? []; }

  /** Whether the wording of a line after this event is odd. Readings only go forward, so what lies before it is forgotten. */
  hintsSince(seq: number): boolean {
    for (const line of this.hints.keys()) if (line <= seq) this.hints.delete(line);
    return this.hints.size > 0;
  }

  /**
   * The same matter again is counted at the alert that is there, not raised a second time. But a person who has closed
   * it, or who was told of something small, must hear of it when it goes on or gets worse. Whether it was raised.
   */
  alert(alert: AlertInput, origin: Pick<AlertRow, 'by' | 'quote' | 'cause'>): boolean {
    const known = this.known(alert.key);
    if (known && WEIGHT[alert.level] <= WEIGHT[known.level] && (!known.closed || KNOWN_BY_NOW.has(alert.kind))) {
      this.again(known, alert, origin.cause);
      return false;
    }
    this.add(alert, origin);
    return true;
  }

  private known(key: string): AlertRow | undefined {
    const id = this.alerts.get(key);
    return id === undefined ? undefined : this.state.alerts[id];
  }

  private again({ id }: AlertRow, { agentIds }: AlertInput, cause: number[]): void {
    this.log.append({ type: 'alert.again', by: 'program', data: { id, agentIds, cause } });
  }

  private add(alert: AlertInput, origin: Pick<AlertRow, 'by' | 'quote' | 'cause'>): { id: string } {
    const id = `w${this.state.next.alert}`;
    this.remember(this.log.append({ type: 'alert.raised', by: 'program', data: { id, ...alert, ...origin } }));
    return { id };
  }
}
