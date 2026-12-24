import assert from 'node:assert/strict';
import test from 'node:test';
import type { DelegateItem } from '../src/fleet/output.js';
import type { CandidateRow, MissionState } from '../src/fleet/types.js';
import { breathe, deferred, done, FakeWorkspace, openMission, play, PROFILE, until, writer, type Script } from './fleet-engine-kit.js';

const leads = (...items: DelegateItem[]): Script => ({ n }) => n === 1 ? { delegate: items, next: 'wait' } : done('Everything below is done.');
const changes = (state: MissionState): [string, CandidateRow['state'], CandidateRow['why']][] => Object.values(state.candidates).map(row => [row.title, row.state, row.why]);
/** Writes its file in every step and says that it is done. */
const writes = (workspace: FakeWorkspace, file: string, plain = 'Written.'): Script => ({ id }) => { workspace.changed.set(id, [file]); return done(plain); };

test('a change lands after the checks, and only then its author is done; at the end the person is asked where it goes', async () => {
  const workspace = new FakeWorkspace();
  const checksRun = deferred();
  workspace.checksRun = checksRun.promise;
  const { engine, state, status, agent, tickets } = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  engine.start();
  await until(() => state.candidates.c1?.state === 'testing');
  assert.deepEqual([status('Shelf'), agent('Shelf').wait!.for, agent('Shelf').report], ['waiting', 'landing', null]);
  checksRun.resolve();
  await engine.settled();
  assert.deepEqual([state.status, status('Shelf'), state.candidates.c1!.state, state.candidates.c1!.verdict, state.workspace!.tip], ['finished', 'done', 'landed', 'passed', 'trunk-1']);
  const { commit, verdict, files } = agent('Shelf').report!.facts;
  assert.deepEqual([commit, verdict, files], ['trunk-1', 'passed', ['src/shelf.ts']]);
  assert.ok(workspace.calls.includes('drop a2'));
  assert.deepEqual(tickets().map(({ kind, options }) => [kind, options]), [['final', ['promote', 'leave']]]);
  await engine.answer(tickets()[0]!.id, 'promote');
  assert.deepEqual([state.promoted!.commit, tickets().length, workspace.calls.at(-1)], ['trunk-1', 0, 'promote']);
});

test('changes land one after the other, never two at once', async () => {
  const workspace = new FakeWorkspace();
  let now = 0;
  let most = 0;
  const { land } = workspace;
  workspace.land = async (...args) => {
    most = Math.max(most, ++now);
    await breathe();
    try { return await land.apply(workspace, args); } finally { now -= 1; }
  };
  const names = ['a', 'b', 'c', 'd'];
  const { run, state } = await openMission({ workspace, script: play({ Lead: leads(...names.map(name => writer(name, [name]))), ...Object.fromEntries(names.map(name => [name, writes(workspace, `${name}/x.ts`)])) }) });
  await run();
  assert.deepEqual([state.status, state.totals.landed, most, state.workspace!.tip], ['finished', 4, 1, 'trunk-4']);
});

test('a change that comes back with a conflict is mended by its author and then lands', async () => {
  const workspace = new FakeWorkspace();
  workspace.outcomes = [{ state: 'returned', why: 'conflict', detail: 'src/shelf.ts was changed by a3' }];
  workspace.conflict = ['src/shelf.ts'];
  const prompts: string[] = [];
  const { run, state, agent } = await openMission({
    workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: step => { prompts.push(step.request.prompt); return writes(workspace, 'src/shelf.ts')(step); } }),
  });
  await run();
  assert.deepEqual([state.status, agent('Shelf').steps, agent('Shelf').returns], ['finished', 2, 1]);
  assert.deepEqual(changes(state), [['Shelf', 'returned', 'conflict'], ['Shelf', 'landed', null]]);
  assert.match(prompts[1]!, /was changed by a3/);
  assert.match(prompts[1]!, /conflict markers.*src\/shelf\.ts/);
  assert.ok(workspace.calls.includes('refresh a2'));
});

test('a change that comes back too often ends its author as failed, and the parent decides what follows', async () => {
  const workspace = new FakeWorkspace();
  workspace.outcomes = Array.from({ length: 9 }, () => ({ state: 'returned' as const, why: 'checks' as const, detail: '3 tests failed' }));
  const { run, state, status, agent } = await openMission({ workspace, limits: { returns: 2 }, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  await run();
  assert.deepEqual([status('Shelf'), agent('Shelf').why, agent('Shelf').steps, state.totals.landed, state.status], ['failed', 'returns', 3, 0, 'finished']);
});

test('another family looks at a change first: what it finds goes back to the author, and what it passes lands', async () => {
  const workspace = new FakeWorkspace();
  const seen: { title: string; access: string; cwd: string; prompt: string }[] = [];
  let looks = 0;
  const { run, state, agent, agents } = await openMission({
    workspace, order: { review: 'other-family' },
    script: step => {
      const { access, cwd, prompt } = step.request;
      seen.push({ title: step.title, access, cwd, prompt });
      if (step.agent.checks) return done('Looked at it.', ++looks === 1 ? { verdict: 'fail', failures: ['The shelf has no back.'] } : { verdict: 'pass' });
      return play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') })(step);
    },
  });
  await run();
  const checkers = agents().filter(row => row.role === 'checker');
  assert.deepEqual(checkers.map(row => [row.parentId, row.seat.family, row.status, row.checks]), [['a1', 'south', 'done', 'c1'], ['a1', 'south', 'done', 'c2']]);
  assert.deepEqual(changes(state), [['Shelf', 'returned', 'review'], ['Shelf', 'landed', null]]);
  assert.deepEqual([state.candidates.c2!.checkedBy, agent('Shelf').steps, state.status], [checkers[1]!.id, 2, 'finished']);
  const look = seen.find(step => step.title.startsWith('Check'))!;
  assert.deepEqual([look.access, look.cwd], ['read', workspace.folder('a2')]);
  assert.match(look.prompt, /\+change/);
  assert.match(seen.filter(step => step.title === 'Shelf')[1]!.prompt, /The shelf has no back/);
});

test('without a model of another family the person is told once, and changes land without that look', async () => {
  const workspace = new FakeWorkspace();
  const { run, state, agents, tickets } = await openMission({
    workspace, order: { review: 'other-family', profile: { ...PROFILE, checker: PROFILE.worker } },
    script: play({ Lead: leads(writer('a', ['a']), writer('b', ['b'])), a: writes(workspace, 'a/x'), b: writes(workspace, 'b/x') }),
  });
  await run();
  assert.deepEqual([agents().length, state.totals.landed], [3, 2]);
  assert.equal(Object.values(state.tickets).filter(ticket => ticket.kind === 'doubt').length, 1);
  assert.deepEqual(tickets().map(ticket => ticket.kind), ['final']);
});

test('a checker without a verdict is asked once more; then the change waits for the person', async () => {
  const workspace = new FakeWorkspace();
  const { engine, run, state, status, tickets, agents } = await openMission({
    workspace, order: { review: 'other-family' },
    script: step => step.agent.checks ? done('Hard to say.') : play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') })(step),
  });
  await run();
  assert.equal(agents().find(row => row.checks)!.steps, 2);
  assert.deepEqual([state.candidates.c1!.state, state.candidates.c1!.why, status('Shelf')], ['held', 'review', 'waiting']);
  assert.deepEqual(tickets().map(({ kind, options, ifNoAnswer, about }) => [kind, options, ifNoAnswer, about]), [['doubt', ['accept', 'send back', 'drop'], null, 'c1']]);
  await engine.answer(tickets()[0]!.id, 'accept');
  await engine.settled();
  // It has not been tested yet, so it goes the usual way.
  assert.ok(workspace.calls.includes('land c1') && !workspace.calls.includes('accept c1'));
  assert.deepEqual([state.candidates.c1!.state, state.status], ['landed', 'finished']);
});

const held = () => {
  const workspace = new FakeWorkspace();
  workspace.outcomes = [{ state: 'held', why: 'doubt', detail: 'a test was made weaker', verdict: 'doubt' }];
  return workspace;
};

test('a held change waits for the person however long it takes, and lands when the person accepts it', async () => {
  const workspace = held();
  const { engine, run, pass, state, status, tickets } = await openMission({ workspace, limits: { minutes: 100_000 }, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  await run();
  await pass(72 * 3_600_000);
  assert.deepEqual([state.candidates.c1!.state, status('Shelf'), state.status], ['held', 'waiting', 'running']);
  assert.match(tickets()[0]!.question, /a test was made weaker/);
  await engine.answer(tickets()[0]!.id, 'accept');
  await engine.settled();
  assert.ok(workspace.calls.includes('accept c1'));
  assert.deepEqual([state.candidates.c1!.state, state.status, state.totals.landed], ['landed', 'finished', 1]);
});

test('a held change can be sent back or dropped', async () => {
  for (const [answer, status, landed] of [['send back', 'done', 1], ['drop', 'stopped', 0]] as const) {
    const workspace = held();
    const mission = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
    await mission.run();
    await mission.engine.answer(mission.tickets()[0]!.id, answer);
    await mission.engine.settled();
    assert.deepEqual([mission.status('Shelf'), mission.state.totals.landed, mission.state.status], [status, landed, 'finished'], answer);
  }
});

test('stopping the author drops a change that waits, closes its question and stops who was checking it', async () => {
  const workspace = held();
  const { engine, run, state, status, agent, tickets } = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  await run();
  await engine.control('stop', agent('Shelf').id);
  await engine.settled();
  assert.deepEqual([state.candidates.c1!.state, status('Shelf'), tickets().length, state.status], ['dropped', 'stopped', 0, 'finished']);

  const second = new FakeWorkspace();
  const checked = await openMission({
    workspace: second, order: { review: 'other-family' },
    script: step => step.agent.checks ? new Promise(() => undefined) : play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(second, 'src/shelf.ts') })(step),
  });
  checked.engine.start();
  await until(() => checked.agents().some(row => row.checks && row.status === 'running'));
  await checked.engine.control('stop', checked.agent('Shelf').id);
  await checked.engine.settled();
  assert.deepEqual([checked.agents().find(row => row.checks)!.status, changes(checked.state), checked.state.status], ['stopped', [['Shelf', 'dropped', null]], 'finished']);
});

test('stopping the mission does not wait for checks that may take minutes', async () => {
  const workspace = new FakeWorkspace();
  workspace.checksRun = new Promise(() => undefined);
  const { engine, state, status } = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  engine.start();
  await until(() => state.candidates.c1?.state === 'testing');
  await engine.control('stop');
  assert.deepEqual([state.status, status('Shelf'), state.candidates.c1!.state], ['stopped', 'stopped', 'dropped']);
  assert.ok(workspace.calls.includes('dispose false'));
});

test('files that cannot be landed because of a mistake of ours fail their author, not the mission', async () => {
  const workspace = new FakeWorkspace();
  workspace.land = async () => { throw new Error('git is gone'); };
  const { run, state, status, agent } = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  await run();
  assert.deepEqual([status('Shelf'), agent('Shelf').why, state.candidates.c1!.state, state.status], ['failed', 'program: git is gone', 'dropped', 'finished']);
});

test('the person takes a landed change back: the lead is told, and a refusal by the checks is shown', async () => {
  const workspace = new FakeWorkspace();
  const { engine, run, state, tickets } = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  await run();
  workspace.outcomes = [{ state: 'returned', why: 'checks', detail: 'others need it' }];
  await engine.takeBack('c1');
  await engine.settled();
  assert.equal(state.candidates.c1!.state, 'landed');
  assert.match(tickets().at(-1)!.question, /others need it/);
  await engine.takeBack('c1');
  await engine.settled();
  assert.deepEqual([state.candidates.c1!.state, state.totals.landed], ['taken-back', 0]);
  await assert.rejects(engine.takeBack('c1'), /只有已经落地/);
  await assert.rejects(engine.takeBack('c9'), /没有这份修改/);
});

test('a report that does not fit the facts comes back once, and is then filed with the difference on it', async () => {
  const workspace = new FakeWorkspace();
  const prompts: string[] = [];
  const { run, state, agent } = await openMission({
    workspace, script: play({
      Lead: leads(writer('Shelf', ['src'])),
      // Says that it has written something, and nothing has changed.
      Shelf: ({ request }) => { prompts.push(request.prompt); return done('I read the whole project.', { claims: [{ text: 'I read 40 files', kind: 'read', done: 40, of: 40 }] }); },
    }),
  });
  await run();
  assert.equal(agent('Shelf').steps, 2);
  assert.match(prompts[1]!, /does not fit what the program saw/);
  assert.ok(agent('Shelf').report!.gate.length >= 1);
  assert.deepEqual([state.status, state.totals.landed, changes(state)], ['finished', 0, []]);
});
