import assert from 'node:assert/strict';
import test from 'node:test';
import { DEAF_MS } from '../src/fleet/launch.js';
import type { DelegateItem } from '../src/fleet/output.js';
import { ended } from '../src/fleet/state.js';
import type { MissionState } from '../src/fleet/types.js';
import { breathe, deferred, done, failure, FakeWorkspace, openMission, play, question, task, until, writer, type Script } from './fleet-engine-kit.js';

const leads = (...items: DelegateItem[]): Script => ({ n }) => n === 1 ? { delegate: items, next: 'wait' } : done('Everything below is done.');
const never: Script = () => new Promise(() => undefined);

test('stopping a subtree: running steps are cut, everybody below ends, the parent hears of it and the rest goes on', async () => {
  let told = '';
  const other = deferred<ReturnType<typeof done>>();
  const { engine, state, status, agent, runner } = await openMission({
    script: play({
      Lead: ({ n, request }) => { if (n === 2) told = request.prompt; return n === 1 ? { delegate: [task('Crew', { role: 'manager' }), task('Other')], next: 'wait' } : { next: 'wait', ...(status('Other') === 'done' ? done() : {}) }; },
      Crew: leads(task('One'), task('Two')), One: never, Two: never, Other: () => other.promise,
    }),
  });
  engine.start();
  await until(() => runner.running === 3);
  await engine.control('stop', agent('Crew').id);
  assert.deepEqual([status('Crew'), status('One'), status('Two'), status('Other')], ['stopped', 'stopped', 'stopped', 'running']);
  assert.deepEqual([agent('Crew').why, agent('One').why], ['owner', 'parent']);
  await until(() => status('Lead') === 'waiting' && agent('Lead').steps >= 2);
  assert.match(told, /a2 “Crew” was stopped: the owner stopped it/);
  // A second stop of the same agent has nothing left to do.
  await engine.control('stop', agent('Crew').id);
  other.resolve(done());
  await engine.settled();
  assert.equal(state.status, 'finished');
});

test('in Chinese the person is 用户, because 负责人 is what agents call the one above them', async () => {
  let told = '';
  const { engine, state, status, agent } = await openMission({
    order: { language: 'zh' },
    script: play({ Lead: ({ n, request }) => { if (n === 2) told = request.prompt; return n === 1 ? { delegate: [task('Crew')], next: 'wait' } : done(); }, Crew: never }),
  });
  engine.start();
  await until(() => status('Crew') === 'running');
  await engine.control('stop', agent('Crew').id);
  await engine.settled();
  assert.equal(state.status, 'finished');
  assert.match(told, /a2 “Crew” 被停止了: 用户停止了它/);
});

test('a step that is already answering cannot create children, wait or finish any more once its agent is stopped', async () => {
  const words = deferred();
  const { engine, state, status, agent, runner, events } = await openMission({
    script: play({
      Lead: ({ n }) => n === 1 ? { delegate: [task('Crew', { role: 'manager' })], next: 'wait' } : done('Without the crew.'),
      Crew: async () => { await words.promise; return { delegate: [task('Late one'), task('Late two')], messages: [question('parent', 'More?')], next: 'wait' }; },
    }),
  });
  runner.stubborn = true;
  engine.start();
  await until(() => status('Crew') === 'running');
  const stopped = engine.control('stop', agent('Crew').id);
  let over = false;
  void stopped.then(() => { over = true; });
  await breathe();
  assert.deepEqual([over, status('Crew')], [false, 'running']); // it is not called stopped while its program still runs
  words.resolve();
  await stopped;
  await engine.settled();
  assert.deepEqual([status('Crew'), state.order.length, state.messages.length, state.status], ['stopped', 2, 0, 'finished']);
  assert.deepEqual(state.refusals.map(row => [row.target, row.class]), [['Late one', 'owner-no'], ['Late two', 'owner-no']]);
  // What the step has cost is still counted.
  assert.equal(events('step.ended').find(event => event.data.agentId === agent('Crew').id)!.data.status, 'ok');
  assert.equal(agent('Crew').spent.tokens, 1_000);
});

test('stopping the mission ends everybody, closes what is open, and answers only when nothing runs any more', async () => {
  const { engine, state, runner, agents, tickets, clock } = await openMission({
    script: play({ Lead: leads(task('Asker'), task('Worker')), Worker: never, Asker: () => ({ askOwner: [{ question: 'Which?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' }) }),
  });
  engine.start();
  await until(() => tickets().length === 1 && runner.running === 1);
  await engine.control('stop');
  assert.deepEqual([state.status, state.why, runner.running, tickets().length, clock.pending], ['stopped', 'owner', 0, 0, 0]);
  assert.ok(agents().every(ended));
  await assert.rejects(engine.control('resume'), /已经结束/);
  await assert.rejects(engine.control('stop'), /已经结束/);
});

test('an agent can stop a child it does not need any more, and only its own', async () => {
  const { engine, state, status, agent, runner } = await openMission({
    script: play({
      Lead: ({ n }) => n === 1 ? { delegate: [task('Extra'), task('Crew', { role: 'manager' })], next: 'continue' }
        : n === 2 ? until(() => runner.running === 3).then(() => ({ stop: ['a2', 'a4'], next: 'wait' as const })) : done(),
      Extra: never,
      Crew: ({ n }) => n === 1 ? { delegate: [task('Below')], next: 'wait' } : done(),
      Below: () => until(() => status('Extra') === 'stopped').then(() => done()),
    }),
  });
  engine.start();
  await engine.settled();
  assert.deepEqual([status('Extra'), agent('Extra').why, status('Below'), state.status], ['stopped', 'parent', 'done', 'finished']);
  assert.deepEqual(state.refusals.map(({ op, target, class: kind }) => [op, target, kind]), [['stop', 'a4', 'address']]);
});

test('a pause lets running steps end and starts nothing; only the person takes it back', async () => {
  const work = deferred<ReturnType<typeof done>>();
  const { engine, state, status, runner, pass, clock } = await openMission({ limits: { running: 1 }, script: play({ Lead: leads(task('One'), task('Two')), One: () => work.promise }) });
  engine.start();
  await until(() => status('One') === 'running');
  await engine.control('pause');
  work.resolve(done());
  await engine.settled();
  assert.deepEqual([state.status, state.why, status('One'), status('Two'), runner.requests.length], ['paused', 'owner', 'done', 'ready', 2]);
  await pass(3_600_000);
  await engine.setLimits({ tokens: 5_000_000 });
  await engine.settled();
  assert.deepEqual([state.status, runner.requests.length, clock.pending], ['paused', 2, 0]);
  await engine.control('resume');
  await engine.settled();
  assert.equal(state.status, 'finished');
});

test('wrapping up: who never began is stopped, everybody else hands in what there is, and nobody creates more', async () => {
  const seen: string[] = [];
  const { engine, state, status, agent, runner } = await openMission({
    limits: { running: 2 },
    script: play({
      Lead: ({ n, request }) => { if (n > 1) seen.push(request.prompt); return n === 1 ? { delegate: [task('One'), task('Two'), task('Three')], next: 'wait' } : { ...done('What there is.'), delegate: n === 2 ? [task('More')] : [] }; },
      One: ({ n }) => n === 1 ? new Promise(resolve => { release = () => { resolve({ next: 'continue' }); }; }) : done('Half of one.'),
      Two: ({ n }) => n === 1 ? { askOwner: [{ question: 'Which?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' } : done('Two without an answer.'),
      Three: never,
    }),
  });
  let release = (): void => undefined;
  engine.start();
  await until(() => status('Two') === 'waiting' && status('Three') === 'running');
  await engine.control('stop', agent('Three').id);
  await engine.control('finish');
  assert.equal(state.status, 'finishing');
  release();
  await engine.settled();
  assert.deepEqual([state.status, status('One'), status('Two'), status('Three')], ['finished', 'done', 'done', 'stopped']);
  assert.equal(agent('Two').report!.plain, 'Two without an answer.');
  assert.ok(seen.some(prompt => /brought to its end/.test(prompt)));
  assert.ok(!state.order.some(id => state.agents[id]!.title === 'More'));
  assert.equal(runner.running, 0);
});

test('wrapping up before the others have begun ends them without a step', async () => {
  const hold = deferred<ReturnType<typeof done>>();
  const { engine, state, status, agent } = await openMission({ limits: { running: 1 }, script: play({ Lead: leads(task('One'), task('Two')), One: () => hold.promise }) });
  engine.start();
  await until(() => status('One') === 'running');
  await engine.control('finish');
  await until(() => status('Two') === 'stopped');
  assert.deepEqual([agent('Two').why, agent('Two').steps], ['finish', 0]);
  hold.resolve(done());
  await engine.settled();
  assert.equal(state.status, 'finished');
});

test('closing the program cuts the steps, marks the mission as interrupted and does not wait for ever', async () => {
  const { engine, log, state, status, runner, clock } = await openMission({ script: play({ Lead: leads(task('Polite'), task('Deaf')), Polite: never, Deaf: never }) });
  engine.start();
  await until(() => runner.running === 2);
  runner.stubborn = false;
  await engine.shutdown(8_000);
  assert.deepEqual([state.status, status('Polite'), status('Deaf'), runner.running, clock.pending], ['interrupted', 'ready', 'ready', 0, 0]);
  assert.equal(log.durableSeq, log.lastSeq);
  await assert.rejects(engine.control('resume'), /正在停止/);
  await engine.shutdown(8_000);
});

test('a step that does not end is left behind after the time that was given, and its late answer changes nothing', async () => {
  const late = deferred<ReturnType<typeof done>>();
  const { engine, log, state, status, runner, clock } = await openMission({ script: play({ Lead: leads(task('Deaf')), Deaf: () => late.promise }) });
  runner.stubborn = true;
  engine.start();
  await until(() => status('Deaf') === 'running');
  const closing = engine.shutdown(8_000);
  await breathe();
  assert.equal(state.status, 'running');
  clock.pass(8_000);
  await closing;
  assert.deepEqual([state.status, status('Deaf')], ['interrupted', 'running']);
  const { lastSeq } = log;
  late.resolve(done());
  await breathe();
  assert.equal(log.lastSeq, lastSeq);
});

test('a full disk stops the steps and the mission, and the program stays up', async () => {
  const { engine, log, state, runner } = await openMission({ script: play({ Lead: leads(task('One')), One: never }) });
  engine.start();
  await until(() => runner.running === 1);
  log.fail('ENOSPC: no space left on device');
  await engine.settled();
  assert.deepEqual([runner.running, state.status], [0, 'running']); // the last thing that could be written
  await assert.rejects(engine.control('pause'), /no space left/);
  await assert.rejects(engine.say('a1', 'Hello?'), /no space left/);
  await engine.shutdown(1_000);
});

test('a mistake in one of our own parts ends only the agent it belongs to', async () => {
  const { run, state, status, agent, runner } = await openMission({
    script: play({ Lead: ({ n }) => n === 1 ? { delegate: [task('Cursed'), task('Fine')], next: 'wait' } : { next: 'wait', ...(status('Fine') === 'done' && status('Cursed') === 'failed' ? done() : {}) } }),
  });
  let thrown = false;
  runner.available = () => {
    if (state.agents.a2 && !thrown) { thrown = true; throw new Error('a bug of ours'); }
    return { ok: true };
  };
  await run();
  assert.deepEqual([status('Cursed'), status('Fine'), state.status], ['failed', 'done', 'finished']);
  assert.match(agent('Cursed').why!, /^program: a bug of ours/);
});

test('a runner that throws instead of answering counts as one whose end is unknown', async () => {
  const { run, state, status, agent } = await openMission({
    script: play({ Lead: ({ n }) => n === 1 ? { delegate: [task('Boom')], next: 'wait' } : done('It broke.'), Boom: () => { throw new Error('boom'); } }),
  });
  await run();
  assert.deepEqual([status('Boom'), agent('Boom').why, state.status], ['failed', 'unknown-exit', 'finished']);
});

test('a runner that cancels without being asked does not go on like that for ever', async () => {
  const { run, state, runner } = await openMission({ script: () => failure('cancelled', { text: 'half an answer' }) });
  await run();
  assert.deepEqual([state.status, state.why, runner.requests.length], ['failed', 'lead: cancelled', 3]);
});

test('a stop that was ordered holds when the program is killed before the step has ended', async () => {
  const script = play({ Lead: leads(task('Crew', { role: 'manager' }), task('Other')), Crew: never, Other: never });
  const first = await openMission({ script });
  first.runner.stubborn = true;
  first.engine.start();
  await until(() => first.runner.running === 2);
  void first.engine.control('stop', first.agent('Crew').id);
  await breathe();
  assert.deepEqual([first.status('Crew'), first.agent('Crew').stopping, first.log.durableSeq], ['running', true, first.log.lastSeq]);

  const worked: string[] = [];
  const next = await openMission({ before: { events: first.log.events, blobs: first.blobs, clock: first.clock }, script: ({ title }) => { worked.push(title); return done(); } });
  await next.run();
  await next.engine.control('resume');
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.status('Crew'), next.agent('Crew').why, worked.includes('Crew')], ['finished', 'stopped', 'owner', false]);
});

test('a stop that comes while the mission is just being resumed counts, and no step starts', async () => {
  const workspace = new FakeWorkspace();
  const first = await openMission({ workspace, script: play({ Lead: never }) });
  first.engine.start();
  await until(() => first.runner.running === 1);
  await first.engine.shutdown(1_000);

  const files = deferred();
  const { engine, runner, state } = await openMission({ workspace, before: { events: first.log.events, blobs: first.blobs, clock: first.clock }, script: () => done() });
  engine.start();
  await engine.settled();
  const { prepare } = workspace;
  workspace.prepare = async () => { await files.promise; return prepare.call(workspace); };
  const resumed = engine.control('resume');
  const stopped = engine.control('stop');
  files.resolve();
  await Promise.all([resumed, stopped]);
  await engine.settled();
  assert.deepEqual([state.status, runner.requests.length], ['stopped', 0]);
});

/** One change has landed and its way back is being checked, for as long as nobody ends that. */
async function onItsWayBack(more: Record<string, Script> = {}) {
  const workspace = new FakeWorkspace();
  const mission = await openMission({
    workspace, script: play({
      Lead: leads(writer('Author', ['src']), ...Object.keys(more).map(title => task(title))),
      Author: step => { workspace.changed.set(step.id, ['src/a.ts']); return done('Changed.'); }, ...more,
    }),
  });
  mission.engine.start();
  await until(() => mission.status('Author') === 'done' && mission.runner.running === Object.keys(more).length);
  workspace.checksRun = new Promise(() => undefined);
  await mission.engine.takeBack('c1');
  await until(() => workspace.calls.includes('take back c1'));
  assert.equal(mission.engine.landing, true);
  return { ...mission, workspace };
}
const goneBack = ({ state }: { state: MissionState }) => [state.workspace!.tip, state.candidates.c1!.state];

test('stopping the mission also ends a change that is being taken back, and the trunk stays where it was', async () => {
  const mission = await onItsWayBack({ Long: never });
  const { engine, state, workspace } = mission;
  await engine.control('stop');
  assert.deepEqual([state.status, engine.landing, workspace.info.tip, ...goneBack(mission)], ['stopped', false, 'trunk-1', 'trunk-1', 'landed']);
  assert.match(Object.values(state.tickets).find(ticket => ticket.kind === 'landing')!.question, /was not taken back: it was stopped, and the trunk is where it was/);
});

test('a change that is being taken back in a mission that is over can be stopped too, and nothing else', async () => {
  const mission = await onItsWayBack();
  const { engine, state, workspace, tickets } = mission;
  assert.equal(state.status, 'finished');
  await assert.rejects(engine.control('pause'), /已经结束/);
  await engine.control('stop');
  assert.deepEqual([state.status, workspace.info.tip, ...goneBack(mission), tickets().map(({ kind }) => kind)], ['finished', 'trunk-1', 'trunk-1', 'landed', ['final', 'landing']]);
  await assert.rejects(engine.control('stop'), /已经结束/);
  workspace.checksRun = undefined;
  await engine.takeBack('c1');
  await engine.settled();
  assert.deepEqual(goneBack(mission), ['trunk-2', 'taken-back'], 'the person can do it again');
});

test('a take-back that waits for the folder of the person and is stopped leaves no question about it', async () => {
  const { engine, state, workspace, tickets } = await onItsWayBack();
  workspace.onBlocked!('F:/shop');
  await until(() => tickets().some(({ about }) => about === 'trunk'));
  // The mission is over, so the page has no other place to put this away.
  assert.deepEqual(tickets().find(({ about }) => about === 'trunk')!.options, ['ok']);
  await engine.control('stop');
  assert.deepEqual([state.status, tickets().some(({ about }) => about === 'trunk')], ['finished', false]);
});

test('a take-back that is stopped before its checks have begun does not begin', async () => {
  const workspace = new FakeWorkspace();
  const { engine, run, state } = await openMission({ workspace, script: play({ Lead: leads(writer('Author', ['src'])), Author: step => { workspace.changed.set(step.id, ['src/a.ts']); return done(); } }) });
  await run();
  const files = deferred();
  workspace.prepare = async () => { await files.promise; return workspace.info; };
  await engine.takeBack('c1');
  const stopped = engine.control('stop');
  await breathe();
  files.resolve();
  await stopped;
  assert.deepEqual([workspace.calls.includes('take back c1'), state.candidates.c1!.state], [false, 'landed']);
});

test('closing the program ends a landing without a verdict, and the next start hands the change in again', async () => {
  const workspace = new FakeWorkspace();
  workspace.checksRun = new Promise(() => undefined);
  const script = play({ Lead: leads(writer('Author', ['src'])), Author: step => { workspace.changed.set(step.id, ['src/a.ts']); return done('Changed.'); } });
  const first = await openMission({ workspace, script });
  first.engine.start();
  await until(() => workspace.calls.includes('land c1'));
  await first.engine.shutdown(8_000);
  assert.deepEqual([first.state.status, first.state.candidates.c1!.state, first.state.workspace!.tip, first.clock.pending], ['interrupted', 'testing', 'base', 0]);
  workspace.checksRun = undefined;
  const next = await openMission({ workspace, script, before: { events: first.log.events, blobs: first.blobs, clock: first.clock } });
  await next.run();
  await next.engine.control('resume');
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.state.totals.landed, next.agent('Author').steps], ['finished', 1, 1]);
});

test('a runner that never ends is given up a minute after the stop, and the person hears of it', async () => {
  const alerts: string[] = [];
  const { engine, state, status, runner, clock, log, events } = await openMission({
    script: play({ Lead: leads(task('Deaf')), Deaf: never }),
    monitors: { observe: event => { if (event.type === 'step.ended' && !event.data.exitConfirmed) alerts.push(event.data.agentId); return []; }, tick: () => [] },
  });
  runner.stubborn = true;
  engine.start();
  await until(() => status('Deaf') === 'running');
  let over = false;
  const stopped = engine.control('stop').then(() => { over = true; });
  await breathe();
  clock.pass(DEAF_MS - 1);
  await breathe();
  assert.deepEqual([over, state.status], [false, 'stopping']);
  clock.pass(1);
  await stopped;
  assert.deepEqual([state.status, status('Deaf'), alerts, clock.pending], ['stopped', 'stopped', ['a2'], 0]);
  assert.match(events('step.ended').at(-1)!.data.failure!.message, /did not stop when it was told to/);
  assert.equal(log.failure, undefined);
});

test('a disk that fails while the last stops are written: the stop says so, and the next start ends the mission', async () => {
  const { engine, state, runner, log, blobs, clock, agents } = await openMission({ script: play({ Lead: leads(task('One'), task('Two')), One: never, Two: never }) });
  engine.start();
  await until(() => runner.running === 2);
  const append = log.append.bind(log);
  // The first of the three can still be written, the others cannot.
  log.append = event => {
    if (event.type === 'agent.status' && event.data.status === 'stopped' && agents().some(ended)) log.fail('ENOSPC: no space left on device');
    return append(event);
  };
  await assert.rejects(engine.control('stop'), /no space left/);
  assert.deepEqual([state.status, agents().filter(ended).length, runner.running], ['stopping', 1, 0]);

  const next = await openMission({ before: { events: log.events, blobs, clock }, script: () => done() });
  await next.run();
  assert.deepEqual([next.state.status, next.agents().every(ended), next.runner.requests.length], ['stopped', true, 0]);
});

test('closing the program does not wait for an order that hangs', async () => {
  const workspace = new FakeWorkspace();
  const { engine, state, clock } = await openMission({ workspace, script: play({ Lead: leads(writer('Author', ['src']), task('Long')), Long: never, Author: step => { workspace.changed.set(step.id, ['src/a.ts']); return done(); } }) });
  engine.start();
  await until(() => state.totals.landed === 1);
  workspace.promote = () => new Promise(() => undefined);
  void engine.promote();
  await breathe();
  let over = false;
  const closed = engine.shutdown(8_000).then(() => { over = true; });
  for (const ms of [8_000, 1_000]) { await breathe(); clock.pass(ms); }
  await breathe();
  assert.deepEqual([over, state.status, clock.pending], [true, 'interrupted', 0]);
  await closed;
});

test('what the program itself was ending when it was killed is ended by the next one, and the mission is not called running again', async () => {
  const nonsense = play({ Lead: leads(task('Hopeless')), Hopeless: () => failure('invalid_output', { text: 'no' }) });
  const whole = await openMission({ script: nonsense });
  await whole.run();
  const lead = await openMission({ script: () => failure('invalid_output', { text: 'no' }) });
  await lead.run();
  const upTo = ({ log: { events } }: typeof whole) => events.slice(0, events.findIndex(event => event.type === 'agent.stopping') + 1);
  const next = await openMission({ before: { ...whole, events: upTo(whole) }, script: () => done() });
  await next.run();
  await next.engine.control('resume');
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.status('Hopeless'), next.agent('Hopeless').why, next.agent('Hopeless').steps], ['finished', 'failed', 'unknown', 3]);

  const last = await openMission({ before: { ...lead, events: upTo(lead) }, script: () => done() });
  await last.run();
  await last.engine.control('resume');
  await last.engine.settled();
  assert.deepEqual(last.events('mission.status').map(({ data }) => data.status), ['running', 'interrupted', 'stopping', 'failed']);
  assert.deepEqual([last.state.why, last.runner.requests.length], ['lead: unknown', 0]);
});

test('the folder of a program that may still run is left alone, whoever ended its agent', async () => {
  const workspace = new FakeWorkspace();
  const { engine, status, runner, clock, agent } = await openMission({ workspace, script: play({ Lead: ({ n }) => n === 1 ? { delegate: [writer('Deaf', ['src']), writer('Polite', ['docs'])], next: 'wait' } : { next: 'wait' }, Deaf: never, Polite: () => done() }) });
  runner.stubborn = true;
  engine.start();
  await until(() => status('Polite') === 'done' && status('Deaf') === 'running');
  const stopped = engine.control('stop', agent('Deaf').id);
  await breathe();
  clock.pass(DEAF_MS);
  await stopped;
  await engine.settled();
  assert.deepEqual([status('Deaf'), agent('Deaf').why], ['stopped', 'owner']);
  assert.deepEqual(workspace.calls.filter(call => call.startsWith('drop')), [`drop ${agent('Polite').id}`]);
});

test('a mistake of ours in the middle of a stop: the stop says that it is not done, and is brought to its end without anybody', async t => {
  t.mock.method(process.stderr, 'write', () => true);
  const { engine, state, agents, runner, log, clock, pass } = await openMission({ script: play({ Lead: leads(task('One'), task('Two')), One: never, Two: never }) });
  engine.start();
  await until(() => runner.running === 2);
  const append = log.append.bind(log);
  const broken = new Set<string>();
  // Once at the end of an agent, and once at the end of the mission.
  log.append = event => {
    if ((event.type === 'agent.status' || event.type === 'mission.status') && event.data.status === 'stopped' && !broken.has(event.type)) { broken.add(event.type); throw new Error('a bug of ours'); }
    return append(event);
  };
  await assert.rejects(engine.control('stop'), /还没有完全停下来/);
  assert.deepEqual([state.status, runner.running], ['stopping', 0]);
  await pass(10_000);
  assert.deepEqual([state.status, agents().every(ended), broken.size, clock.pending], ['stopped', true, 2, 0]);
});
