import assert from 'node:assert/strict';
import test from 'node:test';
import { ended } from '../src/fleet/state.js';
import { MAIL_MS, OWNER_MS } from '../src/fleet/waits.js';
import { breathe, deferred, done, openMission, play, question, task, until, type Script } from './fleet-engine-kit.js';

/** Hands down once, waits, and is done when it is called again. */
const leads = (...items: ReturnType<typeof task>[]): Script => ({ n }) => n === 1 ? { delegate: items, next: 'wait' } : done('Everything below is done.');

test('work goes four levels down and the results come back up to the end of the mission', async () => {
  const { engine, run, state, agent } = await openMission({
    limits: { depth: 4 },
    script: play({
      Lead: leads(task('Division', { role: 'manager', share: 0.7 })),
      Division: leads(task('Group', { role: 'manager', share: 0.7 })),
      Group: leads(task('Team', { role: 'manager', share: 0.7 })),
      Team: leads(task('Leaf one'), task('Leaf two')),
    }),
  });
  await run();
  assert.equal(state.status, 'finished');
  assert.deepEqual(state.order.map(id => [state.agents[id]!.place, state.agents[id]!.depth, state.agents[id]!.status]), [
    ['0', 0, 'done'], ['1', 1, 'done'], ['1.1', 2, 'done'], ['1.1.1', 3, 'done'], ['1.1.1.1', 4, 'done'], ['1.1.1.2', 4, 'done'],
  ]);
  assert.equal(agent('Lead').report!.plain, 'Everything below is done.');
  assert.equal(agent('Team').report!.facts.children.done, 2);
  assert.equal(state.totals.steps, 10);
  // What nobody used has come back: the lead has given away exactly what was spent below it.
  assert.equal(agent('Lead').given.tokens, state.totals.tokens - agent('Lead').spent.tokens);
  await engine.shutdown(0);
  assert.equal(state.status, 'finished');
});

test('five hundred agents: never more than sixteen at once, everybody exactly once, and no branch waits for another', async () => {
  const starts: string[] = [];
  const crew = (name: string, size: number) => Array.from({ length: size }, (_, index) => task(`${name}-${index}`));
  const parts: Record<string, Script> = { Lead: leads(...Array.from({ length: 16 }, (_, index) => task(`B${index}`, { role: 'manager' }))) };
  for (let branch = 0; branch < 16; branch++) {
    parts[`B${branch}`] = leads(...Array.from({ length: 2 }, (_, index) => task(`B${branch}M${index}`, { role: 'manager' })));
    // The first branch is ready long before the others and could fill every place.
    for (let index = 0; index < 2; index++) parts[`B${branch}M${index}`] = leads(...crew(`B${branch}M${index}`, 14));
  }
  const { runner, run, state, agents } = await openMission({
    limits: { agents: 1_000, depth: 3, children: 16, running: 16, tokens: 500_000_000 },
    script: async step => {
      starts.push(step.title);
      await new Promise<void>(resolve => { setImmediate(resolve); });
      return play(parts)(step);
    },
  });
  await run();
  assert.equal(state.status, 'finished');
  assert.equal(agents().length, 1 + 16 + 32 + 32 * 14);
  assert.ok(agents().every(agent => agent.status === 'done'));
  assert.equal(runner.peak, 16);
  const leaves = starts.filter(title => /^B\d+M\d-/.test(title));
  assert.equal(new Set(leaves).size, leaves.length);
  // While all have work, the branches take turns: none is far ahead of another.
  const counts = new Map<string, number>();
  for (const title of leaves.slice(0, 160)) counts.set(title.split('M')[0]!, (counts.get(title.split('M')[0]!) ?? 0) + 1);
  assert.equal(counts.size, 16);
  assert.ok(Math.max(...counts.values()) - Math.min(...counts.values()) <= 4, JSON.stringify([...counts]));
});

test('what is refused is written down and told, the rest is created, and the plan can be mended at once', async () => {
  const seen: string[] = [];
  const { run, state, agent, events } = await openMission({
    limits: { children: 2 },
    script: play({
      Lead: ({ n, request }) => {
        seen.push(request.prompt);
        if (n === 1) return { delegate: [task('One'), task('Two'), task('Three')], next: 'wait' };
        return n === 2 ? { next: 'wait' } : done();
      },
      // A worker has nobody below it, whatever it writes.
      One: ({ n }) => n === 1 ? { delegate: [task('Own helper')], rules: [{ text: 'Nobody may ask me', reason: 'peace', quote: null }], next: 'continue' } : done(),
    }),
  });
  await run();
  assert.equal(state.status, 'finished');
  assert.deepEqual(state.order.map(id => state.agents[id]!.title), ['Lead', 'One', 'Two']);
  assert.deepEqual(state.refusals.map(({ agentId, op, class: kind }) => [agentId, op, kind]), [['a1', 'delegate', 'limit'], ['a2', 'rules', 'role'], ['a2', 'delegate', 'role']]);
  assert.match(seen[1]!, /Three/);
  // Told at once and not only when the others were done, but only once.
  const second = events('step.started').filter(event => event.data.agentId === 'a1')[1]!;
  const firstReport = events('report.filed')[0]!;
  assert.ok(second.seq < firstReport.seq || agent('Lead').steps === 3);
  assert.equal(agent('Lead').steps, 3);
});

test('a plan that is refused again and again costs one step more, not one after the other', async () => {
  const work = deferred<ReturnType<typeof done>>();
  const { engine, state, agent, status } = await openMission({
    script: play({ Lead: () => status('Real') === 'done' ? done() : { delegate: [...(status('Real') ? [] : [task('Real')]), task('Never', { after: ['nobody'] })], next: 'wait' }, Real: () => work.promise }),
  });
  engine.start();
  await until(() => status('Lead') === 'waiting');
  assert.equal(agent('Lead').steps, 2);
  work.resolve(done());
  await engine.settled();
  assert.deepEqual([state.status, agent('Lead').steps], ['finished', 3]);
});

test('an agent with `after` starts when the others are done, and is stopped with its parent told when one of them fails', async () => {
  const order: string[] = [];
  const said: string[] = [];
  const { run, state, agent } = await openMission({
    script: step => {
      order.push(step.title);
      if (step.title === 'Lead') {
        said.push(step.request.prompt);
        return step.n === 1 ? { delegate: [task('Dig'), task('Pour', { after: ['Dig'] }), task('Test ground'), task('Build', { after: ['Test ground'] }), task('Paint', { after: ['Build'] })], next: 'wait' }
          : { next: step.state.order.every(id => id === 'a1' || ended(step.state.agents[id]!)) ? 'done' : 'wait', report: done().report! };
      }
      return step.title === 'Test ground' ? { summary: 'I cannot read this.', next: 'done', report: 'nonsense' as never } : done();
    },
  });
  await run();
  assert.ok(order.indexOf('Dig') < order.indexOf('Pour'));
  assert.deepEqual(['Dig', 'Pour', 'Test ground', 'Build', 'Paint'].map(title => [agent(title).status, agent(title).why]), [
    ['done', null], ['done', null], ['failed', 'unreadable'], ['stopped', 'upstream'], ['stopped', 'upstream'],
  ]);
  assert.ok(!order.includes('Build') && !order.includes('Paint'));
  assert.ok(said.some(prompt => prompt.includes('its answers could not be read') && prompt.includes('did not finish')));
  assert.equal(state.status, 'finished');
});

test('a question wakes the one who is asked, and the answer wakes the one who asked', async () => {
  const { run, state, agent } = await openMission({
    script: play({
      Lead: ({ n, agent: me, state: now }) => {
        if (n === 1) return { delegate: [task('Asker')], next: 'wait' };
        const mail = now.messages.find(row => row.to === me.id && row.kind === 'question');
        if (n === 2) return { messages: [question('a2', 'Use the blue one.', { kind: 'answer', replyTo: mail!.id })], next: 'wait' };
        return done();
      },
      Asker: ({ n, request }) => {
        if (n === 1) return { messages: [question('parent', 'Which colour?', { ifNoAnswer: 'I take red.' })], next: 'wait' };
        assert.match(request.prompt, /Use the blue one/);
        return done('Painted blue.');
      },
    }),
  });
  await run();
  assert.equal(state.status, 'finished');
  assert.deepEqual(state.messages.map(({ kind, replyTo, hop, ifNoAnswer }) => [kind, replyTo, hop, ifNoAnswer]), [['question', null, 0, 'I take red.'], ['answer', 'm1', 1, null]]);
  assert.equal(agent('Asker').steps, 2);
});

test('nobody answers: after a quarter of an hour the agent goes on with what it said, and waits for nothing meanwhile', async () => {
  let told = '';
  const silent = deferred<ReturnType<typeof done>>();
  const { engine, clock, state, agent, status, runner } = await openMission({
    script: play({
      Lead: leads(task('Asker'), task('Silent')),
      Silent: () => silent.promise,
      Asker: ({ n, request }) => {
        if (n === 1) return { messages: [question('a3', 'Which colour?', { ifNoAnswer: 'I take red.' })], next: 'wait' };
        told = request.prompt;
        return done();
      },
    }),
  });
  engine.start();
  await until(() => status('Asker') === 'waiting' && runner.running === 1);
  assert.equal(agent('Asker').wait!.for, 'mail');
  clock.pass(MAIL_MS - 1_000);
  await breathe();
  assert.equal(status('Asker'), 'waiting');
  clock.pass(1_000);
  await until(() => status('Asker') === 'done');
  assert.match(told, /I take red/);
  silent.resolve(done());
  await engine.settled();
  assert.equal(state.status, 'finished');
});

test('a question to the owner: with a default it ends by itself, without one it waits until the person answers', async () => {
  const prompts: string[] = [];
  const asks = (ifNoAnswer: string | null): Script => ({ n, request }) => {
    if (n === 1) return { askOwner: [{ question: `Which colour, ${ifNoAnswer}?`, options: ['red', 'blue'], ifNoAnswer, blocking: true }], next: 'wait' };
    prompts.push(request.prompt);
    return done();
  };
  const { engine, run, pass, state, agent, tickets } = await openMission({ limits: { minutes: 10_000 }, script: play({ Lead: leads(task('Patient'), task('Hasty')), Patient: asks(null), Hasty: asks('red') }) });
  await run();
  assert.deepEqual([agent('Patient').wait!.for, agent('Hasty').wait!.for], ['owner', 'owner']);
  assert.equal(tickets().length, 2);
  await pass(OWNER_MS);
  assert.deepEqual([agent('Patient').status, agent('Hasty').status], ['waiting', 'done']);
  assert.match(prompts[0]!, /did not answer question t2 of a3 in time: “Which colour, red\?”\. What was written with it applies: “red”/);
  await pass(48 * 3_600_000); // days later nothing has been decided for the person
  assert.deepEqual([agent('Patient').status, tickets().map(ticket => ticket.kind)], ['waiting', ['question']]);
  await assert.rejects(engine.answer('t9', 'blue'), /没有这个问题/);
  await engine.answer(tickets()[0]!.id, 'blue');
  await engine.settled();
  assert.match(prompts[1]!, /The owner answered question t1 of a2: “Which colour, null\?”\n> The answer is: blue/);
  assert.equal(state.status, 'finished');
});

test('words of the person wake a waiting agent and carry their name', async () => {
  let heard = '';
  const work = deferred<ReturnType<typeof done>>();
  const { engine, state, agent, status } = await openMission({
    script: play({ Lead: ({ n, request }) => { if (n === 2) heard = request.prompt; return n === 1 ? { delegate: [task('Long')], next: 'wait' } : { next: 'wait' }; }, Long: () => work.promise }),
  });
  engine.start();
  await until(() => status('Lead') === 'waiting');
  await engine.say('a1', 'Leave the shelves alone.');
  await until(() => agent('Lead').steps === 2 && agent('Lead').status === 'waiting');
  assert.match(heard, /Leave the shelves alone/);
  assert.deepEqual([state.messages[0]!.from, state.totals.ownerMessages], ['owner', 1]);
  await assert.rejects(engine.say('a99', 'Hello?'), /没有这个成员/);
  await engine.control('stop');
  await assert.rejects(engine.say('a1', 'Hello?'), /已经结束/);
});

test('what the person has said or answered stays their word, however much is said after it', async () => {
  const quotes = ['keep the lights on', 'The dark blue one', 'never on a Monday'];
  const { engine, log, run, state, tickets } = await openMission({
    script: ({ n }) => n === 1 ? { askOwner: [{ question: 'Which colour?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' }
      : n === 2 ? { next: 'wait' } : { rules: quotes.map(quote => ({ text: `Mind this: ${quote}`, reason: 'asked for', quote })), ...done() },
  });
  await run();
  await engine.say('a1', 'Please keep the lights on.');
  await engine.settled();
  for (let count = 0; count < 500; count++) {
    log.append({ type: 'message.sent', by: 'a1', data: { id: `m${state.next.message}`, from: 'a1', to: 'owner', kind: 'inform', plain: 'Still at it.', bodyRef: null, replyTo: null, ifNoAnswer: null, hop: 0 } });
  }
  assert.deepEqual(state.messages.filter(row => row.from === 'owner').map(({ plain }) => plain), ['Please keep the lights on.'], 'what others wrote goes, and this stays');
  await engine.answer(tickets()[0]!.id, 'The dark blue one.');
  await engine.settled();
  assert.deepEqual(Object.values(state.rules).map(({ origin }) => origin.kind !== 'program' && origin.quote), [quotes[0], quotes[1], null]);
});

test('the lead cannot be done while somebody below it still works', async () => {
  const work = deferred<ReturnType<typeof done>>();
  const { engine, state, agent, status } = await openMission({
    script: play({ Lead: ({ n }) => n === 1 ? { ...done('Too early.'), delegate: [task('Slow')] } : done('Now it is done.'), Slow: () => work.promise }),
  });
  engine.start();
  await until(() => status('Lead') === 'waiting');
  assert.deepEqual([agent('Lead').wait!.for, agent('Lead').report, agent('Lead').notices.map(notice => notice.kind)], ['children', null, ['retry']]);
  work.resolve(done());
  await engine.settled();
  assert.deepEqual([state.status, agent('Lead').report!.plain], ['finished', 'Now it is done.']);
});

test('an agent that says wait with nothing to wait for goes on, and does so only as often as it has steps', async () => {
  const { run, state, agent } = await openMission({ limits: { steps: 4 }, script: () => ({ next: 'wait' }) });
  await run();
  assert.deepEqual([state.status, state.why, agent('Lead').steps, agent('Lead').why], ['failed', 'lead: steps', 4, 'steps']);
});

test('a deadline that is nearly there does not make the engine come back faster than a second', async () => {
  const { run, engine, clock } = await openMission({ limits: { minutes: 10_000 }, script: () => ({ askOwner: [{ question: 'Go on?', options: [], ifNoAnswer: 'yes', blocking: true }], next: 'wait' }) });
  await run();
  clock.pass(OWNER_MS - 300); // far enough for the timer, too early for the deadline
  await engine.settled();
  assert.equal(clock.waits.at(-1), 1_000);
});

test('the engine asks for a timer only when something can happen, and never sooner than a second', async () => {
  const { run, clock, state, engine } = await openMission({ script: () => ({ askOwner: [{ question: 'Go on?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' }) });
  await run();
  assert.ok(clock.waits.length > 0 && clock.waits.every(ms => ms >= 1_000));
  assert.equal(clock.pending, 1);
  await engine.control('pause');
  await engine.settled();
  assert.equal(clock.pending, 0);
  await engine.control('stop');
  assert.deepEqual([state.status, clock.pending], ['stopped', 0]);
});
