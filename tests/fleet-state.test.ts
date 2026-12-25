import assert from 'node:assert/strict';
import test from 'node:test';
import { openingEvents, type MissionOrder } from '../src/fleet/opening.js';
import type { DelegateItem } from '../src/fleet/output.js';
import { overlaps, planDelegation } from '../src/fleet/policy.js';
import { applyEvent, branchOf, emptyMission, ended, left, livingChildren, subtree, summarize, workedMs } from '../src/fleet/state.js';
import { DEFAULT_LIMITS, KEEP, type AgentRow, type FleetEvent, type FleetEventInput, type Limits, type MissionState } from '../src/fleet/types.js';

const seat = { runner: 'scripted', model: 'none', effort: 'low', family: 'none' } as const;

const order = (limits: Partial<Limits> = {}): MissionOrder => ({
  title: 'A mission', request: 'Make it better', language: 'en', checks: ['npm test'], review: 'none', web: true, reader: null, simulated: true,
  workspace: { id: 'w1', label: 'Project', path: 'F:/project', base: 'abc', branch: 'main', trunk: null, tip: null },
  profile: { lead: seat, manager: seat, worker: seat, checker: seat }, limits: { ...DEFAULT_LIMITS, ...limits },
});

/** A mission with only its lead, a1. Every event is frozen, because the log still holds it after it was applied. */
class Mission {
  readonly state: MissionState = emptyMission('m-1');
  readonly events: FleetEvent[] = [];
  now = Date.parse('2026-12-25T08:00:00.000Z');

  constructor(limits: Partial<Limits> = {}) {
    for (const input of openingEvents(order(limits), { request: { ref: null, hash: 'h' }, brief: 'b' })) this.add(input);
  }

  add(input: FleetEventInput): void {
    const event = frozen({ ...input, seq: this.events.length + 1, at: new Date(this.now).toISOString() } as FleetEvent);
    this.events.push(event);
    applyEvent(this.state, event);
  }

  agent(id: string): AgentRow { return this.state.agents[id]!; }

  /** Creates agents the way the engine does and gives back their ids. */
  hire(parentId: string, ...items: Partial<DelegateItem>[]): string[] {
    const { accepted, refused } = planDelegation(this.state, parentId, items.map((item, index) => wish({ key: `k${index}`, goal: `Task ${index}`, ...item })));
    assert.deepEqual(refused, []);
    this.create(accepted);
    return accepted.map(plan => plan.data.id);
  }

  create(plans: ReturnType<typeof planDelegation>['accepted']): void {
    for (const { item, data } of plans) this.add({ type: 'agent.created', by: data.parentId!, data: { ...data, goal: item.goal, briefRef: 'b' } });
  }

  start(agentId: string, read: string[] = []): void {
    this.add({ type: 'step.started', by: 'program', data: { id: `s${this.state.next.step}`, agentId, n: this.agent(agentId).steps + 1, promptRef: 'p', read } });
  }

  finish(agentId: string, over: Partial<Extract<FleetEvent, { type: 'step.ended' }>['data']> = {}): void {
    this.add({
      type: 'step.ended', by: 'program', data: {
        id: `s${this.state.next.step - 1}`, agentId, status: 'ok', usage: null, usd: 0, basis: 'simulated', ms: 1, exitConfirmed: true, failure: null,
        said: null, notesRef: null, outputRef: null, tools: [], progress: true, ...over,
      },
    });
  }

  spend(agentId: string, tokens: number, usd = 0): void {
    this.start(agentId);
    this.finish(agentId, { usage: { input: tokens, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 }, usd });
  }

  status(id: string, status: AgentRow['status']): void {
    this.add({ type: 'agent.status', by: 'program', data: { id, status } });
  }

  write(from: string, to: string, over: Partial<Extract<FleetEvent, { type: 'message.sent' }>['data']> = {}): string {
    const id = `m${this.state.next.message}`;
    this.add({ type: 'message.sent', by: from, data: { id, from, to, kind: 'inform', plain: 'Hello', bodyRef: null, replyTo: null, ifNoAnswer: null, hop: 0, ...over } });
    return id;
  }
}

const wish = (over: Partial<DelegateItem>): DelegateItem => ({
  key: 'k', title: 'A piece', goal: 'Do it', role: 'worker', write: false, paths: [], doneWhen: [], added: [], after: [], share: 0, ...over,
});

function frozen<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
}

/** The same small numbers in every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = state + 0x6d2b79f5 | 0;
    let mixed = Math.imul(state ^ state >>> 15, 1 | state);
    mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
    return ((mixed ^ mixed >>> 14) >>> 0) / 2 ** 32;
  };
}

test('the same events give the same state, also in a clone and after JSON', () => {
  const mission = new Mission();
  const [manager, worker] = mission.hire('a1', { role: 'manager', write: true, paths: ['src'] }, { write: true, paths: ['docs'], after: ['k0'] }) as [string, string];
  mission.write('a1', manager, { kind: 'question', ifNoAnswer: 'I go on' });
  mission.start(manager, ['m1']);
  mission.add({ type: 'agent.notice', by: 'program', data: { id: manager, notice: { kind: 'budget', text: 'Half is gone' } } });
  mission.finish(manager, { usage: { input: 900, cachedInput: 100, cacheWrite: 0, output: 100, reasoning: 50 }, usd: 0.1, said: 'Looked around', notesRef: 'n1' });
  mission.add({ type: 'agent.status', by: 'program', data: { id: manager, status: 'waiting', wait: { for: 'mail', until: null } } });
  mission.add({ type: 'mission.limits', by: 'owner', data: { limits: { tokens: 6_000_000, usd: undefined } } });
  mission.add({ type: 'mission.workspace', by: 'program', data: { tip: 'def', trunk: undefined } });
  mission.add({ type: 'rule.added', by: 'owner', data: { id: 'r1', text: 'Leave the API as it is', origin: { kind: 'owner', quote: 'Leave the API as it is' }, scope: null, expiresAt: null } });
  mission.add({ type: 'rule.ended', by: 'owner', data: { id: 'r1', status: 'revoked' } });
  mission.add({ type: 'alert.raised', by: 'program', data: { id: 'al1', kind: 'jargon', level: 'look', agentIds: [manager], args: { term: 'zorp' }, cause: [3], key: 'jargon:zorp', by: 'program', quote: null } });
  mission.add({ type: 'alert.again', by: 'program', data: { id: 'al1', agentIds: [manager, worker], cause: [4] } });
  mission.add({ type: 'ticket.opened', by: manager, data: { id: 't1', kind: 'question', agentId: manager, question: 'Which one?', options: ['a', 'b'], ifNoAnswer: 'a', until: null, blocking: true, about: null } });
  mission.add({ type: 'ticket.answered', by: 'owner', data: { id: 't1', answer: 'b', by: 'owner' } });
  mission.add({ type: 'candidate.made', by: worker, data: { id: 'c1', agentId: worker, title: 'Docs', commit: '1', files: ['docs/a.md'] } });
  mission.add({ type: 'candidate.state', by: 'program', data: { id: 'c1', state: 'landed', landed: '2', receiptId: undefined, verdict: 'passed' } });
  mission.add({ type: 'runner.paused', by: 'program', data: { key: 'api|google', runner: 'api', family: 'google', model: null, until: null, reason: 'No key' } });
  mission.status(worker, 'stopped');

  let cloned = emptyMission('m-1');
  let reread = emptyMission('m-1');
  for (const event of mission.events) {
    cloned = structuredClone(cloned);
    applyEvent(cloned, event);
    reread = JSON.parse(JSON.stringify(reread)) as MissionState;
    applyEvent(reread, JSON.parse(JSON.stringify(event)) as FleetEvent);
  }
  assert.deepEqual(cloned, mission.state);
  assert.deepEqual(reread, mission.state);

  const { state } = mission;
  assert.equal(state.agents[manager]!.wait?.for, 'mail');
  assert.equal(state.agents[manager]!.spent.tokens, 1_000, 'cached input and reasoning are parts of input and output');
  assert.equal(state.limits.usd, null);
  assert.equal(state.workspace?.trunk, null);
  assert.deepEqual(state.alerts['al1']!.agentIds, [manager, worker]);
  assert.equal(state.tickets['t1']!.answer, 'b');
  assert.equal(state.candidates['c1']!.receiptId, null);
  assert.equal(state.totals.landed, 1);
  assert.deepEqual(state.pauses, { 'api|google': { runner: 'api', family: 'google', model: null, until: null, reason: 'No key' } });
});

test('an event of a later version, a second agent with the same id and a word like __proto__ do no harm', () => {
  const { state, events } = new Mission();
  const before = structuredClone(state);
  applyEvent(state, { type: 'mission.renamed', by: 'program', data: {}, seq: 9, at: state.updatedAt } as unknown as FleetEvent);
  assert.throws(() => applyEvent(state, { ...events[1]!, at: '2026-12-25T09:00:00.000Z' }), /already/);
  assert.deepEqual(state, before);
  applyEvent(state, { type: 'term.added', by: 'a1', data: { term: '__proto__', meaning: 'A trap', agentId: 'a1' }, seq: 10, at: state.updatedAt });
  assert.deepEqual(Object.values(structuredClone(state).terms).map(row => row.meaning), ['A trap']);
  assert.equal(Object.getPrototypeOf(state.terms), Object.prototype);
});

test('what a child does not use comes back when it ends', () => {
  const mission = new Mission({ tokens: 1_000_000, usd: 10, agents: 50 });
  const [manager] = mission.hire('a1', { role: 'manager' }) as [string];
  assert.deepEqual(left(mission.state, 'a1'), { tokens: 200_000, usd: 2, agents: 9 + 1 });
  assert.deepEqual(left(mission.state, manager), { tokens: 800_000, usd: 8, agents: 38 });

  const [worker] = mission.hire(manager, {}) as [string];
  mission.spend(worker, 30_000, 0.3);
  mission.status(worker, 'done');
  assert.deepEqual(left(mission.state, worker), { tokens: 0, usd: 0, agents: 0 });
  assert.deepEqual(left(mission.state, manager), { tokens: 770_000, usd: 7.7, agents: 37 });

  mission.status(manager, 'failed');
  assert.deepEqual(left(mission.state, 'a1'), { tokens: 970_000, usd: 9.7, agents: 47 }, 'two agents were used, the rest may be created again');
  mission.status(manager, 'ready');
  assert.equal(mission.agent(manager).status, 'failed', 'the end is final: its budget may be spent already');
});

test('a parent that ends before its child, a step that costs too much and a late bill still add up', () => {
  const mission = new Mission({ tokens: 1_000_000 });
  const [manager] = mission.hire('a1', { role: 'manager' }) as [string];
  const [worker] = mission.hire(manager, {}) as [string];
  mission.status(manager, 'failed');
  assert.equal(left(mission.state, 'a1').tokens, 1_000_000 - 640_000, 'the child still holds its part');
  mission.status(worker, 'stopped');
  assert.equal(left(mission.state, 'a1').tokens, 1_000_000);
  mission.finish(worker, { status: 'cancelled', usage: { input: 5_000, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 } });
  assert.equal(left(mission.state, 'a1').tokens, 995_000);

  const [second] = mission.hire('a1', {}) as [string];
  assert.equal(left(mission.state, second).tokens, 796_000);
  mission.spend(second, 800_000);
  assert.equal(left(mission.state, second).tokens, 0);
  assert.equal(left(mission.state, 'a1').tokens, 195_000, 'the one above pays what went beyond the grant');
});

test('a reading counts its lines when it has ended well, moves on only then, and the lead pays for it either way', () => {
  const mission = new Mission({ tokens: 1_000_000, usd: 10 });
  const start = (from: number, to: number, lines: number, omitted: number) =>
    mission.add({ type: 'reading.started', by: 'program', data: { id: `reading-${mission.state.next.reading}`, from, to, lines, left: omitted, promptRef: 'p' } });
  const end = (over: Partial<Extract<FleetEvent, { type: 'reading.ended' }>['data']>) => mission.add({
    type: 'reading.ended', by: 'program', data: {
      id: mission.state.reading.open!.id, status: 'ok', usage: { input: 900, cachedInput: 0, cacheWrite: 0, output: 100, reasoning: 0 }, usd: 0.5, basis: 'simulated', ms: 1, exitConfirmed: true,
      failure: null, found: 0, refused: 0, outputRef: null, ...over,
    },
  });
  start(0, 40, 30, 2);
  assert.deepEqual([mission.state.reading.open!.to, mission.state.reading.lines], [40, 0], 'nobody knows yet how it ends');
  end({ status: 'failed', failure: { kind: 'invalid_output', message: '' } });
  assert.deepEqual(mission.state.reading, { open: null, to: 0, times: 1, failed: 1, lines: 0, left: 0, found: 0, refused: 0, tokens: 1_000, usd: 0.5 });
  start(0, 50, 35, 3);
  end({ found: 2, refused: 1 });
  start(50, 90, 0, 12);
  end({ usage: null, usd: 0, basis: 'registry_estimate' });
  assert.deepEqual(mission.state.reading, { open: null, to: 90, times: 2, failed: 1, lines: 35, left: 15, found: 2, refused: 1, tokens: 2_000, usd: 1 });
  assert.deepEqual([mission.state.totals.tokens, mission.state.totals.usdKnown], [2_000, true]);
  assert.deepEqual(left(mission.state, 'a1'), { tokens: 998_000, usd: 9, agents: left(mission.state, 'a1').agents });
});

test('raised limits reach the lead once, and nobody is granted more than there is', () => {
  const mission = new Mission({ tokens: 100_000, usd: null, agents: 10 });
  mission.add({ type: 'mission.limits', by: 'owner', data: { limits: { tokens: 300_000, usd: 5, agents: 20, depth: 4 } } });
  mission.add({ type: 'agent.granted', by: 'owner', data: { id: 'a1', tokens: 200_000, usd: 5, agents: 10 } });
  assert.deepEqual(left(mission.state, 'a1'), { tokens: 300_000, usd: 5, agents: 19 });
  assert.equal(mission.agent('a1').grant.depth, 4);

  const [worker] = mission.hire('a1', { share: 0.2 }) as [string];
  mission.add({ type: 'agent.granted', by: 'program', data: { id: worker, tokens: 10_000, usd: 0.5, agents: 0 } });
  assert.deepEqual([left(mission.state, worker), left(mission.state, 'a1')], [{ tokens: 70_000, usd: 1.5, agents: 0 }, { tokens: 230_000, usd: 3.5, agents: 18 }]);
  mission.add({ type: 'agent.granted', by: 'program', data: { id: worker, tokens: 9_000_000, usd: 900, agents: 0 } });
  assert.deepEqual([left(mission.state, worker), left(mission.state, 'a1')], [{ tokens: 300_000, usd: 5, agents: 0 }, { tokens: 0, usd: 0, agents: 18 }]);
});

test('a limit in money that comes later also holds for agents that began without one', () => {
  const mission = new Mission({ usd: null });
  const [worker] = mission.hire('a1', {}) as [string];
  assert.equal(left(mission.state, worker).usd, null);
  mission.spend(worker, 1_000, 0.75);
  mission.add({ type: 'mission.limits', by: 'owner', data: { limits: { usd: 2 } } });
  assert.equal(left(mission.state, worker).usd, 1.25);
  mission.spend(worker, 1_000, 0.5);
  assert.equal(left(mission.state, worker).usd, 0.75);
});

test('no tree creates money, agents or rights, whatever happens in it', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = seeded(seed);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const mission = new Mission({ tokens: pick([300_000, 5_000_000, 90_000_000]), usd: pick([null, 1, 200]), agents: pick([6, 60, 300]), children: 8, depth: pick([1, 3, 5]) });
    const { state } = mission;
    for (let turn = 0; turn < 300; turn += 1) {
      const living = Object.values(state.agents).filter(agent => !ended(agent));
      if (!living.length) break;
      const { id } = pick(living);
      const action = random();
      if (action < 0.6) {
        const items = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, index) => wish({
          key: `k${index}`, goal: `Task ${turn}.${index}`, role: pick(['manager', 'manager', 'worker', 'checker']), write: random() < 0.5,
          paths: [pick(['.', 'src', 'src', 'src/a', 'src/a/x', 'SRC/B', 'docs', 'docs/en', '../out', 'C:/x', 'src/a/../../..'])],
          after: random() < 0.5 ? [pick(['k0', 'k1', ...state.agents[id]!.children])] : [], share: pick([0, 0, 0.3, 0.9, 7, -1]),
        }));
        mission.create(planDelegation(state, id, items).accepted);
      } else if (action < 0.85) {
        const budget = left(state, id);
        const part = random() ** 4;
        mission.spend(id, Math.floor(part * budget.tokens), part * (budget.usd ?? 1));
      } else if (action < 0.9) {
        if (id !== 'a1') mission.status(id, pick(['done', 'failed', 'stopped']));
      } else {
        mission.add({ type: 'agent.granted', by: 'program', data: { id, tokens: Math.floor(random() * 1e6), usd: random() * 5, agents: Math.floor(random() * 5) } });
      }
      assertSound(state, `seed ${seed}, turn ${turn}`);
    }
  }
});

function assertSound(state: MissionState, where: string): void {
  const agents = Object.values(state.agents);
  const rest = agents.map(agent => left(state, agent.id));
  const sum = (numbers: number[]) => numbers.reduce((total, one) => total + one, 0);
  assert.equal(state.totals.tokens + sum(rest.map(one => one.tokens)), state.limits.tokens, `${where}: tokens`);
  assert.ok(agents.length + sum(rest.map(one => one.agents)) <= state.limits.agents, `${where}: agents`);
  if (state.limits.usd !== null) {
    const usd = state.totals.usd + sum(rest.map(one => one.usd!));
    assert.ok(Math.abs(usd - state.limits.usd) < 1e-6, `${where}: ${usd} dollars`);
  }
  for (const { grant, parentId, depth } of agents) {
    if (parentId === null) continue;
    const above = state.agents[parentId]!;
    assert.ok(depth <= state.limits.depth && grant.depth < above.grant.depth && grant.agents < above.grant.agents, `${where}: levels and agents`);
    assert.ok(grant.tokens <= above.grant.tokens && (above.grant.usd === null || grant.usd! <= above.grant.usd), `${where}: budget`);
    assert.ok((!grant.write || above.grant.write) && (!grant.web || above.grant.web), `${where}: rights`);
    assert.ok(grant.paths.every(name => above.grant.paths.some(claim => claim === '.' || `${name}/`.toLowerCase().startsWith(`${claim}/`.toLowerCase()))), `${where}: ${grant.paths}`);
  }
  const writers = agents.filter(agent => agent.grant.write && !ended(agent));
  for (const [index, one] of writers.entries()) {
    for (const other of writers.slice(index + 1)) {
      if (overlaps(one.grant.paths, other.grant.paths)) assert.ok(inTurn(state, one, other), `${where}: ${one.id} and ${other.id} write the same files`);
    }
  }
}

/** One is above the other, or the crew of one has ended before that of the other starts. */
function inTurn(state: MissionState, one: AgentRow, other: AgentRow): boolean {
  const upTo = (agent: AgentRow): AgentRow[] => agent.parentId === null ? [agent] : [...upTo(state.agents[agent.parentId]!), agent];
  const [left, right] = [upTo(one), upTo(other)];
  const fork = left.findIndex((agent, index) => agent !== right[index]);
  const [a, b] = [left[fork], right[fork]];
  if (!a || !b) return true;
  const waits = (late: AgentRow, early: AgentRow): boolean => late.after.some(id => id === early.id || waits(state.agents[id]!, early));
  return waits(a, b) || waits(b, a);
}

test('mail and notices are gone after a good step and come again after a bad one', () => {
  const mission = new Mission();
  const [worker] = mission.hire('a1', {}) as [string];
  const agent = mission.agent(worker);
  const notice = (text: string) => mission.add({ type: 'agent.notice', by: 'program', data: { id: worker, notice: { kind: 'returned', text } } });
  const first = mission.write('a1', worker);
  notice('The tests failed');
  mission.start(worker, [first]);
  const second = mission.write('a1', worker);
  notice('More time');
  mission.finish(worker, { status: 'failed', failure: { kind: 'rate_limited', message: '' } });
  assert.deepEqual([agent.unread, agent.notices.map(one => one.text)], [[first, second], ['The tests failed', 'More time']]);
  assert.ok(mission.state.messages.every(row => !row.read));

  mission.start(worker, [first, second]);
  const third = mission.write('a1', worker);
  notice('Late');
  mission.finish(worker);
  assert.deepEqual([agent.unread, agent.notices], [[third], [{ kind: 'returned', text: 'Late' }]]);

  // The program ended in the middle of a step: there is no step.ended.
  mission.start(worker, [third]);
  mission.status(worker, 'ready');
  assert.deepEqual([agent.unread, agent.notices], [[third], [{ kind: 'returned', text: 'Late' }]]);
  assert.equal(mission.state.messages.at(-1)!.read, false);
});

test('a step counts for the agent unless the runner refused it or a person cancelled it', () => {
  const mission = new Mission();
  const agent = mission.agent('a1');
  const failed = (kind: string) => {
    mission.start('a1');
    mission.finish('a1', { status: 'failed', failure: { kind, message: '' }, usd: null, progress: false });
  };
  mission.start('a1');
  assert.equal(agent.status, 'running');
  mission.finish('a1', { notesRef: 'n1', said: 'One' });
  assert.equal(agent.status, 'running', 'the engine says what comes next');
  failed('auth_failed');
  assert.deepEqual([agent.spent.steps, agent.misses, agent.idle, mission.state.totals.usdKnown], [1, 0, 0, true], 'nothing was sent, so nothing is unknown');
  failed('invalid_output');
  failed('timeout');
  assert.deepEqual([agent.steps, agent.spent.steps, agent.misses, agent.idle, agent.notesRef, mission.state.totals.usdKnown], [4, 3, 2, 2, 'n1', false]);
  mission.start('a1');
  mission.finish('a1', { status: 'cancelled' });
  mission.start('a1');
  mission.finish('a1');
  assert.deepEqual([agent.steps, agent.spent.steps, agent.misses, agent.idle, agent.notesRef, agent.said], [6, 4, 0, 0, null, 'One']);
  assert.deepEqual([mission.state.totals.steps, mission.state.totals.failedSteps], [6, 3]);
});

test('an agent starts when those before it are done, and the times are those of the events', () => {
  const mission = new Mission();
  const [early, late] = mission.hire('a1', { key: 'a' }, { key: 'b', after: ['a'] }) as [string, string];
  assert.equal(mission.agent(early).status, 'ready');
  assert.deepEqual(mission.agent(late).wait, { for: 'siblings', since: '2026-12-25T08:00:00.000Z', until: null });
  mission.status(early, 'done');
  const [after] = mission.hire('a1', { goal: 'Later', after: [early] }) as [string];
  assert.equal(mission.agent(after).status, 'ready');

  mission.start(after);
  mission.now += 60_000;
  mission.add({ type: 'mission.status', by: 'owner', data: { status: 'paused', why: 'owner' } });
  mission.now += 60_000;
  mission.add({ type: 'mission.status', by: 'owner', data: { status: 'running', why: null } });
  mission.now += 30_000;
  mission.add({ type: 'agent.notice', by: 'program', data: { id: late, notice: { kind: 'child', text: '' } } });
  mission.now += 9 * 3_600_000;
  mission.add({ type: 'mission.status', by: 'program', data: { status: 'interrupted', why: null } });
  assert.equal(mission.state.activeMs, 90_000, 'neither the pause nor the night in which the program was off');
  assert.equal(mission.state.totals.lastOwnerAt, '2026-12-25T08:02:00.000Z');
});

test('only the time in which a step, a reading or the checks of a change run is time at work', () => {
  const mission = new Mission();
  const [worker] = mission.hire('a1', { write: true, paths: ['src'] }) as [string];
  const { state } = mission;
  const later = (minutes: number) => { mission.now += minutes * 60_000; return workedMs(state, mission.now) / 60_000; };
  assert.equal(later(60), 0, 'everybody waits for the person');
  mission.start(worker);
  assert.equal(later(2), 2);
  mission.start('a1');
  mission.finish('a1');
  assert.equal(later(3), 5, 'one of the two still runs');
  mission.finish(worker);
  assert.equal(later(30), 5);
  mission.add({ type: 'candidate.made', by: worker, data: { id: 'c1', agentId: worker, title: 'x', commit: '1', files: [] } });
  mission.add({ type: 'candidate.state', by: 'program', data: { id: 'c1', state: 'testing' } });
  assert.equal(later(4), 9, 'the checks run');
  mission.add({ type: 'candidate.state', by: 'program', data: { id: 'c1', state: 'held', why: 'conflict' } });
  assert.equal(later(500), 9, 'a change that waits for an answer is not work');
  mission.add({ type: 'reading.started', by: 'program', data: { id: 'r1', from: 1, to: 2, lines: 1, left: 0, promptRef: 'p' } });
  assert.equal(later(1), 10);
  mission.add({ type: 'mission.status', by: 'program', data: { status: 'interrupted', why: null } });
  assert.equal(state.activeMs, 9 * 60_000, 'the program was off, so nobody knows when the reading ended');
});

test('while the mission stands still so does the time for a question, however often it stops', () => {
  const mission = new Mission();
  const [asker, other] = mission.hire('a1', {}, { goal: 'Two' }) as [string, string];
  const { state } = mission;
  const clock = (at: string) => { mission.now = Date.parse(`2026-12-25T${at}:00.000Z`); };
  const until = (id: string) => state.tickets[id]!.until?.slice(11, 16);
  const ask = (id: string, agentId: string, end: string, ifNoAnswer: string | null = 'a') => {
    const at = `2026-12-25T${end}:00.000Z`;
    mission.add({ type: 'ticket.opened', by: agentId, data: { id, kind: 'question', agentId, question: '?', options: [], ifNoAnswer, until: at, blocking: true, about: null } });
    mission.add({ type: 'agent.status', by: 'program', data: { id: agentId, status: 'waiting', wait: { for: 'owner', until: at } } });
  };
  const status = (status: 'paused' | 'interrupted' | 'running') => { mission.add({ type: 'mission.status', by: 'program', data: { status, why: null } }); };
  ask('t1', asker, '08:30');
  ask('t2', other, '08:40', null); // the pause of a model, which ends when it ends
  clock('08:05');
  status('paused');
  const asked = state.tickets.t1;
  clock('08:20');
  ask('t3', 'a1', '08:50'); // a last step asked something while nothing new started
  clock('09:00');
  status('interrupted');
  clock('10:05');
  status('running');
  assert.deepEqual([until('t1'), until('t2'), until('t3'), state.stoodSince], ['10:30', '08:40', '10:35', null]);
  assert.deepEqual([asker, other, 'a1'].map(id => mission.agent(id).wait!.until!.slice(11, 16)), ['10:30', '08:40', '10:35']);
  assert.notEqual(state.tickets.t1, asked, 'the page compares rows');
  clock('10:10');
  mission.write(asker, 'a1');
  clock('12:10'); // the program was off since the last line, and only the next start says so
  status('interrupted');
  status('running');
  assert.equal(until('t1'), '12:30');
});

test('a landed change counts until it is taken back, and a returned one counts for its author', () => {
  const mission = new Mission();
  const [worker] = mission.hire('a1', { write: true, paths: ['src'] }) as [string];
  mission.add({ type: 'candidate.made', by: worker, data: { id: 'c1', agentId: worker, title: 'x', commit: '1', files: [] } });
  const move = (state: 'queued' | 'testing' | 'returned' | 'landed' | 'taken-back', why?: 'checks') => mission.add({ type: 'candidate.state', by: 'program', data: { id: 'c1', state, ...(why && { why }) } });
  assert.equal(mission.state.candidates['c1']!.state, 'queued');
  move('testing');
  move('returned', 'checks');
  move('returned', 'checks');
  assert.deepEqual([mission.agent(worker).returns, mission.state.totals.returned, mission.state.candidates['c1']!.why], [1, 1, 'checks']);
  move('landed');
  assert.deepEqual([mission.state.totals.landed, mission.state.candidates['c1']!.why], [1, null]);
  move('taken-back');
  assert.equal(mission.state.totals.landed, 0);
});

test('long lists lose their oldest rows, but never unread mail, an open question or an open alert', () => {
  const mission = new Mission({ messages: 500 });
  const [reader, other] = mission.hire('a1', { goal: 'Read' }, { goal: 'Other' }) as [string, string];
  const { state } = mission;
  const question = mission.write(other, 'a1', { kind: 'question', ifNoAnswer: 'I guess' });
  mission.start('a1', [question]);
  mission.finish('a1');
  const unread = Array.from({ length: KEEP.messages + 200 }, () => mission.write('a1', reader));
  assert.deepEqual(state.messages.map(row => row.id), [question, ...unread]);
  mission.start(reader, unread);
  for (let index = 0; index < 60; index += 1) mission.write('a1', other);
  assert.ok(unread.every(id => state.messages.some(row => row.id === id)), 'a step that still runs may have to see its mail again');
  mission.finish(reader);
  for (let index = 0; index < 60; index += 1) mission.write('a1', other);
  assert.ok(state.messages.length <= KEEP.messages);
  assert.equal(state.messages[0]!.id, question, 'the asker still waits for the answer');
  mission.write('a1', other, { kind: 'answer', replyTo: question });
  for (let index = 0; index < 100; index += 1) mission.write(other, 'owner');
  assert.ok(!state.messages.some(row => row.id === question));
  assert.ok(state.messages.length <= KEEP.messages);
  assert.equal(state.totals.messages, state.next.message - 1);

  for (let index = 1; index <= 400; index += 1) {
    mission.add({ type: 'alert.raised', by: 'program', data: { id: `al${index}`, kind: 'jargon', level: index <= 20 ? 'act' : 'note', agentIds: [], args: {}, cause: [], key: `k${index}`, by: 'program', quote: null } });
    mission.add({ type: 'board.posted', by: reader, data: { id: `b${index}`, agentId: reader, plain: '', detailRef: null, evidence: [] } });
    mission.add({ type: 'refusal.recorded', by: 'program', data: { id: `r${index}`, agentId: reader, op: 'write', target: 'x', class: 'grant', text: '' } });
    mission.add({ type: 'candidate.made', by: reader, data: { id: `c${index}`, agentId: reader, title: '', commit: '', files: [] } });
  }
  assert.equal(Object.keys(state.alerts).length, KEEP.alerts);
  assert.ok(state.alerts['al20'] && !state.alerts['al21']);
  assert.ok(state.board.length <= KEEP.board && state.refusals.length <= KEEP.refusals);
  assert.deepEqual([state.board.at(-1)!.id, state.refusals.at(-1)!.id, mission.agent(reader).refusals], ['b400', 'r400', 400]);
  assert.equal(Object.keys(state.candidates).length, 400);
});

test('what the person said, what landed and a warning that nobody has closed never leave the state; tries and remarks do', () => {
  const mission = new Mission({ messages: 500 });
  const [writer] = mission.hire('a1', { write: true, paths: ['src'] }) as [string];
  const { state } = mission;
  const word = mission.write('owner', 'a1', { plain: 'Keep the lights on.' });
  mission.start('a1', [word]);
  mission.finish('a1');
  for (let index = 0; index < KEEP.messages + 200; index += 1) mission.write('a1', 'owner');
  assert.equal(state.messages[0]!.id, word);
  assert.ok(state.messages.length <= KEEP.messages);

  const total = KEEP.candidates + 200;
  for (let index = 1; index <= total; index += 1) {
    mission.add({ type: 'candidate.made', by: writer, data: { id: `c${index}`, agentId: writer, title: '', commit: '', files: [] } });
    mission.add({ type: 'candidate.state', by: 'program', data: index % 2 ? { id: `c${index}`, state: 'landed' } : { id: `c${index}`, state: 'returned', why: 'checks' } });
  }
  const kept = Object.values(state.candidates);
  assert.deepEqual([kept.filter(row => row.state === 'landed').length, state.totals.landed, kept.length <= KEEP.candidates], [total / 2, total / 2, true]);

  for (let index = 1; index <= KEEP.alerts + 200; index += 1) {
    mission.add({ type: 'alert.raised', by: 'program', data: { id: `al${index}`, kind: 'jargon', level: index === 1 ? 'look' : 'note', agentIds: [], args: {}, cause: [], key: `k${index}`, by: 'reader', quote: null } });
  }
  assert.ok(state.alerts['al1'] && Object.keys(state.alerts).length <= KEEP.alerts);
});

test('a step reads the notices that stood in its prompt; the others come with the next one', () => {
  const mission = new Mission();
  const { state } = mission;
  const tell = (text: string) => { mission.add({ type: 'agent.notice', by: 'program', data: { id: 'a1', notice: { kind: 'child', text } } }); };
  const start = (notices?: number) => { mission.add({ type: 'step.started', by: 'program', data: { id: `s${state.next.step}`, agentId: 'a1', n: 1, promptRef: 'p', read: [], ...(notices === undefined ? {} : { notices }) } }); };
  for (const text of ['one', 'two', 'three']) tell(text);
  start(2);
  tell('four');
  mission.finish('a1');
  assert.deepEqual(mission.agent('a1').notices.map(({ text }) => text), ['three', 'four']);
  start(); // a log of an older version does not say how many
  mission.finish('a1');
  assert.deepEqual(mission.agent('a1').notices, []);
});

test('the tree: everybody below, the branch, the living children, the summary', () => {
  const mission = new Mission();
  const [manager, worker] = mission.hire('a1', { role: 'manager' }, { goal: 'Alone' }) as [string, string];
  const below = mission.hire(manager, { goal: 'One' }, { goal: 'Two' });
  const { state } = mission;
  assert.deepEqual(subtree(state, 'a1'), ['a1', manager, worker, ...below]);
  assert.deepEqual([subtree(state, manager), subtree(state, 'a99')], [[manager, ...below], []]);
  assert.deepEqual(['a1', worker, manager, below[0]!].map(id => branchOf(state, id)), ['a1', worker, manager, manager]);
  assert.deepEqual([mission.agent(manager).place, mission.agent(below[1]!).place], ['1', '1.2']);
  mission.status(below[0]!, 'done');
  mission.start(worker);
  assert.deepEqual(livingChildren(state, manager).map(row => row.id), [below[1]]);
  mission.add({ type: 'ticket.opened', by: 'program', data: { id: 't1', kind: 'final', agentId: null, question: '', options: [], ifNoAnswer: null, until: null, blocking: false, about: null } });
  const { agents, running, done, failed, tickets, alerts, title } = summarize(state);
  assert.deepEqual({ agents, running, done, failed, tickets, alerts, title }, { agents: 5, running: 1, done: 1, failed: 0, tickets: 1, alerts: 0, title: 'A mission' });
  assert.equal(summarize(state).usdKnown, true);
  mission.start(below[1]!);
  mission.finish(below[1]!, { usage: { input: 5, cachedInput: 0, cacheWrite: 0, output: 5, reasoning: 0 }, usd: 1, basis: 'unknown' });
  assert.equal(summarize(state).usdKnown, false, 'the list must not show an estimate as exact');
  assert.deepEqual([below[1]!, worker].map(id => mission.agent(id).usdKnown), [false, true]);
  assert.deepEqual([summarize(state).outcome, summarize(state).costsNothing], [null, true]);
  mission.add({ type: 'report.filed', by: 'a1', data: { agentId: 'a1', report: { outcome: 'partial', plain: 'Half of it.', ref: null, verdict: 'none', claims: [], failures: [], decisions: [], open: [], facts: { steps: 1, tokens: 0, files: [], commit: null, receiptId: null, verdict: null, filesRead: null, refusals: 0, toolFailures: 0, children: { done: 0, failed: 0, stopped: 0 } }, gate: [] } } });
  assert.equal(summarize(state).outcome, 'partial');
  assert.equal(summarize({ ...state, profile: { ...state.profile, checker: { ...seat, runner: 'codex' } } }).costsNothing, false, 'one of them is a real model');
});

test('2,000 agents and 60,000 events are applied quickly', () => {
  const mission = new Mission({ agents: 2_000, children: 16, tokens: 1_000_000_000 });
  const { state } = mission;
  const ids = ['a1'];
  const at = state.updatedAt;
  const events: FleetEvent[] = [];
  const add = (input: FleetEventInput) => events.push({ ...input, seq: events.length + 1, at } as FleetEvent);
  for (let number = 2; number <= 2_000; number += 1) {
    const parentId = ids[Math.floor((number - 2) / 12)]!;
    add({ type: 'agent.created', by: parentId, data: {
      id: `a${number}`, parentId, place: String(number), depth: 1, role: 'manager', title: 'x', goal: 'x', briefRef: 'b', added: [], seat, after: [], checks: null,
      grant: { write: false, paths: [], web: false, depth: 1, agents: 0, tokens: 20_000, usd: 1 },
    } });
    ids.push(`a${number}`);
  }
  for (let turn = 0; events.length < 60_000; turn += 1) {
    const agentId = ids[turn % ids.length]!;
    // Nobody ever reads half of the mail, so the list of messages grows far beyond its usual length.
    const sent = `m${turn + 1}`;
    add({ type: 'message.sent', by: agentId, data: { id: sent, from: agentId, to: ids[(turn * 7 + 1) % ids.length]!, kind: 'question', plain: 'x', bodyRef: null, replyTo: null, ifNoAnswer: null, hop: 0 } });
    add({ type: 'step.started', by: 'program', data: { id: `s${turn}`, agentId, n: 1, promptRef: 'p', read: turn % 2 ? [sent] : [] } });
    add({ type: 'step.ended', by: 'program', data: { id: `s${turn}`, agentId, status: 'ok', usage: { input: 100, cachedInput: 0, cacheWrite: 0, output: 10, reasoning: 0 }, usd: 0.001, basis: 'simulated', ms: 1, exitConfirmed: true, failure: null, said: 'x', notesRef: null, outputRef: null, tools: [], progress: true } });
    add({ type: 'agent.status', by: 'program', data: { id: agentId, status: 'waiting', wait: { for: 'mail', until: null } } });
    add({ type: 'refusal.recorded', by: 'program', data: { id: `r${turn}`, agentId, op: 'x', target: 'x', class: 'limit', text: '' } });
  }
  const began = performance.now();
  for (const event of events) applyEvent(state, event);
  const ms = performance.now() - began;
  assert.equal(state.order.length, 2_000);
  assert.ok(ms < 3_000, `${Math.round(ms)} ms`);
});
