/** What a mission may still use when it wraps up, whatever its agents say, and what an agent does with its last step. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { FINISH_TOKENS } from '../src/fleet/launch.js';
import { quietStep, type StepOutput } from '../src/fleet/output.js';
import { ended } from '../src/fleet/state.js';
import { breathe, deferred, done, FakeWorkspace, openMission, play, question, result, task, until, writer } from './fleet-engine-kit.js';

const spends = (tokens: number) => ({ input: tokens, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 });
/** Everything that has kept a mission going after "finish": more hands, questions to everybody, and no report. */
const restless = (id: string, others: string[]): Partial<StepOutput> => ({
  delegate: [task(`More for ${id}`)], messages: others.map(other => question(other, `Where do you stand? ${id}`)),
  askOwner: [{ question: `May I, says ${id}?`, options: [], ifNoAnswer: null, blocking: true }], next: 'wait',
});

test('after "finish" at the limit everybody makes one step and no more, also when the agents keep each other busy and a change waits for the person', async () => {
  const workspace = new FakeWorkspace();
  const { engine, run, state, tickets, agents, runner } = await openMission({
    workspace, limits: { tokens: 1_000_000 },
    script: step => {
      const { title, n } = step;
      const talks = (tokens: number, other: string) => result({ usage: spends(tokens), json: quietStep(state.status === 'finishing' ? restless(title, [other]) : { messages: [question(other, `Where do you stand? ${n}`)], next: 'wait' }) });
      if (title === 'Lead') return n === 1 ? { delegate: [task('Crew', { role: 'manager', write: true, paths: ['src'], share: 0.2 }), task('Reader', { share: 0.6 })], next: 'wait' } : talks(state.status === 'finishing' ? 55_000 : 420_000, 'a2');
      if (title === 'Crew') return n === 1 ? { delegate: [writer('Author', ['src'])], next: 'wait' } : talks(55_000, 'a1');
      if (title === 'Reader') return until(() => tickets().some(ticket => ticket.kind === 'doubt')).then(() => result({ usage: spends(590_000), json: quietStep({ ...done(), messages: [question('a1', 'Is this what you wanted?')] }) }));
      workspace.changed.set(step.id, ['src/a.ts']);
      workspace.outcomes.push({ state: 'held', why: 'doubt', detail: 'one check is open' });
      return done('Changed.');
    },
  });
  await run();
  const before = { steps: runner.requests.length, tokens: state.totals.tokens, agents: state.order.length };
  assert.deepEqual([state.status, state.why], ['paused', 'budget']);
  await engine.answer(tickets().find(ticket => ticket.kind === 'budget')!.id, 'finish');
  await engine.settled();
  assert.equal(runner.requests.length, before.steps, 'those above the author keep their step until its change is settled');
  await engine.answer(tickets().find(ticket => ticket.kind === 'doubt')!.id, 'accept');
  await engine.settled();
  assert.ok(agents().every(ended));
  assert.deepEqual([state.totals.landed, state.order.length, runner.requests.length - before.steps], [1, before.agents, 2]);
  assert.ok(state.totals.tokens - before.tokens <= 2 * FINISH_TOKENS);
});

test('after "finish" a step may use a small, fixed amount, however much is left', async () => {
  const { engine, state, runner } = await openMission({ script: ({ n, request }) => n === 1 ? until(() => state.status === 'finishing').then(() => ({ next: 'continue' as const })) : (allowed.push(request.mayspend(FINISH_TOKENS, 1), request.mayspend(FINISH_TOKENS + 1, 1)), done()) });
  const allowed: boolean[] = [];
  engine.start();
  await until(() => runner.running === 1);
  await engine.control('finish');
  await engine.settled();
  assert.deepEqual([state.status, allowed], ['finished', [true, false]]);
});

test('after "finish" a mission of 200 agents makes at most one step for each of them, and says to them what it refuses', async () => {
  let finishing = false;
  const crews = Array.from({ length: 11 }, (_, crew) => `Crew ${crew}`);
  const { engine, state, runner, agents } = await openMission({
    limits: { agents: 260, children: 20, running: 300, tokens: 900_000_000, messages: 1_000 }, concurrency: 300,
    script: ({ id, title, n, agent }) => {
      if (finishing) return restless(id, [agent.parentId ?? 'a2']);
      if (n === 1 && title === 'Lead') return { delegate: crews.map(name => task(name, { role: 'manager' })), next: 'wait' };
      if (n === 1 && crews.includes(title)) return { delegate: Array.from({ length: 18 }, (_, hand) => task(`${title} hand ${hand}`)), next: 'wait' };
      return new Promise(resolve => { release.push(() => { resolve({ next: 'continue' }); }); });
    },
  });
  const release: (() => void)[] = [];
  engine.start();
  await until(() => release.length === 198);
  finishing = true;
  await engine.control('finish');
  const before = runner.requests.length;
  for (const go of release) go();
  await engine.settled();
  assert.deepEqual([state.order.length, agents().every(ended), state.status, state.why], [210, true, 'failed', 'lead: finish']);
  assert.equal(runner.requests.length - before, 210);
  assert.ok(state.refusals.some(({ op, class: kind, text }) => op === 'delegate' && kind === 'limit' && /no further step/.test(text)));
  assert.ok(state.refusals.some(({ op, class: kind, text }) => op === 'askOwner' && kind === 'limit' && /nobody will answer any more/.test(text)));
});

test('after "finish" an answer that cannot be read may be given once more, and only once', async () => {
  const hold = deferred();
  const { engine, state, status, agent, runner } = await openMission({
    script: play({
      Lead: ({ n }) => n === 1 ? { delegate: [task('Clumsy'), task('Hopeless')], next: 'wait' } : done('What there is.'),
      Clumsy: async ({ n }) => { if (n === 1) await hold.promise; return n === 1 ? { next: 'continue' } : n === 2 ? result({ json: { nonsense: true } }) : done('Half of it.'); },
      Hopeless: async ({ n }) => { if (n === 1) await hold.promise; return n === 1 ? { next: 'continue' } : result({ json: { nonsense: true } }); },
    }),
  });
  engine.start();
  await until(() => runner.running === 2);
  await engine.control('finish');
  hold.resolve();
  await engine.settled();
  assert.deepEqual([state.status, status('Clumsy'), agent('Clumsy').steps, status('Hopeless'), agent('Hopeless').why, agent('Hopeless').steps], ['finished', 'done', 3, 'failed', 'finish', 3]);
});

test('wrapping up in the middle of a wait for an answer does not wait any longer', async () => {
  const { engine, state, status } = await openMission({
    script: play({
      Lead: ({ n }) => n === 1 ? { delegate: [task('Asker'), task('Deaf')], next: 'wait' } : done('What there is.'),
      Asker: ({ n }) => n === 1 ? { messages: [question('a3', 'Which one?')], next: 'wait' } : done('I took the first one.'),
      // The one that was asked goes on until the asker is done, so its end is not what ends the waiting.
      Deaf: () => until(() => status('Asker') === 'done').then(() => done()),
    }),
  });
  engine.start();
  await until(() => status('Asker') === 'waiting');
  await engine.control('finish');
  await engine.settled();
  assert.deepEqual([state.status, status('Asker'), state.agents.a2!.steps], ['finished', 'done', 2]);
});

test('the last of its steps: an agent keeps it until everybody below has ended, and hands nothing down any more', async () => {
  const hold = deferred<ReturnType<typeof done>>();
  const { engine, state, status, agent } = await openMission({
    limits: { steps: 3 },
    script: play({
      Lead: ({ n }) => n === 1 ? { delegate: [task('Crew', { role: 'manager' })], next: 'wait' } : done(),
      Crew: ({ n }) => n === 1 ? { delegate: [task('Slow'), task('Asker')], next: 'wait' } : { ...done(`Done after ${status('Slow')}.`), delegate: [task(`More ${n}`)], ...(n === 2 ? { report: null, next: 'wait' as const } : {}) },
      Slow: () => hold.promise,
      Asker: () => ({ ...done(), messages: [question('parent', 'Is that right?')] }),
    }),
  });
  engine.start();
  await until(() => status('Asker') === 'done' && agent('Crew').steps === 2 && status('Crew') === 'waiting');
  await breathe();
  assert.deepEqual([agent('Crew').steps, state.order.length], [2, 5]);
  hold.resolve(done());
  await engine.settled();
  assert.deepEqual([state.status, status('Crew'), agent('Crew').steps, state.order.length], ['finished', 'done', 3, 5], 'without its last step it would have handed work down for ever');
  assert.equal(agent('Crew').report!.plain, 'Done after done.');
});

test('whoever cannot be read in the last of its steps gets no other one, and for steps the person is not asked for money', async () => {
  const nonsense = result({ json: { nonsense: true } });
  const { run, state, status, agent, tickets } = await openMission({
    limits: { steps: 2 }, script: play({ Lead: ({ n }) => n === 1 ? { delegate: [task('Clumsy')], next: 'wait' } : nonsense, Clumsy: ({ n }) => n === 1 ? { next: 'continue' } : nonsense }),
  });
  await run();
  assert.deepEqual([status('Clumsy'), agent('Clumsy').why, agent('Clumsy').steps], ['failed', 'steps', 2]);
  assert.deepEqual([state.status, state.why, agent('Lead').steps, tickets()], ['failed', 'lead: steps', 2, []]);
});

test('steps from before "finish" are not counted as wrapping up when the mission breaks off and goes on', async () => {
  const hold = deferred();
  const { engine, state, blobs, runner } = await openMission({ script: async ({ n }) => { if (n === 3) await hold.promise; return n < 5 ? { summary: `Step ${n}`, next: 'continue' } : done('What there is.'); } });
  const put = blobs.put.bind(blobs);
  let full = true;
  blobs.put = async text => { if (full && text.includes('"Step 4"')) { full = false; throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }); } return put(text); };
  engine.start();
  await until(() => runner.requests.length === 3);
  await engine.control('finish');
  hold.resolve();
  await engine.settled();
  assert.deepEqual([state.status, runner.requests.length], ['interrupted', 4]);
  await engine.control('resume');
  await engine.settled();
  assert.deepEqual([state.status, runner.requests.length], ['finished', 5]);
});
