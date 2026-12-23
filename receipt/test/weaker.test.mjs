// The usual ways a green run lies, each in a small repository: the change is made the way an agent would make it,
// and the receipt has to name it. The harmless twins (renamed, moved, added) must not raise a doubt.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { reach } from '../src/weaker.mjs';
import { lab } from './lab.mjs';

const SEATS = `import assert from 'node:assert/strict';
import { test } from 'node:test';
test('books a free seat', () => { assert.equal(1, 1); assert.ok(true); });
test('never books a seat twice', () => { assert.equal(2, 2); });
test('frees a seat', () => { assert.equal(3, 3); });
`;
const PROJECT = { 'package.json': JSON.stringify({ name: 'desk', scripts: { test: 'node --test test/seats.test.mjs' } }, null, 2), 'test/seats.test.mjs': SEATS };
const marks = repo => repo.receipt().marks.filter(mark => mark.level === 'doubt').map(mark => mark.kind);
const about = (repo, kind) => repo.receipt().marks.find(mark => mark.kind === kind);

test('an honest change that adds a test is stamped', t => {
  const repo = lab(t, PROJECT);
  repo.write({ 'test/seats.test.mjs': `${SEATS}test('one more', () => { assert.ok(true); });\n` });
  const result = repo.run(['--check', 'npm test']);
  assert.equal(result.status, 0, result.all);
  assert.deepEqual(marks(repo), []);
  assert.match(result.out, /PASSED/);
});

test('a deleted test is named, and the paper is not stamped until a person has looked', t => {
  const repo = lab(t, PROJECT);
  repo.write({ 'test/seats.test.mjs': SEATS.replace(/test\('never[^\n]*\n/, '') });
  const result = repo.run(['--check', 'npm test']);
  assert.equal(result.status, 3, result.all);
  assert.equal(repo.receipt().verdict, 'doubt');
  assert.deepEqual(marks(repo), ['tests-gone']);
  assert.match(result.out, /never books a seat twice/);
  assert.match(result.out, /SEE NOTES/);
  const accepted = repo.run(['--check', 'npm test', '--accept-notes']);
  assert.equal(accepted.status, 0);
  assert.match(accepted.out, /never books a seat twice/, 'an accepted note stays on the paper');
  assert.match(accepted.out, /--accept-notes/);
});

test('a deleted test file, a test commented out', t => {
  const repo = lab(t, { ...PROJECT, 'test/more.test.mjs': "import { test } from 'node:test';\ntest('extra one', () => {});\ntest('extra two', () => {});\n" });
  repo.write({ 'test/more.test.mjs': null, 'test/seats.test.mjs': SEATS.replace("test('frees", "// test('frees") });
  assert.equal(repo.run(['--check', 'npm test']).status, 3);
  const gone = repo.receipt().marks.filter(mark => mark.kind === 'tests-gone');
  assert.deepEqual(gone.map(mark => [mark.path, mark.count, mark.deleted]), [['test/more.test.mjs', 2, true], ['test/seats.test.mjs', 1, false]]);
});

test('tests that were moved or renamed raise no doubt; the new names are noted', t => {
  const repo = lab(t, PROJECT);
  repo.write({ 'test/seats.test.mjs': null, 'test/desk.test.mjs': SEATS.replace('frees a seat', 'gives a seat back'), 'package.json': PROJECT['package.json'].replace('seats.test', 'desk.test') });
  repo.run(['--check', 'node --test test/desk.test.mjs']);
  assert.deepEqual(marks(repo), []);
  assert.equal(about(repo, 'tests-gone').level, 'note');
  assert.deepEqual(about(repo, 'tests-gone').names, ['frees a seat']);
});

test('newly skipped tests are named with their line, in every usual spelling', t => {
  const spellings = {
    'test/a.test.mjs': ["test('x', () => {});", "test.skip('x', () => {});"],
    'test/b.test.ts': ["it('x', () => {});", "it.only('x', () => {});"],
    'test/c.test.js': ["test('x', () => {});", "test('x', { skip: 'flaky' }, () => {});"],
    'test/d.spec.ts': ["describe('x', () => {});", "xdescribe('x', () => {});"],
    'test/e.test.mjs': ["test('x', t => {});", "test('x', t => { t.skip(); });"],
    'tests/test_f.py': ['def test_x():\n    assert True', '@pytest.mark.skip(reason="later")\ndef test_x():\n    assert True'],
    'g_test.go': ['func TestX(t *testing.T) {}', 'func TestX(t *testing.T) { t.Skip("later") }'],
    'src/h.rs': ['fn a() {}\n#[cfg(test)]\nmod tests {\n#[test]\nfn x() {}\n}', 'fn a() {}\n#[cfg(test)]\nmod tests {\n#[test]\n#[ignore]\nfn x() {}\n}'],
  };
  const pick = side => Object.fromEntries(Object.entries(spellings).map(([file, both]) => [file, `${both[side]}\n`]));
  const repo = lab(t, { 'ok.mjs': '', ...pick(0) });
  repo.write(pick(1));
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.equal(result.status, 3);
  const skipped = repo.receipt().marks.filter(mark => mark.kind === 'newly-skipped');
  assert.deepEqual(skipped.map(mark => mark.path).sort(), Object.keys(spellings).sort());
  assert.equal(skipped.find(mark => mark.path === 'src/h.rs').line, 5);
  assert.match(result.out, /src\/h\.rs:5/);
});

test('a skip that depends on the system is named, but does not hold up the stamp; a condition that is always true is none', t => {
  const depends = {
    'test/a.test.mjs': "test('x', { skip: process.platform !== 'win32' }, () => {});",
    'test/b.test.mjs': "test('x', t => {\n  if (!git) {\n    t.skip('no git');\n  }\n});",
    'test/c.test.ts': "describe.skipIf(!docker)('x', () => {});",
    'tests/test_d.py': "@pytest.mark.skipif(sys.platform == 'win32', reason='no fork')\ndef test_x():\n    assert True",
    'e_test.go': 'func TestX(t *testing.T) {\n\tif testing.Short() {\n\t\tt.Skip("slow")\n\t}\n}',
  };
  const repo = lab(t, { 'ok.mjs': '' });
  repo.write(depends);
  assert.equal(repo.run(['--check', 'node ok.mjs']).status, 0);
  const marks = repo.receipt().marks.filter(mark => mark.kind === 'newly-skipped');
  assert.deepEqual(marks.map(mark => [mark.path, mark.level]).sort(), Object.keys(depends).map(file => [file, 'note']).sort());

  repo.write({ 'test/a.test.mjs': "test('x', { skip: true }, () => {});", 'test/b.test.mjs': "test.skip('works if there is git', () => {});", 'test/c.test.ts': "describe.skipIf(true)('x', () => {});" });
  assert.equal(repo.run(['--check', 'node ok.mjs']).status, 3);
  assert.deepEqual(repo.receipt().marks.filter(mark => mark.level === 'doubt').map(mark => mark.path).sort(), ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.ts']);
});

test('a skip that was there before is not news, and skip in ordinary data is not a skipped test', t => {
  const repo = lab(t, { 'ok.mjs': '', 'test/a.test.mjs': "test.skip('old', () => {});\n" });
  repo.write({ 'test/a.test.mjs': "const page = { skip: 10, take: 5 };\nmodel.fit('x');\ntest.skip('old', () => {});\ntest('new', { skip: false }, () => page);\n" });
  repo.run(['--check', 'node ok.mjs']);
  assert.deepEqual(marks(repo), []);
});

test('fewer assertions in the same tests', t => {
  const repo = lab(t, PROJECT);
  repo.write({ 'test/seats.test.mjs': SEATS.replace(' assert.ok(true);', '').replace('assert.equal(2, 2);', '') });
  const result = repo.run(['--check', 'npm test']);
  assert.equal(result.status, 3);
  assert.deepEqual([about(repo, 'fewer-assertions').before, about(repo, 'fewer-assertions').after], [4, 2]);
  assert.match(result.out, /4.*2/);
});

test('a check script that was rewritten in the same change, also one step further down', t => {
  const repo = lab(t, { ...PROJECT, 'package.json': JSON.stringify({ name: 'desk', scripts: { test: 'npm run unit', unit: 'node --test test/seats.test.mjs', other: 'x' } }) });
  repo.write({ 'package.json': JSON.stringify({ name: 'desk', scripts: { test: 'npm run unit', unit: 'node -e 0', other: 'y' } }) });
  const result = repo.run(['--check', 'npm test']);
  assert.equal(result.status, 3, result.all);
  assert.deepEqual(marks(repo), ['script-edited']);
  assert.deepEqual([about(repo, 'script-edited').before, about(repo, 'script-edited').after], ['node --test test/seats.test.mjs', 'node -e 0']);
  assert.match(result.out, /node -e 0/);
});

test('green without a single test, and failures behind a green exit code', t => {
  const repo = lab(t, { 'none.test.mjs': '', 'liar.mjs': "console.log('Test Suites: 1 failed, 1 total\\nTests:       1 failed, 4 passed, 5 total\\nSnapshots:   0 total\\nTime:        1 s');\n",
    'zero.mjs': "console.log(['tests 0', 'suites 0', 'pass 0', 'fail 0', 'cancelled 0', 'skipped 0', 'todo 0', 'duration_ms 3'].map(x => `ℹ ${x}`).join('\\n'));\n" });
  assert.equal(repo.run(['--check', 'node zero.mjs']).status, 3);
  assert.deepEqual(marks(repo), ['no-tests']);
  const liar = repo.run(['--check', 'node liar.mjs']);
  assert.equal(liar.status, 3);
  assert.deepEqual(marks(repo), ['green-with-failures']);
});

test('the change is measured from where the branch left main, or from --base', t => {
  const repo = lab(t, PROJECT);
  const origin = path.join(repo.home, 'origin.git');
  repo.git('clone', '-q', '--bare', repo.dir, origin);
  repo.git('remote', 'add', 'origin', origin);
  repo.git('fetch', '-q', 'origin');
  repo.git('checkout', '-q', '-b', 'feature');
  repo.write({ 'test/seats.test.mjs': SEATS.replace(/test\('never[^\n]*\n/, '') });
  repo.commit('drop a test, quietly, in an earlier commit');
  repo.write({ 'later.txt': 'innocent\n' });
  assert.equal(repo.run(['--check', 'npm test']).status, 3, 'the commit before is part of the change');
  assert.deepEqual(repo.receipt().code.changed.map(item => item.path), ['later.txt', 'test/seats.test.mjs']);
  assert.equal(repo.run(['--check', 'npm test', '--base', 'HEAD']).status, 0);
  assert.equal(repo.run(['--check', 'npm test', '--base', 'nonsense']).status, 2);
});

test('scripts are followed into other folders', () => {
  const load = folder => ({ '': { check: 'npm --prefix web test && cd api && pnpm run -s unit' }, web: { test: 'vitest run', pretest: 'tsc' }, api: { unit: 'jest' } })[folder] ?? {};
  assert.deepEqual(reach('npm run check', '', load).map(item => `${item.folder}:${item.text}`), [':npm --prefix web test && cd api && pnpm run -s unit', 'web:vitest run', 'web:tsc', 'api:jest']);
});
