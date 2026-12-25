/** What the person writes: it is shown whole to those it is meant for, or it is not taken. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpError } from '../src/orchestrator/errors.js';
import { buildPrompt } from '../src/fleet/prompts.js';
import { done, FakeWorkspace, openMission, play, writer } from './fleet-engine-kit.js';

const refusedWith = (status: number, words: RegExp) => (error: unknown) => error instanceof HttpError && error.status === status && words.test(error.message);

test('a rule is taken whole or not at all, and every rule that was taken can be read by the agents', async () => {
  const { engine, state, blobs, log } = await openMission({ script: () => done() });
  await assert.rejects(engine.addRule(`Keep these: ${'x'.repeat(600)}`, null), refusedWith(400, /has 612 characters and may have 600/));
  assert.equal(Object.keys(state.rules).length, 0);
  let taken = 0;
  await assert.rejects(async () => { for (;; taken++) await engine.addRule(`Rule number ${taken}. ${'Keep it as it is. '.repeat(25)}End ${taken}.`, null); }, refusedWith(409, /too long for an agent to read/));
  assert.ok(taken > 15, `${taken}`);
  log.append({ type: 'rule.added', by: 'a1', data: { id: 'r99', text: 'Work slowly', origin: { kind: 'agent', agentId: 'a1', reason: 'so', quote: null }, scope: null, expiresAt: null } });
  const { prompt } = await buildPrompt({ state, agentId: 'a1', blobs, last: false });
  for (let index = 0; index < taken; index++) assert.ok(prompt.includes(`End ${index}.`), `rule ${index} is missing`);
});

test('a letter of the person that no prompt could show whole is not taken', async () => {
  const { engine, state } = await openMission({ script: () => done() });
  await assert.rejects(engine.say('a1', 'Please read this. '.repeat(800)), refusedWith(400, /has 15 KB[^]*12 KB at a time/));
  assert.equal(state.messages.length, 0);
});

test('whoever reads the answer of the person can already see that the person has answered', async () => {
  let step = 0;
  const { engine, log, run, state } = await openMission({ script: () => ++step === 1 ? { askOwner: [{ question: 'Red or blue?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' } : done() });
  await run();
  const from = log.lastSeq;
  await engine.answer('t1', 'blue');
  await engine.settled();
  const types = log.events.slice(from).map(({ type }) => type);
  assert.ok(types.indexOf('ticket.answered') >= 0 && types.indexOf('ticket.answered') < types.indexOf('agent.notice'));
  assert.equal(state.tickets.t1!.answeredBy, 'owner');
});

test('a question about the budget is closed before the limit is raised, so that it cannot be answered twice', async () => {
  const { engine, log, run, state } = await openMission({ limits: { tokens: 1_500 }, script: ({ n }) => n < 3 ? { summary: 'On it.', next: 'continue' } : done() });
  await run();
  const budget = Object.values(state.tickets).find(({ kind }) => kind === 'budget')!;
  assert.equal(budget.answer, null);
  const from = log.lastSeq;
  await engine.setLimits({ tokens: 900_000 });
  const types = log.events.slice(from).map(({ type }) => type);
  assert.ok(types.indexOf('ticket.answered') >= 0 && types.indexOf('ticket.answered') < types.indexOf('mission.limits'), types.join(' '));
});

test('files that had to go and that another program holds are named after a yes', async () => {
  const workspace = new FakeWorkspace();
  workspace.changed.set('a2', ['a.ts']);
  workspace.promote = async () => ({ commit: workspace.info.tip, left: ['offers/half.mjs'] });
  const { engine, run, tickets } = await openMission({ workspace, script: play({ Lead: ({ n }) => n === 1 ? { delegate: [writer('Offers', ['.'])], next: 'wait' } : done(), Offers: () => done() }) });
  await run();
  await engine.answer(tickets().find(({ kind }) => kind === 'final')!.id, 'promote');
  const [told, ...others] = tickets();
  assert.deepEqual([told?.kind, told?.options, others.length], ['landing', ['ok'], 0]);
  assert.match(told!.question, /still in your folder:\n- “offers\/half\.mjs”\n/);
  await engine.answer(told!.id, 'ok');
  assert.equal(tickets().length, 0);
});
