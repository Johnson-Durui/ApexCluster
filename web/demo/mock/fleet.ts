// The fleet in the online demo: one mission that was written in advance (src/pages/fleet/fixture.ts) and goes on while
// somebody looks. It is marked as a written example everywhere. The visitor can answer, close alerts, set rules and
// write to an agent; those become events like all others. Everything else needs the real program.
import { DEFAULT_LIMITS, HARD_LIMITS, OVER, type FleetEvent, type FleetEventInput, type MissionState } from '../../../src/fleet/types';
import { applyEvent, emptyMission, summarize } from '../../../src/fleet/state';
import { agentDetail, makeMission } from '../../src/pages/fleet/fixture';
import { openTickets } from '../../src/pages/fleet/fleetWords';
import type { FleetSetup, RunnerInfo } from '../../src/lib/fleet-api';
import { DEMO_CHECKS } from '../scenario/receipts';
import { after } from './clock';
import { english, say } from './language';
import { fail, json, READ_ONLY, route, stream, type MockRequest } from './router';
import { getDemoWorkspaces } from './system';

const ID = 'example-roomdesk';
const AGENTS = 86;
/** How much of the story has happened when the page opens. */
const BEFORE = 0.45;
/** The rest of the story takes about five minutes. */
const NEXT_MS = 450;

class Replay {
  readonly state: MissionState = emptyMission(ID);
  readonly log: FleetEvent[] = [];
  private readonly script: FleetEvent[];
  private readonly answered = new Set<string>();
  private readonly listeners = new Set<(event: FleetEvent) => void>();
  private playing = false;

  constructor() {
    this.script = makeMission({ agents: AGENTS, seed: 7, language: english() ? 'en' : 'zh', progress: 1 });
    const past = this.script.splice(0, Math.floor(this.script.length * BEFORE));
    const shift = Date.now() - Date.parse(past.at(-1)!.at);
    for (const event of past) this.write(event, Date.parse(event.at) + shift);
  }

  /** The script goes on from the first look at it. */
  listen(listener: (event: FleetEvent) => void): () => void {
    this.listeners.add(listener);
    if (!this.playing) {
      this.playing = true;
      after(NEXT_MS, () => this.play());
    }
    return () => { this.listeners.delete(listener); };
  }

  write(event: FleetEventInput, at = Date.now()): void {
    const { type, by, cause } = event;
    const data = event.type === 'ticket.opened' && event.data.until ? { ...event.data, until: this.endOf(event.data.id) } : event.data;
    const written = { type, by, ...(cause === undefined ? {} : { cause }), data, seq: this.log.length + 1, at: new Date(at).toISOString() } as FleetEvent;
    this.log.push(written);
    applyEvent(this.state, written);
    for (const listener of this.listeners) listener(written);
  }

  /** The script runs faster than its own clock. So a question says when its default really comes. */
  private endOf(id: string): string {
    const index = this.script.findIndex(event => event.type === 'ticket.answered' && event.data.id === id);
    return new Date(Date.now() + (index + 1) * NEXT_MS).toISOString();
  }

  /** Never one that the script uses later. */
  newId(): string { return `visitor-${this.log.length + 1}`; }

  answer(id: string, answer: string): void {
    if (this.state.tickets[id]?.kind === 'final' && answer === 'promote') return this.promote();
    this.answered.add(id);
    this.write({ type: 'ticket.answered', by: 'owner', data: { id, answer, by: 'owner' } });
    const asker = this.state.tickets[id]?.agentId;
    if (asker) this.write({ type: 'agent.status', by: 'program', data: { id: asker, status: 'ready' } });
  }

  /** The branch of the person is invented like the rest, so it can move. */
  promote(): void {
    this.write({ type: 'mission.promoted', by: 'owner', data: { commit: this.state.workspace!.tip! } });
    for (const { id, kind } of openTickets(this.state)) if (kind === 'final') this.write({ type: 'ticket.answered', by: 'owner', data: { id, answer: 'promote', by: 'owner' } });
  }

  private play(): void {
    const next = this.script.shift();
    if (!next) return;
    // What the visitor has answered is not answered again.
    if (next.type !== 'ticket.answered' || !this.answered.has(next.data.id)) this.write(next);
    after(NEXT_MS, () => this.play());
  }
}

let replay: Replay | null = null;
const example = (): Replay => replay ??= new Replay();
const text = (content: string, name?: string) => new Response(content, {
  headers: { 'Content-Type': 'text/markdown; charset=utf-8', ...(name ? { 'Content-Disposition': `attachment; filename="${name}"` } : {}) },
});

const models = (family: string, ...ids: string[]) => ids.map(id => ({ id, family, efforts: ['medium', 'high'], defaultEffort: 'medium', inputPerMillion: null, outputPerMillion: null }));
/** What the dialog for a new mission offers. No prices: nobody pays anything here. */
const RUNNERS: RunnerInfo[] = [
  { kind: 'api', ok: true, paidBy: 'api-key', concurrency: 32, models: [...models('anthropic', 'claude-opus-5-5'), ...models('openai', 'gpt-6.2-sol'), ...models('google', 'gemini-4-carbon')] },
];

function setup(req: MockRequest): Response {
  const seat = (family: string, model: string) => ({ runner: 'api' as const, model, effort: 'medium', family });
  const folder = req.query.get('workspace');
  return json({
    runners: RUNNERS,
    profile: { lead: seat('anthropic', 'claude-opus-5-5'), manager: seat('anthropic', 'claude-opus-5-5'), worker: seat('openai', 'gpt-6.2-sol'), checker: seat('google', 'gemini-4-carbon') },
    workspaces: getDemoWorkspaces().map(({ id, name, path }) => ({ id, label: name, path })),
    checks: folder ? DEMO_CHECKS : [],
    git: folder ? true : null,
    committed: folder ? true : null,
    uncommitted: 0,
    limits: DEFAULT_LIMITS,
    hard: HARD_LIMITS,
  } satisfies FleetSetup);
}

/** An order that this page can carry out by itself: it becomes one event. */
function order(path: string, carry: (example: Replay, id: string, body: Record<string, string>) => void): void {
  route('POST', `/api/fleet/missions/${ID}${path}`, req => {
    carry(example(), req.params.about ?? '', (req.body ?? {}) as Record<string, string>);
    return json({ seq: example().log.length });
  });
}

function report(state: MissionState): string {
  const words = state.agents[state.order[0]!]?.report?.plain ?? say('任务还在进行。', 'The mission is still running.');
  return `${say('这是预先写好的例子，没有模型参加。', 'This example was written in advance. No model took part.')}\n\n${words}\n`;
}

export function install(): void {
  route('GET', '/api/fleet', () => json({ missions: [summarize(example().state)] }));
  route('GET', '/api/fleet/summary', () => {
    const { status, tickets, alerts } = summarize(example().state);
    return json({ running: OVER.includes(status) ? 0 : 1, tickets, alerts });
  });
  route('GET', '/api/fleet/setup', setup);
  // It plays real monitors, and they are not part of this page.
  route('GET', '/api/fleet/selftest', () => fail(409, READ_ONLY));
  route('GET', `/api/fleet/missions/${ID}`, () => json({ state: example().state, seq: example().log.length }));
  route('GET', `/api/fleet/missions/${ID}/agents/:agent`, req => {
    const detail = agentDetail(example().state, example().log, req.params.agent!);
    return detail ? json(detail) : fail(404, '没有这个成员');
  });
  route('GET', `/api/fleet/missions/${ID}/blobs/:ref`, () => text(report(example().state)));
  route('GET', `/api/fleet/missions/${ID}/report`, () => text(`# ${example().state.title}\n\n${report(example().state)}`, 'example-mission.md'));
  route('GET', `/api/fleet/missions/${ID}/receipts/:receipt`, () => fail(409, '在线演示不保存文件。'));

  order('/tickets/:about', (play, id, { answer }) => play.answer(id, answer!));
  order('/promote', play => play.promote());
  order('/alerts/:about/close', (play, id) => play.write({ type: 'alert.closed', by: 'owner', data: { id } }));
  order('/rules', (play, _id, { text: words, scope }) => play.write({ type: 'rule.added', by: 'owner', data: { id: play.newId(), text: words!, origin: { kind: 'owner', quote: words! }, scope: scope ?? null, expiresAt: null } }));
  order('/rules/:about/revoke', (play, id) => play.write({ type: 'rule.ended', by: 'owner', data: { id, status: 'revoked' } }));
  order('/messages', (play, _id, { to, text: words }) => play.write({ type: 'message.sent', by: 'owner', data: { id: play.newId(), from: 'owner', to: to!, kind: 'inform', plain: words!, bodyRef: null, replyTo: null, ifNoAnswer: null, hop: 0 } }));
  route('POST', '/api/fleet/*', () => fail(409, READ_ONLY));

  stream('/api/fleet/stream', ({ query, emit }) => {
    const play = example();
    const missed = play.log.slice(Number(query.get('since') ?? 0));
    if (missed.length) emit('fleet_events', { events: missed });
    return play.listen(event => emit('fleet_events', { events: [event] }));
  });
}
