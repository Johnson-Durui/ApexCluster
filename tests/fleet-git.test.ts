import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { describe, test } from 'node:test';
import { FleetGit, impossibleNames } from '../src/fleet/git.js';
import { Gate } from '../src/fleet/heavy.js';
import { enter, installedPackages, Rooms } from '../src/fleet/slots.js';
import { commitAll, commitOn, git, read, repository, write } from './fleet-repository.js';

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
});
