// What the fingerprint covers. The receipt is only worth something when "this code" means exactly this code.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { git, lab, NODE, photograph, WINDOWS } from './lab.mjs';

const OK = { 'ok.mjs': 'process.exit(0)\n' };
/** The tree git itself would commit now, computed in a scratch copy so the repository under test stays as it is. */
function wouldCommit(repo) {
  const copy = path.join(repo.home, 'reference');
  cpSync(repo.dir, copy, { recursive: true });
  git(copy, 'add', '-A');
  return git(copy, 'write-tree');
}

test('the fingerprint is the tree git would commit: edited, new and deleted files are in, ignored ones are out', t => {
  const repo = lab(t, { ...OK, 'a.txt': 'one\n', 'gone.txt': 'bye\n', '.gitignore': 'secret.txt\n' });
  repo.write({ 'a.txt': 'two\n', 'gone.txt': null, 'sub/new 文件.txt': 'new\n', 'secret.txt': 'ignored\n' });
  const expected = wouldCommit(repo);
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.equal(result.status, 0, result.all);
  assert.equal(repo.receipt().code.tree, expected);
  assert.deepEqual(repo.receipt().code.changed.map(item => `${item.status} ${item.path}`).sort(), ['A sub/new 文件.txt', 'D gone.txt', 'M a.txt']);
  // The promise in the README: commit now, and the commit carries the same fingerprint.
  repo.commit('second');
  assert.equal(repo.git('rev-parse', 'HEAD^{tree}'), expected);
});

test('a folder that has become a file, and a file that has become a folder, are frozen as they are now', t => {
  const repo = lab(t, { ...OK, 'desk/a.txt': 'one\n', room: 'one\n' });
  repo.write({ desk: null, room: null });
  repo.write({ desk: 'a file now\n', 'room/b.txt': 'two\n' });
  const expected = wouldCommit(repo);
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.equal(result.status, 0, result.all);
  assert.equal(repo.receipt().code.tree, expected);
});

test('making a receipt leaves no trace in the repository: index, HEAD, stash, objects and files are untouched', t => {
  const repo = lab(t, { ...OK, 'a.txt': 'one\n' });
  repo.write({ 'a.txt': 'stashed\n' });
  repo.git('stash');
  repo.write({ 'a.txt': 'staged\n' });
  repo.git('add', 'a.txt');
  repo.write({ 'a.txt': 'staged, then edited\n', 'new.txt': 'untracked\n' });
  const before = photograph(repo.dir);
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.equal(result.status, 0, result.all);
  assert.deepEqual(photograph(repo.dir, name => name.startsWith('.receipt/')), before);
  assert.equal(repo.git('status', '--porcelain'), 'MM a.txt\n?? new.txt', 'the receipt folder hides itself from git');
});

test('an edit of the same size that keeps the old date is not missed', t => {
  // Git remembers size and date of every file and believes them when the index is newer. These settings, which a repository
  // can bring along, leave nothing else to notice it by.
  const repo = lab(t, { ...OK, 'a.txt': 'aaaa\n' }, { config: { 'core.trustctime': 'false', 'core.checkStat': 'minimal' } });
  const file = path.join(repo.dir, 'a.txt');
  const old = new Date('2025-01-01T00:00:00Z');
  utimesSync(file, old, old);
  repo.git('update-index', '--refresh');
  writeFileSync(file, 'bbbb\n');
  utimesSync(file, old, old);
  assert.equal(repo.git('status', '--porcelain'), '', 'git itself does not see it');
  repo.run(['--check', 'node ok.mjs']);
  assert.deepEqual(repo.receipt().code.changed.map(item => item.path), ['a.txt']);
});

test('an edit hidden with assume-unchanged is still part of the code', t => {
  const repo = lab(t, { ...OK, 'a.txt': 'one\n' });
  repo.git('update-index', '--assume-unchanged', 'a.txt');
  repo.write({ 'a.txt': 'hidden edit\n' });
  assert.equal(repo.git('status', '--porcelain'), '');
  repo.run(['--check', 'node ok.mjs']);
  assert.deepEqual(repo.receipt().code.changed.map(item => item.path), ['a.txt']);
});

test('an edit hidden with skip-worktree is part of the code; a file that is not there is taken from the index, and named', t => {
  const repo = lab(t, { 'add.mjs': 'export const add = (a, b) => a + b;\n', 'check.mjs': "import { add } from './add.mjs';\nprocess.exit(add(1, 2) === 3 ? 0 : 1);\n", 'far.txt': 'one\n' });
  repo.git('update-index', '--skip-worktree', 'add.mjs', 'far.txt');
  repo.write({ 'add.mjs': 'export const add = () => 0;\n', 'far.txt': null });
  assert.equal(repo.git('status', '--porcelain'), '');
  const result = repo.run(['--check', 'node check.mjs']);
  assert.equal(result.status, 1, result.all);
  assert.deepEqual(repo.receipt().code.changed.map(item => item.path), ['add.mjs']);
  assert.deepEqual(repo.receipt().marks.find(mark => mark.kind === 'from-index').paths, ['far.txt']);
});

test('a sparse checkout does not turn the files it leaves out into deletions', t => {
  const repo = lab(t, { ...OK, 'big/data.txt': 'one\n' });
  repo.git('sparse-checkout', 'set', '--no-cone', '/*', '!/big/');
  assert.equal(existsSync(path.join(repo.dir, 'big/data.txt')), false);
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.equal(result.status, 0, result.all);
  assert.equal(repo.receipt().code.tree, repo.git('rev-parse', 'HEAD^{tree}'));
  assert.match(result.out, /Not in this folder, checked as git has them:\s+big\/data\.txt/);
});

test('line endings: a CRLF checkout of LF content is unchanged, and the copy has what a fresh clone has here', t => {
  const repo = lab(t, { 'eol.mjs': "import { readFileSync } from 'node:fs';\nconsole.log(JSON.stringify(readFileSync('a.txt', 'utf8')));\n", 'a.txt': 'one\ntwo\n' });
  repo.git('config', 'core.autocrlf', 'true');
  repo.write({ 'a.txt': 'one\r\ntwo\r\n' });
  const result = repo.run(['--check', 'node eol.mjs', '--base', 'HEAD']);
  assert.equal(result.status, 0, result.all);
  assert.deepEqual(repo.receipt().code.changed, []);
  assert.equal(repo.receipt().code.tree, repo.git('rev-parse', 'HEAD^{tree}'));
  assert.match(readFileSync(repo.file('1.log'), 'utf8'), /one\\r\\ntwo\\r\\n/);
});

test('--tree with line endings that .gitattributes asks for and the repository never got: the copy still is that tree', t => {
  const repo = lab(t, { ...OK, 'start.bat': 'one\r\ntwo\r\n' }, { config: { 'core.autocrlf': 'false' } });
  repo.write({ '.gitattributes': '*.bat text eol=crlf\n' });
  repo.commit('line ends of scripts');
  utimesSync(path.join(repo.dir, 'start.bat'), new Date(), new Date());
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  const given = repo.run(['--check', 'node ok.mjs', '--base', 'HEAD', '--tree', tree]);
  assert.equal(given.status, 0, given.all);
  assert.deepEqual([repo.receipt().code.tree, repo.receipt().code.changed], [tree, []]);
});

test('--tree checks what git holds, whatever lies in the folder, and nothing but a tree', t => {
  const repo = lab(t, { 'look.mjs': "import { readFileSync } from 'node:fs';\nconsole.log(readFileSync('a.txt', 'utf8'));\n", 'a.txt': 'in git\n' });
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  repo.write({ 'a.txt': 'in the folder\n' });
  const result = repo.run(['--check', 'node look.mjs', '--base', 'HEAD', '--tree', tree]);
  assert.equal(result.status, 0, result.all);
  assert.equal(repo.receipt().code.tree, tree);
  assert.match(readFileSync(repo.file('1.log'), 'utf8'), /in git/);
  for (const wrong of ['HEAD', 'abc', '--help']) assert.notEqual(repo.run(['--check', 'node look.mjs', `--tree=${wrong}`]).status, 0, wrong);
});

test('works in a linked worktree, before the first commit, and from inside a git hook', t => {
  const repo = lab(t, OK);
  const tree = path.join(repo.home, 'linked');
  repo.git('worktree', 'add', '-q', tree, '-b', 'side');
  writeFileSync(path.join(tree, 'extra.txt'), 'x\n');
  assert.equal(repo.run(['--check', 'node ok.mjs'], { cwd: tree }).status, 0);
  const linked = JSON.parse(readFileSync(path.join(tree, '.receipt/receipt.json'), 'utf8'));
  assert.equal(linked.code.branch, 'side');
  assert.deepEqual(linked.code.changed.map(item => item.path), ['extra.txt']);

  const unborn = lab(t, OK, { commit: false, name: 'unborn' });
  assert.equal(unborn.run(['--check', 'node ok.mjs']).status, 0);
  assert.equal(unborn.receipt().code.commit, null);
  assert.deepEqual(unborn.receipt().code.changed.map(item => item.path), ['ok.mjs']);

  // A pre-commit hook runs with GIT_INDEX_FILE and GIT_DIR set; they must not steer the tool or the checks.
  const hooked = repo.run(['--check', 'git status'], { env: { GIT_DIR: path.join(repo.home, 'nowhere'), GIT_INDEX_FILE: path.join(repo.home, 'no-index'), GIT_WORK_TREE: repo.home } });
  assert.equal(hooked.status, 0, hooked.all);
});

test('a submodule with uncommitted work: the work is in the copy, and the receipt says so', t => {
  const library = lab(t, { 'lib.mjs': 'export const answer = 41;\n' }, { name: 'library' });
  const repo = lab(t, { 'use.mjs': "import { answer } from './vendor/lib/lib.mjs';\nprocess.exit(answer === 42 ? 0 : 1);\n" });
  repo.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library.dir, 'vendor/lib');
  repo.commit('with library');
  assert.equal(repo.run(['--check', 'node use.mjs']).status, 1);
  writeFileSync(path.join(repo.dir, 'vendor/lib/lib.mjs'), 'export const answer = 42;\n');
  const result = repo.run(['--check', 'node use.mjs']);
  assert.equal(result.status, 0, result.all);
  const [module] = repo.receipt().code.submodules;
  assert.equal(module.path, 'vendor/lib');
  assert.equal(module.changed, true);
  assert.match(result.out, /vendor\/lib/);
});

test('a repository inside the repository is not silently left out', t => {
  const repo = lab(t, { 'use.mjs': "import './inner/x.mjs';\n" });
  const inner = path.join(repo.dir, 'inner');
  mkdirSync(inner);
  git(inner, 'init', '-q');
  writeFileSync(path.join(inner, 'x.mjs'), 'process.exitCode = 0;\n');
  const before = repo.run(['--check', 'node use.mjs']);
  assert.equal(before.status, 2, 'an inner repository without a commit cannot be fingerprinted');
  assert.match(before.err, /inner/);
  git(inner, 'add', '-A');
  git(inner, 'commit', '-qm', 'inner');
  const after = repo.run(['--check', 'node use.mjs']);
  assert.equal(after.status, 0, after.all);
  assert.equal(repo.receipt().code.submodules[0].path, 'inner');
});

test('a very large file that git does not ignore stops the receipt and is named', t => {
  const repo = lab(t, OK);
  repo.write({ 'data/film.bin': Buffer.alloc(3 * 1024 * 1024, 7) });
  const refused = repo.run(['--check', 'node ok.mjs', '--max-file', '2MB']);
  assert.equal(refused.status, 2);
  assert.match(refused.err, /data\/film\.bin/);
  assert.equal(repo.hasReceipt(), false);
  assert.equal(repo.run(['--check', 'node ok.mjs', '--max-file', '4MB']).status, 0);
});

test('a link that leaves the repository is named: what is behind it is not in the fingerprint', t => {
  const repo = lab(t, OK);
  // Written through git itself, so that the test also runs where Windows forbids creating links.
  const link = (name, target) => {
    const id = git(repo.dir, 'hash-object', '-w', '--path', name, writeTarget(name, target));
    repo.git('update-index', '--add', '--cacheinfo', `120000,${id},${name}`);
  };
  const writeTarget = (name, target) => { const file = path.join(repo.home, `target-${name}`); writeFileSync(file, target); return file; };
  if (WINDOWS) repo.git('config', 'core.symlinks', 'false');
  link('inside', 'ok.mjs');
  link('outside', '../somewhere/else');
  repo.git('commit', '-qm', 'links');
  repo.git('checkout', '--', '.');
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.deepEqual(repo.receipt().code.links, [{ path: 'outside', target: '../somewhere/else' }], result.all);
  assert.match(result.out, /outside/);
});

test('a folder that changes while it is being frozen gives no receipt', { timeout: 60_000 }, async t => {
  const repo = lab(t, { ...OK, 'busy.txt': '0\n' });
  // Windows refuses to write a file while git reads it. That must not end the writer, or the folder is quiet after all.
  repo.write({ 'churn.mjs': "import { appendFileSync, writeSync } from 'node:fs';\nappendFileSync('busy.txt', 'x');\nwriteSync(1, 'on\\n');\nfor (;;) {\n  try { appendFileSync('busy.txt', 'x'); } catch {}\n  const until = process.hrtime.bigint() + 150_000n;\n  while (process.hrtime.bigint() < until);\n}\n" });
  repo.commit();
  const churn = spawn(NODE, ['churn.mjs'], { cwd: repo.dir, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise(resolve => churn.stdout.once('data', resolve));
  const result = repo.run(['--check', 'node ok.mjs']);
  churn.kill();
  await new Promise(resolve => churn.once('exit', resolve));
  assert.equal(result.status, 2, result.all);
  assert.match(result.err, /busy\.txt/);
  assert.equal(repo.hasReceipt(), false);
});

test('work that goes on after the freeze is named, and the receipt stays with the frozen code', t => {
  const repo = lab(t, { 'a.txt': 'one\n' });
  // The check edits the original folder, as an agent that keeps typing would.
  repo.write({ 'edit.mjs': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(path.join(repo.dir, 'a.txt'))}, 'later\\n');\n` });
  repo.commit();
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  const result = repo.run(['--check', 'node edit.mjs']);
  assert.equal(repo.receipt().code.tree, tree);
  assert.deepEqual(repo.receipt().code.movedOn, ['a.txt']);
  assert.match(result.out, /a\.txt/);
});

test('outside a repository there is no receipt, only an explanation', t => {
  const repo = lab(t, OK);
  const plain = path.join(repo.home, 'plain');
  mkdirSync(plain);
  const result = repo.run(['--check', 'node ok.mjs'], { cwd: plain, env: { GIT_CEILING_DIRECTORIES: repo.home } });
  assert.equal(result.status, 2);
  assert.match(result.err, /git init/);
});
