import assert from 'node:assert/strict';
import test from 'node:test';
import { quietStep, type StepOutput } from '../src/fleet/output.js';
import { ownersWords } from '../src/fleet/reading.js';
import { applyStep, cut, leavesSomething } from '../src/fleet/turn.js';
import { OWNER_MS } from '../src/fleet/waits.js';
import { done, openMission, question, task, type MissionOptions } from './fleet-engine-kit.js';

/** A mission with a lead (a1), a manager (a2) with a worker (a3), and a second worker (a4), before anybody has done a step. */
async function crew(options: Partial<MissionOptions> = {}) {
  const mission = await openMission({ script: () => done(), ...options });
  const { log, blobs, clock, state } = mission;
  const act = async (agentId: string, said: Partial<StepOutput>) => applyStep({
    state, agentId, blobs, now: clock.now(), output: quietStep(said), write: event => { log.append(event); },
    ownersWords: () => ownersWords({ state, owner: state.messages.filter(row => row.from === 'owner'), blobs }),
  });
  await act('a1', { delegate: [task('Crew', { role: 'manager' })] });
  await act('a2', { delegate: [task('Below')] });
  await act('a1', { delegate: [task('Beside')] });
  assert.deepEqual(state.order.map(id => state.agents[id]!.title), ['Lead', 'Crew', 'Below', 'Beside']);
  return { ...mission, act, refused: () => state.refusals.map(({ agentId, op, class: kind }) => [agentId, op, kind]) };
}

test('a child gets its brief from the program, with what its parent wrote kept word for word', async () => {
  const { act, state, blobs } = await crew();
  const { delegationRefused } = await act('a1', { delegate: [task('Paint', { goal: 'Paint the north wall. '.repeat(40), doneWhen: ['No stain is left'], added: ['Use white'] })] });
  const child = state.agents.a5!;
  const brief = await blobs.get(child.briefRef);
  assert.equal(delegationRefused, false);
  assert.ok(brief.includes('Paint the north wall. '.repeat(40).trim()) && brief.includes('No stain is left') && brief.includes('Use white'));
  assert.ok(child.goal.length <= 400); // the state holds the beginning, the brief all of it
});

test('a refusal is recorded and told; what was accepted beside it exists', async () => {
  const { act, state, refused } = await crew();
  const result = await act('a1', { delegate: [task('Good'), task('Bad', { after: ['nobody'] })] });
  assert.equal(result.delegationRefused, true);
  assert.equal(state.agents.a5!.title, 'Good');
  assert.deepEqual(refused(), [['a1', 'delegate', 'address']]);
  assert.match(state.agents.a1!.notices.at(-1)!.text, /Bad.*nobody/s);
});

test('messages go to parents, children and siblings; a message to somebody else is refused with a way that works', async () => {
  const { act, state, refused } = await crew();
  await act('a3', { messages: [question('parent', 'Which wall?', { ifNoAnswer: 'The north one.' }), question('a4', 'And you?')] });
  assert.deepEqual(state.messages.map(({ from, to, kind, ifNoAnswer }) => [from, to, kind, ifNoAnswer]), [['a3', 'a2', 'question', 'The north one.']]);
  assert.deepEqual(refused(), [['a3', 'message', 'address']]);
  assert.match(state.agents.a3!.notices.at(-1)!.text, /Write to "parent"/);
});

test('a question without a default gets one, and an answer finds its question by itself and counts the hops', async () => {
  const { act, state } = await crew();
  await act('a3', { messages: [question('parent', 'Which wall?')] });
  assert.match(state.messages[0]!.ifNoAnswer!, /best judgement/);
  await act('a2', { messages: [question('a3', 'The north one.', { kind: 'answer', body: 'The north one, because the south one is new.' })] });
  const answer = state.messages[1]!;
  assert.deepEqual([answer.replyTo, answer.hop, answer.ifNoAnswer], ['m1', 1, null]);
  assert.ok(answer.bodyRef);
  await act('a3', { messages: [question('a2', 'Why new?', { replyTo: 'm2' }), question('a2', 'Unrelated.', { replyTo: 'm77' })] });
  assert.deepEqual(state.messages.slice(2).map(row => [row.replyTo, row.hop]), [['m2', 2], [null, 0]]);
});

test('nobody can flood the others: more than a step or an agent may send is refused once and not sent', async () => {
  const { act, state, refused } = await crew({ limits: { messages: 14 } });
  await act('a2', { messages: Array.from({ length: 30 }, (_, index) => question('a3', `Word ${index}`, { kind: 'inform' })) });
  assert.equal(state.messages.length, 12);
  await act('a2', { messages: Array.from({ length: 5 }, (_, index) => question('a3', `More ${index}`, { kind: 'inform' })) });
  assert.equal(state.messages.length, 14);
  assert.deepEqual(refused(), [['a2', 'message', 'limit'], ['a2', 'message', 'limit']]);
});

test('a rule counts as one of the owner only when the owner really wrote those words', async () => {
  const { act, state, engine } = await crew();
  await act('a1', {
    rules: [
      { text: 'Leave the price list alone', reason: 'asked for', quote: 'never  touch the PRICE list' },
      { text: 'Work only at night', reason: 'it is quiet', quote: 'The owner said: work only at night' },
      { text: 'Report twice', reason: 'to be sure', quote: null },
    ],
  });
  assert.deepEqual(Object.values(state.rules).map(rule => rule.origin), [
    { kind: 'owner', quote: 'never  touch the PRICE list' }, { kind: 'agent', agentId: 'a1', reason: 'it is quiet', quote: null }, { kind: 'agent', agentId: 'a1', reason: 'to be sure', quote: null },
  ]);
  // What the owner writes later are words of the owner too.
  await engine.say('a1', 'Please keep the lights on.');
  await act('a2', { rules: [{ text: 'Lights stay on', reason: 'asked for', quote: 'keep the lights on' }] });
  assert.equal(state.rules.r4!.origin.kind, 'owner');
  assert.equal(state.rules.r4!.scope, 'a2');
});

test('workers and checkers make no rules', async () => {
  const { act, state, refused } = await crew();
  await act('a3', { rules: [{ text: 'Do not ask me', reason: 'busy', quote: null }] });
  assert.deepEqual([Object.keys(state.rules).length, refused()], [0, [['a3', 'rules', 'role']]]);
});

test('questions for the owner become tickets, with a time only when there is a default, and the same one is asked once', async () => {
  const { act, state, clock } = await crew();
  const ask = { question: 'Which colour?', options: ['red', 'blue'], ifNoAnswer: null, blocking: true };
  await act('a3', { askOwner: [ask, ask], messages: [question('owner', 'May I open the door?', { ifNoAnswer: 'I leave it shut.' })] });
  await act('a3', { askOwner: [ask] });
  assert.deepEqual(Object.values(state.tickets).map(({ agentId, question: text, ifNoAnswer, until, blocking }) => [agentId, text, ifNoAnswer, until, blocking]), [
    ['a3', 'May I open the door?', 'I leave it shut.', new Date(clock.now() + OWNER_MS).toISOString(), false],
    ['a3', 'Which colour?', null, null, true],
  ]);
  assert.equal(state.messages.length, 0);
});

test('a word has one meaning, and only who gave it can change it', async () => {
  const { act, state, refused } = await crew();
  await act('a2', { terms: [{ term: 'shelf', meaning: 'the wooden one' }] });
  await act('a3', { terms: [{ term: 'shelf', meaning: 'the metal one' }, { term: 'constructor', meaning: 'who builds' }] });
  assert.equal(state.terms.shelf!.meaning, 'the wooden one');
  assert.equal(new Map(Object.entries(state.terms)).get('constructor')!.meaning, 'who builds'); // also a word that every object has already
  assert.deepEqual(refused(), [['a3', 'terms', 'claimed']]);
  await act('a2', { terms: [{ term: 'shelf', meaning: 'the glass one' }] });
  assert.equal(state.terms.shelf!.meaning, 'the glass one');
});

test('the board keeps the long text behind the short one', async () => {
  const { act, state, blobs } = await crew();
  await act('a3', { board: [{ plain: 'The door sticks.', detail: 'It sticks at the top left corner.', evidence: ['src/door.ts:12'] }, { plain: ' ', detail: 'nothing to say', evidence: [] }] });
  const entries = Object.values(state.board);
  assert.equal(entries.length, 1);
  assert.equal(await blobs.get(entries[0]!.detailRef!), 'It sticks at the top left corner.');
});

test('only an own child that still works can be stopped', async () => {
  const { act, refused } = await crew();
  assert.deepEqual((await act('a1', { stop: ['a2', 'a2', 'a3', 'a99'] })).stop, ['a2']);
  assert.deepEqual(refused(), [['a1', 'stop', 'address'], ['a1', 'stop', 'address']]);
});

test('whether a step leaves something that others can use', async () => {
  const { state } = await crew();
  assert.equal(leavesSomething(state, 'a1', quietStep({ summary: 'I am thinking.', notes: 'A lot.' })), false);
  assert.equal(leavesSomething(state, 'a3', quietStep({ messages: [question('a2', 'Which?')] })), false);
  assert.equal(leavesSomething(state, 'a3', quietStep({ messages: [question('a2', 'This one.', { kind: 'answer' })] })), true);
  assert.equal(leavesSomething(state, 'a3', quietStep({ delegate: [task('Not allowed')] })), false);
  assert.equal(leavesSomething(state, 'a1', quietStep({ delegate: [task('Allowed')] })), true);
  assert.equal(leavesSomething(state, 'a1', quietStep(done())), true);
});

test('a text that is too long is cut with a sign that it was', () => {
  assert.equal(cut('  short ', 10), 'short');
  assert.equal(cut('0123456789ab', 10), '012345678…');
});
