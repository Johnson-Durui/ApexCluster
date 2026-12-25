/** One agent as the page shows it. The state keeps only the newest of most things, so its steps, mail and refusals come from the events. */
import { setImmediate as breathe } from 'node:timers/promises';
import { HttpError } from '../orchestrator/errors.js';
import type { Blobs, MissionLog } from './contracts.js';
import type { AgentRow, FleetEvent, MessageRow, RefusalRow, StepStatus } from './types.js';

/** The page shows the newest; the older ones stay in the log. */
const MESSAGES = 100;

export interface StepView {
  n: number; at: string; status: StepStatus; said: string | null;
  tokens: number; usd: number | null; ms: number;
  failure: { kind: string; message: string } | null;
}
export interface AgentView {
  row: AgentRow;
  brief: string;
  notes: string | null;
  /** The whole report, when it has handed one in. */
  result: string | null;
  steps: StepView[];
  messages: (MessageRow & { body: string | null })[];
  /** How many messages came before these. */
  older: number;
  refusals: RefusalRow[];
}

export async function agentView(log: MissionLog, blobs: Blobs, agentId: string): Promise<AgentView> {
  if (!Object.hasOwn(log.state.agents, agentId)) throw new HttpError(404, '没有这个成员');
  const row = structuredClone(log.state.agents[agentId]!);
  const text = async (ref: string | null) => ref === null ? null : blobs.get(ref);
  // Mail that nobody has read yet is never dropped from the state.
  const past = new Past(agentId, new Set(log.state.messages.filter(message => !message.read).map(message => message.id)));
  for (let since = 0, more = true; more;) {
    const page = log.page(since);
    for (const event of page.items) past.add(event);
    since = page.next;
    more = page.hasMore;
    if (more) await breathe(); // a long log must not hold up everybody else
  }
  const messages = await Promise.all(past.messages.slice(-MESSAGES).map(async message => ({ ...message, body: await text(message.bodyRef) })));
  const [brief, notes, result] = await Promise.all([blobs.get(row.briefRef), text(row.notesRef), text(row.report?.ref ?? null)]);
  return { row, brief, notes, result, steps: past.steps, messages, older: past.messages.length - messages.length, refusals: past.refusals };
}

class Past {
  readonly steps: StepView[] = [];
  readonly messages: MessageRow[] = [];
  readonly refusals: RefusalRow[] = [];
  private started = 0;

  constructor(private readonly agentId: string, private readonly unread: ReadonlySet<string>) {}

  add(event: FleetEvent): void {
    const { at } = event;
    if (event.type === 'step.started' && event.data.agentId === this.agentId) this.started = event.data.n;
    if (event.type === 'step.ended' && event.data.agentId === this.agentId) {
      const { status, said, usage, usd, ms, failure } = event.data;
      this.steps.push({ n: this.started, at, status, said, tokens: usage ? usage.input + usage.output : 0, usd, ms, failure });
    }
    if (event.type === 'message.sent' && [event.data.from, event.data.to].includes(this.agentId)) {
      this.messages.push({ ...event.data, at, read: !this.unread.has(event.data.id) });
    }
    if (event.type === 'refusal.recorded' && event.data.agentId === this.agentId) this.refusals.push({ ...event.data, at });
  }
}
