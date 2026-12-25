/** A mission in memory for tests of prompts, gate and digest: events go through the real reducer, texts into a map. */
import { createHash } from 'node:crypto';
import type { Blobs } from '../src/fleet/contracts.js';
import { openingEvents, type MissionOrder } from '../src/fleet/opening.js';
import { applyEvent, emptyMission } from '../src/fleet/state.js';
import {
  DEFAULT_LIMITS, type AgentRow, type FleetEvent, type FleetEventInput, type HostFacts, type MissionState, type ReportRow, type Seat,
} from '../src/fleet/types.js';

export const START = Date.parse('2026-12-25T08:00:00.000Z');
const seat = (runner: Seat['runner'] = 'scripted'): Seat => ({ runner, model: 'm', effort: 'high', family: 'f' });

export function memoryBlobs(): Blobs {
  const texts = new Map<string, string>();
  return {
    async put(text) {
      const ref = createHash('sha256').update(text).digest('hex');
      texts.set(ref, text);
      return ref;
    },
    async get(ref) {
      const text = texts.get(ref);
      if (text === undefined) throw new Error(`no text ${ref}`);
      return text;
    },
  };
}

export const noFacts: HostFacts = {
  steps: 1, tokens: 1000, files: [], commit: null, receiptId: null, verdict: null, filesRead: null, refusals: 0, toolFailures: 0,
  children: { done: 0, failed: 0, stopped: 0 },
};
export const reportOf = (over: Partial<ReportRow> = {}): ReportRow => ({
  outcome: 'completed', plain: '', ref: null, verdict: 'none', claims: [], failures: [], decisions: [], open: [], facts: noFacts, gate: [], ...over,
});

export class TestMission {
  readonly state: MissionState = emptyMission('mission-1');
  readonly blobs = memoryBlobs();
  /** Every event is one minute after the one before. */
  now = START;
  private seq = 0;

  static async open(over: Partial<MissionOrder> = {}, runner: Seat['runner'] = 'scripted'): Promise<TestMission> {
    const mission = new TestMission();
    const order: MissionOrder = {
      title: 'Bank import', request: 'Please add an import for bank files.', language: 'en',
      workspace: { id: 'w', label: 'expenses', path: 'F:/x', base: 'abc', branch: 'main', trunk: null, tip: null },
      checks: ['npm test'], review: 'none', web: false, reader: null, limits: DEFAULT_LIMITS, simulated: true,
      profile: { lead: seat(runner), manager: seat(runner), worker: seat(runner), checker: seat(runner) }, ...over,
    };
    for (const event of openingEvents(order, { request: { ref: null, hash: 'h' }, brief: await mission.blobs.put(order.request) })) mission.apply(event);
    return mission;
  }

  apply(input: FleetEventInput): void {
    this.seq += 1;
    this.now += 60_000;
    applyEvent(this.state, { ...input, seq: this.seq, at: new Date(this.now).toISOString() } as FleetEvent);
  }

  async agent(parentId: string, over: Partial<Pick<AgentRow, 'role' | 'title' | 'goal' | 'added' | 'after' | 'checks' | 'grant' | 'seat'>> & { brief?: string } = {}): Promise<string> {
    const { brief, ...rest } = over;
    const parent = this.state.agents[parentId]!;
    const id = `a${this.state.next.agent}`;
    this.apply({
      type: 'agent.created', by: parentId, data: {
        id, parentId, place: `${parent.children.length + 1}`, depth: parent.depth + 1, role: 'worker', title: `Task ${id}`, goal: `Goal of ${id}`, added: [], after: [], checks: null,
        seat: parent.seat, grant: { write: false, paths: [], web: false, depth: 0, agents: 0, tokens: 100_000, usd: null }, ...rest,
        briefRef: await this.blobs.put(brief ?? `# Task ${id}\n\nGoal of ${id}`),
      },
    });
    return id;
  }

  async mail(from: string, to: string, plain: string, over: { body?: string; kind?: 'question' | 'answer' | 'inform' | 'dispute'; replyTo?: string; ifNoAnswer?: string } = {}): Promise<string> {
    const id = `m${this.state.next.message}`;
    this.apply({
      type: 'message.sent', by: from, data: {
        id, from, to, kind: over.kind ?? 'inform', plain, bodyRef: over.body === undefined ? null : await this.blobs.put(over.body),
        replyTo: over.replyTo ?? null, ifNoAnswer: over.ifNoAnswer ?? null, hop: 0,
      },
    });
    return id;
  }

  async finish(id: string, over: Partial<ReportRow> & { result?: string } = {}): Promise<void> {
    const { result, ...report } = over;
    this.apply({ type: 'report.filed', by: id, data: { agentId: id, report: reportOf({ plain: `${id} is finished.`, ref: result === undefined ? null : await this.blobs.put(result), ...report }) } });
    this.apply({ type: 'agent.status', by: 'program', data: { id, status: 'done' } });
  }

  candidate(agentId: string, files: string[], change: Omit<Extract<FleetEventInput, { type: 'candidate.state' }>['data'], 'id'>): string {
    const id = `c${this.state.next.candidate}`;
    this.apply({ type: 'candidate.made', by: agentId, data: { id, agentId, title: 'x', commit: `commit-${id}`, files } });
    this.apply({ type: 'candidate.state', by: 'program', data: { id, ...change } });
    return id;
  }

  step(agentId: string, read: string[] = [], notesRef: string | null = null, notices?: number): void {
    const id = `s${this.state.next.step}`;
    this.apply({ type: 'step.started', by: 'program', data: { id, agentId, n: this.state.agents[agentId]!.steps + 1, promptRef: 'p', read, notices } });
    this.apply({
      type: 'step.ended', by: agentId, data: {
        id, agentId, status: 'ok', usage: { input: 1000, cachedInput: 0, cacheWrite: 0, output: 200, reasoning: 0 }, usd: 0.01, basis: 'simulated', ms: 5, exitConfirmed: true,
        failure: null, said: 'Did something.', notesRef, outputRef: null, tools: [], progress: true,
      },
    });
    this.apply({ type: 'agent.status', by: 'program', data: { id: agentId, status: 'ready' } });
  }
}
