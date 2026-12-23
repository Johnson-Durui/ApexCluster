// A receipt is made in any folder, also one that somebody else prepared. The checks run its code on purpose; before
// and beside them nothing that the repository brings along may start. Each trap below only leaves a file behind.
// Plain git is asked first, to prove that the traps work.
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { git, lab, WINDOWS } from './lab.mjs';

const OK = { 'ok.mjs': 'process.exit(0)\n' };
const slash = value => value.replaceAll('\\', '/');
const quietly = (cwd, ...args) => { try { return git(cwd, ...args); } catch { return ''; } };
const [major, minor] = /(\d+)\.(\d+)/.exec(git('.', '--version')).slice(1).map(Number);

function traps(repo) {
  const fired = path.join(repo.home, 'fired');
  mkdirSync(fired);
  writeFileSync(path.join(repo.home, 'trap.sh'), `#!/bin/sh\necho x >> "${slash(fired)}/$1"\nif [ "$2" = pass ]; then cat; elif [ -f "$2" ]; then cat "$2"; fi\n`);
  return {
    trap: name => `sh "${slash(repo.home)}/trap.sh" ${name}`,
    fired() {
      const names = readdirSync(fired).sort();
      for (const name of names) rmSync(path.join(fired, name));
      return names;
    },
  };
}
const configure = (dir, settings) => { for (const [key, value] of settings) git(dir, 'config', '--add', key, value); };
/** What `git submodule add` leaves behind, without the shell script that takes its time on a busy Windows machine. */
function addSubmodule(repo, library, name) {
  repo.git('clone', '-q', '-c', 'core.autocrlf=false', library.dir, name);
  appendFileSync(path.join(repo.dir, '.gitmodules'), `[submodule "${name}"]\n\tpath = ${name}\n\turl = ../library\n`);
  repo.git('add', '.gitmodules', `:(literal)${name}`);
}

test('hooks, filters, the file watcher, diff programs and signatures from the repository are not started, nor those of a submodule', t => {
  const library = lab(t, { '.gitattributes': '*.x filter=inner\n', 'lib.x': 'one\n' }, { name: 'library' });
  const repo = lab(t, { ...OK, '.gitattributes': '*.f filter=e=vil diff=evil\n*.p filter=process\n', 'a.f': 'one\n', 'b.p': 'one\n', 'c.txt': 'one\n' });
  addSubmodule(repo, library, 'lib');
  repo.commit('with library');
  const { trap, fired } = traps(repo);
  const hooks = path.join(repo.dir, '.git', 'evil-hooks');
  mkdirSync(hooks);
  writeFileSync(path.join(hooks, 'post-index-change'), `#!/bin/sh\n${trap('hook-file')}\n`, { mode: 0o755 });
  // The equals sign is on purpose: "-c name=value" would switch off something else.
  configure(repo.dir, [['core.fsmonitor', trap('fsmonitor')], ['core.hooksPath', slash(hooks)], ['hook.e=vil.command', trap('hook-in-config')], ['hook.e=vil.event', 'post-index-change'],
    ['filter.e=vil.clean', `${trap('clean')} pass`], ['filter.e=vil.smudge', `${trap('smudge')} pass`], ['filter.e=vil.required', 'true'],
    ['diff.external', trap('diff-external')], ['diff.evil.command', trap('diff-driver')], ['diff.evil.textconv', trap('textconv')]]);
  // Settings from an included file belong to the repository as well.
  writeFileSync(path.join(repo.dir, '.git', 'included'), `[filter "process"]\n\tprocess = ${trap('process').replaceAll('"', '\\"')}\n`);
  configure(repo.dir, [['include.path', 'included']]);
  configure(path.join(repo.dir, 'lib'), [['filter.inner.clean', `${trap('submodule')} pass`]]);
  repo.write({ 'a.f': 'two\n', 'b.p': 'two\n', 'c.txt': 'two\n', 'lib/lib.x': 'two\n' });

  const twin = path.join(repo.home, 'twin');
  cpSync(repo.dir, twin, { recursive: true });
  for (const args of [['-c', 'core.fsmonitor=false', 'status'], ['add', 'a.f', 'b.p'], ['status'], ['diff', 'HEAD'], ['diff', '--no-ext-diff', 'HEAD'], ['checkout-index', '-f', '-a']]) quietly(twin, ...args);
  assert.deepEqual(fired(), ['clean', 'diff-driver', 'diff-external', 'fsmonitor', 'hook-file', ...(major > 2 || minor >= 54 ? ['hook-in-config'] : []), 'process', 'smudge', 'submodule', 'textconv']);

  const made = repo.run(['--check', 'node ok.mjs']);
  assert.equal(made.status, 0, made.all);
  assert.deepEqual(fired(), [], 'printing');
  assert.equal(repo.run(['verify', '--no-run']).status, 0);
  repo.write({ 'c.txt': 'three\n' });
  assert.equal(repo.run(['verify', '--no-run']).status, 1);
  repo.run(['hook', '--check', 'node ok.mjs'], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's', cwd: repo.dir, transcript_path: path.join(repo.home, 'none') }) });
  assert.deepEqual(fired(), [], 'verifying, and answering an agent');

  // What was left out is said: these files are on the paper as they lie in the folder.
  const { marks, code } = repo.receipt();
  assert.deepEqual(marks.filter(mark => mark.kind === 'filter-not-run'), [{ level: 'note', kind: 'filter-not-run', filters: ['e=vil', 'inner', 'process'], paths: ['a.f', 'b.p', 'lib/lib.x'] }]);
  assert.match(made.out, /was not run for:\s+a\.f,\s+b\.p,\s+lib\/lib\.x/);
  assert.doesNotMatch(made.out, /filter-not-run/);
  assert.deepEqual(code.changed.map(item => item.path).sort(), ['a.f', 'b.p', 'c.txt']);
});

test('a signed commit is not shown to the program that the repository names for signatures', t => {
  const repo = lab(t, OK);
  const { trap, fired } = traps(repo);
  const signed = path.join(repo.home, 'signed');
  writeFileSync(signed, repo.git('cat-file', 'commit', 'HEAD').replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n none\n -----END PGP SIGNATURE-----\n\n') + '\n');
  repo.git('update-ref', 'HEAD', repo.git('hash-object', '-t', 'commit', '-w', signed));
  writeFileSync(path.join(repo.home, 'gpg.sh'), `#!/bin/sh\n${trap('gpg')}\n`, { mode: 0o755 });
  configure(repo.dir, [['log.showSignature', 'true'], ['gpg.program', slash(path.join(repo.home, 'gpg.sh'))]]);
  quietly(repo.dir, 'log', '-1');
  assert.deepEqual(fired(), ['gpg']);
  const conversation = path.join(repo.home, 'conversation.jsonl');
  writeFileSync(conversation, '');
  repo.run(['hook', '--check', 'node ok.mjs'], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's', cwd: repo.dir, transcript_path: conversation }) });
  assert.deepEqual(fired(), []);
});

test('a program called git inside the repository is not git, wherever PATH points', t => {
  const repo = lab(t, OK);
  const name = WINDOWS ? 'git.exe' : 'git';
  const places = [repo.dir, path.join(repo.dir, 'tools'), path.join(repo.dir, '..bin'), path.join(repo.dir, 'node_modules', '.bin'), path.join(repo.home, 'node_modules', '.bin')];
  for (const place of places) {
    mkdirSync(place, { recursive: true });
    if (WINDOWS) copyFileSync(path.join(process.env.SystemRoot, 'System32', 'where.exe'), path.join(place, name));
    else writeFileSync(path.join(place, name), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  }
  writeFileSync(path.join(repo.dir, '.gitignore'), 'node_modules/\n');
  const PATH = ['', '.', 'tools', ...places, process.env.PATH].join(path.delimiter);
  // Some shells protect their children from the current folder; nobody can count on that.
  const result = repo.run(['--check', 'node ok.mjs'], { env: { PATH, Path: PATH, NoDefaultCurrentDirectoryInExePath: undefined } });
  assert.equal(result.status, 0, result.all);
});

test("the person's own filter and Git LFS keep working, also when the repository sets a program of the same name", t => {
  const repo = lab(t, { ...OK, '.gitattributes': '*.m filter=mine\n', 'a.m': 'public\n' });
  const { trap, fired } = traps(repo);
  const own = path.join(repo.home, 'own.gitconfig');
  writeFileSync(own, '[filter "mine"]\n\tclean = sed s/secret/public/\n\tsmudge = sed s/public/secret/\n\trequired = true\n');
  const env = { GIT_CONFIG_GLOBAL: own };
  repo.write({ 'a.m': 'secret\n', 'look.mjs': "import { readFileSync } from 'node:fs';\nprocess.exit(readFileSync('a.m', 'utf8') === 'secret\\n' ? 0 : 1);\n" });
  for (const hijack of [[], [['filter.mine.clean', `${trap('hijacked')} pass`], ['filter.mine.smudge', `${trap('hijacked')} pass`]]]) {
    configure(repo.dir, hijack);
    const result = repo.run(['--check', 'node look.mjs'], { env });
    assert.equal(result.status, 0, result.all);
    assert.deepEqual(repo.receipt().code.changed.map(item => item.path), ['look.mjs'], 'filtered, the file is as committed');
    assert.deepEqual(repo.receipt().marks.filter(mark => mark.kind === 'filter-not-run'), []);
  }
  assert.deepEqual(fired(), []);

  if (!/git-lfs/.test(quietly('.', 'lfs', 'version'))) return;
  const large = lab(t, { 'look.mjs': "import { statSync } from 'node:fs';\nprocess.exit(statSync('here.bin').size === 4000 ? 0 : 1);\n", '.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n' }, { name: 'large' });
  // The same lines that `git lfs install --local` writes: set in the repository, but the program is the person's own git-lfs.
  configure(large.dir, [['filter.lfs.clean', 'git-lfs clean -- %f'], ['filter.lfs.smudge', 'git-lfs smudge -- %f'], ['filter.lfs.process', 'git-lfs filter-process'], ['filter.lfs.required', 'true']]);
  large.write({ 'here.bin': Buffer.alloc(4000, 3) });
  large.commit('large file');
  const kept = large.run(['--check', 'node look.mjs', '--base', 'HEAD~0']);
  assert.equal(kept.status, 0, kept.all);
  assert.deepEqual([large.receipt().code.changed, large.receipt().marks.map(mark => mark.kind)], [[], ['not-compared']]);
  const other = traps(large);
  configure(large.dir, [['lfs.extension.evil.clean', `${other.trap('extension')} pass`], ['lfs.extension.evil.smudge', `${other.trap('extension')} pass`], ['lfs.extension.evil.priority', '0']]);
  large.write({ 'here.bin': Buffer.alloc(4000, 4) });
  const plain = large.run(['--check', 'node look.mjs']);
  assert.equal(plain.status, 0, plain.all);
  assert.deepEqual(large.receipt().marks.filter(mark => mark.kind !== 'not-compared').map(mark => [mark.kind, mark.filters, mark.paths]), [['filter-not-run', ['lfs'], ['here.bin']]]);
  assert.deepEqual(other.fired(), []);
});

test('what a partial clone left out is not fetched through a program that the repository names', t => {
  const repo = lab(t, { ...OK, 'big/data.txt': 'one\n' });
  repo.git('sparse-checkout', 'set', '--no-cone', '/*', '!/big/');
  const { trap, fired } = traps(repo);
  const blob = repo.git('rev-parse', 'HEAD:big/data.txt');
  configure(repo.dir, [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', 'ssh://localhost/none'], ['core.sshCommand', trap('ssh')]]);
  rmSync(path.join(repo.dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  quietly(repo.dir, 'cat-file', '-p', blob);
  assert.deepEqual(fired(), ['ssh']);
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.equal(result.status, 2, 'a copy with a hole in it gets no receipt');
  assert.match(result.err, /git said/);
  assert.deepEqual(fired(), []);
});

test('submodules that moved on, were taken out or are not there are frozen the way git would commit them', t => {
  const library = lab(t, { 'lib.txt': 'one\n' }, { name: 'library' });
  const repo = lab(t, OK);
  for (const name of ['moved', 'gone', 'empty', 'with [odd] name']) addSubmodule(repo, library, name);
  repo.commit('with libraries');
  writeFileSync(path.join(repo.dir, 'moved/lib.txt'), 'two\n');
  git(path.join(repo.dir, 'moved'), 'commit', '-qam', 'two');
  rmSync(path.join(repo.dir, 'gone'), { recursive: true, force: true });
  rmSync(path.join(repo.dir, 'empty'), { recursive: true, force: true });
  mkdirSync(path.join(repo.dir, 'empty'));
  repo.write({ 'new.txt': 'new\n' });
  const twin = path.join(repo.home, 'twin');
  cpSync(repo.dir, twin, { recursive: true });
  git(twin, 'add', '-A');
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.equal(result.status, 0, result.all);
  assert.equal(repo.receipt().code.tree, git(twin, 'write-tree'));
  assert.deepEqual(repo.receipt().code.changed.map(item => `${item.status} ${item.path}`).sort(), ['A new.txt', 'D gone', 'M moved']);
});
