import assert from 'node:assert/strict';
import test from 'node:test';
import { quietStep, type DelegateItem } from '../src/fleet/output.js';
import { ended } from '../src/fleet/state.js';
import { deferred, done, failure, openMission, play, PROFILE, result, task, until, type Script } from './fleet-engine-kit.js';

const leads = (...items: DelegateItem[]): Script => ({ n }) => n === 1 ? { delegate: items, next: 'wait' } : done('Everything below is done.');
const MINUTE = 60_000;

test('a rate limit pauses the runner once, costs nobody anything, and ends by itself', async () => {
  let limited = true;
  const { run, pass, state, agent, events, tickets } = await openMission({
    script: play({ Lead: leads(task('One'), task('Two'), task('Three')), ...Object.fromEntries(['One', 'Two', 'Three'].map(title => [title, () => limited ? failure('rate_limited', { retryAfterMs: 5 * MINUTE }) : done()])) }),
  });
  await run();
  assert.equal(events('runner.paused').length, 1);
  assert.deepEqual([state.pauses.scripted!.reason, tickets().map(ticket => [ticket.kind, ticket.about, ticket.options])], ['rate_limited', [['runner', 'scripted', ['resume']]]]);
  assert.deepEqual(['One', 'Two', 'Three'].map(title => [agent(title).status, agent(title).misses, agent(title).spent.steps]), Array(3).fill(['ready', 0, 0]));
  await pass(5 * MINUTE - 1);
  assert.ok(state.pauses.scripted);
  limited = false;
  await pass(1_000);
  assert.deepEqual([state.status, state.pauses, tickets()], ['finished', {}, []]);
  assert.equal(events('runner.resumed')[0]!.by, 'program');
});

test('a limit reaches one vendor behind the API and nobody else, and a missing model only itself', async () => {
  const api = (family: string, model = `${family}-model`) => ({ runner: 'api' as const, model, effort: 'high', family });
  for (const [kind, key, worksOn] of [['rate_limited', 'api|west', false], ['auth_failed', 'api|west', false], ['model_unavailable', 'api|west|west-large', true]] as const) {
    const { engine, run, state, agent, tickets, runners } = await openMission({
      others: ['api'], order: { profile: { ...PROFILE, manager: api('west', 'west-small'), worker: api('west', 'west-large'), checker: api('east') } },
      script: play({ Lead: leads(task('Large'), task('Small', { role: 'manager' }), task('East', { role: 'checker' })), Large: () => failure(kind) }),
      limits: { running: 1 },
    });
    await run();
    assert.deepEqual([Object.keys(state.pauses), tickets().map(ticket => ticket.about)], [[key], [key]], kind);
    assert.deepEqual([agent('Large').status, agent('Small').status, agent('East').status], ['ready', worksOn ? 'done' : 'ready', 'done'], kind);
    assert.match(tickets()[0]!.question, worksOn ? /^API · west-large/ : /^API · west /, kind);
    const asked = runners.get('api')!.requests.length;
    await engine.resumeRunner(key);
    await engine.settled();
    assert.ok(runners.get('api')!.requests.length > asked, 'the person can try again');
  }
});

test('the longest pause holds, a limit without an end lasts a quarter of an hour, and the person can try sooner', async () => {
  let kind: 'rate_limited' | null = 'rate_limited';
  const { engine, run, state, clock, tickets } = await openMission({ script: () => kind ? failure(kind) : done() });
  await run();
  assert.equal(Date.parse(state.pauses.scripted!.until!) - clock.now(), 15 * MINUTE);
  kind = null;
  await engine.answer(tickets()[0]!.id, 'resume');
  await engine.settled();
  assert.deepEqual([state.status, tickets().length], ['finished', 0]);
});

test('a service that says "at once" is still not asked without end, and a strange number does no harm', async () => {
  for (const [retryAfterMs, pause] of [[0, 5_000], [-1, 5_000], [Number.NaN, 15 * MINUTE], [Number.POSITIVE_INFINITY, 15 * MINUTE], [1e18, 8 * 24 * 60 * MINUTE]] as const) {
    const { run, pass, state, runner, clock } = await openMission({ limits: { minutes: 1_000_000 }, script: () => failure('rate_limited', { retryAfterMs }) });
    await run();
    assert.deepEqual([runner.requests.length, Date.parse(state.pauses.scripted!.until!) - clock.now()], [1, pause], String(retryAfterMs));
    await pass(pause);
    assert.equal(runner.requests.length, 2, String(retryAfterMs));
  }
});

test('without a login the runner waits for a person, however much time passes', async () => {
  const { engine, run, pass, state, runner } = await openMission({ script: () => failure('auth_failed') });
  await run();
  await pass(100 * MINUTE);
  assert.deepEqual([state.pauses.scripted!.until, runner.requests.length], [null, 1]);
  await engine.resumeRunner('scripted');
  await engine.settled();
  assert.equal(runner.requests.length, 2);
  assert.ok(state.pauses.scripted);
});

test('a runner that is not there pauses before anything is launched, and the others go on', async () => {
  const { engine, state, agent, runners, tickets } = await openMission({
    others: ['codex'], script: play({ Lead: leads(task('Made by codex')) }),
    order: { profile: { ...PROFILE, worker: { runner: 'codex', model: 'c', effort: 'high', family: 'west' } } },
  });
  runners.get('codex')!.ready = { ok: false, reason: 'codex is not installed' };
  engine.start();
  await engine.settled();
  assert.deepEqual([state.pauses.codex!.reason, runners.get('codex')!.requests.length, agent('Made by codex').status, agent('Lead').steps], ['not_installed', 0, 'ready', 1]);
  assert.match(tickets()[0]!.question, /codex is not installed/);
});

test('four launches in a row that leave nothing at all pause the runner, and no agent has failed by then', async () => {
  let dead = true;
  const { engine, run, state, agents, runner } = await openMission({ limits: { running: 1 }, script: () => dead ? failure('process_error') : done() });
  await run();
  assert.deepEqual([state.pauses.scripted!.reason, state.pauses.scripted!.until, runner.requests.length], ['dead-launches', null, 4]);
  assert.ok(agents().every(agent => agent.status === 'ready'));
  dead = false;
  await engine.resumeRunner('scripted');
  await engine.settled();
  assert.equal(state.status, 'finished');
});

test('an answer that cannot be read is asked for again twice, with what was wrong; then the agent has failed and its parent knows', async () => {
  const prompts: string[] = [];
  const { run, state, agent, events } = await openMission({
    script: play({
      Lead: ({ n, request }) => { if (n === 2) prompts.push(request.prompt); return n === 1 ? { delegate: [task('Mumbler'), task('Slow')], next: 'wait' } : { next: 'wait', ...(ended(agent('Mumbler')) && ended(agent('Slow')) ? done('Without one of them.') : {}) }; },
      Mumbler: ({ request }) => { prompts.push(request.prompt); return result({ json: { ...quietStep(), next: 'perhaps' } }); },
      Slow: ({ n }) => n < 3 ? failure('timeout', { usage: { input: 10, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 } }) : done(),
    }),
  });
  await run();
  assert.deepEqual([agent('Mumbler').status, agent('Mumbler').why, agent('Mumbler').steps], ['failed', 'unreadable', 3]);
  assert.deepEqual([agent('Slow').status, agent('Slow').steps], ['done', 3]);
  assert.ok(prompts.some(prompt => /could not be read/.test(prompt) && /next/.test(prompt)));
  assert.equal(events('step.ended').filter(event => event.data.failure?.kind === 'invalid_output').length, 3);
  assert.equal(state.status, 'finished');
});

test('the end of the lead is the end of the mission, and nobody works on under it', async () => {
  const { run, state, agent, runner } = await openMission({
    script: play({ Lead: ({ n }) => n === 1 ? { delegate: [task('Endless')], next: 'continue' } : result({ json: 'nothing' }), Endless: () => new Promise(() => undefined) }),
  });
  await run();
  assert.deepEqual([state.status, state.why, agent('Lead').status, agent('Endless').status, runner.running], ['failed', 'lead: unreadable', 'failed', 'stopped', 0]);
});

test('an agent whose program may still run fails alone: its subtree stops, the mission goes on', async () => {
  const { run, state, agent } = await openMission({
    script: play({
      Lead: ({ n }) => n === 1 ? { delegate: [task('Crew', { role: 'manager' }), task('Other')], next: 'wait' } : { ...done('One part is missing.'), next: 'done' },
      Crew: ({ n }) => n === 1 ? { delegate: [task('Endless')], next: 'continue' } : failure('process_error', { exitConfirmed: false }),
      Endless: () => new Promise(() => undefined),
    }),
  });
  await run();
  assert.deepEqual([agent('Crew').status, agent('Crew').why, agent('Endless').status, agent('Other').status, state.status], ['failed', 'unknown-exit', 'stopped', 'done', 'finished']);
});

test('money: with little left an agent gets one last step and is told so, and what it did not use goes back up', async () => {
  const told: { title: string; n: number; last: boolean; room: number }[] = [];
  const { run, state, agent } = await openMission({
    script: step => {
      const { title, n, request } = step;
      if (title === 'Lead') return n === 1 ? { delegate: [task('Saver'), task('Spender')], next: 'wait' } : { next: 'wait', ...(ended(agent('Saver')) && ended(agent('Spender')) ? done() : {}) };
      told.push({ title, n, last: step.agent.notices.some(notice => notice.kind === 'budget'), room: request.maxOutputTokens });
      // The first step leaves enough for a report, but not for another whole step.
      if (n === 1) return result({ usage: spends(step.agent.grant.tokens - 12_000), json: quietStep() });
      return title === 'Saver' ? done() : { next: 'continue' };
    },
  });
  await run();
  assert.deepEqual(told.map(({ title, n, last }) => [title, n, last]).sort(), [['Saver', 1, false], ['Saver', 2, true], ['Spender', 1, false], ['Spender', 2, true]]);
  assert.ok(told.every(({ n, room }) => n === 1 ? room === 16_000 : room < 12_000));
  assert.deepEqual([agent('Saver').status, agent('Spender').status, agent('Spender').why], ['done', 'failed', 'budget']);
  assert.equal(agent('Lead').given.tokens, agent('Saver').spent.tokens + agent('Spender').spent.tokens);
  assert.equal(state.status, 'finished');
});

test('a step may ask for money only as far as its agent has it', async () => {
  const answers: boolean[] = [];
  const { run, agent } = await openMission({
    limits: { tokens: 100_000, usd: 1 },
    script: ({ request, state }) => {
      const rest = state.limits.tokens;
      answers.push(request.mayspend(rest, 1), request.mayspend(rest + 1, 0), request.mayspend(10, 1.01), request.mayspend(10, null));
      return done();
    },
  });
  await run();
  assert.deepEqual(answers, [true, false, false, true]);
  assert.equal(agent('Lead').status, 'done');
});

test('a step that ran out of money inside gets one more to hand in what there is', async () => {
  const { run, state, agent } = await openMission({ script: ({ n }) => n === 1 ? failure('budget', { status: 'budget_pause', usage: { input: 5, cachedInput: 0, cacheWrite: 0, output: 5, reasoning: 0 } }) : done('Half of it.') });
  await run();
  assert.deepEqual([state.status, agent('Lead').steps, agent('Lead').report!.plain], ['finished', 2, 'Half of it.']);
});

const spends = (tokens: number) => ({ input: tokens, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 });

test('the limit of the mission: nothing new starts, the person is asked, and raising it lets the work go on', async () => {
  const { engine, run, state, tickets, runner } = await openMission({
    limits: { tokens: 100_000 },
    script: ({ n }) => n === 1 ? result({ usage: spends(100_000), json: quietStep() }) : done(),
  });
  await run();
  assert.deepEqual([state.status, state.why, runner.requests.length], ['paused', 'budget', 1]);
  assert.deepEqual(tickets().map(({ kind, about, options, ifNoAnswer }) => [kind, about, options, ifNoAnswer]), [['budget', 'tokens', ['raise', 'finish', 'stop'], null]]);
  await assert.rejects(engine.answer(tickets()[0]!.id, 'more'), /请从这几项里选/);
  await engine.answer(tickets()[0]!.id, 'raise');
  await engine.settled();
  assert.deepEqual([state.status, state.limits.tokens, tickets().length], ['finished', 150_000, 0]);
});

test('the limit of the mission: the person can also have it wrapped up, and that needs no new money', async () => {
  const { engine, run, state, tickets, agent } = await openMission({
    limits: { tokens: 100_000 },
    script: ({ n }) => n === 1 ? result({ usage: spends(120_000), json: quietStep() }) : done('This far and no further.'),
  });
  await run();
  await engine.answer(tickets()[0]!.id, 'finish');
  await engine.settled();
  assert.deepEqual([state.status, agent('Lead').report!.plain, state.limits.tokens], ['finished', 'This far and no further.', 100_000]);
});

test('time counts only while the mission works; at its end the person decides', async () => {
  const work = deferred<ReturnType<typeof done>>();
  const { engine, state, clock, tickets, status } = await openMission({ limits: { minutes: 30 }, script: play({ Lead: leads(task('Long')), Long: () => work.promise }) });
  engine.start();
  await until(() => status('Long') === 'running');
  clock.pass(10 * MINUTE);
  await engine.control('pause');
  clock.pass(600 * MINUTE);
  await engine.control('resume');
  await until(() => clock.pending === 1);
  assert.equal(state.status, 'running');
  clock.pass(20 * MINUTE);
  await until(() => state.status === 'paused');
  assert.deepEqual(tickets().map(({ kind, about }) => [kind, about]), [['budget', 'minutes']]);
  work.resolve(done()); // what runs may end
  await engine.settled();
  assert.equal(status('Long'), 'done');
  await engine.setLimits({ minutes: 60 });
  await engine.settled();
  assert.deepEqual([state.status, tickets().length], ['finished', 0]);
});
