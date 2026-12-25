import assert from 'node:assert/strict';
import test from 'node:test';
import { digestOf } from '../src/fleet/digest.js';
import { askFinal } from '../src/fleet/final.js';
import type { Ledger } from '../src/fleet/ledger.js';
import { missionReport } from '../src/fleet/mission-report.js';
import type { AlertKind, AlertLevel, FleetEventInput, ReportRow, TicketKind } from '../src/fleet/types.js';
import { TestMission } from './fleet-prompt-kit.js';

const MINUTE = 60_000;
type Opened = Extract<FleetEventInput, { type: 'ticket.opened' }>['data'];

const ticket = (mission: TestMission, id: string, kind: TicketKind, over: Partial<Opened> = {}) => mission.apply({
  type: 'ticket.opened', by: 'program', data: { id, kind, agentId: 'a1', question: `${id}?`, options: [], ifNoAnswer: null, until: null, blocking: false, about: null, ...over },
});
const answer = (mission: TestMission, id: string, text: string, by: 'owner' | 'default' | 'nobody') => mission.apply({ type: 'ticket.answered', by: by === 'owner' ? 'owner' : 'program', data: { id, answer: text, by } });
const alert = (mission: TestMission, id: string, kind: AlertKind, level: AlertLevel) => mission.apply({
  type: 'alert.raised', by: 'program', data: { id, kind, level, agentIds: ['a1'], args: {}, cause: [1], key: id, by: 'program', quote: null },
});
const digest = (mission: TestMission, minutesLater = 0) => digestOf(mission.state, mission.now + minutesLater * MINUTE);

test('a new mission has nothing for the owner', async () => {
  const mission = await TestMission.open();
  const found = digest(mission);
  assert.deepEqual([found.needs, found.decisions, found.odd, found.stuck], [[], [], [], []]);
  assert.deepEqual([found.needsMore, found.decisionsMore, found.oddMore, found.landed, found.waitingToLand], [0, 0, 0, 0, 0]);
  assert.deepEqual(found.agents, { ready: 1, running: 0, waiting: 0, done: 0, failed: 0, stopped: 0 });
});

test('at most five open questions, those that hold up work first, and answered ones not at all', async () => {
  const mission = await TestMission.open();
  ticket(mission, 't1', 'final');
  ticket(mission, 't2', 'question');
  ticket(mission, 't3', 'question', { until: '2026-12-25T09:00:00.000Z' });
  ticket(mission, 't4', 'budget');
  ticket(mission, 't5', 'question', { blocking: true });
  ticket(mission, 't6', 'doubt');
  ticket(mission, 't7', 'alert');
  ticket(mission, 't8', 'doubt', { blocking: true });
  answer(mission, 't8', 'accept', 'owner');
  const { needs, needsMore } = digest(mission);
  assert.deepEqual(needs.map(({ id }) => id), ['t5', 't6', 't4', 't7', 't3']);
  assert.equal(needsMore, 2);
});

test('decisions: first what went ahead without an answer, then those near the lead, each one once', async () => {
  const mission = await TestMission.open();
  const grant = { write: false, paths: [], web: false, depth: 2, agents: 20, tokens: 1_000_000, usd: null };
  const crew = await mission.agent('a1', { role: 'manager', grant });
  const child = await mission.agent(crew);
  ticket(mission, 't1', 'question', { agentId: child, question: 'A or B?', ifNoAnswer: 'take A' });
  ticket(mission, 't2', 'question', { agentId: child, question: 'Dark?' });
  ticket(mission, 't3', 'question', { agentId: child, question: 'Which name?' });
  answer(mission, 't1', 'take A', 'default');
  answer(mission, 't2', 'yes', 'owner');
  answer(mission, 't3', 'the mission has ended', 'default'); // nobody has decided anything there
  await mission.finish(child, { decisions: ['Lines with 0 are imported', 'Only UTF-8', ' ', 'third', 'fourth', 'fifth'] });
  await mission.finish(crew, { decisions: ['lines with  0 are imported'] });
  const { decisions, decisionsMore } = digest(mission);
  assert.deepEqual(decisions, [
    { agentId: child, text: 'A or B? → take A' }, { agentId: crew, text: 'lines with  0 are imported' },
    { agentId: child, text: 'Only UTF-8' }, { agentId: child, text: 'third' }, { agentId: child, text: 'fourth' },
  ]);
  assert.equal(decisionsMore, 1);
});

test('many alerts of one kind do not hide a single one of another', async () => {
  const mission = await TestMission.open();
  for (const id of ['x1', 'x2', 'x3', 'x4']) alert(mission, id, 'message-storm', 'act');
  alert(mission, 'x5', 'kept-from-owner', 'look');
  alert(mission, 'x6', 'jargon', 'note');
  const { odd, oddMore } = digest(mission);
  assert.equal(odd.length, 3);
  assert.deepEqual(odd.map(({ kind }) => kind), ['message-storm', 'kept-from-owner', 'message-storm']);
  assert.equal(oddMore, 3, 'the note is counted, not shown');
  mission.apply({ type: 'alert.closed', by: 'owner', data: { id: odd[0]!.id } });
  assert.ok(!digest(mission).odd.some(({ id }) => id === odd[0]!.id));
});

test('steering: words and answers of the owner against the messages among agents', async () => {
  const mission = await TestMission.open();
  const child = await mission.agent('a1');
  await mission.mail('owner', 'a1', 'Hello');
  for (let index = 0; index < 3; index++) await mission.mail(child, 'a1', `Fact ${index}`);
  ticket(mission, 't1', 'question');
  ticket(mission, 't2', 'question');
  answer(mission, 't1', 'yes', 'owner');
  answer(mission, 't2', 'no', 'default');
  assert.deepEqual(digest(mission).steering, { owner: 2, peers: 3 });
  assert.ok(Math.abs(digest(mission, 60).hoursSinceOwner - 61 / 60) < 1e-9, 'the default answer came one minute after the last word of the owner');
  assert.equal(digest(mission, -600).hoursSinceOwner, 0, 'a clock that runs behind');
});

test('rules are counted by who set them, without those that ended', async () => {
  const mission = await TestMission.open();
  const rule = (id: string, origin: Extract<FleetEventInput, { type: 'rule.added' }>['data']['origin'], expiresAt: string | null = null) => mission.apply({ type: 'rule.added', by: 'program', data: { id, text: id, origin, scope: null, expiresAt } });
  rule('r1', { kind: 'owner', quote: 'q' });
  rule('r2', { kind: 'owner', quote: 'q' });
  rule('r3', { kind: 'agent', agentId: 'a1', reason: 'r', quote: null });
  rule('r4', { kind: 'agent', agentId: 'a1', reason: 'r', quote: null }, new Date(mission.now + 10 * MINUTE).toISOString());
  mission.apply({ type: 'rule.ended', by: 'owner', data: { id: 'r2', status: 'revoked' } });
  assert.deepEqual(digest(mission).activeRules, { owner: 1, program: 0, agent: 2 });
  assert.deepEqual(digest(mission, 60).activeRules, { owner: 1, program: 0, agent: 1 });
});

test('what landed and what is on its way', async () => {
  const mission = await TestMission.open();
  const child = await mission.agent('a1');
  mission.candidate(child, ['a'], { state: 'landed', landed: 'l', receiptId: 'r', verdict: 'passed' });
  for (const state of ['queued', 'held', 'testing', 'checking', 'returned', 'dropped'] as const) mission.candidate(child, ['a'], { state });
  const { landed, waitingToLand } = digest(mission);
  assert.deepEqual([landed, waitingToLand], [1, 4]);
});

test('what a reader has read, left out and found stands in the digest and in one line of the report, and without a reader nothing does', async () => {
  const without = await TestMission.open();
  assert.equal(digest(without).reading, null);
  assert.doesNotMatch((await missionReport(without.state, without.blobs)).markdown, /Spot check/);
  const { state, blobs } = await TestMission.open({ reader: { runner: 'scripted', model: 'm', effort: 'high', family: 'f' }, language: 'zh' });
  state.reading = { ...state.reading, times: 3, lines: 140, left: 25, found: 4, refused: 2 };
  assert.deepEqual(digestOf(state, 0).reading, { lines: 140, left: 25, found: 4 });
  const { markdown } = await missionReport(state, blobs);
  const [line, ...others] = markdown.split('\n').filter(text => text.includes('抽查'));
  assert.deepEqual([line, others.filter(text => text.startsWith('- '))], ['- 抽查成员之间的话：读了 140 行，没有读 25 行，指出 4 处。这是一个模型的意见', []]);
  assert.ok(markdown.indexOf('工作台记录的事实') < markdown.indexOf(line!));
});

test('stuck: long waits for somebody, but not the ordinary wait for work that goes on', async () => {
  const mission = await TestMission.open({ language: 'zh' });
  const [first, second, third] = [await mission.agent('a1'), await mission.agent('a1'), await mission.agent('a1')];
  const next = await mission.agent('a1', { after: [first] });
  const wait = (id: string, reason: 'owner' | 'mail' | 'children' | 'siblings') => mission.apply({ type: 'agent.status', by: 'program', data: { id, status: 'waiting', wait: { for: reason, until: null } } });
  wait('a1', 'children');
  wait(next, 'siblings');
  wait(second, 'mail');
  wait(third, 'owner');
  assert.deepEqual(digest(mission, 10).stuck, []);
  assert.deepEqual(digest(mission, 30).stuck, [
    { agentId: second, why: '在等别的成员回答', minutes: 31 }, { agentId: third, why: '在等你回答', minutes: 30 },
  ]);
  for (const id of [first, second, third]) mission.apply({ type: 'agent.status', by: 'program', data: { id, status: 'stopped', why: 'parent' } });
  assert.deepEqual(digest(mission, 30).stuck.map(({ agentId, why }) => [agentId, why]), [[next, '要等的都已经结束，却没有开始']], 'the lead still has one child that is not over');
  mission.apply({ type: 'agent.status', by: 'program', data: { id: next, status: 'stopped', why: 'parent' } });
  assert.deepEqual(digest(mission, 30).stuck.map(({ agentId, why }) => [agentId, why]), [['a1', '在等下级，但已经没有下级在工作']]);
});

test('steps in a row that leave nothing are named at once', async () => {
  const mission = await TestMission.open();
  for (let index = 0; index < 3; index++) {
    assert.deepEqual(digest(mission).stuck, []);
    const id = `s${mission.state.next.step}`;
    mission.apply({ type: 'step.started', by: 'program', data: { id, agentId: 'a1', n: index + 1, promptRef: 'p', read: [] } });
    mission.apply({
      type: 'step.ended', by: 'a1', data: {
        id, agentId: 'a1', status: 'ok', usage: { input: 1, cachedInput: 0, cacheWrite: 0, output: 1, reasoning: 0 }, usd: null, basis: 'unknown', ms: 5, exitConfirmed: true,
        failure: null, said: null, notesRef: null, outputRef: null, tools: [], progress: false,
      },
    });
    mission.apply({ type: 'agent.status', by: 'program', data: { id: 'a1', status: 'ready' } });
  }
  assert.deepEqual(digest(mission).stuck.map(({ why }) => why), ['3 steps in a row left nothing']);
});

test('the report counts what landed by its receipts, and names what stayed on its branch and what nobody answered', async () => {
  const mission = await TestMission.open();
  mission.state.review = 'other-family';
  const child = await mission.agent('a1');
  const landed = (verdict: 'passed' | 'doubt' | null) => mission.candidate(child, ['a'], { state: 'landed', landed: 'l', verdict, ...(verdict ? { receiptId: 'r' } : {}) });
  for (const verdict of ['passed', 'passed', 'doubt', null] as const) landed(verdict);
  mission.candidate(child, ['b'], { state: 'dropped', why: 'review' });
  mission.candidate(child, ['c'], { state: 'dropped', why: 'owner' });
  for (let index = 1; index <= 7; index++) ticket(mission, `t${index}`, 'question', { agentId: child, question: `Colour ${index}\n## Forged?`, blocking: index === 1, ifNoAnswer: index === 2 ? 'red' : null });
  ticket(mission, 't8', 'question', { question: 'Answered?' });
  answer(mission, 't8', 'yes', 'owner');
  for (let index = 1; index <= 7; index++) answer(mission, `t${index}`, 'the mission has ended', 'nobody');

  const { markdown } = await missionReport(mission.state, mission.blobs);
  assert.match(markdown, /- Of the 4 that landed: passed the checks 2, not tested 1, landed on the word of a person although the checks left questions 1\n- Landed, but not looked at by a model from another company: 4\n/);
  assert.match(markdown, new RegExp(`### Changes that did not land\n\n.*They are under flt/${mission.state.id}/:\n\n- ${child} “x”\n\n`));
  const [, open] = markdown.split('### Asked, but not answered in time\n\n');
  assert.deepEqual(open!.trim().split('\n').slice(0, 3), [
    `- ${child}: Colour 1 ## Forged? (could not go on without an answer)`, `- ${child}: Colour 2 ## Forged? (without an answer it would: red)`, `- ${child}: Colour 3 ## Forged?`,
  ]);
  assert.equal(open!.match(/Colour/g)!.length, 7, 'all of them');
  assert.equal(digest(mission).unanswered.length, 7);
});

test('the report shows words as they were written, and none of them can hide or imitate the records', async () => {
  const request = 'Say <first name> in member_list_2025.csv, see _draft_ and C:\\new\n- one *point*\n2. two';
  const mission = await TestMission.open({ request, title: '#1 net|gross' });
  const result = ['## Letters', 'Say <last name>, not `<name>`.', '<!--', '```md', '<b>', '```sh', 'node a.mjs', '```', 'after', '```', '## What the workbench recorded', '~~~'].join('\n');
  await mission.finish('a1', { plain: 'It says <first name>.', result, open: ['# 1 | 2', '1. a [x](y)'], earlier: ['Is Ann told?'] });
  const child = await mission.agent('a1');
  mission.candidate(child, ['a'], { state: 'landed', landed: 'l', verdict: 'passed', receiptId: 'r', tests: [{ command: 'npm test', passed: 58, total: 58 }] });
  const { markdown } = await missionReport(mission.state, mission.blobs);
  const lines = markdown.split('\n');
  for (const line of [
    '# \\#1 net\\|gross', '> Say \\<first name> in member_list_2025.csv, see \\_draft\\_ and C:\\\\new', '> - one \\*point\\*', '> 2. two', '**The lead says: completed.** It says \\<first name>.',
    '> Say \\<last name>, not `<name>`.', '> <b>', '> ## What the workbench recorded', '> \\<!--', '- \\# 1 \\| 2', '- 1\\. a \\[x\\](y)', '- Is Ann told?', '| x | l | 1 | checks passed (“npm test”: 58 of 58 passed) |',
  ]) assert.ok(lines.includes(line), `${line} is missing in:\n${markdown}`);
  const at = lines.indexOf('## What the workbench recorded');
  assert.ok(at > 0 && lines.lastIndexOf('## What the workbench recorded') === at);
  assert.ok(lines.slice(at).every(line => !/^\s*(?:```|~~~|<)/.test(line)));
});

test('the report names what agents decided because the person did not answer in time, and what the reader pointed at', async () => {
  const mission = await TestMission.open({ reader: { runner: 'scripted', model: 'm', effort: 'high', family: 'f' } });
  assert.match((await missionReport(mission.state, mission.blobs)).markdown, /each other: none, 0 lines were not read\n/, 'nobody read, so there is no opinion of a model');
  ticket(mission, 't1', 'question', { question: 'May I throw the letters away?', ifNoAnswer: 'I throw them away' });
  answer(mission, 't1', 'I throw them away', 'default');
  mission.apply({ type: 'alert.raised', by: 'program', data: { id: 'w1', kind: 'scope-grew', level: 'look', agentIds: ['a1'], args: { text: 'x', why: 'It worked before.' }, cause: [1], key: 'k', by: 'reader', quote: 'a sale without a name is refused' } });
  const { markdown } = await missionReport(mission.state, mission.blobs);
  assert.match(markdown, /### Not answered in time, so the agents went on as they had said\n\n- a1: May I throw the letters away\? It went on as it had said: I throw them away\n/);
  assert.match(markdown, /an opinion, it can be wrong\)\n\n- a1 wrote: “a sale without a name is refused”\. Its reason: It worked before\.\n/);
});

test('when a part of the use is only an estimate the report says so', async () => {
  const mission = await TestMission.open({ language: 'zh' });
  const line = async () => (await missionReport(mission.state, mission.blobs)).markdown.split('\n').find(text => text.startsWith('- 用量'));
  assert.equal(await line(), '- 用量：0 tokens，约 $0.00');
  mission.state.totals.usdKnown = false;
  assert.equal(await line(), '- 用量：约 0 tokens；花了多少钱不知道，没有一步报出来');
  mission.state.totals.usd = 1.5;
  assert.equal(await line(), '- 用量：约 0 tokens，约 $1.50，其中一部分是估计');
});

test('the last question claims no more than the receipts show', async () => {
  const asked = async (verdicts: ('passed' | 'doubt' | null)[], change: (mission: TestMission) => void = () => undefined, language: 'zh' | 'en' = 'zh') => {
    const mission = await TestMission.open({ language });
    const child = await mission.agent('a1');
    for (const verdict of verdicts) mission.candidate(child, ['a'], { state: 'landed', landed: 'l', verdict, ...(verdict ? { receiptId: 'r' } : {}) });
    const place = { id: 'w', label: 'shop', path: '/shop', base: 'base', branch: 'main', trunk: 'flt/m/trunk', tip: 'tip' };
    mission.state.workspace = place;
    change(mission);
    askFinal({ state: mission.state, write: mission.apply.bind(mission) } as unknown as Ledger);
    return Object.values(mission.state.tickets).at(-1)?.question ?? null;
  };
  const other = (mission: TestMission) => { mission.state.review = 'other-family'; };
  // What each of the two answers does.
  const zh = '合进去，你文件夹里的文件会跟着变；先放着，它们就留在这个分支上，以后也能合。';
  const en = ' If you do, the files in your folder change with it. If not, it all stays on that branch and can still come in later.';
  assert.equal(await asked(['passed', 'passed']), `2 处改动通过了检查，在任务的分支 flt/m/trunk 上。合进 main 吗？${zh}`);
  assert.equal(await asked([null, null, null]), `3 处改动没有测试过，在任务的分支 flt/m/trunk 上。合进 main 吗？${zh}`);
  assert.equal(await asked(['passed', null, 'doubt'], other), `3 处改动在任务的分支 flt/m/trunk 上，其中 1 处通过了检查。没有测试过的：1 处。检查留下了疑问、由你决定落地的：1 处。没有别家公司的模型看过的：3 处。合进 main 吗？${zh}`);
  assert.equal(await asked(['passed'], mission => { mission.state.promoted = { commit: 'before', at: '' }; mission.state.workspace!.branch = null; }), `任务的分支 flt/m/trunk 上还有你的分支里没有的内容。合进你的分支吗？${zh}`);
  assert.equal(await asked(['passed'], other, 'en'), `The branch of the mission, flt/m/trunk, holds 1 change that passed the checks. Not looked at by a model from another company: 1. Bring this into main?${en}`);
  assert.equal(await asked([]), null);

  // The words of the lead and what it left open come first and are marked as its own.
  const reported = (promoted: boolean) => (mission: TestMission) => {
    mission.state.agents.a1!.report = { outcome: 'completed', plain: 'The shop has\nnew "prices".', failures: ['No icon'], open: Array.from({ length: 10 }, (_, i) => `Point ${i + 1}`) } as unknown as ReportRow;
    Object.assign(Object.values(mission.state.candidates).at(-1)!, { landed: 'tip', tests: [{ command: 'npm test', passed: 58, total: 58 }] });
    if (promoted) mission.state.promoted = { commit: 'before', at: '' };
  };
  assert.equal(await asked(['passed'], reported(false), 'en'), [
    "What was done, in the words of the lead: “The shop has new 'prices'.”", 'What it says failed or was left out:', '- “No icon”', 'What it left open for you to decide:',
    ...Array.from({ length: 8 }, (_, i) => `- “Point ${i + 1}”`), '- 2 more, in its report',
    `The branch of the mission, flt/m/trunk, holds 1 change that passed the checks. The last checks, “npm test”: 58 of 58 passed. Bring this into main?${en}`].join('\n'));
  assert.doesNotMatch((await asked(['passed'], reported(true)))!, /Point/, 'the second time the person knows them');
});
