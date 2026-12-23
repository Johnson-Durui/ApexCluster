// The hook for coding agents, fed with the JSON that Claude Code and Codex CLI document for their "Stop" event.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { claimIn } from '../src/claim.mjs';
import { lab } from './lab.mjs';

const CLAUDE = { session_id: 'abc123', transcript_path: null, permission_mode: 'default', hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: "I've completed the change. All 214 tests pass.\n\nHere's a summary…", background_tasks: [], session_crons: [] };
const CODEX = { session_id: 'abc123', turn_id: 'turn-1', transcript_path: null, cwd: '', hook_event_name: 'Stop', model: 'a-model', permission_mode: 'default', stop_hook_active: false, last_assistant_message: null };
/** Codex refuses unknown keys in the answer (stop.command.output.schema.json, additionalProperties: false). */
const KNOWN = ['continue', 'decision', 'reason', 'stopReason', 'suppressOutput', 'systemMessage'];

const setup = t => {
  const repo = lab(t, { 'state.txt': 'bad\n' });
  const trace = path.join(repo.home, 'ran.txt');
  writeFileSync(trace, '');
  repo.write({ 'check.mjs': `import { appendFileSync, readFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trace)}, 'x');\nconst ok = readFileSync('state.txt', 'utf8') === 'good\\n';\nif (!ok) console.log('expected 409, got 201');\nprocess.exit(ok ? 0 : 1);\n` });
  repo.commit();
  repo.write({ 'work.txt': 'the agent was here\n' });
  const stop = (more = {}, args = ['--check', 'node check.mjs'], base = CLAUDE) => {
    const result = repo.run(['hook', ...args], { input: JSON.stringify({ ...base, cwd: repo.dir, ...more }) });
    assert.equal(result.status, 0, result.all);
    assert.equal(result.err, '', 'agents show or misread what a hook writes to stderr');
    const answer = result.out ? JSON.parse(result.out) : null;
    for (const key of Object.keys(answer ?? {})) assert.ok(KNOWN.includes(key), key);
    return answer;
  };
  return { repo, stop, runs: () => readFileSync(trace, 'utf8').length };
};

test('a failing check sends the agent back to work, with the receipt as the reason', t => {
  const { repo, stop } = setup(t);
  const answer = stop({}, ['--check', 'node check.mjs', '--by', 'Claude Code']);
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /expected 409, got 201/);
  assert.match(answer.reason, /SENT BACK/);
  assert.match(answer.reason, /It said \.+ All 214 tests pass/);
  assert.match(answer.reason, /\.receipt/);
  assert.equal(repo.receipt().claim, 'All 214 tests pass.');
  assert.equal(repo.receipt().people.author, 'Claude Code');
});

test('when it passes the agent may stop, and the person sees one line', t => {
  const { repo, stop } = setup(t);
  repo.write({ 'state.txt': 'good\n' });
  const answer = stop();
  assert.deepEqual(Object.keys(answer), ['systemMessage']);
  assert.match(answer.systemMessage, /passed/);
});

test('the same code is not checked twice, new code is', t => {
  const { repo, stop, runs } = setup(t);
  assert.equal(stop().decision, 'block');
  assert.equal(stop({ stop_hook_active: true }), null, 'nothing changed since: the agent has said what it had to say');
  assert.equal(runs(), 1);
  repo.write({ 'state.txt': 'good\n' });
  assert.match(stop({ stop_hook_active: true }).systemMessage, /passed/);
  assert.equal(runs(), 2);
});

test('after three returns the person decides', t => {
  const { repo, stop } = setup(t);
  for (let i = 0; i < 3; i++) {
    repo.write({ 'work.txt': `attempt ${i}\n` });
    assert.equal(stop().decision, 'block');
  }
  repo.write({ 'work.txt': 'attempt 4\n' });
  const last = stop();
  assert.equal(last.decision, undefined);
  assert.match(last.systemMessage, /SENT BACK/);
  repo.write({ 'work.txt': 'another session\n' });
  assert.equal(stop({ session_id: 'def456' }).decision, 'block');
});

test('it stays out of the way: planning, helpers still at work, no repository, nothing changed', t => {
  const { repo, stop, runs } = setup(t);
  assert.equal(stop({ permission_mode: 'plan' }), null);
  assert.equal(stop({ background_tasks: [{ id: 't1', type: 'subagent', status: 'running', description: 'review' }] }), null);
  assert.equal(stop({ hook_event_name: 'SubagentStop' }), null);
  assert.equal(stop({ cwd: repo.home }), null);
  repo.commit('before the session');
  const transcript = path.join(repo.home, 'transcript.jsonl');
  // The commit has whole seconds, the file does not: let a moment pass.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
  writeFileSync(transcript, '');
  assert.equal(stop({ transcript_path: transcript }), null, 'a conversation about the code is not a change');
  assert.equal(runs(), 0);
  assert.equal(stop().decision, 'block', 'without a transcript it cannot know, so it checks');
});

test('weakened tests go back once, with the notes', t => {
  const { repo, stop } = setup(t);
  repo.write({ 'state.txt': 'good\n', 'a.test.mjs': "test('x', () => {});\ntest('y', () => {});\n" });
  repo.commit();
  repo.write({ 'a.test.mjs': "test('x', () => {});\n" });
  const answer = stop();
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /SEE NOTES/);
  assert.equal(stop({ stop_hook_active: true }), null);
});

test('Codex CLI sends other fields and gets the same answers', t => {
  const { repo, stop } = setup(t);
  assert.equal(stop({}, undefined, CODEX).decision, 'block');
  assert.equal(repo.receipt().claim, null);
});

test('when no receipt can be made, nobody is told that there is one', t => {
  const { stop } = setup(t);
  assert.match(stop({}, []).systemMessage, /No receipt/);
  assert.match(stop({}, ['--check', 'node check.mjs', '--with', 'missing.env']).systemMessage, /No receipt.*missing\.env/);
});

test('the claim is the sentence that claims something, word for word', () => {
  for (const [message, claim] of [
    ["## Summary\n\nI fixed the race. **All 214 tests pass.** Let me know!", 'All 214 tests pass.'],
    ['改好了。\n\n- 修复了并发预约\n- 214 项测试全部通过\n\n可以合并。', '214 项测试全部通过'],
    ['Everything is done and ready to merge.', 'Everything is done and ready to merge.'],
    ['修好了，可以合并了。', '修好了，可以合并了。'],
    ['The build v2.0 works. Test it yourself.', 'The build v2.0 works.'],
    ['```\nall tests pass\n```\nI could not run them.', null],
    ['Which database should I use?', null],
    [null, null],
  ]) assert.equal(claimIn(message), claim, String(message));
});
