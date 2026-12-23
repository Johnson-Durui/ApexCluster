// Reading how many tests ran. The recordings of node:test, vitest, jest and pytest are real output; the ones of go and
// cargo follow their documented format, and are checked against the real programs wherever those are installed (CI).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { counts, reasons } from '../src/counts.mjs';
import { plain } from '../src/claim.mjs';

const recorded = name => plain(readFileSync(new URL(`output/${name}.txt`, import.meta.url), 'utf8'));
const expected = {
  'node-spec': [{ runner: 'node:test', total: 4, passed: 1, failed: 1, skipped: 2 }],
  'node-tap': [{ runner: 'node:test', total: 4, passed: 1, failed: 1, skipped: 2 }],
  vitest: [{ runner: 'vitest', total: 5, passed: 2, failed: 1, skipped: 2 }],
  'vitest-none': [{ runner: 'vitest', total: 0, passed: 0, failed: 0, skipped: 0 }],
  jest: [{ runner: 'jest', total: 5, passed: 2, failed: 1, skipped: 2 }],
  pytest: [{ runner: 'pytest', total: 4, passed: 1, failed: 1, skipped: 2 }],
  'pytest-quiet': [{ runner: 'pytest', total: 4, passed: 1, failed: 1, skipped: 2 }],
  'pytest-none': [{ runner: 'pytest', total: 0, passed: 0, failed: 0, skipped: 0 }],
  cargo: [{ runner: 'cargo test', total: 5, passed: 3, failed: 1, skipped: 1 }],
  'go-verbose': [{ runner: 'go test', total: 3, passed: 1, failed: 1, skipped: 1 }],
  go: [{ runner: 'go test', total: 2, passed: 2, failed: 0, skipped: 0, unit: 'packages', reused: 1 }],
};
for (const [name, wanted] of Object.entries(expected)) {
  test(`counts of ${name}`, () => {
    assert.deepEqual(counts(recorded(name)), wanted);
    assert.deepEqual(counts(recorded(name).replaceAll('\n', '\r\n').replaceAll('\r', '')), wanted);
  });
}

test('a half summary, a summary that does not add up, and talk about tests are not counted', () => {
  const whole = recorded('node-spec');
  for (const text of [
    '',
    'All 214 tests passed!',
    'tests 214\npass 214\nfail 0',
    '✔ 214 tests passed',
    whole.replace('ℹ fail 1\n', ''),
    whole.replace('ℹ pass 1\n', 'ℹ pass 2\n'),
    whole.replaceAll('ℹ', '  ℹ'),
    recorded('vitest').replace('2 passed', '9 passed'),
    recorded('jest').replace('2 passed, 5 total', '4 passed, 5 total'),
    recorded('cargo').replace('running 3 tests', 'running 4 tests'),
    '5 passed',
    'ok so far',
    '# tests 5\nℹ suites 0\nℹ pass 5\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 1',
  ]) assert.deepEqual(counts(text), [], JSON.stringify(text.slice(0, 80)));
});

test('several summaries in one output are all kept', () => {
  assert.equal(counts(`${recorded('node-spec')}\n${recorded('vitest')}\n${recorded('node-spec')}`).length, 3);
});

test('the names of failed tests come first, whatever the runner', () => {
  assert.deepEqual(reasons(recorded('node-spec')).lines, ['books the last seat once']);
  assert.deepEqual(reasons(recorded('node-tap')).lines, ['books the last seat once']);
  assert.deepEqual(reasons(recorded('vitest')).lines, ['books the last seat once']);
  assert.deepEqual(reasons(recorded('jest')).lines, ['books the last seat once']);
  assert.deepEqual(reasons(recorded('pytest')).lines, ['test_s.py::test_books_the_last_seat_once - assert 1 == 2']);
  assert.deepEqual(reasons(recorded('cargo')).lines, ['tests::never_books_twice']);
  assert.deepEqual(reasons(recorded('go-verbose')).lines, ['TestTwice', 'TestTwice/same_minute']);
  assert.deepEqual(reasons('step 1\nsrc/a.ts(3,1): error TS2322: Type\nstep 3\nstep 4').lines, ['src/a.ts(3,1): error TS2322: Type']);
  assert.deepEqual(reasons('one\ntwo\nthree\nfour').lines, ['two', 'three', 'four']);
  // Two failed tests in one group are two, not three: "2 failed" and the names below it have to agree.
  const grouped = ['▶ overlaps', '  ✔ same day (0.4ms)', '  ✖ back to back (0.9ms)', '  ✖ one inside the other (0.8ms)', '✖ overlaps (10.9ms)', 'ℹ tests 3', 'ℹ fail 2', '',
    '✖ failing tests:', '', 'test at a.mjs:8:3', '✖ back to back (0.9ms)', '  AssertionError', '', 'test at a.mjs:12:3', '✖ one inside the other (0.8ms)', '  AssertionError'].join('\n');
  assert.deepEqual(reasons(grouped), { lines: ['back to back', 'one inside the other'], more: 0 });
  assert.deepEqual(reasons(`${grouped}\n\n> second\n${grouped.replaceAll('back to back', 'at midnight')}`, 9).lines, ['back to back', 'one inside the other', 'at midnight']);
});

const python = ['python3', 'python'].find(name => spawnSync(name, ['-c', 'import pytest'], { windowsHide: true }).status === 0);
const has = name => spawnSync(name, ['version'], { windowsHide: true }).status === 0 || spawnSync(name, ['--version'], { windowsHide: true }).status === 0;
const projects = {
  'go test': { skip: !has('go'), command: ['go', 'test', '-v', './...'], files: { 'go.mod': 'module example.com/desk\n\ngo 1.21\n', 'a_test.go': 'package desk\n\nimport "testing"\n\nfunc TestA(t *testing.T) {}\nfunc TestB(t *testing.T) { t.Fatal("no") }\nfunc TestC(t *testing.T) { t.Skip("later") }\n' } },
  'cargo test': { skip: !has('cargo'), command: ['cargo', 'test'], files: { 'Cargo.toml': '[package]\nname = "desk"\nversion = "0.1.0"\nedition = "2021"\n', 'src/lib.rs': '#[cfg(test)]\nmod tests {\n    #[test]\n    fn a() {}\n    #[test]\n    fn b() { assert_eq!(1, 2); }\n    #[test]\n    #[ignore]\n    fn c() {}\n}\n' } },
  pytest: { skip: !python, command: [python, '-m', 'pytest'], files: { 'test_desk.py': 'import pytest\ndef test_a(): pass\ndef test_b(): assert 1 == 2\n@pytest.mark.skip\ndef test_c(): pass\n' } },
};
for (const [runner, { skip, command, files }] of Object.entries(projects)) {
  test(`${runner}, the real one`, { skip, timeout: 120_000 }, t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'receipt-counts-'));
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    for (const [name, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); writeFileSync(path.join(dir, name), text); }
    const { stdout, stderr } = spawnSync(command[0], command.slice(1), { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, GOFLAGS: '-mod=mod' } });
    assert.deepEqual(counts(plain(stdout + stderr)), [{ runner, total: 3, passed: 1, failed: 1, skipped: 1 }], stdout + stderr);
  });
}
