import assert from 'node:assert/strict';
import test from 'node:test';
import { quietStep, type DelegateItem, type StepOutput } from '../src/fleet/output.js';
import type { CandidateRow, MissionState } from '../src/fleet/types.js';
import { breathe, deferred, done, FakeWorkspace, openMission, play, PROFILE, result, task, until, writer, type Script } from './fleet-engine-kit.js';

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
  assert.deepEqual([look.access, look.cwd], ['read', workspace.folder('view')], 'exactly the change, not the folder of its author');
  assert.deepEqual([workspace.calls.filter(call => call.startsWith('view')).length, workspace.readers], [2, 0]);
  assert.match(look.prompt, /\+change/);
  const order = workspace.calls.filter(call => /^(test|view|land) /.test(call)).map(call => call.split(' ')[0]);
  assert.deepEqual(order, ['test', 'view', 'test', 'view', 'land'], 'the checks come before each look');
  assert.match(seen.filter(step => step.title === 'Shelf')[1]!.prompt, /The shelf has no back/);
});

test('without a model of another family nothing lands before the person has decided, once for all changes', async () => {
  for (const [answer, landed, ends] of [['land', 3, 'done'], ['set aside', 0, 'stopped']] as const) {
    const workspace = new FakeWorkspace();
    const { engine, run, state, agents, status, tickets } = await openMission({
      workspace, order: { review: 'other-family', profile: { ...PROFILE, checker: PROFILE.worker } },
      script: play({ Lead: leads(writer('a', ['a']), writer('b', ['b']), writer('c', ['c'], { after: ['a'] })), a: writes(workspace, 'a/x'), b: writes(workspace, 'b/x'), c: writes(workspace, 'c/x') }),
    });
    await run();
    assert.deepEqual([state.status, changes(state)], ['running', [['a', 'held', 'review'], ['b', 'held', 'review']]]);
    assert.deepEqual(tickets().map(({ kind, about, options, ifNoAnswer }) => [kind, about, options, ifNoAnswer]), [['doubt', 'review', ['land', 'set aside'], null]]);
    assert.match(tickets()[0]!.question, /there is no model from another company\. Land them all the same, or not\? Later changes follow the same answer\.$/);
    await engine.answer(tickets()[0]!.id, answer);
    await engine.settled();
    assert.deepEqual([state.status, state.totals.landed, status('a'), status('b'), agents().some(row => row.checks)], ['finished', landed, ends, ends, false], answer);
    assert.deepEqual(changes(state).slice(0, 2), ['a', 'b'].map(name => landed ? [name, 'landed', null] : [name, 'dropped', 'review']), answer);
    assert.equal(Object.values(state.tickets).filter(ticket => ticket.about === 'review').length, 1, 'later changes follow the same answer');
  }
});

const costs = (tokens: number, output: Partial<StepOutput>) => result({ json: quietStep(output), usage: { input: tokens, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 } });
/** A checker that uses so many tokens for each look and only passes this one. */
const looks = (tokens: number, passes: number): Script => {
  let times = 0;
  return () => costs(tokens, done('Looked at it.', ++times < passes ? { verdict: 'fail', failures: ['Not yet.'] } : { verdict: 'pass' }));
};

test('a look is paid from further up when the parent of the author has too little left', async () => {
  const workspace = new FakeWorkspace();
  const look = looks(60_000, 2);
  const { run, state, agents, agent } = await openMission({
    workspace, order: { review: 'other-family' }, limits: { tokens: 1_000_000, depth: 2 },
    script: step => step.agent.checks ? look(step) : play({
      Lead: leads(task('Part', { role: 'manager', write: true, paths: ['src'], share: 0.01 })), Part: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts'),
    })(step),
  });
  await run();
  assert.deepEqual(agents().filter(row => row.checks).map(row => [row.parentId, row.depth]), [[agent('Part').id, 2], [agent('Lead').id, 1]]);
  assert.deepEqual([state.status, changes(state)], ['finished', [['Shelf', 'returned', 'review'], ['Shelf', 'landed', null]]]);
  assert.deepEqual(Object.values(state.tickets).map(({ kind }) => kind), ['final'], 'and nobody had to be asked');
});

test('a look that nobody can pay now waits until another one gives back what it did not use', async () => {
  const workspace = new FakeWorkspace();
  let most = 0;
  const { run, state, agents } = await openMission({
    workspace, order: { review: 'other-family' }, limits: { tokens: 300_000 },
    script: step => {
      most = Math.max(most, agents().filter(row => row.checks && row.status === 'running').length);
      if (step.agent.checks) return done('Looked at it.', { verdict: 'pass' });
      return play({
        // It goes on by itself after it has handed the work down, and that takes half of what was kept back.
        Lead: ({ n }) => n === 1 ? { delegate: [writer('a', ['a']), writer('b', ['b'])], next: 'continue' } : n === 2 ? costs(70_000, { next: 'wait' }) : done('Everything is done.'),
        a: writes(workspace, 'a/x'), b: writes(workspace, 'b/x'),
      })(step);
    },
  });
  await run();
  assert.deepEqual([state.status, state.totals.landed, most], ['finished', 2, 1]);
  assert.deepEqual(Object.values(state.candidates).map(row => row.checkedBy), agents().filter(row => row.checks).map(row => row.id));
  assert.deepEqual(Object.values(state.tickets).map(({ kind }) => kind), ['final'], 'and nobody had to be asked');
});

test('when the budget is not enough for the look the person is asked, and a higher limit answers it too', async () => {
  const workspace = new FakeWorkspace();
  const look = looks(70_000, 2);
  const { engine, run, state, tickets } = await openMission({
    workspace, order: { review: 'other-family' }, limits: { tokens: 300_000 },
    script: step => step.agent.checks ? look(step) : play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') })(step),
  });
  await run();
  assert.deepEqual([state.status, changes(state).at(-1), state.totals.landed], ['running', ['Shelf', 'held', 'review'], 0]);
  assert.match(tickets()[0]!.question, /have too little of their share left for another check/);
  await engine.setLimits({ tokens: 600_000 });
  await engine.settled();
  assert.deepEqual([state.status, changes(state).at(-1), tickets().map(({ kind }) => kind)], ['finished', ['Shelf', 'landed', null], ['final']]);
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

test('a change that fails its checks never reaches the one who looks, and the notes beside a yes go to the parent', async () => {
  const workspace = new FakeWorkspace();
  workspace.tests = [{ state: 'returned', why: 'checks', detail: '2 of 9 tests failed' }];
  const prompts: Record<string, string[]> = {};
  const { run, state, agents } = await openMission({
    workspace, order: { review: 'other-family' },
    script: step => {
      (prompts[step.agent.checks ? 'look' : step.title] ??= []).push(step.request.prompt);
      if (step.agent.checks) return done('Fine.', { verdict: 'pass', open: ['The door squeaks.'] });
      return play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') })(step);
    },
  });
  await run();
  assert.deepEqual([changes(state), agents().filter(row => row.checks).length], [[['Shelf', 'returned', 'checks'], ['Shelf', 'landed', null]], 1]);
  assert.match(prompts.Shelf![1]!, /2 of 9 tests failed/);
  assert.match(prompts.Lead!.at(-1)!, /let it pass\. It also noted this:[\s\S]*The door squeaks\./);
});

test('a verdict that was written before the checker was stopped still counts', async () => {
  const workspace = new FakeWorkspace();
  const script: Script = step => step.agent.checks ? done('Looked at it.', { verdict: 'pass' }) : play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') })(step);
  const whole = await openMission({ workspace, order: { review: 'other-family' }, script });
  await whole.run();
  const { events } = whole.log;
  const checker = whole.agents().find(row => row.checks)!.id;
  // The program ends right after the answer of the checker has arrived, and then the person stops the checker.
  const answered = events.findIndex(event => event.type === 'step.ended' && event.data.agentId === checker);
  assert.ok(answered > 0);
  const files = new FakeWorkspace();
  const next = await openMission({ workspace: files, script, before: { events: events.slice(0, answered + 1), blobs: whole.blobs, clock: whole.clock } });
  files.changed.set('a2', ['src/shelf.ts']);
  await next.run();
  await next.engine.control('stop', checker);
  if (next.state.status === 'interrupted') await next.engine.control('resume');
  await next.engine.settled();
  assert.deepEqual([next.state.candidates.c1!.state, next.state.candidates.c1!.checkedBy, Object.values(next.state.tickets).map(({ kind }) => kind)], ['landed', checker, ['final']]);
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

test('a change that was set aside is named with its branch when the person is asked at the end', async () => {
  const workspace = new FakeWorkspace();
  let looked = 0;
  const { engine, run, state, tickets, agent } = await openMission({
    workspace, order: { review: 'other-family' }, limits: { tokens: 300_000 },
    // The first look costs so much that there is nothing left for the second.
    script: step => step.agent.checks ? (looked += 1, costs(200_000, done('Looked at it.', { verdict: 'pass' })))
      : play({ Lead: leads(writer('First', ['a']), writer('Second', ['b'], { after: ['First'] })), First: writes(workspace, 'a/x'), Second: writes(workspace, 'b/x') })(step),
  });
  await run();
  await engine.answer(tickets()[0]!.id, 'set aside');
  await engine.settled();
  assert.deepEqual([state.status, looked, changes(state)], ['finished', 1, [['First', 'landed', null], ['Second', 'dropped', 'review']]]);
  assert.match(tickets()[0]!.question, new RegExp(`They are under flt/${state.id}/:\\n- ${agent('Second').id} “Second”$`));
  assert.ok(workspace.calls.includes(`drop ${agent('Second').id}`), 'which gives up the folder and keeps a branch with work that has not landed');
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

test('what the checks find when a change is gone is told to the person, with the order that it is on the record from the first moment', async () => {
  const workspace = new FakeWorkspace();
  const { engine, run, state, tickets } = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  await run();
  workspace.outcomes = [{ state: 'landed', verdict: 'doubt', detail: '3 tests fewer than before' }];
  await engine.takeBack('c1');
  assert.deepEqual([state.candidates.c1!.state, state.candidates.c1!.why], ['landed', 'owner'], 'ordered, and not done yet');
  await engine.settled();
  assert.deepEqual([state.candidates.c1!.state, state.totals.landed], ['taken-back', 0]);
  assert.match(tickets().at(-1)!.question, /“Shelf” has been taken back\. Without it the checks leave these questions: 3 tests fewer than before/);
});

test('an order to take back that the end of the program cut off is brought to its end at the next start', async () => {
  const script = (workspace: FakeWorkspace) => play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') });
  const first = new FakeWorkspace();
  const whole = await openMission({ workspace: first, script: script(first) });
  await whole.run();
  await whole.engine.takeBack('c1');
  await whole.engine.settled();
  const ordered = whole.log.events.findIndex(event => event.type === 'candidate.state' && event.by === 'owner');
  assert.ok(ordered > 0);
  for (const done of [true, false]) {
    const workspace = new FakeWorkspace();
    workspace.info = { ...workspace.info, tip: done ? 'trunk-2' : 'trunk-1' };
    if (done) workspace.unwritten = [{ candidateId: 'c1', takenBack: true, landing: { state: 'landed', why: null, files: ['src/shelf.ts'], commit: 'trunk-2', receiptId: null, verdict: 'passed', detail: '' } }];
    const next = await openMission({ workspace, script: script(workspace), before: { events: whole.log.events.slice(0, ordered + 1), blobs: whole.blobs, clock: whole.clock } });
    assert.equal(next.state.status, 'finished');
    await next.run();
    assert.deepEqual([next.state.candidates.c1!.state, next.state.workspace!.tip], done ? ['taken-back', 'trunk-2'] : ['landed', 'trunk-1']);
    const told = next.tickets().map(({ kind, question }) => [kind, /closed before it was done.*press “Take back” again/.test(question)]);
    if (done) assert.deepEqual(told, [], 'nothing of the mission is left on the trunk, so there is no last question');
    else assert.deepEqual([told.filter(([kind]) => kind === 'landing'), next.state.candidates.c1!.why], [[['landing', true]], null], 'and it can be ordered anew');
  }
});

/** A finished mission with one change on the trunk, and the person has committed something of their own meanwhile. */
async function withOwnCommits() {
  const workspace = new FakeWorkspace();
  const mission = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  await mission.run();
  workspace.ahead = 'own-1';
  /** The one question that is open, and its text. */
  const asked = () => {
    const [ticket, ...more] = mission.tickets();
    assert.deepEqual([ticket?.kind, ticket?.options, more], ['final', ['promote', 'leave'], []]);
    return ticket!;
  };
  return { ...mission, workspace, asked };
}

test('commits of the person go to the trunk first, and then the person is asked again', async () => {
  const { engine, state, workspace, asked } = await withOwnCommits();
  const checksRun = deferred();
  workspace.checksRun = checksRun.promise;
  await engine.answer(asked().id, 'promote');
  assert.match(asked().question, /main has new commits\. They are being put into the branch of the mission, flt\/m-test\/trunk, and checked/);
  await assert.rejects(engine.answer(asked().id, 'promote'), /正在把你的新提交合到任务的分支上/);
  assert.deepEqual([state.workspace!.tip, state.promoted], ['trunk-1', null]);
  checksRun.resolve();
  await engine.settled();
  assert.match(asked().question, /Your new commits are in the branch of the mission, flt\/m-test\/trunk, and the checks passed\. Bring it all into main now\?/);
  assert.deepEqual([state.workspace!.tip, state.promoted], ['trunk-2', null], 'the branch of the person waits for another yes');
  await engine.answer(asked().id, 'promote');
  assert.equal(state.promoted!.commit, 'trunk-2');
  assert.deepEqual(workspace.calls.slice(-3), ['promote', 'take in own-1', 'promote']);
});

test('commits of the person that do not fit leave everything as it is, and the question says what to do', async () => {
  const { engine, state, workspace, asked } = await withOwnCommits();
  workspace.outcomes = [{ state: 'returned', why: 'conflict', detail: 'both changed src/shelf.ts' }, { state: 'landed', verdict: 'doubt', detail: 'fewer tests than before' }];
  await engine.promote();
  await engine.settled();
  assert.match(asked().question, /^Your new commits on main and the work of the mission could not be put together:\nboth changed src\/shelf\.ts\nPut it right on main, commit, then press “Try again”\. You can also merge there yourself:\ngit merge flt\/m-test\/trunk$/);
  assert.equal(asked().about, 'own', 'the page shows another button');
  assert.deepEqual([state.workspace!.tip, state.promoted], ['trunk-1', null]);
  await engine.promote();
  await engine.settled();
  assert.match(asked().question, /these questions:\nfewer tests than before\n/);
  assert.equal(state.workspace!.tip, 'trunk-2');

  // The program ends while the checks run.
  workspace.ahead = 'own-2';
  workspace.checksRun = new Promise(() => undefined);
  await engine.promote();
  await engine.shutdown(0);
  assert.match(asked().question, /it was stopped[\s\S]*Press “Try again” to start over/);
  assert.equal(state.workspace!.tip, 'trunk-2');
});

test('the person has the trunk checked out: told once, with the folder, and the question goes away by itself', async () => {
  const workspace = new FakeWorkspace();
  const { engine, state, tickets } = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  const free = deferred();
  const { land } = workspace;
  workspace.land = async (...args) => {
    workspace.onBlocked!('F:/shop');
    await free.promise;
    workspace.onBlocked!(null);
    return land.apply(workspace, args);
  };
  engine.start();
  await until(() => tickets().length > 0);
  workspace.onBlocked!('F:/shop');
  await breathe();
  assert.deepEqual([tickets().map(({ kind, about, options }) => [kind, about, options]), state.candidates.c1!.state], [[['landing', 'trunk', []]], 'queued'], 'there is nothing to press');
  assert.match(tickets()[0]!.question, /F:\/shop[^]*and this goes away by itself\.$/);
  free.resolve();
  await engine.settled();
  assert.deepEqual([state.status, state.totals.landed, tickets().map(({ kind }) => kind)], ['finished', 1, ['final']]);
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
