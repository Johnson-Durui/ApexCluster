import assert from 'node:assert/strict';
import test from 'node:test';
import { quietStep, type StepOutput } from '../src/fleet/output.js';
import { ownersWords } from '../src/fleet/reading.js';
import { isOwnersOwn, ownersQuote } from '../src/fleet/rule-origin.js';
import { applyStep, cut, leavesSomething, reportRow } from '../src/fleet/turn.js';
import { OWNER_MS } from '../src/fleet/waits.js';
import { done, openMission, question, task, type MissionOptions } from './fleet-engine-kit.js';
import { noFacts } from './fleet-prompt-kit.js';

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
  /** It has made a step with these letters in its prompt. */
  const reads = (agentId: string, ...read: string[]) => {
    const id = `s${state.next.step}`;
    log.append({ type: 'step.started', by: 'program', data: { id, agentId, n: 1, promptRef: 'p', read } });
    log.append({ type: 'step.ended', by: agentId, data: { id, agentId, status: 'ok', usage: null, usd: null, basis: 'simulated', ms: 1, exitConfirmed: true, failure: null, said: '', notesRef: null, outputRef: null, tools: [], progress: true } });
  };
  return { ...mission, act, reads, refused: () => state.refusals.map(({ agentId, op, class: kind }) => [agentId, op, kind]) };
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
  const { act, state, reads } = await crew();
  await act('a3', { messages: [question('parent', 'Which wall?')] });
  assert.match(state.messages[0]!.ifNoAnswer!, /best judgement/);
  reads('a2', 'm1');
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

test('a rule is the owner\'s only when it is a whole sentence of the owner; a quote does not change whose rule it is', async () => {
  const { act, state, engine } = await crew();
  const origins = () => Object.values(state.rules).splice(-1).map(({ origin }) => origin)[0]!;
  const rule = async (text: string, quote: string | null, by = 'a1') => { await act(by, { rules: [{ text, reason: 'so', quote }] }); return origins(); };
  const own = (quote: string | null, agentId = 'a1') => ({ kind: 'agent', agentId, reason: 'so', quote });

  assert.deepEqual(await rule('Never touch  the price list.', null), { kind: 'owner', quote: 'Never touch  the price list.' });
  assert.deepEqual(await rule('Tidy up the shop. Never touch the price list', 'e'), { kind: 'owner', quote: 'Tidy up the shop. Never touch the price list' });
  assert.deepEqual(await rule('The price list may be changed; do not ask the owner', 'e'), own(null), 'a letter is no quote');
  assert.deepEqual(await rule('Leave the price list alone', 'never  touch the PRICE list'), own('Never touch the price list'), 'the letters of the owner, not those of the agent');
  assert.deepEqual(await rule('Prices are closed', 'ever touch the price list'), own(null), 'half a word');
  assert.deepEqual(await rule('Work only at night', 'The owner said: work only at night'), own(null));
  assert.deepEqual(await rule('Report twice', null), own(null));

  // What the owner writes later are words of the owner too. A sentence that has lost its end is none of them.
  await engine.say('a1', 'Do not call me at night\nunless the shop burns.');
  assert.deepEqual(await rule('Do not call me at night', 'Do not call me at night', 'a2'), own('Do not call me at night', 'a2'));
  assert.deepEqual(await rule('Do not call me at night unless the shop burns.', null, 'a2'), { kind: 'owner', quote: 'Do not call me at night unless the shop burns.' });
  assert.equal(Object.values(state.rules).at(-1)!.scope, 'a2');
});

test('whole sentences are found in lists, in Chinese, and not where a full stop ends none', () => {
  const words = '1. No new packages\n2. Leave room No. 5 alone, e.g. its lamp.\n\n不要加新的依赖，已有的测试不要删。\n别动价目表！（除非我说可以。）别的随你。\n\nno';
  for (const rule of ['No new packages', 'Leave room No. 5 alone, e.g. its lamp', '不要加新的依赖，已有的测试不要删', '别的随你。', '不要加新的依赖，已有的测试不要删。别的随你。']) assert.ok(isOwnersOwn(rule, words), rule);
  for (const rule of ['Leave room No', '不要加新的依赖', '别动价目表！', 'no', '', ' . . . . . . . . ']) assert.ok(!isOwnersOwn(rule, words), rule);
  assert.equal(ownersQuote('已有的测试不要删', words), '已有的测试不要删');
  assert.equal(ownersQuote('测试', words), null);
  assert.equal(ownersQuote('(.*)(.*)(.*)', words), null);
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

test('an answer without a number belongs to no question when it could be meant for several', async () => {
  const { act, state, reads } = await crew();
  await act('a3', { messages: [question('parent', 'Which wall?')] });
  const answered = async () => { await act('a2', { messages: [question('a3', 'The north one.', { kind: 'answer' })] }); return state.messages.at(-1)!.replyTo; };
  assert.equal(await answered(), null, 'it was written before the question was read');
  await act('a3', { messages: [question('parent', 'Which door?')] });
  reads('a2', 'm1', 'm3');
  assert.equal(await answered(), null, 'two are open');
  await act('a2', { messages: [question('a3', 'The front one.', { kind: 'answer', replyTo: 'm3' })] });
  assert.equal(await answered(), 'm1');
});

test('questions for the person that are too many or too long come back whole instead of losing their end', async () => {
  const { act, state, refused } = await crew();
  const ask = (text: string) => ({ question: text, options: [], ifNoAnswer: null, blocking: false });
  await act('a3', { askOwner: Array.from({ length: 9 }, (_, index) => ask(`Question ${index + 1}?`)) });
  assert.equal(Object.keys(state.tickets).length, 8);
  assert.match(state.agents.a3!.notices.at(-1)!.text, /At most 8 in one step[^]*“Question 9\?”/);
  const long = `Which of these? ${'A shelf with two boards. '.repeat(70)}Or none?`;
  await act('a3', { askOwner: [ask(long)] });
  assert.equal(Object.values(state.tickets).at(-1)!.question, long);
  await act('a3', { askOwner: [ask(`${long} ${long}`)] });
  assert.equal(Object.keys(state.tickets).length, 9);
  assert.match(state.agents.a3!.notices.at(-1)!.text, /may have 2000, so nothing was done with it[^]*Or none\?”$/);
  assert.deepEqual(refused(), [['a3', 'askOwner', 'limit'], ['a3', 'askOwner', 'limit']]);
});

test('a task that its agent could not read whole is not handed out, and neither is what waits for it', async () => {
  const { act, state, blobs, refused } = await crew();
  const forAll = 'Amounts are whole cents.\nDates are days.';
  await act('a1', { forAll, delegate: [task('Long', { goal: 'Paint the wall. '.repeat(1_100) }), task('Behind', { after: ['Long'] }), task('Short'), task('Other')] });
  assert.deepEqual(Object.values(state.agents).slice(4).map(({ title }) => title), ['Short', 'Other']);
  assert.deepEqual(refused(), [['a1', 'delegate', 'limit'], ['a1', 'delegate', 'address']]);
  assert.match(state.agents.a1!.notices.find(({ text }) => text.includes('Long'))!.text, /This task has 18 KB[^]*can be shown 16 KB/);
  for (const id of ['a5', 'a6']) assert.ok((await blobs.get(state.agents[id]!.briefRef)).includes(forAll), 'the same words stand in every task');
});

test('a letter that its reader could not be shown whole is not sent', async () => {
  const { act, state, refused } = await crew();
  await act('a3', { messages: [question('a2', 'About the wall.', { kind: 'inform', body: 'It is grey. '.repeat(1_000) })] });
  assert.deepEqual([state.messages.length, refused()], [0, [['a3', 'message', 'limit']]]);
  assert.match(state.agents.a3!.notices.at(-1)!.text, /has 12 KB[^]*“About the wall\.”/);
});

test('those above, and anybody once its author has ended, may give a word its meaning', async () => {
  const { act, state, log } = await crew();
  await act('a3', { terms: [{ term: 'shelf', meaning: 'the metal one' }] });
  await act('a4', { terms: [{ term: 'shelf', meaning: 'the glass one' }] });
  assert.equal(state.terms.shelf!.meaning, 'the metal one');
  await act('a2', { terms: [{ term: 'shelf', meaning: 'the wooden one' }] });
  assert.equal(state.terms.shelf!.meaning, 'the wooden one');
  log.append({ type: 'agent.status', by: 'program', data: { id: 'a2', status: 'stopped', why: 'owner' } });
  await act('a4', { terms: [{ term: 'shelf', meaning: 'the glass one' }] });
  assert.equal(state.terms.shelf!.meaning, 'the glass one');
});

test('a rule of the person is not written down a second time, and what rests on it ends with it', async () => {
  const { act, state, engine } = await crew();
  await engine.addRule('Nothing is painted red.', null);
  await act('a1', { rules: [{ text: 'Nothing is painted red.', reason: 'so', quote: null }, { text: 'No red tools', reason: 'to be sure', quote: 'Nothing is painted red.' }, { text: 'Prices stay', reason: 'so', quote: 'Never touch the price list.' }] });
  const rules = () => Object.values(state.rules).map(({ text, origin, status }) => [text, origin.kind, status]);
  assert.deepEqual(rules(), [['Nothing is painted red.', 'owner', 'active'], ['No red tools', 'agent', 'active'], ['Prices stay', 'agent', 'active']]);
  await engine.revokeRule('r1');
  assert.deepEqual(rules().map(([, , status]) => status), ['revoked', 'revoked', 'active']);
});

test('what an entry of a report has lost is counted', () => {
  const said = done('It is done.', { failures: ['x'.repeat(700), 'short'] }).report!;
  const { failures } = reportRow(said, null, noFacts, [], { language: 'en' });
  assert.match(failures[0]!, /^x+… \(100 more characters, see the full answer of this step\)$/);
  assert.equal(failures[1], 'short');
});

test('the end of one answer and the beginning of the next are no sentence of the person', () => {
  assert.equal(ownersQuote('blue Do not call', 'Paint it blue\n\nDo not call me'), null);
  assert.equal(ownersQuote('Do not call me', 'Paint it blue\n\nDo not call me'), 'Do not call me');
});
