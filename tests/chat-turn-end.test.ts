import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { CommandRunner } from '../src/chat/runner-contract.js';
import type { RunnerResult } from '../src/chat/runner.js';
import type { DriverInput, ExecutionReviewOutcome } from '../src/chat/types.js';
import { ask, askForCheck, bench, builder, builderAndChecker, cast, checkWork, type Call, type Play, type Reply, type Scene } from './fixtures/scripted-chat.js';

const [sol, astra, claude] = ['gpt-6.2-sol', 'gpt-6.2-astra', 'claude-fable-5-2'];
const checker = 'gpt-6-2-astra';

function* setAnswer(value: number): Play<void> {
  const [file] = yield ['file_read', { path: 'src/index.ts' }];
  const [done] = yield ['file_edit', { path: 'src/index.ts', expectedHash: file!.data.hash, edits: [{ oldText: file!.data.text, newText: `export const answer = ${value};\n` }] }];
  assert.equal(done!.isError, false, done!.text);
}
/** Hands in the result and says whether the program took it. */
function* handIn(result: string, heard: string[]): Play<boolean> {
  const [reply] = yield ['task_complete', { result }];
  // A result that was taken ends the window, so there is a reply only when it was not.
  heard.push(reply!.text);
  return false;
}
function* collect(taskId: string): Play<void> {
  yield ['task_collect', { taskIds: [taskId], wait: true }];
  yield ['task_disposition', { taskId, disposition: 'adopted' }];
}
/** Stands in for the sandbox: every command ends with the next of the given exit codes. */
function runner(...exitCodes: number[]): CommandRunner {
  return {
    capability: { platform: 'linux' },
    issueTicket: () => `run-${exitCodes.length}`,
    run: async (ticketId): Promise<RunnerResult> => ({
      ticketId, command: [], removedEnv: [], exitCode: exitCodes.shift() ?? 0, signal: null, timedOut: false, cancelled: false,
      spawnError: null, stdoutTail: 'done', stderrTail: '', durationMs: 1, pid: null,
    }),
    commandInfo: () => [{ platform: 'linux', executablePaths: ['/fixed/node'], network: 'none', writableScope: 'derived-test-copy' }],
  };
}
function* runTests(): Play<void> {
  yield ['test_submit', { platform: 'linux', executable: '/fixed/node', args: ['--test'] }];
}

for (const [how, finish] of [
  ['hands in its result', function* (): Play { yield ['task_complete', { result: '答案改成 42 了。' }]; }],
  ['simply says that it is done', function* (): Play { return '答案改成 42 了。'; }],
] as const) test(`a small change is done and marked as not checked when the lead ${how}`, async t => {
  const fx = bench(t, cast({ [sol!]: function* () { yield* setAnswer(42); return yield* finish(); } }));
  const { lead, answer } = await ask(fx, builderAndChecker);
  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(lead.error, undefined);
  assert.equal(answer, '答案改成 42 了。');
  assert.equal(lead.segment, 1, 'nobody has to be asked twice about one line');
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '没有交给别人检查' });
});

test('without anybody who could check it, a change ends the same way and says so', async t => {
  const fx = bench(t, cast({ [sol!]: function* () { yield* setAnswer(42); return '好了。'; } }));
  const { lead } = await ask(fx, builder);
  assert.equal(lead.status, 'completed', lead.error);
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '团队里没有人负责检查' });
});

test('an answer that changed nothing has nothing to check, even with a helper', async t => {
  const fx = bench(t, cast({
    [claude!]: function* () {
      const [sent] = yield ['agent_submit', { role: 'astra', mode: 'read', goal: '看看 src 里有什么' }];
      yield* collect(sent!.data[0].taskId);
      yield ['task_complete', { result: '里面只有一个常量。' }];
    },
    [astra!]: function* () { yield ['file_list', { path: 'src' }]; yield ['task_complete', { result: 'src/index.ts' }]; },
  }));
  const { lead, answer } = await ask(fx);
  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(answer, '里面只有一个常量。');
  assert.equal(lead.acceptance, undefined);
});

const delegated = (finish: (heard: string[]) => Play, heard: string[]) => cast({
  [claude!]: function* () {
    const [sent] = yield ['agent_submit', { role: 'sol', mode: 'edit', goal: '把 answer 改成 42' }];
    yield* collect(sent!.data[0].taskId);
    return yield* finish(heard);
  },
  [sol!]: function* () { yield* setAnswer(42); yield ['task_complete', { result: '改了 src/index.ts' }]; },
});

test('delegated work asks once for a check, and ends without one when the lead insists', async t => {
  const heard: string[] = [];
  const fx = bench(t, delegated(function* (replies) {
    yield* handIn('改好了。', replies);
    yield ['task_complete', { result: '改好了，不需要检查。' }];
  }, heard));
  const { lead, answer } = await ask(fx);
  assert.equal(heard.length, 1);
  const reply = JSON.parse(heard[0]!) as { accepted: boolean; issues: string[] };
  assert.equal(reply.accepted, false);
  assert.match(reply.issues.join('\n'), /agent_submit.*astra.*execution_review/s);
  assert.match(reply.issues.join('\n'), /未经检查/);
  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(answer, '改好了，不需要检查。');
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '没有交给别人检查' });
});

test('a lead that ends delegated work in plain words is asked once too', async t => {
  const prompts: string[] = [];
  const script = delegated(function* () { yield '改好了。'; return '改好了，就这样。'; }, []);
  const fx = bench(t, turn => { if (turn.init.model.id === claude && turn.turn === 1) prompts.push(turn.init.system + (turn.input.text ?? '')); return script(turn); });
  const { lead, answer } = await ask(fx);
  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(answer, '改好了，就这样。');
  assert.equal(prompts.length, 3, 'delegation, first ending, second ending');
  assert.match(prompts[2]!, /还没有别人检查过.*未经检查/s, 'the new window knows what is missing and how to go on');
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '没有交给别人检查' });
});

test('a checker that cannot be reached is named, and nobody is asked to wait for it', async t => {
  const heard: string[] = [];
  const fx = bench(t, delegated(function* (replies) { yield* handIn('改好了。', replies); }, heard), { offline: [astra!] });
  const { lead } = await ask(fx);
  assert.equal(lead.status, 'completed', lead.error);
  assert.deepEqual(heard, []);
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '负责检查的 astra 现在不能用' });
});

test('command-line agents end their turns the same way', async t => {
  const replies: string[] = [];
  const fx = bench(t, { cli: async (input: DriverInput) => {
    const json = async (name: string, args: unknown) => JSON.parse((await input.callTool(name, args)).text);
    if (input.task.role === 'sol') {
      const file = await json('file_read', { path: 'src/index.ts' });
      await input.callTool('file_edit', { path: 'src/index.ts', expectedHash: file.hash, edits: [{ oldText: '41', newText: '42' }] });
      await input.callTool('task_complete', { result: '改了 src/index.ts' });
    } else if (input.task.segment === 1) {
      const [sent] = await json('agent_submit', { role: 'sol', mode: 'edit', goal: '把 answer 改成 42' });
      await input.callTool('grok_collect', { taskIds: [sent.taskId], wait: true });
    } else {
      const child = fx.runtime.get(input.chatId).tasks[1]!;
      await input.callTool('grok_disposition', { taskId: child.id, disposition: 'adopted' });
      for (const result of ['改好了。', '改好了，不需要检查。']) replies.push((await input.callTool('task_complete', { result })).text);
    }
  } });
  const { lead, answer } = await ask(fx);
  assert.match(replies[0]!, /还没有别人检查过.*astra/);
  assert.match(replies[1]!, /"submitted":true/);
  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(answer, '改好了，不需要检查。');
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '没有交给别人检查' });
});

/** The builder changes a line, has it checked, does something more and hands in as often as it takes. */
function checked(outcome: ExecutionReviewOutcome, afterwards: () => Play<void>, options: { before?: () => Play<void>; heard?: string[]; alongside?: Call[] } = {}) {
  return cast({
    [sol!]: function* (scene: Scene) {
      yield* setAnswer(42);
      yield* askForCheck(checker, scene, ...options.alongside ?? []);
      yield* afterwards();
      yield* handIn('改好了。', options.heard ?? []);
      yield* handIn('改好了，再交一次。', options.heard ?? []);
      yield* handIn('改好了，第三次。', options.heard ?? []);
    },
    [astra!]: () => checkWork(outcome, options.before),
  });
}
const nothing = function* (): Play<void> { /* Hand in at once. */ };

/** A plan of two steps: the edit, which gets done, and one that does not. */
function* planned(text: string, settle: (step: object) => Call[1]): Play<void> {
  const edit = { id: 'edit', text: '把答案改成 42', verification: { kind: 'tool', toolName: 'file_edit' } };
  const other = { id: 'other', text, status: 'pending', verification: { kind: 'tool', toolName: 'test_submit' } };
  yield ['plan_update', { revision: 0, steps: [{ ...edit, status: 'in_progress' }, other] }];
  yield* setAnswer(42);
  const [evidence] = yield ['task_evidence', {}];
  const { ref } = (evidence!.data.entries as { name: string; ref: string }[]).find(entry => entry.name === 'file_edit')!;
  yield ['plan_update', { revision: 1, steps: [{ ...edit, status: 'completed', evidenceRefs: [ref] }] }];
  const [settled] = yield ['plan_update', { revision: 2, ...settle(other) as object }];
  assert.equal(settled!.isError, false, settled!.text);
}

test('a step that is not needed after all can be taken out of the plan', async t => {
  const heard: string[] = [];
  const fx = bench(t, cast({ [sol!]: function* () {
    yield* planned('请人检查一遍', () => ({ steps: [], drop: ['other'] }));
    yield* handIn('改好了。', heard);
  } }));
  const { chat, lead } = await ask(fx, builder);
  assert.equal(lead.status, 'completed', lead.error);
  assert.deepEqual(heard, []);
  assert.deepEqual(chat.todos?.map(step => [step.id, step.status]), [['edit', 'completed']]);
});

test('a step that could not be done is named at the end, and the answer still arrives', async t => {
  const give = (step: object) => ({ steps: [{ ...step, status: 'failed' }] });
  const alone = bench(t, cast({ [sol!]: function* () { yield* planned('跑一遍端到端测试', give); return '改好了，端到端测试跑不起来。'; } }));
  const { lead, answer } = await ask(alone, builder);
  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(answer, '改好了，端到端测试跑不起来。');
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '有步骤没有做成：跑一遍端到端测试；团队里没有人负责检查' });

  const checkedToo = bench(t, cast({
    [sol!]: function* (scene) {
      yield* planned('跑一遍端到端测试', give);
      yield* askForCheck(checker, scene);
      yield ['task_complete', { result: '改好了，也检查过了，端到端测试跑不起来。' }];
    },
    [astra!]: () => checkWork('passed', runTests),
  }), { runner: runner(0) });
  const after = (await ask(checkedToo, builderAndChecker)).lead;
  assert.equal(after.status, 'completed', after.error);
  assert.deepEqual(after.acceptance, { state: 'reviewed', by: checker, reason: '有步骤没有做成：跑一遍端到端测试' });
});

test('a change can be checked in the window that made it, without a plan', async t => {
  const heard: string[] = [];
  const fx = bench(t, checked('passed', nothing, { heard }));
  const { chat, lead } = await ask(fx, builderAndChecker);
  assert.deepEqual(chat.tasks.map(task => [task.role, task.status, task.error]), [['gpt-6-2-sol', 'completed', undefined], [checker, 'completed', undefined]]);
  assert.deepEqual(heard, []);
  assert.deepEqual(lead.acceptance, { state: 'reviewed', by: checker, reason: '看过了改动，没有实际运行测试' });
  assert.equal(chat.artifacts.filter(artifact => artifact.kind === 'diff').length, 1, 'the same changes are attached once');
});

test('only a check that ran its tests on the final version makes a change accepted', async t => {
  const passed = bench(t, checked('passed', nothing, { before: runTests }), { runner: runner(0) });
  assert.deepEqual((await ask(passed, builderAndChecker)).lead.acceptance, { state: 'accepted', by: checker });

  const failed = bench(t, checked('passed', nothing, { before: runTests }), { runner: runner(1) });
  const { lead } = await ask(failed, builderAndChecker);
  assert.equal(lead.status, 'completed', lead.error);
  assert.deepEqual(lead.acceptance, { state: 'reviewed', by: checker, reason: '检查时有测试没有通过' });
});

test('looking at the result while the check runs, or after it, does not undo the check', async t => {
  const look: Call[] = [['file_read', { path: 'src/index.ts' }], ['workspace_changes', {}], ['file_search', { query: 'answer' }]];
  const fx = bench(t, checked('passed', function* () { yield look; }, { alongside: look }));
  const { chat, lead } = await ask(fx, builderAndChecker);
  assert.equal(chat.tasks[1]?.status, 'completed', chat.tasks[1]?.error);
  assert.equal(lead.acceptance?.state, 'reviewed');
});

test('a change after the check needs a new check or ends as not checked', async t => {
  const heard: string[] = [];
  const fx = bench(t, checked('passed', () => setAnswer(43), { heard }));
  const { lead } = await ask(fx, builderAndChecker);
  assert.equal(heard.length, 1, 'asked once');
  assert.match(heard[0]!, /检查之后又有变化/);
  assert.equal(lead.status, 'completed', lead.error);
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '检查之后又有改动，没有重新检查' });
});

test('a file that somebody else changes after the check counts as a change', async t => {
  const fx: ReturnType<typeof bench> = bench(t, checked('passed', function* () { writeFileSync(path.join(fx.project, 'README.md'), '# Changed by hand\n'); }, { before: runTests }), { runner: runner(0) });
  const { lead } = await ask(fx, builderAndChecker);
  assert.equal(lead.status, 'completed', lead.error);
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '检查之后又有改动，没有重新检查' });
});

test('work that failed its check does not end as done until something was changed', async t => {
  const heard: string[] = [];
  const stubborn = bench(t, checked('failed', nothing, { heard }));
  const { lead } = await ask(stubborn, builderAndChecker);
  assert.equal(heard.length, 3, 'every hand-in is refused');
  assert.ok(heard.every(reply => /没有通过/.test(reply)));
  assert.notEqual(lead.status, 'completed');
  assert.equal(lead.acceptance, undefined);

  const repaired = bench(t, checked('failed', () => setAnswer(43)));
  const after = (await ask(repaired, builderAndChecker)).lead;
  assert.equal(after.status, 'completed', after.error);
  assert.deepEqual(after.acceptance, { state: 'unchecked', reason: '上一次检查没有通过，改过之后没有再检查' });
});

test('a check without a verdict is not counted as one', async t => {
  const heard: string[] = [];
  const unsure = bench(t, checked('insufficient', nothing, { heard }));
  const { lead } = await ask(unsure, builderAndChecker);
  assert.equal(heard.length, 1);
  assert.deepEqual(lead.acceptance, { state: 'unchecked', reason: '检查的人认为证据不够，没有下结论' });
});

test('a checker that breaks off can be asked again for the same version', async t => {
  let checks = 0;
  const answers: Reply[] = [];
  const fx = bench(t, cast({
    [sol!]: function* (scene) {
      yield* setAnswer(42);
      const [sent] = yield ['agent_submit', { role: checker, mode: 'verify', purpose: 'execution_review', goal: '检查' }];
      yield* collect(sent!.data[0].taskId);
      const [refused] = yield ['task_complete', { result: '改好了。' }];
      answers.push(refused!);
      yield* askForCheck(checker, scene);
      yield ['task_complete', { result: '改好了，也检查过了。' }];
    },
    [astra!]: function* () {
      if (++checks === 1) { yield ['task_fail', { reason: '我这边中断了' }]; return; }
      yield* checkWork('passed');
    },
  }));
  const { lead } = await ask(fx, builderAndChecker);
  assert.match(answers[0]!.text, /没有走完/);
  assert.equal(checks, 2);
  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(lead.acceptance?.state, 'reviewed');
});
