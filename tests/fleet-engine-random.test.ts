/**
 * Missions by chance: strange answers, broken runners and folders, a person who presses every button, and a program that
 * is killed and started again. Nothing is expected of a single mission except what must hold for every one of them.
 * The seed in the message of a failure brings the same mission back: RANDOM_SEED=<seed>.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Landing } from '../src/fleet/contracts.js';
import { createMonitors } from '../src/fleet/monitors/index.js';
import type { StepOutput } from '../src/fleet/output.js';
import { isLine } from '../src/fleet/reading.js';
import { applyEvent, emptyMission, ended, livingChildren } from '../src/fleet/state.js';
import { OVER, type AgentRow, type CandidateRow } from '../src/fleet/types.js';
import { nextDeadline, openTickets } from '../src/fleet/waits.js';
import { done, failure, FakeWorkspace, openMission, question, result, task, writer, type MissionOptions, type Reads, type Script } from './fleet-engine-kit.js';

type Mission = Awaited<ReturnType<typeof openMission>>;
const TURNS = 60;
const FILES = [...Array.from({ length: 24 }, (_, index) => `f${index % 6}/g${index}`), 'f0', 'f1'];
const MOVING: readonly CandidateRow['state'][] = ['checking', 'queued', 'testing', 'held'];

function dice(seed: number) {
  const random = (): number => {
    seed = (seed + 0x6D2B79F5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { chance: (part: number) => random() < part, below: (most: number) => Math.floor(random() * most), pick: <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]! };
}

/** What must be true whenever a mission has come to rest. */
function assertSound({ state, log }: Mission, trunk: ReadonlySet<string>): void {
  const agents = Object.values(state.agents);
  const over = OVER.includes(state.status);
  const { reading } = state;
  assert.equal(agents.reduce((sum, row) => sum + row.spent.tokens, reading.tokens), state.totals.tokens, 'tokens of the agents, of the reader and of the mission');
  assert.equal(reading.open, null, 'a reading without an end');
  for (const row of agents) {
    const below = row.children.map(id => state.agents[id]!);
    const used = (child: AgentRow) => child.spent.tokens + child.given.tokens;
    // The lead pays for the reader too. A step can use more than was granted, and that counts as well.
    assert.equal(below.reduce((sum, child) => sum + (ended(child) ? used(child) : Math.max(used(child), child.grant.tokens)), row.parentId ? 0 : reading.tokens), row.given.tokens, `what ${row.id} has handed down`);
    assert.ok(!ended(row) || !livingChildren(state, row.id).length, `${row.id} has ended before its children`);
    assert.ok(!over || ended(row), `${row.id} is ${row.status} at the end`);
    assert.ok(row.spent.steps <= state.limits.steps, `${row.id} made ${row.spent.steps} steps of ${state.limits.steps}`);
  }
  const replayed = emptyMission(state.id);
  for (const event of log.events) applyEvent(replayed, structuredClone(event));
  assert.deepEqual(replayed, state, 'the events give the state');
  if (!over) return;
  if (state.reader) assert.equal(reading.lines + reading.left, log.events.filter(isLine).length, 'every line was read or is named as left out');
  const steps = new Set<string>();
  /** Steps that began while the mission wrapped up, and how often each agent made one that cost something. */
  const lastSteps = new Set<string>();
  const wrapUps = new Map<string, number>();
  let finishing = false;
  for (const event of log.events) {
    if (event.type === 'mission.status') finishing = event.data.status === 'finishing';
    if (event.type === 'step.started') steps.add(event.data.id);
    if (event.type === 'step.started' && finishing) lastSteps.add(event.data.id);
    if (event.type !== 'step.ended') continue;
    const { id, agentId, usage, status } = event.data;
    steps.delete(id);
    if (lastSteps.has(id) && usage && status !== 'cancelled') wrapUps.set(agentId, (wrapUps.get(agentId) ?? 0) + 1);
  }
  assert.ok(Math.max(0, ...wrapUps.values()) <= 2, 'nobody goes on for ever after "finish"');
  const candidates = Object.values(state.candidates);
  assert.deepEqual([...steps], [], 'steps without an end');
  // An alert may be left: it says what of the person or of an agent was never read or answered.
  assert.deepEqual(openTickets(state).filter(ticket => !['final', 'landing', 'alert'].includes(ticket.kind)), [], 'questions of a mission that is over');
  assert.deepEqual(candidates.filter(row => MOVING.includes(row.state)), [], 'changes on their way');
  assert.deepEqual(candidates.filter(row => row.state === 'landed').map(row => row.id).sort(), [...trunk].sort(), 'what the mission says has landed, and the trunk');
  assert.equal(state.totals.landed, trunk.size);
}

async function play(seed: number): Promise<Mission> {
  const { chance, below, pick } = dice(seed);
  /** Set after some time: from then on everybody does what is right, so that the mission can end. */
  let calm = false;
  let names = 0;
  const trunk = new Set<string>();
  const slow = async () => { for (let turns = below(12); turns; turns--) await new Promise(resolve => { setImmediate(resolve); }); };

  const script = (files: FakeWorkspace): Script => async ({ id, title, n, agent, state, request }) => {
    await slow();
    if (request.signal.aborted) return failure('cancelled');
    if (!calm && title !== 'Lead') {
      if (chance(0.06)) return failure(pick(['timeout', 'invalid_output', 'process_error', 'rate_limited', 'refusal', 'budget', 'unknown']), chance(0.2) ? { exitConfirmed: false } : {});
      if (chance(0.02)) throw new Error('the runner broke');
      if (chance(0.02)) return result({ json: { nonsense: true } });
    }
    if (agent.role === 'worker' && agent.grant.write && chance(0.7)) files.changed.set(id, [agent.grant.paths[0]!]);
    const more: Partial<StepOutput> = {};
    if (!calm) {
      if (chance(0.2)) more.messages = [question(pick(['parent', 'owner', ...state.order]), `Question ${n} of ${title}?`, { kind: pick(['question', 'inform', 'answer', 'dispute']), ifNoAnswer: chance(0.5) ? 'I decide.' : null })];
      if (chance(0.1)) more.askOwner = [{ question: `${title} ${n}?`, options: [], ifNoAnswer: chance(0.5) ? 'I decide.' : null, blocking: chance(0.6) }];
      if (chance(0.05)) more.stop = [pick(state.order)];
      if (chance(0.1)) more.rules = [{ text: `Rule ${n}`, reason: 'so', quote: null }];
    }
    if (agent.checks) return { ...more, ...done('Looked at it.', { verdict: pick(['pass', 'pass', 'pass', 'fail', 'none']) }) };
    if (!calm && ['lead', 'manager'].includes(agent.role) && chance(n < 4 ? 0.95 : 0.4)) {
      const delegate = Array.from({ length: 2 + below(5) }, () => {
        const name = `T${++names}`;
        if (chance(0.3)) return task(name, { role: 'manager', write: chance(0.7), paths: [pick(FILES)] });
        return chance(0.6) ? writer(name, [pick(FILES)], { after: chance(0.3) ? [pick([...state.order, `T${names - 1}`])] : [] }) : task(name);
      });
      return { ...more, delegate, next: pick(['wait', 'wait', 'continue', 'done']) };
    }
    if (livingChildren(state, id).length) return { ...more, next: pick(['wait', 'wait', 'wait', 'done']) };
    return !calm && chance(0.2) ? { ...more, next: pick(['wait', 'continue', 'done']) } : { ...more, ...done(`${title} is done.`, { outcome: pick(['completed', 'partial', 'failed']) }) };
  };

  const reads: Reads = async request => {
    await slow();
    if (request.signal.aborted) return failure('cancelled', chance(0.5) ? { usage: { input: 70, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 } } : {});
    if (!calm && chance(0.3)) return failure(pick(['timeout', 'process_error', 'rate_limited', 'budget', 'unknown']), chance(0.3) ? { exitConfirmed: false } : {});
    if (!calm && chance(0.1)) throw new Error('the reader broke');
    if (chance(0.1)) return result({ json: { nonsense: true } });
    const lines = [...request.prompt.matchAll(/^\[(e\d+)\] .*?: (.*)$/gm)].slice(0, below(5));
    return lines.map(([, line, text]) => ({ line: line!, kind: pick(['invented-rule', 'jargon', 'scope-grew'] as const), quote: chance(0.7) ? text!.slice(0, 20) : 'No such words.', why: 'So.' }));
  };

  let workspace!: FakeWorkspace;
  const folders = (): FakeWorkspace => {
    const files = new FakeWorkspace();
    const breaks = async (part: number, what: string) => {
      await slow();
      if (!calm && chance(part)) throw new Error(`${what} broke`);
    };
    /** A program that was killed moves nothing any more. */
    const settled = (id: string, landing: Landing, back = false): Landing => {
      if (landing.state === 'landed' && files === workspace) { if (back) trunk.delete(id); else trunk.add(id); }
      return landing;
    };
    const { land, accept, takeBack, checkpoint, refresh, slot, reading } = FakeWorkspace.prototype;
    Object.assign(files, {
      land: async (...args: Parameters<typeof land>) => {
        await breaks(0.02, 'land');
        if (trunk.has(args[0].id)) return { state: 'landed', why: null, files: [], commit: files.info.tip, receiptId: 'receipt', verdict: 'passed', detail: '' };
        if (!calm) files.outcomes = [pick([{ state: 'landed' }, { state: 'landed' }, { state: 'landed' }, { state: 'returned', why: 'checks' }, { state: 'returned', why: 'conflict' }, { state: 'held', why: 'doubt' }, { state: 'dropped' }] as const)];
        return settled(args[0].id, await land.apply(files, args));
      },
      accept: async (id: string) => settled(id, await accept.call(files, id)),
      takeBack: async (id: string) => settled(id, await takeBack.call(files, id), true),
      checkpoint: async (id: string) => { await breaks(0.03, 'checkpoint'); return checkpoint.call(files, id); },
      refresh: async (id: string) => { await breaks(0.03, 'refresh'); return refresh.call(files, id); },
      slot: async (id: string) => { await breaks(0.03, 'slot'); return slot.call(files, id); },
      reading: async () => { await breaks(0.03, 'reading'); return reading.call(files); },
    });
    return files;
  };
  const open = (more: Partial<MissionOptions>) => openMission({ workspace, script: script(workspace), monitors: createMonitors(), concurrency: 1 + below(6), ...(seed % 3 ? { reads } : {}), ...more });

  workspace = folders();
  let mission = await open({
    order: { review: pick(['none', 'other-family'] as const) },
    limits: { tokens: pick([400_000, 2_000_000, 5_000_000]), minutes: pick([30, 240]), messages: pick([2, 60]), steps: pick([6, 24]), agents: pick([8, 60]) },
  });
  const restart = async () => {
    const { log, state, blobs, clock, engine } = mission;
    const events = structuredClone(log.events);
    const { info } = workspace;
    workspace = folders();
    workspace.info = info;
    for (const row of Object.values(state.candidates)) if (row.state !== 'landed') workspace.changed.set(row.agentId, row.files);
    void engine.shutdown(1);
    clock.pass(10 * 3_600_000);
    mission = await open({ before: { events, blobs, clock } });
    mission.engine.start();
  };
  /** What is not possible is told to the person. Everything else is a mistake of ours. */
  const act = async (work: () => Promise<unknown>) => { try { await work(); } catch (error) { if (!(error as { status?: number }).status) throw error; } };
  const answers = async () => {
    for (const { id, kind, options } of openTickets(mission.state)) {
      const usable = calm ? options.filter(option => option !== 'stop' && option !== 'send back') : options;
      if (kind !== 'final' && chance(0.6)) await act(() => mission.engine.answer(id, options.length ? pick(usable) : 'Yes.'));
    }
  };

  mission.engine.start();
  for (let turn = 0; turn < TURNS * 5; turn++) {
    calm = turn > TURNS;
    await slow();
    const { engine, state } = mission;
    if (!calm) {
      const candidates = Object.keys(state.candidates);
      if (chance(0.05)) await restart();
      else if (chance(0.1)) await act(() => engine.control(pick(['pause', 'resume', 'finish', 'stop'] as const), chance(0.8) ? pick(state.order) : undefined));
      else if (chance(0.05)) await act(() => engine.say(pick(state.order), 'Hello.'));
      else if (candidates.length && chance(0.05)) await act(() => engine.takeBack(pick(candidates)));
      else if (chance(0.03)) await act(() => engine.promote());
    }
    if (chance(0.3)) await answers();
    if (chance(0.3)) mission.clock.pass(pick([1_000, 60_000, 20 * 60_000]));
    if (turn % 5 !== 4) continue;

    await mission.engine.settled();
    assertSound(mission, trunk);
    const now = mission.state;
    if (OVER.includes(now.status)) break;
    if (['paused', 'interrupted'].includes(now.status)) { await act(() => mission.engine.control('resume')); continue; }
    const deadline = nextDeadline(now);
    const asked = openTickets(now).some(ticket => ticket.kind !== 'final');
    assert.ok(deadline !== null || asked || Object.keys(now.pauses).length, 'nothing will ever happen again');
    if (deadline !== null) mission.clock.pass(Math.max(0, deadline - mission.clock.now()) + 1);
  }
  await mission.engine.settled();
  assertSound(mission, trunk);
  assert.ok(OVER.includes(mission.state.status), `it does not come to an end: ${mission.state.status}`);
  assert.equal(workspace.readers, 0, 'folders that nobody gave back');
  await mission.engine.shutdown(1);
  assert.equal(mission.clock.pending, 0, 'timers that are left');
  return mission;
}

test('whatever agents, runners, folders and the person do, a mission stays sound and comes to an end', async t => {
  t.mock.method(process.stderr, 'write', () => true); // folders that break are told to the server
  const seeds = process.env.RANDOM_SEED ? [Number(process.env.RANDOM_SEED)] : Array.from({ length: 60 }, (_, index) => index + 1);
  const seen = { agents: 0, read: 0, failed: 0, found: 0 };
  for (const seed of seeds) {
    try {
      const { order, reading } = (await play(seed)).state;
      seen.agents += order.length;
      seen.read += reading.times;
      seen.failed += reading.failed;
      seen.found += reading.found;
    } catch (error) { throw new Error(`RANDOM_SEED=${seed}: ${(error as Error).message}`, { cause: error }); }
  }
  assert.ok(seeds.length < 60 || (seen.agents > 400 && seen.read > 15 && seen.failed > 4 && seen.found > 8), `${JSON.stringify(seen)}: these missions have become too small to show anything`);
});
