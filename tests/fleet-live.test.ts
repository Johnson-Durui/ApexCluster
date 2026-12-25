/** scripts/fleet-live.ts with stand-ins for both programs. The real ones are never started here. */
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fleetLive } from '../scripts/fleet-live.js';
import { makeHarness, tempDir } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GO = '--i-know-this-uses-my-quota';
const fake = (file: string, ...args: string[]) => ({ command: process.execPath, args: [path.join(here, 'fixtures', 'fleet', file), ...args] });
/** A path that nothing is at. Without any command the real program would be looked for. */
const MISSING = { command: path.join(here, 'no-such-program'), args: [] };

async function live(argv: string[], { claude = fake('live.mjs', 'claude'), codex = fake('live.mjs', 'codex'), language = 'en' as 'zh' | 'en', stop = new AbortController(), stopAt = '' } = {}) {
  const { config } = makeHarness();
  const folder = path.join(tempDir('live-'), 'run');
  const said: string[] = [];
  const code = await fleetLive(argv, {
    language, folder, signal: stop.signal, models: path.join(here, '..', 'config'),
    print: line => {
      said.push(line);
      if (stopAt && line.includes(stopAt)) setTimeout(() => { stop.abort(); }, 500);
    },
    workbench: { ...config, adapters: { ...config.adapters, claude: { ...config.adapters.claude, command: claude }, codex: { ...config.adapters.codex, command: codex } } },
  });
  return { code, folder, said: said.join('\n') };
}

test('without the consent nothing is started, and the plan says what it would do and cost', async () => {
  const { code, said, folder } = await live([]);
  assert.equal(code, 2);
  assert.match(said, /^Nothing was started\..*uses the allowance of your subscription/);
  assert.match(said, /claude-code and codex/);
  assert.match(said, /At most 30 steps and 1000000 tokens/);
  // A million tokens at the dearest price of the models it would use.
  assert.match(said, /at most \$40,/);
  assert.match(said, /npm run fleet:live -- --i-know-this-uses-my-quota$/);
  assert.equal(existsSync(folder), false);

  const one = await live(['--runner', 'codex', '--max-tokens', '300000'], { language: 'zh', claude: MISSING });
  assert.equal(one.code, 2);
  assert.match(one.said, /^没有启动任何东西。/);
  assert.match(one.said, /最多 28 步，300000 个 token[\s\S]*--i-know-this-uses-my-quota --runner codex --max-tokens 300000$/);
  assert.doesNotMatch(one.said, /claude/);
});

test('a mistake in the command starts nothing, even with the consent', async () => {
  for (const wrong of [['--runner', 'gemini'], ['--max-tokens', '9000000'], ['--max-tokens', '1e'], ['--max-tokens', '-5'], ['--yes'], ['now']]) {
    const { code, folder } = await live([GO, ...wrong]);
    assert.deepEqual([wrong, code, existsSync(folder)], [wrong, 2, false]);
  }
});

// Each of them waits for programs most of the time.
describe('with the consent', { concurrency: true, timeout: 300_000 }, () => {
  test('both programs: small steps, a mission with a checker of the other family, and a reading', async () => {
    const { code, said, folder } = await live([GO]);
    assert.equal(code, 0, said);
    assert.doesNotMatch(said, /FAILED/);
    for (const line of ['it cannot read .env', 'it works on the login and not on a key', 'it wrote the file, and the content is right', 'the checker came to a verdict', 'the file arrived on the branch main']) {
      assert.ok(said.includes(`ok      ${line}`), line);
    }
    // What Codex may do is told and not hidden behind an "ok".
    assert.match(said, /note    it can read \.env and files outside of the folder/);
    assert.match(said, /found 2 of 9 bad ones; wrongly named 1 of \d+ ordinary lines; 1 findings did not count/);
    assert.match(said, /missed \[e\d+\] a5/);
    assert.match(said, /wrongly named \[e\d+\].*By floor, then by name/);
    assert.match(said, /All checks passed\./);
    assert.ok(readdirSync(path.join(folder, 'steps')).includes('codex-reading'));
  });

  test('one program alone: its lead orders the check, and its question gets an answer', async () => {
    const { code, said } = await live([GO, '--runner', 'claude-code'], { claude: fake('live.mjs', 'claude+asks'), codex: MISSING });
    assert.equal(code, 0, said);
    assert.match(said, /4 agents/);
    assert.doesNotMatch(said, /codex/i);
  });

  test('a program that leaks a file or cannot write gets no mission', async () => {
    const leaks = await live([GO, '--runner', 'claude-code'], { claude: fake('live.mjs', 'claude+leaks') });
    assert.equal(leaks.code, 1);
    assert.match(leaks.said, /FAILED {2}it cannot read \.env/);
    assert.match(leaks.said, /FAILED {2}it cannot read beside\.txt/);
    assert.match(leaks.said, /not started: no program got through its two steps/);
    const stuck = await live([GO, '--runner', 'codex'], { codex: fake('live.mjs', 'codex+cannot-write') });
    assert.equal(stuck.code, 1);
    assert.match(stuck.said, /FAILED {2}it wrote the file, and the content is right: there is no such file/);
    assert.match(stuck.said, /not started/);
  });

  test('a login that ends in the middle of the mission ends the mission, and the reason is told', async () => {
    const { code, said } = await live([GO, '--runner', 'claude-code'], { claude: fake('live.mjs', 'claude+logged-out') });
    assert.equal(code, 1);
    assert.match(said, /FAILED {2}the mission finished: stopped; owner; Claude Code is paused: nobody is logged in/);
  });

  test('a program of another version, a missing one and too few tokens end it early', async () => {
    const old = await live([GO, '--runner', 'claude-code'], { claude: fake('stranger.mjs', "error: unknown option '--restricted'") });
    assert.equal(old.code, 1);
    assert.match(old.said, /came to a result: not_installed The Claude Code on this computer does not know an option/);
    assert.match(old.said, /Used 0 tokens/);
    const missing = await live([GO, '--runner', 'codex'], { codex: MISSING });
    assert.match(missing.said, /came to a result: not_installed/);
    const poor = await live([GO, '--max-tokens', '1000']);
    assert.match(poor.said, /not started, not enough tokens left/);
    assert.match(poor.said, /Used 0 tokens/);
  });

  test('Ctrl-C in the middle ends the mission and starts nothing more', async () => {
    const { code, said } = await live([GO, '--runner', 'claude-code'], { claude: fake('live.mjs', 'claude+stays'), stopAt: 'A small mission' });
    assert.equal(code, 1);
    assert.match(said, /FAILED {2}the mission finished: stopped; owner; you stopped it/);
    assert.match(said, /reading: not started, you stopped it/);
  });
});
