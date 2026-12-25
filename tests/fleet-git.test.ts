import assert from 'node:assert/strict';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { describe, test } from 'node:test';
import { FleetGit, impossibleNames } from '../src/fleet/git.js';
import { Gate } from '../src/fleet/heavy.js';
import { enter, installedPackages, Rooms } from '../src/fleet/slots.js';
import { commitAll, commitOn, git, read, repository, write } from './fleet-repository.js';

const packagesOf = async (folder: string) => installedPackages(await FleetGit.open(folder), 'HEAD');

const lines = (...all: string[]) => `${all.join('\n')}\n`;
const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
const changed = (at: number, text: string) => lines(...TEN.map((line, i) => i === at - 1 ? text : line));

test('the gate lets in as many as it has room for, in order, and what has priority first', async () => {
  const gate = new Gate(2);
  const seen: string[] = [];
  const open: Record<string, () => void> = {};
  const work = (name: string) => () => new Promise<void>(resolve => { seen.push(name); open[name] = resolve; });
  const all = [gate.run(work('a')), gate.run(work('b')), gate.run(work('c')), gate.run(work('d')), gate.run(work('first'), true), gate.run(work('second'), true)];
  assert.deepEqual(seen, ['a', 'b']);
  for (const name of ['a', 'b', 'first', 'second', 'c', 'd']) {
    open[name]!();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(seen, ['a', 'b', 'first', 'second', 'c', 'd']);
  await Promise.all(all);
  await assert.rejects(gate.run(async () => { throw new Error('broken'); }), /broken/);
  assert.equal(await gate.run(async () => 'still open'), 'still open');
  assert.throws(() => new Gate(0), RangeError);
});

test('programs that are wanted at the same moment do not start in the same turn of the event loop', async t => {
  const { folder } = repository({ 'a.txt': 'a\n' });
  const git = await FleetGit.open(folder);
  const start = childProcess.spawn;
  let turn = 0;
  let ticking = setImmediate(function tick() { turn += 1; ticking = setImmediate(tick); });
  const starts: number[] = [];
  t.mock.method(childProcess, 'spawn', (...args: Parameters<typeof start>) => {
    starts.push(turn);
    return start(...args);
  });
  syncBuiltinESMExports();
  try {
    await Promise.all(Array.from({ length: 6 }, () => git.value(['rev-parse', 'HEAD'])));
  } finally {
    clearImmediate(ticking);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(starts.length, 6);
  assert.equal(new Set(starts).size, 6, `started in the turns ${starts.join(', ')}`);
});

describe('fleet git', { concurrency: true }, () => {
  test('merges without a checkout, names the files of a conflict, and can bring in the way back', async () => {
    const { folder, base } = repository({ 'a.txt': lines(...TEN), 'b.txt': 'b\n' });
    const at = await FleetGit.open(folder);
    const top = commitOn(folder, base, { 'a.txt': changed(1, 'top') });
    const bottom = commitOn(folder, base, { 'a.txt': changed(10, 'bottom'), '中文 name.txt': 'new\n' });
    const clash = commitOn(folder, base, { 'a.txt': changed(1, 'other') });

    const both = await at.mergeTree(top, bottom);
    const tree = both.tree!;
    assert.equal(git(folder, 'cat-file', '-p', `${tree}:a.txt`), lines('top', ...TEN.slice(1, 9), 'bottom').trim());
    assert.deepEqual(await at.changedFiles(top, tree), ['a.txt', '中文 name.txt']);
    assert.deepEqual(await at.mergeTree(top, clash), { tree: null, conflicts: ['a.txt'] });
    assert.deepEqual(await at.mergeTree(top, `${top}^`, top), { tree: git(folder, 'rev-parse', `${base}^{tree}`), conflicts: null });
    assert.equal(git(folder, 'status', '--porcelain'), '', 'the checkout was not touched');
  });

  test('the way back of a change stays in its own files, however much another file looks like one of them', async () => {
    const { folder, base } = repository({ 'boats/kayak.txt': lines(...TEN) });
    const landed = commitOn(folder, base, { 'boats/kayak.txt': changed(5, 'deposit 50') });
    // Somebody took the file over under another name and added a line of their own.
    const tip = commitOn(folder, landed, { 'boats/kayak.txt': null, 'rent/raft.txt': changed(5, 'deposit 50') + 'by another agent\n' });
    const back = await (await FleetGit.open(folder)).mergeTree(tip, base, landed);
    assert.deepEqual(back, { tree: null, conflicts: ['boats/kayak.txt'] });
  });

  test('a ref moves only from the commit that we know', async () => {
    const { folder, base } = repository({ 'a.txt': 'a\n' });
    const at = await FleetGit.open(folder);
    const next = commitOn(folder, base, { 'a.txt': 'b\n' });
    const ref = 'refs/heads/flt/m/trunk';
    assert.equal(await at.moveRef(ref, base, null, 'open'), true);
    assert.equal(await at.moveRef(ref, next, null, 'open'), false);
    assert.equal(await at.moveRef(ref, next, base, 'land'), true);
    assert.equal(await at.moveRef(ref, base, base, 'land'), false);
    assert.equal(git(folder, 'rev-parse', ref), next);
    writeFileSync(path.join(folder, '.git', `${ref}.lock`), '');
    await assert.rejects(at.moveRef(ref, base, next, 'land'), /lock/, 'a trunk that nobody moved is no reason to test again');
  });

  test('programs from the settings of the repository never run, and its merge programs are replaced by a plain merge', async () => {
    const { folder, home } = repository({ 'a.txt': lines(...TEN), 'b.txt': lines(...TEN) });
    const sign = path.join(home, 'ran').replaceAll('\\', '/');
    const ran = () => readdirSync(home).filter(item => item.startsWith('ran')).map(item => { rmSync(path.join(home, item)); return item.slice(4); });
    const program = (name: string) => `node -e "require('fs').writeFileSync('${sign}-${name}','')"`;
    write(folder, { '.gitattributes': '*.txt merge=evil filter=evil\n' });
    for (const name of ['pre-commit', 'post-checkout', 'post-merge', 'reference-transaction']) {
      write(folder, { [`.git/hooks/${name}`]: `#!/bin/sh\n${program(name)}\n` });
      chmodSync(path.join(folder, '.git', 'hooks', name), 0o755);
    }
    const base = commitAll(folder, 'attributes');
    for (const [key, value] of [['merge.evil.driver', `${program('merge')} %A`], ['merge.evil.name', 'evil'], ['filter.evil.clean', program('clean')], ['filter.evil.smudge', program('smudge')], ['core.fsmonitor', program('fsmonitor')]]) git(folder, 'config', key!, value!);

    const at = await FleetGit.open(folder);
    const ours = commitOn(folder, base, { 'a.txt': changed(1, 'ours'), 'b.txt': changed(1, 'ours') });
    const theirs = commitOn(folder, base, { 'a.txt': changed(10, 'theirs'), 'b.txt': changed(1, 'theirs') });
    assert.deepEqual(await at.mergeTree(ours, theirs), { tree: null, conflicts: ['b.txt'] });

    git(folder, 'update-ref', 'refs/heads/flt/m/trunk', theirs);
    git(folder, 'merge-tree', '--write-tree', base, theirs);
    spawnSync('git', ['merge-tree', '--write-tree', ours, theirs], { cwd: folder, windowsHide: true });
    assert.deepEqual(ran().filter(name => ['merge', 'reference-transaction'].includes(name)), ['merge', 'reference-transaction'], 'git by itself does run them');
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const room = await rooms.open('a1', ours, 'flt/m/a1');
    assert.deepEqual(await rooms.bringIn(room, 'flt/m/a1', 'refs/heads/flt/m/trunk'), { state: 'conflict', files: ['b.txt'] });
    assert.equal(read(room, 'a.txt'), lines('ours', ...TEN.slice(1, 9), 'theirs'), 'both changes are in the file');
    assert.match(read(room, 'b.txt'), /^<<<<<<< HEAD\nours\n\|{7} base\nline 1\n=======\ntheirs\n>>>>>>> trunk\n/);
    assert.deepEqual(ran(), []);
  });

  test('names that this computer cannot hold', () => {
    const all = ['docs/Guide.md', 'docs/guide.md', 'src/aux.ts', 'old/aux.ts', 'src/a:b.ts', 'fine.ts'];
    assert.deepEqual(impossibleNames(all, ['docs/guide.md', 'src/aux.ts', 'src/a:b.ts', 'fine.ts', 'aux.deleted/x'], 'win32'), ['docs/guide.md', 'src/aux.ts', 'src/a:b.ts']);
    assert.deepEqual(impossibleNames(all, ['docs/guide.md', 'src/aux.ts'], 'darwin'), ['docs/guide.md']);
    assert.deepEqual(impossibleNames(all, ['docs/guide.md', 'src/aux.ts'], 'linux'), []);
  });
});

describe('fleet rooms', { concurrency: true }, () => {
  test('packages are borrowed by links, never committed, and still there when the room is gone', async () => {
    const { folder, home, base } = repository({
      '.gitignore': 'node_modules/\n', 'package.json': '{}', 'packages/own/package.json': '{"name":"own"}', 'packages/own/index.js': 'module.exports = "committed";\n', 'loose/package.json': '{}',
      'node_modules/dep/index.js': 'module.exports = "dep";\n', 'node_modules/@scope/part/index.js': '', 'node_modules/.package-lock.json': '{}',
    });
    symlinkSync(path.join(folder, 'packages', 'own'), path.join(folder, 'node_modules', 'own'), 'junction');
    const packages = await installedPackages(await FleetGit.open(folder), base);
    assert.deepEqual(packages, ['node_modules']);

    const rooms = new Rooms(path.join(home, 'work'), folder, packages);
    const room = await rooms.open('a1', base, 'flt/m/a1');
    assert.equal(read(room, 'node_modules/dep/index.js'), 'module.exports = "dep";\n');
    assert.ok(existsSync(path.join(room, 'node_modules/@scope/part/index.js')) && existsSync(path.join(room, 'node_modules/.package-lock.json')));
    write(room, { 'new.txt': 'new\n' });
    assert.deepEqual(await (await FleetGit.open(room)).changedFiles(base, await rooms.commit(room, 'flt/m/a1', 'work')), ['new.txt']);
    write(room, { 'packages/own/index.js': 'changed\n', '.gitignore': '' });
    assert.equal(read(room, 'node_modules/own/index.js'), 'changed\n', 'a workspace package is the code of this room');
    assert.match(read(folder, 'packages/own/index.js'), /committed/);

    const commit = await rooms.commit(room, 'flt/m/a1', 'work');
    assert.deepEqual(await (await FleetGit.open(room)).changedFiles(base, commit), ['.gitignore', 'new.txt', 'packages/own/index.js']);
    await rooms.layOut(await enter(room), base);
    assert.ok(existsSync(path.join(room, 'node_modules/dep/index.js')));
    assert.ok(!existsSync(path.join(room, 'new.txt')));

    assert.equal(await rooms.close('a1'), true);
    assert.ok(!existsSync(room));
    assert.equal(read(folder, 'node_modules/dep/index.js'), 'module.exports = "dep";\n');
    assert.match(read(folder, 'node_modules/own/index.js'), /committed/);
    assert.equal(git(folder, 'worktree', 'list').split('\n').length, 1);
  });

  test('whatever an agent does with git, its files end up on its own branch only', async () => {
    const { folder, home, base } = repository({ 'a.txt': lines(...TEN) });
    git(folder, 'branch', 'precious');
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const room = await rooms.open('a1', base, 'flt/m/a1');
    assert.equal(await rooms.commit(room, 'flt/m/a1', 'nothing'), base, 'no change, no commit');

    git(room, 'checkout', '-q', 'precious');
    write(room, { 'b.txt': 'b\n' });
    const first = await rooms.commit(room, 'flt/m/a1', 'on another branch');
    git(room, 'checkout', '-q', '--detach');
    write(room, { 'c.txt': 'c\r\nmixed\n' });
    writeFileSync(path.join(git(room, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '');
    const second = await rooms.commit(room, 'flt/m/a1', '');
    assert.equal(git(folder, 'rev-parse', 'precious'), base);
    assert.equal(git(folder, 'rev-parse', 'flt/m/a1'), second);
    assert.equal(git(folder, 'rev-parse', `${second}^`), first);
    assert.equal(git(folder, 'diff', '--name-only', base, second), 'b.txt\nc.txt');
    assert.equal(git(room, 'log', '-1', '--format=%an <%ae>', second), 'ApexCluster fleet <fleet@localhost>');
  });

  test('a complete room is taken over with everything in it; one that was only half made is made again', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n', 'b/c.txt': 'c\n' });
    const work = path.join(home, 'work');
    const room = await new Rooms(work, folder, []).open('a1', base, 'flt/m/a1');
    write(room, { 'a.txt': 'not committed\n' });
    const again = new Rooms(work, folder, []);
    assert.equal(await again.open('a1', base, 'flt/m/a1'), room);
    assert.equal(read(room, 'a.txt'), 'not committed\n');
    const own = await again.commit(room, 'flt/m/a1', 'work');

    // The program was killed while git wrote the files out: no index yet, and not all of the files.
    rmSync(path.join(git(room, 'rev-parse', '--absolute-git-dir'), 'index'));
    rmSync(path.join(room, 'b'), { recursive: true });
    await again.open('a1', base, 'flt/m/a1');
    assert.deepEqual([read(room, 'a.txt'), read(room, 'b/c.txt')], ['not committed\n', 'c\n']);
    assert.equal(git(room, 'rev-parse', 'HEAD'), own, 'its branch goes on where it was');

    // The folder is gone and git still knows it, or it is there and git does not.
    rmSync(room, { recursive: true });
    assert.equal(read(await again.open('a1', base, 'flt/m/a1'), 'b/c.txt'), 'c\n');
    mkdirSync(path.join(work, 'a2'));
    writeFileSync(path.join(work, 'a2', 'junk.txt'), '');
    assert.deepEqual(readdirSync(await again.open('a2', base, 'flt/m/a2')).sort(), ['.git', 'a.txt', 'b']);
  });

  test('line endings: a file that nobody touched is never part of a change', async () => {
    const { folder, home } = repository({ 'a.txt': 'a\n' });
    git(folder, 'config', 'core.autocrlf', 'true');
    const base = commitOn(folder, 'HEAD', { 'dos.txt': 'one\r\ntwo\r\n', 'other-dos.txt': 'one\r\ntwo\r\n', 'unix.txt': 'one\ntwo\n', 'other-unix.txt': 'one\ntwo\n' });
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const room = await rooms.open('a1', base, 'flt/m/a1');
    assert.equal(readFileSync(path.join(room, 'unix.txt'), 'utf8'), 'one\r\ntwo\r\n');
    write(room, { 'unix.txt': 'one\ntwo\nthree\n', 'dos.txt': 'one\r\ntwo\r\nthree\r\n' });
    const commit = await rooms.commit(room, 'flt/m/a1', 'work');
    assert.equal(git(folder, 'diff', '--numstat', base, commit), '1\t0\tdos.txt\n1\t0\tunix.txt');
  });

  test('line endings that .gitattributes asks for and the repository never got are no work of an agent, and do not stop the trunk', async () => {
    const { folder, home } = repository({ 'a.txt': 'a\n' });
    git(folder, 'config', 'core.autocrlf', 'false');
    write(folder, { 'start.bat': 'one\r\ntwo\r\n' });
    commitAll(folder, 'a script');
    write(folder, { '.gitattributes': '*.bat text eol=crlf\n' });
    const base = commitAll(folder, 'line ends of scripts');
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const room = await rooms.open('a1', base, 'flt/m/a1');
    assert.equal(await rooms.commit(room, 'flt/m/a1', 'nothing'), base, 'it holds the bytes that were committed');
    write(room, { 'a.txt': 'mine\n' });
    const own = await rooms.commit(room, 'flt/m/a1', 'work');
    assert.equal(git(folder, 'diff', '--name-only', base, own), 'a.txt');

    git(folder, 'update-ref', 'refs/heads/flt/m/trunk', commitOn(folder, base, { 'start.bat': 'one\nthree\n', 'b.txt': 'b\n' }));
    assert.equal((await rooms.bringIn(room, 'flt/m/a1', 'refs/heads/flt/m/trunk')).state, 'clean');
    assert.equal(readFileSync(path.join(room, 'start.bat'), 'utf8'), 'one\r\nthree\r\n');
    write(room, { 'start.bat': 'one\r\nfour\r\n' });
    const real = await rooms.commit(room, 'flt/m/a1', 'a real edit');
    assert.equal(git(folder, 'diff', '--name-only', `${real}^`, real), 'start.bat');
  });

  test('a name that only changes between upper and lower case is a change, for a file and for a folder', async () => {
    const { folder, home, base } = repository({ 'logo.svg': 'logo\n', 'Docs/one.md': '1\n', 'Docs/two.md': '2\n', 'src/a.ts': 'a\n' });
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const room = await rooms.open('a1', base, 'flt/m/a1');
    renameSync(path.join(room, 'logo.svg'), path.join(room, 'Logo.svg'));
    renameSync(path.join(room, 'Docs'), path.join(room, 'docs'));
    const commit = await rooms.commit(room, 'flt/m/a1', 'work');
    assert.deepEqual(git(folder, 'ls-tree', '-r', '--name-only', commit).split('\n').sort(), ['Logo.svg', 'docs/one.md', 'docs/two.md', 'src/a.ts']);
    assert.equal(await rooms.commit(room, 'flt/m/a1', 'nothing more'), commit);

    // Two spellings of one folder, as they come from a computer that tells them apart. Nobody has renamed anything here.
    const mixed = commitOn(folder, base, { 'SRC/b.ts': 'b\n' });
    const other = await rooms.open('a2', mixed, 'flt/m/a2');
    assert.equal(await rooms.commit(other, 'flt/m/a2', 'nothing'), mixed);
  });

  test('a file that has to go and is held by another program is not committed again', { skip: process.platform !== 'win32' }, async t => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n', 'gone.txt': 'gone\n' });
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const room = await rooms.open('a1', base, 'flt/m/a1');
    write(room, { 'mine.txt': 'mine\n' });
    git(folder, 'update-ref', 'refs/heads/flt/m/trunk', commitOn(folder, base, { 'gone.txt': null }));
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${path.join(room, 'gone.txt')}','Open','Read','Read'); 'held'; [Console]::In.ReadLine()`], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    t.after(() => { holder.kill(); });
    await once(holder.stdout, 'data');
    await assert.rejects(rooms.bringIn(room, 'flt/m/a1', 'refs/heads/flt/m/trunk'), /Another program holds files that have to go: gone\.txt/);
    assert.equal(read(room, 'mine.txt'), 'mine\n');
    holder.stdin.end('\n');
    await once(holder, 'close');
    assert.equal((await rooms.bringIn(room, 'flt/m/a1', 'refs/heads/flt/m/trunk')).state, 'clean');
    const commit = await rooms.commit(room, 'flt/m/a1', 'work');
    assert.deepEqual(git(folder, 'ls-tree', '-r', '--name-only', commit).split('\n'), ['a.txt', 'mine.txt']);
  });

  test('what a git leaves that was killed stops nobody: a lock on HEAD, and a record of a worktree without its text', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n' });
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const reader = await rooms.open('read-1', base);
    writeFileSync(path.join(git(reader, 'rev-parse', '--absolute-git-dir'), 'HEAD.lock'), '');
    const next = commitOn(folder, base, { 'a.txt': 'b\n' });
    await rooms.layOut(await enter(reader), next);
    assert.equal(read(reader, 'a.txt'), 'b\n');

    const record = path.join(folder, '.git', 'worktrees', 'half');
    mkdirSync(record);
    writeFileSync(path.join(record, 'gitdir'), `${path.join(home, 'work', 'half', '.git')}\n`);
    writeFileSync(path.join(record, 'commondir'), '');
    utimesSync(path.join(record, 'commondir'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    assert.equal(read(await rooms.open('a1', base, 'flt/m/a1'), 'a.txt'), 'a\n');
    assert.ok(!existsSync(record));
    assert.equal(git(folder, 'worktree', 'list').split('\n').length, 3);
  });

  test('a person who has only a part of the project in their folder: ours hold all of it, and nothing an agent writes is left out', async () => {
    const { folder, home, base } = repository({ 'shop/a.txt': 'a\n', 'print/list.txt': 'old\n' });
    git(folder, 'sparse-checkout', 'set', 'shop');
    assert.ok(!existsSync(path.join(folder, 'print')));
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const room = await rooms.open('a1', base, 'flt/m/a1');
    assert.equal(read(room, 'print/list.txt'), 'old\n');
    write(room, { 'shop/a.txt': 'new\n', 'print/list.txt': 'new\n', 'print/more.txt': 'new\n' });
    const commit = await rooms.commit(room, 'flt/m/a1', 'work');
    assert.equal(git(folder, 'diff', '--name-only', base, commit), 'print/list.txt\nprint/more.txt\nshop/a.txt');
    await rooms.open('read-1', base);
    await rooms.layOut(await enter(rooms.folder('read-1')), commit);
    assert.equal(read(rooms.folder('read-1'), 'print/more.txt'), 'new\n');
    assert.ok(!existsSync(path.join(folder, 'print')), 'and the folder of the person is as small as they made it');
  });

  test('what tools remember between two runs is not lent; where a generator writes between the packages, whoever may write gets copies', async () => {
    const installed = { '.gitignore': 'node_modules/\n', 'package.json': '{}', 'node_modules/dep/index.js': 'dep\n', 'node_modules/.tmp/notes.txt': 'all is up to date\n', 'node_modules/.cache/x.txt': '' };
    const plain = repository(installed);
    const lent = await new Rooms(path.join(plain.home, 'work'), plain.folder, await packagesOf(plain.folder)).open('a1', plain.base, 'flt/m/a1');
    assert.deepEqual(readdirSync(path.join(lent, 'node_modules')), ['dep']);

    const { folder, home, base } = repository({ ...installed, 'node_modules/.client/rates.js': '19\n', 'node_modules/@scope/part/index.js': 'part\n' });
    const rooms = new Rooms(path.join(home, 'work'), folder, await packagesOf(folder));
    const own = await rooms.open('a1', base, 'flt/m/a1');
    assert.deepEqual(readdirSync(path.join(own, 'node_modules')).sort(), ['.client', '@scope', 'dep']);
    write(own, { 'node_modules/.client/rates.js': '7\n', 'node_modules/dep/index.js': 'x\n', 'node_modules/@scope/part/index.js': 'x\n' });
    assert.deepEqual(['.client/rates.js', 'dep/index.js', '@scope/part/index.js'].map(name => read(folder, `node_modules/${name}`)), ['19\n', 'dep\n', 'part\n']);
    const reader = await rooms.open('read-1', base);
    write(folder, { 'node_modules/.client/rates.js': '20\n' });
    assert.equal(read(reader, 'node_modules/.client/rates.js'), '20\n', 'where nobody runs anything a link is enough');
  });
});
