// Checking somebody else's receipt. It must notice a changed number, another version of the code, a list that does not
// fit the code, and a different result; and it must not run a stranger's commands without a yes.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { sealOf } from '../src/record.mjs';
import { lab } from './lab.mjs';

/** A check whose result depends on a file outside the repository, and which leaves a trace when it runs. */
const setup = t => {
  const repo = lab(t, { 'a.txt': 'one\n' });
  const outside = path.join(repo.home, 'weather.txt');
  const trace = path.join(repo.home, 'ran.txt');
  writeFileSync(outside, 'good');
  repo.write({ 'check.mjs': `import { appendFileSync, readFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trace)}, 'x');\nprocess.exit(readFileSync(${JSON.stringify(outside)}, 'utf8') === 'good' ? 0 : 1);\n` });
  repo.commit();
  repo.write({ 'a.txt': 'two\n', 'b.txt': 'new\n' });
  assert.equal(repo.run(['--check', 'node check.mjs']).status, 0);
  return { repo, outside, runs: () => readFileSync(trace, 'utf8').length };
};
const rewrite = (repo, change, seal) => {
  const record = repo.receipt();
  change(record);
  if (seal) record.seal = sealOf(record);
  writeFileSync(repo.file('receipt.json'), JSON.stringify(record));
};

test('the same code with the same results: the receipt holds', t => {
  const { repo, runs } = setup(t);
  const result = repo.run(['verify', '--yes']);
  assert.equal(result.status, 0, result.all);
  assert.match(result.out, /^ +\| +HOLDS +\| *$/m);
  assert.match(result.out, /node check\.mjs \.+ still passed/);
  assert.equal(runs(), 2);
  assert.equal(repo.run(['verify', repo.file('receipt.html'), '--no-run']).status, 0, 'the page carries the same data');
  assert.equal(runs(), 2);
});

test('nothing runs without a yes, and the commands are named', t => {
  const { repo, runs } = setup(t);
  const result = repo.run(['verify']);
  assert.equal(result.status, 2);
  assert.match(result.err, /--yes/);
  assert.equal(runs(), 1);
});

test('a changed number is noticed, and nothing is run for it', t => {
  const { repo, runs } = setup(t);
  rewrite(repo, record => { record.checks[0].durationMs += 1; });
  const result = repo.run(['verify', '--yes']);
  assert.equal(result.status, 1);
  assert.match(result.out, /ALTERED/);
  assert.match(result.out, /DOES NOT HOLD/);
  assert.equal(runs(), 1);
  assert.equal(repo.run(['show']).status, 1);
});

test('a different result now', t => {
  const { repo, outside } = setup(t);
  writeFileSync(outside, 'bad');
  const result = repo.run(['verify', '--yes']);
  assert.equal(result.status, 1);
  assert.match(result.out, /then passed, now failed/);
  assert.match(result.out, /DOES NOT HOLD/);
});

test('other code: the files that differ are named, even when the old state is gone', t => {
  const { repo, runs } = setup(t);
  repo.write({ 'a.txt': 'three\n', 'c.txt': 'more\n' });
  const result = repo.run(['verify', '--yes']);
  assert.equal(result.status, 1);
  assert.match(result.out, /not here any more/);
  assert.match(result.out, /a\.txt/);
  assert.match(result.out, /c\.txt/);
  assert.doesNotMatch(result.out, /b\.txt/);
  assert.equal(runs(), 1, 'another version of the code proves nothing about this one');
});

test('code that was committed and then worked on: the receipt is checked against the commit', t => {
  const { repo } = setup(t);
  repo.commit('as on the receipt');
  repo.write({ 'a.txt': 'three\n' });
  const result = repo.run(['verify', '--yes']);
  assert.equal(result.status, 0, result.all);
  assert.match(result.out, /still in git/);
});

test('a forger who fixes the seal still has to make the list fit the code', t => {
  const { repo, runs } = setup(t);
  repo.write({ 'a.txt': 'three\n' });
  rewrite(repo, record => { record.code.tree = 'f'.repeat(40); }, true);
  const result = repo.run(['verify', '--yes']);
  assert.equal(result.status, 1);
  assert.match(result.out, /does not fit the code/);
  assert.equal(runs(), 1);
});

const COUNTED = { 'a.test.mjs': "import { test } from 'node:test';\ntest('one', () => {});\ntest('two', () => {});\n" };

test('a forged number of tests, a removed note, another list: with a new seal, but they do not come out again', t => {
  const repo = lab(t, COUNTED);
  repo.write({ 'a.test.mjs': COUNTED['a.test.mjs'].replace(/test\('two.*\n/, ''), 'b.txt': 'new\n' });
  assert.equal(repo.run(['--check', 'node --test a.test.mjs']).status, 3);
  const honest = repo.receipt();
  const second = change => { writeFileSync(repo.file('receipt.json'), JSON.stringify(honest)); rewrite(repo, change, true); return repo.run(['verify', '--yes']); };

  const fine = second(() => {});
  assert.equal(fine.status, 0, fine.all);
  assert.match(fine.out, /still SEE NOTES/);
  assert.match(fine.out, /Not checked, because nobody can/);

  const counts = second(record => { Object.assign(record.checks[0].tests[0], { total: 214, passed: 214 }); });
  assert.equal(counts.status, 1);
  assert.match(counts.out, /then 214 passed, now 1 passed/);

  const notes = second(record => { Object.assign(record, { marks: [], accepted: true, verdict: 'passed' }); });
  assert.equal(notes.status, 1);
  assert.match(notes.out, /The notes.*2 not on the paper/);
  assert.match(notes.out, /gone 1 test/);

  const list = second(record => { record.code.changed = record.code.changed.filter(item => item.path !== 'a.test.mjs'); });
  assert.equal(list.status, 1);
  assert.match(list.out, /does not fit the code/);
});

test('a page that shows something else than its data does not hold', t => {
  const { repo, outside } = setup(t);
  writeFileSync(outside, 'bad');
  assert.equal(repo.run(['--check', 'node check.mjs']).status, 1);
  const file = repo.file('receipt.html');
  const html = readFileSync(file, 'utf8');
  assert.equal(repo.run(['verify', file, '--yes']).status, 0, 'as it was printed');
  writeFileSync(file, html.replaceAll('\n', '\r\n'));
  assert.equal(repo.run(['verify', file, '--yes']).status, 0, 'sent by mail, with other line endings');
  assert.match(html, />SENT BACK</);
  writeFileSync(file, html.replace('>SENT BACK<', '>PASSED<'));
  const result = repo.run(['verify', file, '--yes']);
  assert.equal(result.status, 1);
  assert.match(result.out, /does not show what its data say/);
  assert.match(result.out, /still SENT BACK/);
});

test('not a receipt, no receipt', t => {
  const repo = lab(t, { 'x.json': '{"format":"something else"}' });
  assert.match(repo.run(['verify']).err, /no receipt/i);
  const other = repo.run(['verify', path.join(repo.dir, 'x.json')]);
  assert.equal(other.status, 2);
  assert.match(other.err, /not a receipt/);
});

test('show prints it again, in the other language, and writes the page', t => {
  const { repo } = setup(t);
  const target = path.join(repo.home, 'copy.html');
  const result = repo.run(['show', '--lang', 'zh', '--html', target]);
  assert.equal(result.status, 0, result.all);
  assert.match(result.out, /全部通过/);
  assert.ok(existsSync(target));
  assert.match(readFileSync(target, 'utf8'), /lang="zh-CN"/);
});
