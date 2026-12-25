/** What goes wrong between two events: files that cannot be read for a moment, a program that is killed, money that is gone. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { FleetEvent } from '../src/fleet/types.js';
import { deferred, done, FakeWorkspace, openMission, play, question, task, until, writer, type Script } from './fleet-engine-kit.js';

/** The lead hands out this work, waits for it and is done. */
const leads = (...items: Parameters<typeof writer>[]): Script => ({ n }) => n === 1 ? { delegate: items.map(item => writer(...item)), next: 'wait' } : done('All of it is done.');
const writes = (workspace: FakeWorkspace, file = 'src/shelf.ts'): Script => ({ id }) => {
  workspace.changed.set(id, [file]);
  return done();
};
/** Fails the first few times and then works. */
function failing(workspace: FakeWorkspace, name: 'checkpoint' | 'refresh' | 'slot' | 'reading', times: number, message = 'index.lock: File exists'): void {
  const works = workspace[name].bind(workspace) as (...args: unknown[]) => Promise<unknown>;
  let left = times;
  Object.assign(workspace, { [name]: async (...args: unknown[]) => { if (left-- > 0) throw new Error(message); return works(...args); } });
}
const openSteps = (events: readonly FleetEvent[]): string[] => {
  const ended = new Set(events.flatMap(event => event.type === 'step.ended' ? [event.data.id] : []));
  return events.flatMap(event => event.type === 'step.started' && !ended.has(event.data.id) ? [event.data.id] : []);
};

test('a step whose files cannot be saved is still paid for and written down, and only its agent fails', async () => {
  const workspace = new FakeWorkspace();
  failing(workspace, 'checkpoint', Infinity);
  const { run, state, agent, log, events } = await openMission({ workspace, script: play({ Lead: leads(['Shelf', ['src']]), Shelf: writes(workspace) }) });
  await run();
  assert.deepEqual([state.status, agent('Shelf').status, agent('Shelf').report], ['finished', 'failed', null]);
  assert.match(agent('Shelf').why!, /^program: .*index\.lock/);
  assert.deepEqual(openSteps(log.events), []);
  const steps = events('step.started').length;
  assert.deepEqual([agent('Shelf').spent.tokens, state.totals.tokens, state.totals.steps], [1_000, steps * 1_000, steps]);
});

test('files that somebody holds open for a moment stop nobody', async () => {
  const workspace = new FakeWorkspace();
  failing(workspace, 'checkpoint', 1);
  failing(workspace, 'slot', 2);
  failing(workspace, 'reading', 2);
  const { run, state } = await openMission({ workspace, script: play({ Lead: leads(['Shelf', ['src']]), Shelf: writes(workspace) }) });
  await run();
  assert.deepEqual([state.status, state.totals.landed], ['finished', 1]);
});

test('a change that a check sent back does not leave its author waiting when the folder cannot be renewed', async () => {
  const workspace = new FakeWorkspace();
  failing(workspace, 'refresh', Infinity);
  let looks = 0;
  const { run, state, agent } = await openMission({
    workspace, order: { review: 'other-family' },
    script: step => step.agent.checks ? done('Looked at it.', { verdict: ++looks === 1 ? 'fail' : 'pass', failures: ['No shelf in it.'] }) : play({ Lead: leads(['Shelf', ['src']]), Shelf: writes(workspace) })(step),
  });
  await run();
  assert.deepEqual([state.status, agent('Shelf').status, agent('Shelf').steps, state.totals.landed], ['finished', 'done', 2, 1]);
});

test('a change that is on the trunk stays landed, whatever goes wrong after it', async () => {
  const workspace = new FakeWorkspace();
  const mission = await openMission({ workspace, script: play({ Lead: leads(['Shelf', ['src']]), Shelf: writes(workspace) }) });
  const { get } = mission.blobs;
  mission.blobs.get = async ref => {
    if (mission.state.totals.landed && mission.status('Shelf') === 'waiting') throw new Error('the text is damaged');
    return get(ref);
  };
  await mission.run();
  const [candidate] = Object.values(mission.state.candidates);
  assert.deepEqual([candidate!.state, candidate!.landed, mission.state.totals.landed], ['landed', 'trunk-1', 1]);
  assert.deepEqual([mission.status('Shelf'), mission.state.status], ['failed', 'finished']);
});

for (const [what, becomes, landed] of [['ends with its checks', 'dropped', 0], ['is called landed when the trunk had it already', 'landed', 1]] as const) test(`a change of an author that was stopped ${what}`, async () => {
  const workspace = new FakeWorkspace();
  const tested = deferred();
  const begin = deferred();
  const land = workspace.land.bind(workspace);
  // The lane has the change in hand for a while before the checks begin.
  // For the second one the stop comes when the trunk has moved already.
  workspace.land = async (candidate, onTesting, mayLand) => { await begin.promise; return land(candidate, onTesting, landed ? undefined : mayLand); };
  if (landed) workspace.cancel = async () => undefined;
  workspace.checksRun = tested.promise;
  const { engine, state, status, events } = await openMission({ workspace, script: play({ Lead: ({ agent, state }) => !agent.children.length ? { delegate: [writer('Shelf', ['src']), task('Long')], next: 'wait' } : state.agents.a3!.status === 'done' ? done() : { next: 'wait' }, Shelf: writes(workspace), Long: () => tested.promise.then(() => done()) }) });
  engine.start();
  await until(() => state.candidates.c1?.state === 'queued' && status('Shelf') === 'waiting');
  await engine.control('stop', 'a2');
  begin.resolve();
  await until(() => state.candidates.c1!.state === 'testing');
  tested.resolve();
  await engine.settled();
  assert.deepEqual(events('candidate.state').map(event => event.data.state), ['testing', becomes], 'nothing is called dropped while the lane still has it');
  assert.deepEqual([status('Shelf'), state.totals.landed], ['stopped', landed]);
});

test('what git landed and the program could not write down any more is found at the next start, also when that is a stop', async () => {
  const workspace = new FakeWorkspace();
  // The other one keeps the mission alive.
  const script = (files: FakeWorkspace): Script => play({
    Lead: ({ agent, state }) => !agent.children.length ? { delegate: [writer('Shelf', ['src']), task('Asker')], next: 'wait' } : agent.children.every(id => state.agents[id]!.status === 'done') ? done() : { next: 'wait' },
    Shelf: writes(files), Asker: ({ n }) => n === 1 ? { askOwner: [{ question: 'Which one?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' } : done(),
  });
  const first = await openMission({ workspace, script: script(workspace) });
  await first.run();
  await first.engine.takeBack('c1');
  await first.engine.settled();
  const upTo = (state: string) => first.log.events.slice(0, first.events('candidate.state').find(event => event.data.state === state)!.seq - 1);
  const landing = { state: 'landed' as const, why: null, files: ['src/shelf.ts'], commit: 'trunk-1', receiptId: 'receipt-1', verdict: 'passed' as const, detail: '' };
  const cases = [
    { events: upTo('landed'), tip: 'trunk-1', unwritten: [{ candidateId: 'c1', takenBack: false, landing }], state: 'landed', landed: 1 },
    { events: upTo('taken-back'), tip: 'trunk-2', unwritten: [{ candidateId: 'c1', takenBack: true, landing: { ...landing, commit: 'trunk-2' } }], state: 'taken-back', landed: 0 },
  ];
  for (const { events, tip, unwritten, state, landed } of cases) {
    for (const act of ['resume', 'stop'] as const) {
      const files = new FakeWorkspace();
      Object.assign(files, { unwritten, info: { ...files.info, tip } });
      const next = await openMission({ workspace: files, script: script(files), before: { ...first, events } });
      await next.run();
      await next.engine.control(act);
      await next.engine.settled();
      const row = next.state.candidates.c1!;
      assert.deepEqual([row.state, row.landed, row.receiptId, next.state.totals.landed, next.state.workspace!.tip], [state, 'trunk-1', 'receipt-1', landed, tip], `${act} after ${state}`);
      assert.deepEqual([next.status('Shelf'), files.calls.filter(call => call.startsWith('land'))], [act === 'stop' && state === 'landed' ? 'stopped' : 'done', []]);
      assert.equal(next.state.status, act === 'stop' ? 'stopped' : 'running');
    }
  }
});

test('what was brought into the branch of the person is also the newest state of the trunk that the mission knows', async () => {
  const workspace = new FakeWorkspace();
  const script = play({ Lead: ({ agent }) => agent.children.length ? done() : { delegate: [writer('Shelf', ['src'])], next: 'wait' }, Shelf: writes(workspace) });
  const first = await openMission({ workspace, script });
  await first.run();
  assert.equal(first.state.status, 'finished');
  const files = new FakeWorkspace();
  files.info = { ...files.info, tip: 'trunk-9' };
  const next = await openMission({ workspace: files, script, before: { ...first, events: first.log.events } });
  await next.engine.promote();
  assert.deepEqual([next.state.promoted?.commit, next.state.workspace?.tip], ['trunk-9', 'trunk-9']);
});

test('a mission can be stopped although its repository is gone', async () => {
  const workspace = new FakeWorkspace();
  const hold = deferred<ReturnType<typeof done>>();
  const first = await openMission({ workspace, script: play({ Lead: () => hold.promise }) });
  first.runner.stubborn = true;
  first.engine.start();
  await until(() => first.status('Lead') === 'running');
  const files = new FakeWorkspace();
  files.prepare = async () => { throw new Error('there is no repository'); };
  const next = await openMission({ workspace: files, script: () => done(), before: { ...first, events: first.log.events } });
  await next.run();
  await assert.rejects(next.engine.control('resume'), /no repository/);
  await next.engine.control('stop');
  assert.equal(next.state.status, 'stopped');
});

test('a step that the end of the program cut off is closed by the next one, and its cost is not called known', async () => {
  const hold = deferred<ReturnType<typeof done>>();
  const first = await openMission({ script: play({ Lead: ({ n }) => n === 1 ? { next: 'wait', delegate: [task('One')] } : done(), One: () => hold.promise }) });
  first.runner.stubborn = true;
  first.engine.start();
  await until(() => first.status('One') === 'running');
  assert.equal(first.state.totals.usdKnown, true);
  // Killed: nothing is written any more.
  for (const act of ['resume', 'stop'] as const) {
    const next = await openMission({ script: () => done(), before: { ...first, events: first.log.events } });
    await next.run();
    assert.deepEqual(openSteps(next.log.events), [], 'the page need not wait for an end that will not come');
    assert.deepEqual([next.state.totals.usdKnown, next.state.totals.failedSteps, next.agent('One').misses, next.status('One')], [false, 0, 0, 'ready']);
    await next.engine.control(act);
    await next.engine.settled();
    assert.equal(next.state.status, act === 'resume' ? 'finished' : 'stopped');
    assert.deepEqual(openSteps(next.log.events), []);
    assert.equal(next.events('step.started').length, next.events('step.ended').length);
  }
});

const spends = (tokens: number) => ({ input: tokens - 100, cachedInput: 0, cacheWrite: 0, output: 100, reasoning: 0 });

test('a mission that was ordered and never begun does not count the time in which the program was off', async () => {
  const first = await openMission({ limits: { minutes: 30 }, script: () => done() });
  first.clock.pass(10 * 3_600_000);
  const next = await openMission({ script: () => done(), before: { ...first, events: first.log.events } });
  await next.run();
  assert.deepEqual([next.state.status, next.state.activeMs, next.tickets()], ['finished', 0, []]);
});

test('money: a lead with nothing left asks for more instead of taking the mission with it', async () => {
  const mission = await openMission({
    limits: { tokens: 200_000 },
    script: play({ Lead: ({ n }) => n === 1 ? { next: 'continue' } : done('It is all there.') }),
  });
  const { run: step } = mission.runner;
  mission.runner.run = async request => ({ ...await step.call(mission.runner, request), usage: spends(mission.state.totals.steps ? 1_000 : 195_000) });
  await mission.run();
  assert.deepEqual([mission.state.status, mission.state.why, mission.status('Lead')], ['paused', 'budget', 'ready']);
  const [ticket] = mission.tickets();
  assert.deepEqual([ticket!.kind, ticket!.about, ticket!.options], ['budget', 'tokens', ['raise', 'finish', 'stop']]);
  await mission.engine.answer(ticket!.id, 'raise');
  await mission.engine.settled();
  assert.deepEqual([mission.state.status, mission.agent('Lead').report!.plain], ['finished', 'It is all there.']);
});

test('money: the same when its last step brought no report, and wrapping up needs no more money', async () => {
  const mission = await openMission({
    limits: { tokens: 200_000 },
    script: play({ Lead: ({ state }) => state.status === 'finishing' ? done('What there is.') : { next: 'continue' } }),
  });
  const { run: step } = mission.runner;
  mission.runner.run = async request => ({ ...await step.call(mission.runner, request), usage: spends(mission.state.totals.steps ? 1_000 : 175_000) });
  await mission.run();
  // How many steps that takes depends on the length of the prompt.
  assert.deepEqual([mission.state.status, mission.state.why, mission.agent('Lead').steps > 1], ['paused', 'budget', true]);
  await mission.engine.answer(mission.tickets()[0]!.id, 'finish');
  await mission.engine.settled();
  assert.deepEqual([mission.state.status, mission.agent('Lead').report!.plain], ['finished', 'What there is.']);
});

test('after the only change was taken back, the way back can be brought to the person too', async () => {
  const workspace = new FakeWorkspace();
  const { run, engine, state, tickets } = await openMission({ workspace, script: play({ Lead: leads(['Shelf', ['src']]), Shelf: writes(workspace) }) });
  await run();
  await engine.answer(tickets()[0]!.id, 'promote');
  await engine.takeBack('c1');
  await engine.settled();
  assert.deepEqual([state.totals.landed, state.promoted!.commit, state.workspace!.tip], [0, 'trunk-1', 'trunk-2']);
  await engine.promote();
  assert.equal(state.promoted!.commit, 'trunk-2');
});

test('what landed after an early promotion is offered at the end', async () => {
  const workspace = new FakeWorkspace();
  const more = deferred();
  const { engine, state, tickets } = await openMission({
    workspace, script: play({ Lead: leads(['Shelf', ['src']], ['Door', ['door']]), Shelf: writes(workspace), Door: async step => { await more.promise; return writes(workspace, 'door/door.ts')(step); } }),
  });
  await assert.rejects(engine.promote(), /还没有/);
  engine.start();
  await until(() => state.totals.landed === 1);
  await engine.promote();
  more.resolve();
  await engine.settled();
  assert.deepEqual([state.status, state.totals.landed, tickets().map(ticket => ticket.kind)], ['finished', 2, ['final']]);
});

test('whoever is above the lead is the person: a question to "parent" becomes a question on the desk, with all of its text', async () => {
  const { run, tickets, state } = await openMission({
    limits: { messages: 1 },
    script: play({
      Lead: ({ n }) => n === 1 ? { next: 'wait', messages: [question('parent', 'Blue or red?', { body: 'The shelves are blue.' }), question(' Owner', '', { body: 'And the door?', ifNoAnswer: 'I take blue.' })], delegate: [task('One')] } : { next: 'wait', askOwner: [{ question: 'Shall I wait?', options: [], ifNoAnswer: null, blocking: true }] },
    }),
  });
  await run();
  assert.deepEqual(state.messages, []);
  const [first, second] = tickets();
  assert.match(first!.question, /Blue or red\?[\s\S]*The shelves are blue\./);
  assert.deepEqual([second!.question, second!.ifNoAnswer, first!.kind], ['And the door?', 'I take blue.', 'question']);
});

test('one answer cannot bring any number of tasks or names', async () => {
  const { run, state, events } = await openMission({
    limits: { children: 16 },
    script: play({ Lead: ({ n }) => n === 1 ? { next: 'wait', delegate: Array.from({ length: 300 }, (_, index) => task(`T${index}`)), stop: Array.from({ length: 300 }, (_, index) => `b${index}`) } : done() }),
  });
  await run();
  assert.equal(state.order.length, 17);
  assert.ok(events('refusal.recorded').length < 80, `${events('refusal.recorded').length} refusals for one answer`);
  assert.ok(state.refusals.some(row => row.op === 'delegate' && row.class === 'limit' && row.target === '268 / 300'));
});

test('a second wish to take a change back is told that the first one is under way', async () => {
  const workspace = new FakeWorkspace();
  const checks = deferred();
  const { run, engine, state } = await openMission({ workspace, script: play({ Lead: leads(['Shelf', ['src']]), Shelf: writes(workspace) }) });
  await run();
  workspace.checksRun = checks.promise;
  await engine.takeBack('c1');
  await assert.rejects(engine.takeBack('c1'), /正在撤回/);
  checks.resolve();
  await engine.settled();
  assert.equal(state.candidates.c1!.state, 'taken-back');
  await assert.rejects(engine.takeBack('c1'), /已经落地/);
});
