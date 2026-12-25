/** Promises that were broken in hard situations: an order before "Go on", a limit that moves, a program that may still run. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Landing } from '../src/fleet/contracts.js';
import { quietStep } from '../src/fleet/output.js';
import type { RunnerKind } from '../src/fleet/types.js';
import { breathe, deferred, done, failure, FakeWorkspace, openMission, play, PROFILE, result, task, until, writer, type Script } from './fleet-engine-kit.js';

type Mission = Awaited<ReturnType<typeof openMission>>;
const never: Script = () => new Promise(() => undefined);
const MINUTE = 60_000;
/** The lead hands out this work, waits until all of it has ended, and is done. */
const leads = (...items: ReturnType<typeof task>[]): Script => ({ agent, state }) => !agent.children.length ? { delegate: items, next: 'wait' }
  : agent.children.every(id => ['done', 'failed', 'stopped'].includes(state.agents[id]!.status)) ? done('All of it is done.') : { next: 'wait' };
const writes = (workspace: FakeWorkspace, file: string): Script => ({ id }) => { workspace.changed.set(id, [file]); return done(); };
/** Killed after this event: nothing is written any more. */
const killed = ({ log, blobs, clock }: Mission, upTo = log.events.length) => ({ events: log.events.slice(0, upTo), blobs, clock });

test('an order before "Go on" goes by what git holds: a change that is on the trunk is not landed a second time', async () => {
  const workspace = new FakeWorkspace();
  workspace.outcomes = [{ state: 'held', why: 'doubt', detail: 'no test ran' }];
  const script = (files: FakeWorkspace) => play({ Lead: leads(writer('Release', ['src'])), Release: writes(files, 'src/version') });
  const first = await openMission({ workspace, script: script(workspace) });
  await first.run();
  await first.engine.answer(first.tickets()[0]!.id, 'accept');
  await first.engine.settled();
  assert.deepEqual([first.state.status, first.state.totals.landed], ['finished', 1]);
  // Accepted, landed in git, and killed before that was written down.
  const landed = first.events('candidate.state').find(event => event.data.state === 'landed')!;
  const landing: Landing = { state: 'landed', why: null, files: ['src/version'], commit: 'trunk-1', receiptId: 'receipt-1', verdict: 'doubt', detail: '' };
  for (const order of ['say', 'promote'] as const) {
    const files = new FakeWorkspace();
    Object.assign(files, { unwritten: [{ candidateId: 'c1', takenBack: false, landing }], info: { ...files.info, tip: 'trunk-1' } });
    const next = await openMission({ workspace: files, script: script(files), before: killed(first, landed.seq - 1) });
    await next.run();
    assert.equal(next.state.status, 'interrupted');
    if (order === 'say') await next.engine.say('a1', 'Good morning.');
    else await next.engine.promote();
    assert.deepEqual([next.state.candidates.c1!.state, next.state.totals.landed], ['landed', 1], order);
    await next.engine.control('resume');
    await next.engine.settled();
    assert.deepEqual([next.state.status, next.agent('Release').steps, files.calls.filter(call => /^(?:land|accept)/.test(call))], ['finished', 1, []], order);
  }
});

test('a mission that began without a commit goes on after the folder has got one', async () => {
  const bare = { id: 'w', label: 'shop', path: '/shop', base: null, branch: null, trunk: null, tip: null };
  const asks: Script = ({ n }) => n === 1 ? { askOwner: [{ question: 'Do empty lines count?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' } : done('Two.');
  const first = await openMission({ workspace: new FakeWorkspace(), order: { workspace: bare }, script: asks });
  await first.run();
  // A repository by now, with a trunk of its own. Asking it what this mission has landed would be an error of git.
  const files = new FakeWorkspace();
  files.landedSince = async () => { throw new Error('ambiguous argument'); };
  const next = await openMission({ workspace: files, script: asks, before: killed(first) });
  await next.run();
  await next.engine.answer(next.tickets()[0]!.id, 'No.');
  await next.engine.control('resume');
  await next.engine.settled();
  assert.equal(next.state.status, 'finished');
});

test('after a kill nobody works again in the folder of a program that may still run; whoever only reads goes on', async () => {
  const seat = { runner: 'codex' as RunnerKind, model: 'south-model', effort: 'high', family: 'south' };
  const order = { profile: { ...PROFILE, worker: seat } };
  const script = (work: Script) => play({ Lead: leads(writer('Prices', ['src']), task('Reader')), Prices: work, Reader: work });
  const first = await openMission({ workspace: new FakeWorkspace(), others: ['codex'], order, script: script(never) });
  first.engine.start();
  await until(() => first.status('Prices') === 'running' && first.status('Reader') === 'running');
  for (const twice of [false, true]) {
    let next = await openMission({ workspace: new FakeWorkspace(), others: ['codex'], order, script: script(() => done()), before: killed(first) });
    await next.run();
    // The program is closed and started once more before the person comes.
    if (twice) next = await openMission({ workspace: new FakeWorkspace(), others: ['codex'], order, script: script(() => done()), before: killed(next, next.events('agent.stopping')[0]!.seq) });
    if (twice) await next.run();
    await next.engine.control('resume');
    await next.engine.settled();
    assert.deepEqual([next.status('Prices'), next.agent('Prices').why, next.agent('Prices').steps, next.status('Reader')], ['failed', 'unknown-exit', 1, 'done'], `twice: ${twice}`);
    assert.deepEqual([next.state.status, next.workspace!.calls.includes('drop a2')], ['finished', false]);
  }
});

test('closing the workbench does not fail a lead whose program could not be seen to end; a writer is not used again', async () => {
  const gone = (): Script => ({ request }) => new Promise(resolve => { request.signal.addEventListener('abort', () => { resolve(failure('cancelled', { exitConfirmed: false })); }); });
  const mission = await openMission({ workspace: new FakeWorkspace(), script: play({ Lead: step => step.n === 1 ? { delegate: [writer('Prices', ['src']), task('Asker')], next: 'wait' } : gone()(step), Prices: gone(), Asker: () => done() }) });
  mission.runner.stubborn = true;
  mission.engine.start();
  await until(() => mission.status('Prices') === 'running' && mission.status('Asker') === 'done');
  await mission.engine.say('a1', 'Good night.');
  await until(() => mission.status('Lead') === 'running');
  await mission.engine.shutdown(8_000);
  assert.deepEqual([mission.state.status, mission.status('Lead'), mission.agent('Prices').stopping], ['interrupted', 'ready', true]);
});

test('what a checker says about the files of the author is held against the change of the author', async () => {
  const workspace = new FakeWorkspace();
  const { run, agents, state } = await openMission({
    workspace, order: { review: 'other-family' },
    script: step => step.agent.checks ? done('The author changed 1 file. I changed nothing.', { verdict: 'pass' }) : play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') })(step),
  });
  await run();
  const checker = agents().find(row => row.checks)!;
  assert.deepEqual([checker.steps, checker.report!.gate, checker.report!.facts.files, state.totals.landed], [1, [], [], 1]);
});

test('that the checks refused to take a change back is still told when the mission has ended', async () => {
  const workspace = new FakeWorkspace();
  const last = deferred();
  const { engine, state, tickets, status } = await openMission({
    workspace, script: play({ Lead: async step => { if (step.n < 3) return step.n === 1 ? { delegate: [writer('Discount', ['src'])], next: 'wait' } : { next: 'continue' }; await last.promise; return done(); }, Discount: writes(workspace, 'src/discount') }),
  });
  engine.start();
  await until(() => status('Lead') === 'running' && state.totals.landed === 1);
  workspace.outcomes = [{ state: 'returned', why: 'checks', detail: 'the banner still promises it' }];
  await engine.takeBack('c1');
  await until(() => tickets().some(({ kind }) => kind === 'landing'));
  last.resolve();
  await engine.settled();
  assert.equal(state.status, 'finished');
  const refused = tickets().find(({ kind }) => kind === 'landing');
  assert.match(refused?.question ?? '', /was not taken back: the banner still promises it/);
  await engine.answer(refused!.id, 'ok');
  assert.ok(!tickets().includes(refused!));
});

test('when the log has failed the checks end too, because nobody could write down what lands', async t => {
  t.mock.method(process.stderr, 'write', () => true);
  const workspace = new FakeWorkspace();
  workspace.checksRun = never({} as never) as Promise<never>;
  const { engine, log, state } = await openMission({ workspace, script: play({ Lead: leads(writer('Shelf', ['src'])), Shelf: writes(workspace, 'src/shelf.ts') }) });
  engine.start();
  await until(() => state.candidates.c1?.state === 'testing');
  log.fail('ENOSPC: no space left on device');
  await breathe();
  assert.ok(workspace.calls.includes('dispose false'));
});

const costs = (tokens: number, usd: number) => ({ usage: { input: tokens - 100, cachedInput: 0, cacheWrite: 0, output: 100, reasoning: 0 }, usd });

test('a limit that the person lowers also holds for what was handed down before, and then the person is asked', async () => {
  for (const [patch, what] of [[{ usd: 6 }, 'usd'], [{ tokens: 300_000 }, 'tokens']] as const) {
    const may: boolean[] = [];
    const work = deferred();
    let raised = false;
    const mission = await openMission({
      limits: { usd: 40, tokens: 4_000_000 },
      script: play({
        Lead: leads(task('Worker')),
        Worker: async ({ n, request, state }) => {
          if (n === 1) { await work.promise; return result({ ...costs(200_000, 4), json: quietStep({ next: 'continue' }) }); }
          const { usd, tokens } = state.limits;
          may.push(request.mayspend(90_000, 1.9), request.mayspend(tokens - 200_000, usd! - 4), request.mayspend(tokens - 150_000, usd! - 3));
          return raised ? done() : failure('budget', { status: 'budget_pause' });
        },
      }),
    });
    const { engine, state, tickets, agent } = mission;
    engine.start();
    await until(() => mission.status('Worker') === 'running');
    await engine.control('pause');
    work.resolve();
    await engine.settled();
    await engine.setLimits(patch);
    await engine.control('resume');
    await engine.settled();
    assert.deepEqual(may.slice(0, 3), [true, false, false], `${what}: only what the mission has left`);
    assert.deepEqual([state.status, state.why, mission.status('Worker'), agent('Worker').misses], ['paused', 'budget', 'ready', 0], what);
    assert.match(tickets()[0]!.question, /^The mission has too little left for another step\./);
    raised = true;
    await engine.answer(tickets()[0]!.id, 'raise');
    await engine.settled();
    assert.equal(state.status, 'finished', what);
  }
});

test('a limit that was wrong only while a step ran costs nobody the work', async () => {
  const steps = [deferred(), deferred()];
  const { engine, state, status, agent } = await openMission({
    script: play({ Lead: leads(task('Counter')), Counter: async ({ n }) => { if (n > 2) return done('All counted.'); await steps[n - 1]!.promise; return result({ ...costs(40_000, 0.4), json: quietStep({ next: 'continue', summary: 'Half is done.' }) }); } }),
  });
  engine.start();
  await until(() => status('Counter') === 'running');
  await engine.setLimits({ usd: 0.52 });
  steps[0]!.resolve();
  await until(() => agent('Counter').steps === 2);
  assert.ok(agent('Counter').notices.some(({ kind }) => kind === 'budget'), 'it was told that this is its last step');
  await engine.setLimits({ usd: 50 });
  steps[1]!.resolve();
  await engine.settled();
  assert.deepEqual([status('Counter'), agent('Counter').report?.plain, state.status], ['done', 'All counted.', 'finished']);
});

test('the open question about a runner says what the pause that holds says', async () => {
  for (const [first, second, question, asked] of [
    [failure('rate_limited', { retryAfterMs: 5 * MINUTE }), failure('auth_failed'), /nobody is logged in/, 2],
    [failure('rate_limited', { retryAfterMs: 5 * MINUTE }), failure('rate_limited', { retryAfterMs: 300 * MINUTE }), /takes no more requests/, 2],
    [failure('rate_limited', { retryAfterMs: 5 * MINUTE }), failure('rate_limited', { retryAfterMs: 5 * MINUTE + 900 }), /takes no more requests/, 1],
  ] as const) {
    const mission = await openMission({ script: play({ Lead: leads(task('One'), task('Two')), One: () => first, Two: async () => { await until(() => Object.keys(mission.state.pauses).length > 0); return second; } }) });
    await mission.run();
    const open = mission.tickets().filter(({ kind }) => kind === 'runner');
    assert.equal(open.length, 1);
    assert.match(open[0]!.question, question);
    assert.equal(mission.events('ticket.opened').length, asked, 'nearly the same moment is no new question');
    if (asked === 2) assert.equal(open[0]!.until, mission.state.pauses.scripted!.until);
  }
});

test('"Go on" at a limit asks anew, with the limit that is reached now', async () => {
  const { engine, run, state, tickets, clock } = await openMission({
    limits: { tokens: 100_000, minutes: 10 }, script: ({ n }) => n === 1 ? result({ ...costs(100_000, 1), json: quietStep() }) : done(),
  });
  await run();
  const [old] = tickets();
  assert.equal(old!.about, 'tokens');
  clock.pass(MINUTE);
  await engine.control('resume');
  await engine.settled();
  assert.deepEqual([state.status, state.tickets[old!.id]!.answeredBy, tickets().map(({ kind, about }) => [kind, about])], ['paused', 'nobody', [['budget', 'tokens']]]);
});

test('a mission that its lead brought down is not written down as stopped by the person after a restart', async () => {
  const first = await openMission({ script: () => failure('invalid_output', { text: 'no' }) });
  await first.run();
  const stopping = first.events('mission.status').find(({ data }) => data.status === 'stopping')!;
  const next = await openMission({ script: () => done(), before: killed(first, stopping.seq) });
  await next.run();
  assert.deepEqual(next.events('mission.status').map(({ by, data }) => [by, data.status]), [['program', 'running'], ['program', 'stopping'], ['program', 'failed']]);
  assert.equal(next.state.why, 'lead: unknown');
});

test('what a step had read is read again when the program ended before its answer was carried out', async () => {
  const prompts: string[] = [];
  const lead: Script = ({ agent, request, n, state }) => {
    prompts.push(request.prompt);
    return !agent.children.length ? { delegate: [task('Painter')], next: 'wait' } : n === 2 || state.agents[agent.children[0]!]!.status !== 'done' ? { summary: 'Heard.', next: 'wait' } : done();
  };
  const paint = deferred();
  const first = await openMission({ script: play({ Lead: lead, Painter: async () => { await paint.promise; return done(); } }) });
  first.engine.start();
  await until(() => first.status('Lead') === 'waiting' && first.status('Painter') === 'running');
  await first.engine.say('a1', 'Paint the door dark blue.');
  await until(() => first.agent('Lead').steps === 2 && first.status('Lead') === 'waiting');
  const heard = first.events('step.ended').filter(({ data }) => data.agentId === 'a1')[1]!;
  prompts.length = 0;
  const next = await openMission({ script: play({ Lead: lead }), before: killed(first, heard.seq) });
  await next.run();
  await next.engine.control('resume');
  await next.engine.settled();
  assert.match(prompts[0]!, /### New: m1\n> Paint the door dark blue\./);
  assert.match(prompts[0]!, /some of it has happened and some has not/);
  assert.equal(next.state.status, 'finished');
  assert.ok(next.agents().every(row => row.heard === undefined) && !next.state.messages.some(row => !row.read));
});

test('while the folders of new writers are made, the place at the runner is free for somebody else', async () => {
  const workspace = new FakeWorkspace();
  const disk = deferred();
  const slot = workspace.slot.bind(workspace);
  let making = 0;
  let most = 0;
  workspace.slot = async id => { most = Math.max(most, ++making); await disk.promise; making--; return slot(id); };
  const names = ['One', 'Two', 'Three', 'Four'];
  const { engine, state, status, runner } = await openMission({
    workspace, limits: { running: 8 }, concurrency: 2,
    script: play({ Lead: leads(...names.map(name => writer(name, [name])), task('Reader')), Reader: () => done(), ...Object.fromEntries(names.map(name => [name, () => done()])) }),
  });
  engine.start();
  await until(() => status('Reader') === 'done');
  assert.deepEqual([making, runner.running], [2, 0], 'two at once, as many as the runner has places');
  disk.resolve();
  await engine.settled();
  assert.deepEqual([state.status, most, runner.peak <= 2], ['finished', 2, true]);
});

test('an agent hears that its letters went out although nobody was sent to work', async () => {
  let told = '';
  const { run } = await openMission({
    limits: { tokens: 45_000 },
    script: ({ n, request }) => { if (n === 1) return { delegate: [task('One')], board: [{ plain: 'Somebody is at it now.', detail: '', evidence: [] }], next: 'continue' }; told = request.prompt; return done(); },
  });
  await run();
  assert.match(told, /The letters and board entries of the same answer have gone out/);
});

