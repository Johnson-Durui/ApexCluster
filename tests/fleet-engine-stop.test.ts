import assert from 'node:assert/strict';
import test from 'node:test';
import type { DelegateItem } from '../src/fleet/output.js';
import { ended } from '../src/fleet/state.js';
import { breathe, deferred, done, failure, openMission, play, question, task, until, type Script } from './fleet-engine-kit.js';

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
  assert.match(told, /"Crew" was stopped: the owner stopped it/);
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
  assert.match(told, /“Crew”被停止了: 用户停止了它/);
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
