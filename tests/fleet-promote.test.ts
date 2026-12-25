/** The step into the folder of the person: completely or not at all, and never over something that git has no copy of. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { FleetGit } from '../src/fleet/git.js';
import { moveForward } from '../src/fleet/promote.js';
import { commitAll, commitOn, git, read, repository, write } from './fleet-repository.js';

type Content = Record<string, string | null>;

/** A repository on the branch "fleet", and a trunk that is one change ahead of it. */
function ready(files: Record<string, string>, change: Content) {
  const { folder, base } = repository(files);
  const tip = commitOn(folder, base, change);
  const press = async (repo?: FleetGit) => moveForward(repo ?? await FleetGit.open(folder), { branch: 'fleet', base, trunk: 'flt/m/trunk', tip, language: 'en' });
  return { folder, base, tip, press, at: (name: string) => git(folder, 'rev-parse', name), status: () => git(folder, 'status', '--porcelain') };
}

/** Git, but something else happens right before or right after the merge. */
async function around(folder: string, { before = () => undefined, after = () => undefined }: { before?: () => unknown; after?: () => unknown }): Promise<FleetGit> {
  const real = await FleetGit.open(folder);
  const run: FleetGit['run'] = async (args, options) => {
    if (!args.includes('merge')) return real.run(args, options);
    before();
    const result = await real.run(args, options);
    after();
    return result;
  };
  return Object.assign(Object.create(real) as FleetGit, { run });
}

describe('the branch of the person moves forward', { concurrency: 5 }, () => {
  test('files that git ignores are never written over or deleted, and the answer names them', async () => {
    const cases: [files: Record<string, string>, mine: Record<string, string>, change: Content][] = [
      [{ '.gitignore': 'local.json\n' }, { 'local.json': 'my settings\n' }, { '.gitignore': '', 'local.json': 'a default\n' }],
      [{ 'a.txt': 'a\n' }, { 'notes/.gitignore': '*\n', 'notes/todo.md': 'my notes\n' }, { 'notes/todo.md': 'by an agent\n' }],
      [{ '.gitignore': 'data/\n' }, { 'data/one.db': 'mine\n', 'data/deep/two.db': 'mine\n' }, { '.gitignore': '', data: 'a file now\n' }],
    ];
    for (const [files, mine, change] of cases) {
      const { folder, base, press, at, status } = ready(files, change);
      write(folder, mine);
      const name = Object.keys(change).at(-1)!;
      await assert.rejects(press(), error => (error as Error).message.includes(name) && /your files are as they were/.test((error as Error).message));
      for (const [file, text] of Object.entries(mine)) assert.equal(read(folder, file), text, file);
      assert.deepEqual([at('HEAD'), status()], [base, '']);
    }
  });

  test('when git gives up half way, everything it wrote is put back, and the next press works', async () => {
    const files = { 'a.txt': 'a\n', 'gone.txt': 'here\n', 'swap/one.txt': '1\n', other: 'a file\n', 'keep/x.txt': 'x\n' };
    const { folder, base, tip, press, at, status } = ready(files, { 'a.txt': 'new\n', 'gone.txt': null, 'swap/one.txt': null, swap: 'a file\n', other: null, 'other/two.txt': '2\n', 'keep/new/y.txt': 'y\n', '[ab] ü.txt': 'b\n' });
    write(folder, { 'keep/mine.txt': 'mine\n' });
    mkdirSync(path.join(folder, 'empty'));
    // Git writes the files first and moves the branch last. Another git of the person, killed in the middle, left this.
    const lock = path.join(folder, '.git/refs/heads/fleet.lock');
    writeFileSync(lock, '');
    await assert.rejects(press(), /your files are as they were: [\s\S]*fleet\.lock/);
    for (const [file, text] of Object.entries(files)) assert.equal(read(folder, file), text, file);
    assert.deepEqual([at('HEAD'), status()], [base, '?? keep/mine.txt']);
    assert.deepEqual(['keep/new', 'empty'].map(name => existsSync(path.join(folder, name))), [false, true]);
    rmSync(lock);
    assert.deepEqual(await press(), { commit: tip });
    assert.deepEqual([at('fleet'), read(folder, 'swap'), read(folder, 'other/two.txt'), status()], [tip, 'a file\n', '2\n', '?? keep/mine.txt']);
  });

  test('a file that another program holds open does not leave the folder half changed', { skip: process.platform !== 'win32' }, async t => {
    const { folder, base, tip, press, at, status } = ready({ 'a.txt': 'a\n', 'm.txt': 'm\n', 'z.txt': 'z\n' }, { 'a.txt': 'a2\n', 'b.txt': 'new\n', 'm.txt': 'm2\n', 'z.txt': 'z2\n' });
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${path.join(folder, 'm.txt')}','Open','Read','Read'); 'held'; [Console]::In.ReadLine()`], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    t.after(() => { holder.kill(); });
    await once(holder.stdout, 'data');
    await assert.rejects(press(), /your files are as they were: [\s\S]*m\.txt/);
    assert.deepEqual([at('HEAD'), status(), read(folder, 'a.txt'), read(folder, 'z.txt')], [base, '', 'a\n', 'z\n']);
    holder.stdin.end('\n');
    await once(holder, 'close');
    assert.deepEqual(await press(), { commit: tip });
  });

  test('a file that has to go and is held by another program goes when that one lets go, or is named', { skip: process.platform !== 'win32' }, async t => {
    const hold = async (file: string) => {
      const holder = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${file}','Open','Read','Read'); 'held'; [Console]::In.ReadLine()`], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      t.after(() => { holder.kill(); });
      await once(holder.stdout, 'data');
      return async () => { holder.stdin.end('\n'); await once(holder, 'close'); };
    };
    for (const isSoon of [true, false]) {
      const { folder, tip, press, status } = ready({ 'a.txt': 'a\n', 'old/one.txt': '1\n', 'old/two.txt': '2\n' }, { 'a.txt': 'a2\n', 'old/one.txt': null, 'old/two.txt': null });
      const letGo = await hold(path.join(folder, 'old/one.txt'));
      const done = press();
      if (isSoon) await letGo();
      assert.deepEqual(await done, isSoon ? { commit: tip } : { commit: tip, left: ['old/one.txt'] });
      assert.deepEqual([read(folder, 'a.txt'), status()], ['a2\n', isSoon ? '' : '?? old/'], 'everything else is there');
      if (isSoon) assert.ok(!existsSync(path.join(folder, 'old')));
    }
  });

  test('a tag with the name of the branch does not make it another branch', async () => {
    const { folder, tip, press, at } = ready({ 'a.txt': 'a\n' }, { 'a.txt': 'fleet\n' });
    git(folder, 'tag', 'fleet');
    assert.deepEqual([await press(), at('HEAD')], [{ commit: tip }, tip]);
  });

  test('a file that got another case in its name is there under the new one', async () => {
    const { folder, tip, press, status } = ready({ 'logo.svg': 'logo\n', 'Docs/one.md': '1\n' }, { 'logo.svg': null, 'Logo.svg': 'logo\n', 'Docs/one.md': null, 'docs/one.md': '1\n' });
    assert.deepEqual(await press(), { commit: tip });
    assert.deepEqual([read(folder, 'Logo.svg'), read(folder, 'docs/one.md'), status()], ['logo\n', '1\n', '']);
  });

  test('what somebody else wrote in that very moment stays and is named', async () => {
    const { folder, press, status } = ready({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { 'a.txt': 'new\n', 'b.txt': 'new\n', 'c.txt': 'new\n' });
    writeFileSync(path.join(folder, '.git/refs/heads/fleet.lock'), '');
    const busy = await around(folder, { after: () => { write(folder, { 'a.txt': 'saved just now\n', 'c.txt': 'mine\n' }); } });
    await assert.rejects(press(busy), /could not be put back as they were: a\.txt, c\.txt\. The reason: /);
    assert.deepEqual(['a.txt', 'b.txt', 'c.txt'].map(name => read(folder, name)), ['saved just now\n', 'b\n', 'mine\n']);
    assert.deepEqual(status().split('\n').map(line => line.trim()), ['M a.txt', '?? c.txt']);
  });

  test('success is only what git shows: the branch of the mission stands at the trunk', async () => {
    const switched = ready({ 'a.txt': 'a\n' }, { 'a.txt': 'fleet\n' });
    const quick = await around(switched.folder, { before: () => { git(switched.folder, 'switch', '-q', '-c', 'other'); } });
    await assert.rejects(switched.press(quick), /fleet has not moved[\s\S]*now on: other/);
    assert.equal(switched.at('fleet'), switched.base);
    for (const options of ['--squash', '-s ours', '--no-commit']) {
      const { folder, tip, press, at, status } = ready({ 'a.txt': 'a\n' }, { 'a.txt': 'fleet\n' });
      git(folder, 'config', 'branch.fleet.mergeOptions', options);
      assert.deepEqual(await press(), { commit: tip }, options);
      assert.deepEqual([at('fleet'), read(folder, 'a.txt'), status()], [tip, 'fleet\n', ''], options);
    }
  });

  test('uncommitted files stop it, also those that only the index holds; commits of the person are told apart', async () => {
    const { folder, press, status } = ready({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { 'a.txt': 'fleet\n' });
    write(folder, { 'b.txt': 'mine\n' });
    git(folder, 'add', 'b.txt');
    write(folder, { 'b.txt': 'b\n' });
    await assert.rejects(press(), /1 uncommitted files: b\.txt\. Commit them first, then press again/);
    assert.equal(git(folder, 'show', ':b.txt'), 'mine', 'and what was staged is still there');
    write(folder, { 'b.txt': 'mine\n' });
    const own = commitAll(folder, 'mine');
    assert.deepEqual(await press(), { ahead: own });
    assert.deepEqual([git(folder, 'rev-parse', 'HEAD'), status(), read(folder, 'a.txt')], [own, '', 'a\n']);
  });

  test('commits that the person has thrown out since the mission began do not come back with its work', async () => {
    const { folder, base: first } = repository({ 'a.txt': 'a\n', 'prices.txt': '3\n' });
    write(folder, { 'prices.txt': '9\n' });
    const base = commitAll(folder, 'New prices');
    const tip = commitOn(folder, base, { 'a.txt': 'fleet\n' });
    const press = async () => moveForward(await FleetGit.open(folder), { branch: 'fleet', base, trunk: 'flt/m/trunk', tip, language: 'en' });
    git(folder, 'reset', '-q', '--hard', first);
    await assert.rejects(press(), new RegExp(`New prices[\\s\\S]*git cherry-pick ${base.slice(0, 12)}\\.\\.flt/m/trunk`));
    assert.deepEqual([git(folder, 'rev-parse', 'HEAD'), read(folder, 'prices.txt')], [first, '3\n']);
    // The same change under another commit is still there, as after a rebase.
    write(folder, { 'prices.txt': '9\n' });
    const again = commitAll(folder, 'New prices, in other words');
    assert.deepEqual(await press(), { ahead: again });
  });
});
