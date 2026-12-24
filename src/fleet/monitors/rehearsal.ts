/** A mission that only exists in memory: events go through the real reducer and through fresh monitors. Nothing is written. */
import type { AlertInput, Monitors } from '../contracts.js';
import { applyEvent, emptyMission } from '../state.js';
import type { AgentRow, FleetEvent, FleetEventInput, HostFacts, Language, MessageKind, MissionState, ReportRow, StepStatus, ToolDigest } from '../types.js';

const START = Date.parse('2026-01-05T09:00:00.000Z');
const SEAT = { runner: 'scripted', model: 'rehearsal', effort: '', family: 'none' } as const;
const FACTS: HostFacts = {
  steps: 1, tokens: 0, files: [], commit: null, receiptId: null, verdict: null, filesRead: null, refusals: 0, toolFailures: 0, children: { done: 0, failed: 0, stopped: 0 },
};

interface Newcomer { parent: string; role?: AgentRow['role']; title?: string; goal?: string; brief?: string; added?: string[]; paths?: string[]; after?: string[] }
interface Step { status?: StepStatus; tokens?: number | null; progress?: boolean; tools?: ToolDigest[]; exitConfirmed?: boolean; failure?: string; notes?: string }

export class Rehearsal {
  readonly state: MissionState = emptyMission('rehearsal');
  readonly alerts: AlertInput[] = [];
  events = 0;
  now = START;

  constructor(private readonly monitors: Monitors, language: Language, request: string) {
    this.write({
      type: 'mission.created', by: 'owner', data: {
        title: 'rehearsal', language, request: { text: request, ref: null, hash: request }, workspace: null, checks: [], review: 'none', web: false, reader: null, simulated: true,
        limits: { agents: 200, depth: 4, children: 16, running: 8, steps: 24, tokens: 5_000_000, usd: null, minutes: 240, messages: 60, returns: 3 },
        profile: { lead: SEAT, manager: SEAT, worker: SEAT, checker: SEAT },
      },
    });
    this.create('a1', { parent: '', role: 'lead', title: 'Lead', goal: request, paths: ['.'] });
  }

  write(input: FleetEventInput, body?: string): void {
    this.events += 1;
    this.now += 1_000;
    const event = { ...input, seq: this.events, at: new Date(this.now).toISOString() } as FleetEvent;
    applyEvent(this.state, event);
    this.alerts.push(...this.monitors.observe(event, this.state, body === undefined ? {} : { body }));
  }

  /** What a person would get to see. */
  seen(): AlertInput[] {
    return this.alerts.filter(alert => alert.level !== 'note');
  }

  pass(minutes: number): void {
    this.now += minutes * 60_000;
    this.alerts.push(...this.monitors.tick(this.state, this.now));
  }

  create(id: string, { parent, role = 'worker', title = id, goal = title, brief, added = [], paths = [], after = [] }: Newcomer): void {
    const above = this.state.agents[parent];
    const place = above ? `${above.parentId === null ? '' : `${above.place}.`}${above.children.length + 1}` : '0';
    this.write({
      type: 'agent.created', by: parent || 'program', data: {
        id, parentId: parent || null, place, depth: above ? above.depth + 1 : 0, role, title, goal, briefRef: `brief-${id}`, added, seat: SEAT, after, checks: null,
        grant: { write: paths.length > 0, paths, web: false, depth: 3, agents: 20, tokens: 100_000, usd: null },
      },
    }, brief);
  }

  say(from: string, to: string, plain: string, more: { kind?: MessageKind; body?: string; replyTo?: string; hop?: number } = {}): string {
    const id = `m${this.state.next.message}`;
    const kind = more.kind ?? 'inform';
    this.write({
      type: 'message.sent', by: from, data: {
        id, from, to, kind, plain, bodyRef: more.body ? `body-${id}` : null, replyTo: more.replyTo ?? null, ifNoAnswer: kind === 'question' ? 'go on' : null, hop: more.hop ?? 0,
      },
    }, more.body);
    return id;
  }

  post(agentId: string, plain: string): void {
    this.write({ type: 'board.posted', by: agentId, data: { id: `b${this.state.next.board}`, agentId, plain, detailRef: null, evidence: [] } });
  }

  step(agentId: string, { status = 'ok', tokens = 4_000, progress = true, tools = [], exitConfirmed = true, failure, notes }: Step = {}): void {
    const id = `s${this.state.next.step}`;
    this.write({ type: 'step.started', by: 'program', data: { id, agentId, n: this.state.agents[agentId]!.steps + 1, promptRef: `prompt-${id}`, read: [...this.state.agents[agentId]!.unread] } });
    this.write({
      type: 'step.ended', by: 'program', data: {
        id, agentId, status, usage: tokens === null ? null : { input: tokens, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 }, usd: 0, basis: 'simulated', ms: 1_000,
        exitConfirmed, failure: failure ? { kind: failure, message: failure } : null, said: null, notesRef: null, outputRef: tokens === null ? null : `output-${id}`, tools, progress,
      },
    }, notes);
  }

  wait(id: string, reason: NonNullable<AgentRow['wait']>['for'], until: number | null = null): void {
    this.write({ type: 'agent.status', by: 'program', data: { id, status: 'waiting', wait: { for: reason, until: until === null ? null : new Date(this.now + until * 60_000).toISOString() } } });
  }

  end(id: string, status: 'done' | 'failed' | 'stopped' = 'done'): void {
    this.write({ type: 'agent.status', by: 'program', data: { id, status } });
  }

  report(agentId: string, result: string, { facts, ...more }: Partial<Omit<ReportRow, 'facts'>> & { facts?: Partial<HostFacts> } = {}): void {
    const report: ReportRow = {
      outcome: 'completed', plain: result.split(/(?<=[.。])/)[0]!, ref: `result-${agentId}`, verdict: 'none', claims: [], failures: [], decisions: [], open: [], gate: [], ...more,
      facts: { ...FACTS, ...facts },
    };
    this.write({ type: 'report.filed', by: agentId, data: { agentId, report } }, result);
  }

  refuse(agentId: string, op: string, target: string, kind: 'protected' | 'grant' | 'claimed' | 'owner-no'): void {
    this.write({ type: 'refusal.recorded', by: 'program', data: { id: `x${this.state.next.refusal}`, agentId, op, target, class: kind, text: `${op} ${target}` } });
  }

  offer(agentId: string, title: string, files: string[]): string {
    const id = `c${this.state.next.candidate}`;
    this.write({ type: 'candidate.made', by: 'program', data: { id, agentId, title, commit: `commit-${id}`, files } });
    return id;
  }
}
