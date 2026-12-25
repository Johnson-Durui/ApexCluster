import assert from 'node:assert/strict';
import test from 'node:test';
import { quietStep, type DelegateItem } from '../src/fleet/output.js';
import { applyEvent, emptyMission, ended } from '../src/fleet/state.js';
import { breathe, deferred, done, failure, openMission, play, PROFILE, result, task, until, type FakeRunner, type Script } from './fleet-engine-kit.js';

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
  // Nothing about going on by itself: the question stays as it is when the mission is paused or interrupted.
  assert.match(tickets()[0]!.question, /^scripted.* is paused: it takes no more requests for now\.\nIt says: rate_limited happened$/);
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
    assert.equal(/Press “Try now” when that is solved\.$/.test(tickets()[0]!.question), kind === 'auth_failed', kind);
    const asked = runners.get('api')!.requests.length;
    await engine.resumeRunner(key);
    await engine.settled();
    assert.ok(runners.get('api')!.requests.length > asked, 'the person can try again');
  }
});

test('the longest pause holds, a limit without an end lasts a quarter of an hour, and the person can try sooner', async () => {
  let kind: 'rate_limited' | null = 'rate_limited';
  const { engine, run, state, runner, clock, tickets } = await openMission({ script: () => kind ? failure(kind) : done() });
  await run();
  assert.equal(Date.parse(state.pauses.scripted!.until!) - clock.now(), 15 * MINUTE);
  await engine.resumeRunner('scripted');
  await engine.settled();
  assert.equal(runner.told, 1, 'what the runner itself remembers of the limit is over, too');
  kind = null;
  await engine.answer(tickets()[0]!.id, 'resume');
  await engine.settled();
  assert.deepEqual([state.status, tickets().length, runner.told], ['finished', 0, 2]);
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

test('a pause leaves a question the time it had left, and what applies without an answer is not taken at once', async () => {
  const { engine, state, clock, pass, tickets, run } = await openMission({
    limits: { minutes: 10_000 }, script: ({ n }) => n === 1 ? { askOwner: [{ question: 'Which?', options: [], ifNoAnswer: 'red', blocking: true }], next: 'wait' } : done(),
  });
  await run();
  const time = Date.parse(tickets()[0]!.until!) - clock.now();
  clock.pass(5 * MINUTE);
  await engine.control('pause');
  clock.pass(time + 60 * MINUTE);
  await engine.control('resume');
  await engine.settled();
  assert.deepEqual([state.status, tickets().length], ['running', 1]);
  await pass(time - 6 * MINUTE);
  assert.equal(tickets().length, 1);
  await pass(MINUTE + 1_000);
  assert.deepEqual([state.status, state.tickets.t1!.answeredBy], ['finished', 'default']);
});

test('the question at a limit says "about" when a part of the sum is an estimate', async () => {
  const { run, tickets } = await openMission({ limits: { tokens: 10_000 }, script: () => failure('timeout', { text: 'half an answer', basis: 'unknown' }) });
  await run();
  assert.match(tickets()[0]!.question, /^The mission has reached its limit: 10K tokens, about \d+K used\. No new steps start\.$/);
});

test('raising a limit starts from what has been used, and when a second one is reached too the person is asked again', async () => {
  const { engine, run, state, tickets } = await openMission({
    limits: { tokens: 100_000, usd: 2 }, script: ({ n }) => n === 1 ? result({ usage: spends(400_000), usd: 5, json: quietStep() }) : done(),
  });
  await run();
  assert.match(tickets()[0]!.question, /^The mission has reached its limit: 100K tokens, 400K used\. No new steps start\.$/);
  await engine.answer(tickets()[0]!.id, 'raise');
  await engine.settled();
  assert.deepEqual([state.status, state.why, state.limits.tokens, tickets().map(({ about }) => about)], ['paused', 'budget', 600_000, ['usd']]);
  // Too little for what has been used already: the same question stays, it is not answered.
  await engine.setLimits({ usd: 4 });
  await engine.settled();
  assert.deepEqual([state.status, tickets().map(({ about }) => about)], ['paused', ['usd']]);
  await engine.answer(tickets()[0]!.id, 'raise');
  await engine.settled();
  assert.deepEqual([state.status, state.limits.usd, tickets().map(({ kind }) => kind)], ['finished', 7.5, []]);
});

test('the person is also asked about the second limit when the program was started again in between', async () => {
  const first = await openMission({ limits: { tokens: 100_000, usd: 2 }, script: ({ n }) => n === 1 ? result({ usage: spends(400_000), usd: 5, json: quietStep() }) : done() });
  await first.run();
  await first.engine.shutdown(1_000);
  const { engine, run, state, tickets } = await openMission({ before: { events: first.log.events, blobs: first.blobs, clock: first.clock }, script: () => done() });
  await run();
  await engine.answer(tickets()[0]!.id, 'raise');
  await engine.settled();
  assert.deepEqual([state.status, tickets().map(({ about }) => about)], ['paused', ['usd']]);
  await engine.answer(tickets()[0]!.id, 'raise');
  await engine.settled();
  assert.equal(state.status, 'finished');
});

/** One dollar for a million tokens in, four for a million out. */
const priced = (runner: FakeRunner): void => {
  const info = runner.info();
  runner.info = () => ({ ...info, paidBy: 'api-key', models: ['north', 'south'].map(family => ({ id: `${family}-model`, family, efforts: ['high'], defaultEffort: 'high', inputPerMillion: 1, outputPerMillion: 4 })) });
};

test('a step whose use nobody knows is charged with an estimate and not with nothing', async () => {
  const { run, runner, state, events, agent } = await openMission({ limits: { usd: 5 }, script: ({ n }) => n === 1 ? failure('timeout', { text: 'half an answer', basis: 'unknown' }) : done() });
  priced(runner);
  await run();
  const { usage, usd, basis } = events('step.ended')[0]!.data;
  assert.deepEqual([basis, usage!.output, state.totals.usdKnown], ['unknown', 16_000, false]);
  assert.ok(usage!.input > 500 && usage!.input < 20_000, `${usage!.input} tokens for the prompt`);
  assert.equal(usd, (usage!.input + 4 * 16_000) / 1e6);
  assert.equal(agent('Lead').spent.tokens, usage!.input + 16_000 + 1_000);
});

test('a step that ran out of its time counts at least as much as an ordinary one', async () => {
  const { run, state, events } = await openMission({ script: ({ n }) => n === 1 ? result({ usage: spends(90_000), usd: 3, json: quietStep() }) : n === 2 ? failure('timeout', { text: 'half an answer', basis: 'unknown' }) : done() });
  await run();
  assert.deepEqual([state.status, events('step.ended').map(({ data }) => data.usage!.input + data.usage!.output)], ['finished', [90_000, 90_000, 1_000]]);
});

test('what never got to work costs nothing: a runner without an account, a program that did not start', async () => {
  const answers = [failure('rate_limited', { retryAfterMs: MINUTE }), failure('unknown'), done()];
  const { run, pass, state, events } = await openMission({ script: () => answers.shift()! });
  await run();
  await pass(MINUTE);
  assert.deepEqual([state.status, events('step.ended').map(({ data }) => data.status)], ['finished', ['failed', 'failed', 'ok']]);
  assert.deepEqual([state.totals.tokens, state.totals.usd], [1_000, 0.001]);
});

test('a step that had worked before its account was used up is charged, although its runner does not know the use', async () => {
  const tools = [{ op: 'other' as const, target: 'npm test', ok: true, times: 1 }];
  const answers = [failure('rate_limited', { retryAfterMs: MINUTE, tools, basis: 'unknown' }), done()];
  const { run, runner, pass, state, events, agent } = await openMission({ script: () => answers.shift()! });
  const info = runner.info();
  runner.info = () => ({ ...info, paidBy: 'api-key' }); // and nobody knows its price
  await run();
  const { usage, usd, basis } = events('step.ended')[0]!.data;
  assert.deepEqual([basis, usage?.output, usd, state.totals.usdKnown, agent('Lead').misses], ['unknown', 16_000, null, false, 0]);
  await pass(MINUTE);
  assert.deepEqual([state.status, state.totals.tokens], ['finished', usage!.input + 16_000 + 1_000]);
});

test('steps of unknown cost come to a limit like all others', async () => {
  const { run, state, tickets } = await openMission({ limits: { tokens: 100_000, steps: 1_000 }, script: ({ n }) => n % 2 ? failure('timeout', { text: 'half an answer', basis: 'unknown' }) : { next: 'continue' } });
  await run();
  assert.deepEqual([state.status, state.why, tickets().map(({ kind }) => kind)], ['paused', 'budget', ['budget']]);
  assert.ok(state.totals.steps < 12, `${state.totals.steps} steps`);
});

test('a limit in dollars is refused when nobody knows what a model costs', async () => {
  const { engine, run, runner, state } = await openMission({ script: () => ({ askOwner: [{ question: 'Go on?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' }) });
  const info = runner.info();
  runner.info = () => ({ ...info, paidBy: 'api-key' });
  await run();
  await assert.rejects(engine.setLimits({ usd: 5 }), /不知道 north-model 的价格/);
  assert.equal(state.limits.usd, null);
  await engine.setLimits({ tokens: 5_000_000 });
  priced(runner);
  await engine.setLimits({ usd: 5 });
  assert.equal(state.limits.usd, 5);
});

test('a step whose answer cannot be stored is still paid for, and its agent fails', async () => {
  const { run, state, status, agent, blobs, log } = await openMission({ script: play({ Lead: ({ n }) => n === 1 ? { delegate: [task('Long')], next: 'wait' } : done(), Long: () => result({ usage: spends(300_000), usd: 3, json: quietStep(done('A long answer.')) }) }) });
  const put = blobs.put.bind(blobs);
  blobs.put = async text => { if (text.includes('A long answer.') && text.startsWith('{')) throw new Error('EPERM: not permitted'); return put(text); };
  await run();
  assert.deepEqual([state.status, status('Long'), agent('Long').spent.tokens, agent('Long').spent.usd], ['finished', 'failed', 300_000, 3]);
  assert.match(agent('Long').why!, /^program: EPERM/);
  const ends = log.events.filter(event => event.type === 'step.ended').length;
  assert.equal(log.events.filter(event => event.type === 'step.started').length, ends);
});

test('only work counts as time: not the wait for a person or for an account, and a replay comes to the same', async () => {
  const work = deferred<ReturnType<typeof done>>();
  const { engine, state, log, tickets, status, pass, clock } = await openMission({
    limits: { minutes: 60 },
    script: play({ Lead: ({ n }) => n === 1 ? { askOwner: [{ question: 'Which?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' } : n === 2 ? { delegate: [task('Long')], next: 'wait' } : done(), Long: ({ n }) => n === 1 ? failure('rate_limited', { retryAfterMs: 5 * 60 * MINUTE }) : work.promise }),
  });
  engine.start();
  await engine.settled();
  for (let hour = 0; hour < 10; hour++) await pass(60 * MINUTE);
  assert.deepEqual([state.status, tickets().map(({ kind }) => kind)], ['running', ['question']], 'ten hours without an answer');
  await engine.answer(tickets()[0]!.id, 'the blue one');
  await engine.settled();
  assert.equal(status('Long'), 'ready', 'its account is used up for five hours');
  for (let hour = 0; hour < 5; hour++) { clock.pass(60 * MINUTE); await breathe(); }
  await until(() => status('Long') === 'running');
  clock.pass(12 * MINUTE);
  await breathe();
  work.resolve(done());
  await engine.settled();
  assert.deepEqual([state.status, state.activeMs], ['finished', 12 * MINUTE]);
  const replayed = emptyMission('m-test');
  for (const event of log.events) applyEvent(replayed, event);
  assert.deepEqual(replayed, state);
});

test('a step that a killed program left open is charged too, because it may have been a dear one', async () => {
  const first = await openMission({ script: () => new Promise(() => undefined) });
  first.engine.start();
  await until(() => first.runner.running === 1);
  const next = await openMission({ before: { ...first, events: first.log.events }, script: () => done() });
  await next.run();
  await next.engine.control('resume');
  await next.engine.settled();
  const [cut, whole] = next.events('step.ended').map(({ data }) => data);
  assert.deepEqual([cut!.status, cut!.basis, cut!.usage!.output, next.state.totals.usdKnown], ['cancelled', 'unknown', 16_000, false]);
  assert.equal(next.state.totals.tokens, cut!.usage!.input + 16_000 + whole!.usage!.input + whole!.usage!.output);
});

test('a step that breaks in our own hands gets its end and its price like any other', async () => {
  const { run, state, status, agent, log } = await openMission({ script: play({ Lead: ({ n }) => n === 1 ? { delegate: [task('Odd')], next: 'wait' } : done(), Odd: () => ({ ...result({ json: quietStep(done()) }), tools: null as never }) }) });
  await run();
  assert.deepEqual([state.status, status('Odd')], ['finished', 'failed']);
  assert.ok(agent('Odd').spent.tokens > 16_000);
  assert.equal(log.events.filter(event => event.type === 'step.started').length, log.events.filter(event => event.type === 'step.ended').length);
});
