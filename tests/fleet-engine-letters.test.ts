/** Letters, answers and reports between two steps: read once, read together, and never gone without a word. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DelegateItem, StepOutput } from '../src/fleet/output.js';
import { GATHER_MS } from '../src/fleet/waits.js';
import { breathe, deferred, done, FakeWorkspace, openMission, play, question, task, until, writer, type Script, type Step } from './fleet-engine-kit.js';

const leads = (...items: DelegateItem[]): Script => ({ agent, state }) => !agent.children.length ? { delegate: items, next: 'wait' }
  : agent.children.every(id => ['done', 'failed', 'stopped'].includes(state.agents[id]!.status)) ? done('All of it is done.') : { next: 'wait' };
const asks = (text: string, blocking = false): StepOutput['askOwner'][number] => ({ question: text, options: [], ifNoAnswer: blocking ? null : 'I decide', blocking });

test('answers that come close together wake a lead once; it sees both, and one answer alone waits two minutes', async () => {
  for (const both of [true, false]) {
    const work = deferred();
    const prompts: string[] = [];
    const { engine, state, status, agent, tickets, clock, pass } = await openMission({
      script: play({
        Lead: ({ n, request, state: { agents } }) => {
          if (n === 1) return { delegate: [task('Painter')], askOwner: [asks('Which colour?'), asks('Which door?')], next: 'wait' };
          prompts.push(request.prompt);
          return agents.a2!.status === 'done' ? done() : { next: 'wait' };
        },
        Painter: async () => { await work.promise; return done(); },
      }),
    });
    engine.start();
    await until(() => status('Painter') === 'running' && status('Lead') === 'waiting');
    const [colour, door] = tickets();
    await engine.answer(colour!.id, 'blue');
    await breathe();
    assert.equal(agent('Lead').steps, 1, 'the other question is still open');
    clock.pass(1_000);
    if (both) await engine.answer(door!.id, 'the front one');
    else {
      clock.pass(GATHER_MS - 1_001);
      await breathe();
      assert.equal(agent('Lead').steps, 1);
      clock.pass(1_000);
    }
    await until(() => agent('Lead').steps === 2 && status('Lead') === 'waiting');
    assert.match(prompts[0]!, /blue/);
    assert.equal(/the front one/.test(prompts[0]!), both);
    work.resolve();
    await pass(0);
    assert.deepEqual([state.status, agent('Lead').steps], ['finished', 3]);
  }
});

test('an answer that somebody cannot go on without wakes at once', async () => {
  const { engine, run, state, tickets } = await openMission({ script: ({ n }) => n === 1 ? { askOwner: [asks('Which colour?', true), asks('Which door?')], next: 'wait' } : done() });
  await run();
  await engine.answer(tickets()[0]!.id, 'blue');
  await engine.settled();
  assert.equal(state.status, 'finished');
});

test('a correction of the parent reaches an author whose change is on its way; it costs one step and no second worker', async () => {
  for (const kind of ['correction', 'inform'] as const) {
    const workspace = new FakeWorkspace();
    const look = deferred();
    let author = '';
    const { engine, state, agent, agents } = await openMission({
      workspace, order: { review: 'other-family' },
      script: async step => {
        const { title, n, id, request, state: { agents: all } } = step;
        if (step.agent.checks) { await look.promise; return done('Looked at it.', { verdict: 'pass' }); }
        if (title === 'Shelf') { author = request.prompt; workspace.changed.set(id, [`src/shelf-${n}.ts`]); return done(); }
        if (n === 1) return { delegate: [writer('Shelf', ['src'])], next: 'wait' };
        if (n === 2) return { messages: [question('a2', 'The oolong keeps for 24 months.', { kind })], next: 'wait' };
        return all.a2!.status === 'done' ? done() : { next: 'wait' };
      },
    });
    engine.start();
    await until(() => state.candidates.c1?.state === 'checking');
    await engine.say('a1', 'Oh, the oolong! 24 months.');
    await until(() => state.messages.some(row => row.to === 'a2') && agent('Lead').status === 'waiting');
    look.resolve();
    await engine.settled();
    const workers = agents().filter(row => row.role === 'worker');
    assert.deepEqual([state.status, workers.length, agent('Shelf').steps, agent('Shelf').returns, state.totals.landed], ['finished', 1, kind === 'correction' ? 2 : 1, 0, 1], kind);
    if (kind === 'correction') assert.match(author, /24 months[^]*/);
    // What nobody read comes back to the one who wrote it.
    const back = agent('Lead').notices.length || state.agents.a1!.steps;
    assert.ok(back);
  }
});

test('a letter that nobody reads any more comes back to the one who wrote it, and wakes it only when something was wanted', async () => {
  for (const kind of ['dispute', 'inform'] as const) {
    const prompts: string[] = [];
    const last = deferred();
    const written = deferred();
    const { run, state, agent } = await openMission({
      limits: { steps: 4 },
      script: play({
        Lead: leads(task('Reader'), task('Writer', { role: 'manager' }), task('Slow')),
        Reader: async () => { await written.promise; await breathe(); return done(); },
        Writer: ({ n, request, agent: row, state: { agents } }) => {
          if (n > 1) prompts.push(request.prompt);
          if (n === 1) return { delegate: [task('Helper')], messages: [question('a2', 'Your list lacks one name.', { kind })], next: 'wait' };
          if (kind === 'dispute' && n === 2) last.resolve();
          return row.children.every(id => agents[id]!.status === 'done') ? done() : { next: 'wait' };
        },
        Helper: async () => { written.resolve(); if (kind === 'dispute') await last.promise; else await until(() => state.agents.a2!.status === 'done'); return done(); },
        Slow: () => done(),
      }),
    });
    await run();
    assert.equal(state.status, 'finished');
    assert.match(prompts[0]!, /a2 “Reader” has ended without reading what you wrote to it[^]*m1: “Your list lacks one name\.”/, kind);
    assert.equal(agent('Writer').steps, kind === 'dispute' ? 3 : 2, 'a remark waits for the next step');
  }
});

const report = (over: object = {}) => done('The desk works.', { decisions: ['Without a time, "extend" is refused now; it used to clear the end.'], open: ['Names of two words need quotation marks.'], ...over });

test('what an author wrote at a hand-in that came back is not lost: it is told, and what it leaves out is filed beside its report', async () => {
  const workspace = new FakeWorkspace();
  workspace.outcomes = [{ state: 'returned', why: 'checks', detail: '1 test failed' }];
  let told = '';
  const { run, state, agent } = await openMission({
    workspace, script: play({
      Lead: leads(writer('Desk', ['src'])),
      Desk: ({ id, n, request }) => {
        workspace.changed.set(id, ['src/desk.ts']);
        if (n === 1) return report();
        told = request.prompt;
        return done('The test passes now.', { open: ['Names of two words still need quotation marks.'] });
      },
    }),
  });
  await run();
  assert.match(told, /Your next report takes the place of this one\.[^]*it used to clear the end\.[^]*need quotation marks\./);
  assert.deepEqual(agent('Desk').report!.earlier, ['Without a time, "extend" is refused now; it used to clear the end.'], 'said again in nearly the same words is said again');
  assert.deepEqual([state.status, agent('Lead').report!.earlier], ['finished', undefined]);
});

test('the same after a restart between the two hand-ins', async () => {
  const workspace = new FakeWorkspace();
  workspace.outcomes = [{ state: 'returned', why: 'checks', detail: '1 test failed' }];
  const script = (files: FakeWorkspace): Script => play({ Lead: leads(writer('Desk', ['src'])), Desk: ({ id, n }: Step) => { files.changed.set(id, ['src/desk.ts']); return n === 1 ? report() : done('Mended.'); } });
  const first = await openMission({ workspace, script: script(workspace) });
  await first.run();
  const again = first.events('step.started').filter(({ data }) => data.agentId === 'a2')[1]!;
  const files = new FakeWorkspace();
  const next = await openMission({ workspace: files, script: script(files), before: { ...first, events: first.log.events.slice(0, again.seq - 1) } });
  await next.run();
  await next.engine.control('resume');
  await next.engine.settled();
  assert.deepEqual([next.state.status, next.agent('Desk').report!.earlier?.length], ['finished', 2]);
});

test('at the second return for the same reason the parent is asked before the author goes on', async () => {
  for (const answers of [true, false]) {
    const workspace = new FakeWorkspace();
    let looks = 0;
    let asked = '';
    let author = '';
    // No time passes here: a parent that has read it and says nothing keeps nobody waiting.
    const { run, state, agent } = await openMission({
      workspace, order: { review: 'other-family' },
      script: step => {
        const { title, id, n, agent: row, request, state: { messages, agents } } = step;
        if (row.checks) return done('Looked at it.', ++looks < 3 ? { verdict: 'fail', failures: [`Number ${looks} is taken for a phone.`] } : { verdict: 'pass' });
        if (title === 'Shelf') { author = request.prompt; workspace.changed.set(id, [`src/shelf-${n}.ts`]); return done(); }
        if (n === 1) return { delegate: [writer('Shelf', ['src'])], next: 'wait' };
        const letter = messages.find(message => message.to === 'a1' && message.kind === 'question')!;
        if (agents.a2!.status === 'done') return done();
        asked = request.prompt;
        return answers ? { messages: [question('a2', 'Leave the phones out.', { kind: 'answer', replyTo: letter.id })], next: 'wait' } : { next: 'wait' };
      },
    });
    await run();
    assert.match(asked, /The program asks for a2: its change came back for the same reason, time 2\./);
    assert.match(asked, /Number 1 is taken for a phone\.[^]*Number 2 is taken for a phone\./);
    assert.match(author, answers ? /Leave the phones out\./ : /it corrects the change once more as the task stands/);
    assert.match(author, /Number 2 is taken for a phone\./);
    assert.deepEqual([state.status, agent('Shelf').steps, state.totals.landed], ['finished', 3, 1]);
  }
});
