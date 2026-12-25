import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { openBlobs } from '../src/fleet/blobs.js';
import type { AlertInput } from '../src/fleet/contracts.js';
import { MissionEngine } from '../src/fleet/engine.js';
import { openMissionLog } from '../src/fleet/log.js';
import { openingEvents } from '../src/fleet/opening.js';
import { quietStep } from '../src/fleet/output.js';
import { isLine } from '../src/fleet/reading.js';
import { RunnerPool } from '../src/fleet/pool.js';
import { ended } from '../src/fleet/state.js';
import { DEFAULT_LIMITS, type FleetEvent, type RunnerKind } from '../src/fleet/types.js';
import { deferred, done, FakeRunner, FakeWorkspace, openMission, play, PROFILE, question, quietMonitors, task, until, writer, type Reads, type Script } from './fleet-engine-kit.js';
import { tempDir } from './helpers.js';

/** Everybody decides by what there is and not by how often they were called, like a model that is asked again. */
const steady = (workspace: FakeWorkspace): Script => ({ id, title, agent, state }) => {
  const open = state.messages.find(row => row.to === id && row.kind === 'question' && !state.messages.some(other => other.replyTo === row.id));
  if (open) return { messages: [question(open.from, 'Take the blue one.', { kind: 'answer', replyTo: open.id })], next: agent.children.length ? 'wait' : 'continue' };
  const made = new Map(agent.children.map(child => [state.agents[child]!.title, child]));
  const plan = [writer('Shelf', ['src']), task('Asker'), writer('Door', ['door'], { after: [made.get('Shelf') ?? 'Shelf'] })].filter(item => !made.has(item.title));
  if (title === 'Lead' && plan.length) return { delegate: plan, next: 'wait' };
  if (title === 'Lead') return agent.children.every(child => ended(state.agents[child]!)) ? done('All of it is done.') : { next: 'wait' };
  if (agent.checks) return done('Looked at it.', { verdict: 'pass' });
  if (title === 'Asker' && !state.messages.some(row => row.from === id)) return { messages: [question('parent', 'Which colour?')], next: 'wait' };
  if (agent.grant.write) workspace.changed.set(id, [`${agent.grant.paths[0]}/file.ts`]);
  return done(`${title} is done.`);
};

test('wherever the program ends, the next one can take the mission up and bring it to the same end', async () => {
  const workspace = new FakeWorkspace();
  const whole = await openMission({ workspace, order: { review: 'other-family' }, script: steady(workspace) });
  await whole.run();
  assert.equal(whole.state.status, 'finished');
  const { events } = whole.log;
  assert.ok(events.length > 40);
  for (let length = 3; length < events.length; length++) {
    const before: FleetEvent[] = events.slice(0, length);
    const files = new FakeWorkspace();
    const next = await openMission({ workspace: files, script: steady(files), before: { events: before, blobs: whole.blobs, clock: whole.clock } });
    const where = `cut after ${length}: ${before.at(-1)!.type} ${JSON.stringify(before.at(-1)!.data).slice(0, 120)}`;
    // The folders of the writers are still on the disk.
    for (const row of Object.values(next.state.candidates)) if (row.state !== 'landed') files.changed.set(row.agentId, row.files);
    await next.run();
    if (next.state.status === 'interrupted') {
      assert.equal(next.runner.requests.length, 0, `${where}: nothing goes on by itself`);
      await next.engine.control('resume');
      await next.engine.settled();
    }
    assert.equal(next.state.status, 'finished', where);
    assert.deepEqual(next.state.order.map(id => next.state.agents[id]!).filter(row => row.role !== 'checker').map(row => [row.title, row.status]), [['Lead', 'done'], ['Shelf', 'done'], ['Asker', 'done'], ['Door', 'done']], where);
    assert.equal(next.state.totals.landed, 2, where);
    assert.equal(files.readers, 0, where);
  }
});

test('wherever the program ends, a reading that was under way is closed, and every line is read or named as left out', async () => {
  const script: Script = ({ title, agent, state }) => {
    const facts = Array.from({ length: 6 }, (_, index) => question('parent', `${title} saw thing ${index}.`, { kind: 'inform' }));
    if (title !== 'Lead') return { ...done(), messages: facts };
    return !agent.children.length ? { delegate: [task('One'), task('Two')], next: 'wait' } : agent.children.every(child => ended(state.agents[child]!)) ? done() : { next: 'wait' };
  };
  const reads: Reads = ({ prompt }) => [...prompt.matchAll(/^\[(e\d+)\] .*(\w+ saw thing 3)/gm)].map(([, line, quote]) => ({ line: line!, kind: 'scope-grew', quote: quote!, why: 'So.' }));
  const whole = await openMission({ script, reads });
  await whole.run();
  const { events } = whole.log;
  assert.deepEqual([whole.state.status, whole.state.reading.times, whole.state.reading.found], ['finished', 1, 2]);
  for (let length = 3; length < events.length; length++) {
    const next = await openMission({ script, reads, before: { events: events.slice(0, length), blobs: whole.blobs, clock: whole.clock } });
    const where = `cut after ${length}: ${events[length - 1]!.type}`;
    await next.run();
    if (next.state.status === 'interrupted') {
      assert.equal(next.state.reading.open, null, where);
      await next.engine.control('resume');
      await next.engine.settled();
    }
    const { status, reading, alerts } = next.state;
    assert.deepEqual([status, reading.open], ['finished', null], where);
    assert.equal(reading.lines + reading.left, next.log.events.filter(isLine).length, where);
    assert.ok(Object.keys(alerts).length <= 2, `${where}: what was found before the cut is not raised again`);
    assert.ok(!reading.found || Object.keys(alerts).length === 2, `${where}: what was found is told`);
  }
});

test('the same holds for a change that is sent back, held for the person and then accepted', async () => {
  const trouble = [{ state: 'returned' as const, why: 'checks' as const, detail: '1 test failed' }, { state: 'held' as const, why: 'doubt' as const, detail: 'a test is gone' }];
  const script = (workspace: FakeWorkspace): Script => ({ id, title, agent, state }) => {
    if (title === 'Lead') return !agent.children.length ? { delegate: [writer('Shelf', ['src'])], next: 'wait' } : ended(state.agents[agent.children[0]!]!) ? done() : { next: 'wait' };
    workspace.changed.set(id, ['src/file.ts']);
    return done();
  };
  const accept = async (mission: Awaited<ReturnType<typeof openMission>>) => {
    for (const ticket of mission.tickets()) if (ticket.kind === 'doubt') await mission.engine.answer(ticket.id, 'accept');
    await mission.engine.settled();
  };
  const workspace = new FakeWorkspace();
  workspace.outcomes = [...trouble];
  const whole = await openMission({ workspace, script: script(workspace) });
  await whole.run();
  await accept(whole);
  assert.deepEqual([whole.state.status, whole.state.totals.landed], ['finished', 1]);
  for (let length = 3; length < whole.log.events.length; length++) {
    const files = new FakeWorkspace();
    const next = await openMission({ workspace: files, script: script(files), before: { events: whole.log.events.slice(0, length), blobs: whole.blobs, clock: whole.clock } });
    files.outcomes = trouble.slice(next.events('candidate.state').filter(event => ['returned', 'held'].includes(event.data.state)).length);
    for (const row of Object.values(next.state.candidates)) if (row.state !== 'landed') files.changed.set(row.agentId, row.files);
    await next.run();
    if (next.state.status === 'interrupted') await next.engine.control('resume');
    await next.engine.settled();
    await accept(next);
    assert.deepEqual([next.state.status, next.state.totals.landed, next.status('Shelf')], ['finished', 1, 'done'], `cut after ${length}: ${JSON.stringify(next.log.events[length - 1]).slice(0, 160)}`);
  }
});

/** A mission of one writer. The program ended when its change had landed and before the writer was called done. */
async function landedAndCut(script: (workspace: FakeWorkspace) => Script) {
  const first = new FakeWorkspace();
  const whole = await openMission({ workspace: first, script: script(first) });
  await whole.run();
  const landed = whole.log.events.findIndex(event => event.type === 'mission.workspace' && event.data.tip === 'trunk-1');
  assert.ok(landed > 0);
  const workspace = new FakeWorkspace();
  workspace.info = { ...workspace.info, tip: 'trunk-1' };
  return { workspace, before: { events: whole.log.events.slice(0, landed + 1), blobs: whole.blobs, clock: whole.clock } };
}
const oneWriter = (shelf: Script): Script => play({ Lead: ({ agent, state }) => !agent.children.length ? { delegate: [writer('Shelf', ['src'])], next: 'wait' } : ended(state.agents[agent.children[0]!]!) ? done('All of it is done.') : { next: 'wait' }, Shelf: shelf });

test('a change that was taken back before its author had ended does not come again', async () => {
  const prompts: string[] = [];
  const script = (workspace: FakeWorkspace) => oneWriter(({ id, request }) => {
    if (/was taken back by the owner/.test(request.prompt)) { prompts.push(request.prompt); return done('The shelf was taken back.'); }
    workspace.changed.set(id, ['src/file.ts']);
    return done();
  });
  const { workspace, before } = await landedAndCut(script);
  const next = await openMission({ workspace, script: script(workspace), before });
  await next.run();
  await next.engine.takeBack('c1');
  await next.engine.settled();
  if (next.state.status === 'interrupted') await next.engine.control('resume');
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.state.totals.landed, Object.values(next.state.candidates).map(({ state }) => state), prompts.length], ['finished', 0, ['taken-back'], 1]);
  assert.ok(workspace.calls.includes('start over a2'), 'and its folder does not hold it any more');
});

test('an author whose last answer is gone from the disk is asked once more, and its landed work counts', async () => {
  const script = (workspace: FakeWorkspace) => oneWriter(({ id, state }) => {
    if (state.totals.landed) return done('The shelf is there, as I said.');
    workspace.changed.set(id, ['src/file.ts']);
    return done();
  });
  const { workspace, before } = await landedAndCut(script);
  const answer = before.events.findLast(event => event.type === 'step.ended' && event.data.agentId === 'a2');
  assert.ok(answer?.type === 'step.ended' && answer.data.outputRef);
  const { get } = before.blobs;
  const blobs = { ...before.blobs, get: async (ref: string) => { if (ref === answer.data.outputRef) throw new Error('the text is gone'); return get.call(before.blobs, ref); } };
  const next = await openMission({ workspace, script: script(workspace), before: { ...before, blobs } });
  await next.run();
  if (next.state.status === 'interrupted') await next.engine.control('resume');
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.status('Shelf'), next.agent('Shelf').steps, next.state.totals.landed], ['finished', 'done', 2, 1]);
});

test('what a cut step had read is in the next prompt again, with a word about what happened', async () => {
  const hold = deferred<ReturnType<typeof done>>();
  const first = await openMission({ script: play({ Lead: ({ n }) => n === 1 ? { next: 'wait', delegate: [task('One')] } : hold.promise, One: () => hold.promise }) });
  first.runner.stubborn = true;
  first.engine.start();
  await until(() => first.status('One') === 'running' && first.status('Lead') === 'waiting');
  await first.engine.say('a1', 'Leave the shelves alone.');
  await until(() => first.status('Lead') === 'running');

  const prompts: string[] = [];
  const next = await openMission({ script: ({ title, request }) => { if (title === 'Lead') prompts.push(request.prompt); return title === 'Lead' && next.status('One') !== 'done' ? { next: 'wait' } : done(); }, before: { ...first, events: first.log.events } });
  await next.run();
  assert.equal(next.state.status, 'interrupted');
  await next.engine.control('resume');
  await next.engine.settled();
  assert.match(prompts[0]!, /Leave the shelves alone/);
  assert.match(prompts[0]!, /cut off/);
  assert.deepEqual([next.state.status, next.agent('One').misses], ['finished', 0]);
});

test('an answer that was only partly carried out is not called lost', async () => {
  const script: Script = ({ title, n }) => title === 'Lead' && n === 1 ? { delegate: [task('One'), task('Two')], next: 'wait' } : done();
  const first = await openMission({ script });
  await first.run();
  const events = first.log.events.slice(0, first.events('agent.created')[1]!.seq);
  const prompts: string[] = [];
  const next = await openMission({ script: ({ title, request }) => { if (title === 'Lead') prompts.push(request.prompt); return title === 'Lead' && next.status('One') !== 'done' ? { next: 'wait' } : done(); }, before: { ...first, events } });
  await next.run();
  await next.engine.control('resume');
  await next.engine.settled();
  assert.match(prompts[0]!, /some of it has happened and some has not/);
  assert.doesNotMatch(prompts[0]!, /answer was lost/);
  assert.equal(next.state.status, 'finished');
});

test('wrapping up goes on as wrapping up, also when the program ended in between', async () => {
  const hold = deferred<ReturnType<typeof done>>();
  const first = await openMission({ script: play({ Lead: ({ n }) => n === 1 ? { next: 'wait', delegate: [task('One')] } : done(), One: () => hold.promise }) });
  first.runner.stubborn = true;
  first.engine.start();
  await until(() => first.status('One') === 'running');
  await first.engine.control('finish');
  const next = await openMission({ script: () => done('What there is.'), before: { ...first, events: first.log.events } });
  await next.run();
  await next.engine.control('resume');
  assert.ok(['finishing', 'finished'].includes(next.state.status));
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.events('mission.status').map(event => event.data.status)], ['finished', ['running', 'finishing', 'interrupted', 'finishing', 'finished']]);
});

test('a paused mission that is opened again can be wrapped up directly', async () => {
  const first = await openMission({ script: () => ({ askOwner: [{ question: 'Go on?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' }) });
  await first.run();
  await first.engine.control('pause');
  const next = await openMission({ script: () => done('What there is.'), before: { ...first, events: first.log.events } });
  await next.run();
  assert.equal(next.state.status, 'paused');
  await next.engine.control('finish');
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.agent('Lead').report!.plain], ['finished', 'What there is.']);
});

test('an interrupted mission can be stopped without being resumed, and a stop that was cut off is brought to its end', async () => {
  const hold = deferred<ReturnType<typeof done>>();
  const first = await openMission({ script: play({ Lead: ({ n }) => n === 1 ? { next: 'wait', delegate: [task('One')] } : done(), One: () => hold.promise }) });
  first.runner.stubborn = true;
  first.engine.start();
  await until(() => first.status('One') === 'running');
  const events = [...first.log.events];
  const stopped = await openMission({ script: () => done(), before: { ...first, events } });
  await stopped.run();
  await stopped.engine.control('stop');
  assert.deepEqual([stopped.state.status, stopped.status('One'), stopped.runner.requests.length], ['stopped', 'stopped', 0]);

  void first.engine.control('stop');
  await until(() => first.state.status === 'stopping');
  const half = await openMission({ script: () => done(), before: { ...first, events: first.log.events } });
  await half.run();
  assert.deepEqual([half.state.status, half.status('One'), half.status('Lead')], ['stopped', 'stopped', 'stopped']);
});

test('a mission that is over stays as it is when it is opened again, and its landed work can still be moved', async () => {
  const workspace = new FakeWorkspace();
  const first = await openMission({ workspace, order: { review: 'none' }, script: steady(workspace) });
  await first.run();
  const again = await openMission({ workspace, script: steady(workspace), before: { ...first, events: first.log.events } });
  const { lastSeq } = again.log;
  await again.run();
  assert.deepEqual([again.log.lastSeq, again.runner.requests.length, again.clock.pending], [lastSeq, 0, 0]);
  await assert.rejects(again.engine.control('resume'), /已经结束/);
  await again.engine.takeBack('c1');
  await again.engine.settled();
  assert.equal(again.state.candidates.c1!.state, 'taken-back');
  await again.engine.promote();
  assert.equal(again.state.promoted!.commit, 'trunk-3');
});

test('what the monitors find is written once and then counted, and one that breaks does no harm', async () => {
  const found: AlertInput = { key: 'loud', kind: 'jargon', level: 'look', agentIds: ['a1'], args: {} };
  let looks = 0;
  const { run, state, engine } = await openMission({
    script: play({ Lead: ({ n }) => n < 3 ? { next: 'continue' } : done() }),
    monitors: { observe: event => { if (event.type === 'step.ended') return [found]; if (event.type === 'step.started') throw new Error('a monitor broke'); return []; }, tick: () => { looks += 1; return []; } },
  });
  await run();
  assert.deepEqual([state.status, Object.values(state.alerts).map(alert => alert.again)], ['finished', [2]]);
  assert.equal(looks, 1); // the clock did not move
  await engine.closeAlert('w1');
  assert.equal(state.alerts.w1!.closed, true);
  await assert.rejects(engine.closeAlert('w9'), /没有这条告警/);
});

test('a matter that was raised before the program ended is not raised a second time after it', async () => {
  const found: AlertInput = { key: 'loud', kind: 'jargon', level: 'look', agentIds: ['a1'], args: {} };
  const monitors = () => ({ observe: (event: FleetEvent) => event.type === 'step.ended' ? [found] : [], tick: () => [] });
  const first = await openMission({ script: ({ n }) => n < 3 ? { next: 'continue' } : new Promise(() => undefined), monitors: monitors() });
  first.engine.start();
  await until(() => first.runner.running === 1 && first.runner.requests.length === 3);
  await first.engine.shutdown(1_000);
  const next = await openMission({ script: () => done(), monitors: monitors(), before: { events: first.log.events, blobs: first.blobs, clock: first.clock } });
  await next.run();
  await next.engine.control('resume');
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.events('alert.raised').length], ['finished', 1]);
  assert.equal(next.state.alerts.w1!.again, next.events('step.ended').length - 1);
});

test('with the real log and the real clock a mission ends, is on the disk, and reads back as the same state', async () => {
  const dir = tempDir('fleet-engine-');
  const log = openMissionLog(dir, 'm-real');
  const blobs = openBlobs(path.join(dir, 'blobs'));
  const request = `Tidy up the shop. ${'All of it. '.repeat(18_000)}`; // longer than one event may be
  const order = { title: 'Lead', request, language: 'zh' as const, workspace: null, checks: [], review: 'none' as const, web: false, reader: PROFILE.checker, profile: PROFILE, limits: DEFAULT_LIMITS, simulated: true };
  await log.commit(...openingEvents(order, { request: { ref: await blobs.put(request), hash: 'hash' }, brief: await blobs.put(request) }));
  const facts = (title: string) => Array.from({ length: 5 }, (_, index) => question('parent', `${title} saw thing ${index}.`, { kind: 'inform' }));
  const script: Script = ({ n, title }) => title !== 'Lead' ? { ...done(), messages: facts(title) } : n === 1 ? { ...quietStep(), delegate: [task('One'), task('Two')], next: 'wait' } : done();
  const runner = new FakeRunner('scripted', 8, script, () => log.state);
  const runners = new Map<RunnerKind, FakeRunner>([['scripted', runner]]);
  const engine = new MissionEngine({ log, blobs, runners, pool: new RunnerPool(runners), workspace: null, monitors: quietMonitors, stepRoot: path.join(dir, 'steps') });
  engine.start();
  await engine.settled();
  await engine.shutdown(100);
  assert.deepEqual([log.state.status, log.state.reading.times, log.state.reading.failed], ['finished', 1, 0]);
  await log.close();
  const again = openMissionLog(dir, 'm-real');
  assert.deepEqual(again.state, log.state);
  assert.ok(again.state.request.text.length < request.length && request.startsWith(again.state.request.text));
  await again.close();
});
