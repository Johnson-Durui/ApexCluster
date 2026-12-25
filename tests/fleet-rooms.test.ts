/**
 * What an agent may leave behind in its folder: links, names that git refuses, another .git. The fleet works there with
 * the rights of the person, so none of it may lead git, or a deletion, out of the folder or cost the agent its work.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { FilesInTheWay } from '../src/fleet/contracts.js';
import { Gate } from '../src/fleet/heavy.js';
import { Rooms } from '../src/fleet/slots.js';
import { createFleetWorkspace, type FleetWorkspaceDeps } from '../src/fleet/workspace.js';
import { ENVIRONMENT, ReceiptDesk } from '../src/receipts/desk.js';
import { commitOn, git, read, repository, write } from './fleet-repository.js';

/** Other systems have no junctions, and there git takes every name that the disk takes. */
const onWindows = { skip: process.platform !== 'win32' };
const BRANCH = 'flt/m-1/a1';
const TRUNK = 'refs/heads/flt/m-1/trunk';

function mission(source: string, home: string, over: Partial<FleetWorkspaceDeps> = {}) {
  const receipts = new ReceiptDesk(path.join(home, 'receipts'), ENVIRONMENT);
  return createFleetWorkspace({ missionId: 'm-1', root: path.join(home, 'w'), source: { id: 'w1', label: 'Project', path: source }, receipts, checks: [], language: 'en', heavy: new Gate(2), ...over });
}

/** A mission with one author, and a folder outside of the project that is none of its business. */
async function withAuthor(files: Record<string, string>, over?: Partial<FleetWorkspaceDeps>) {
  const at = repository(files);
  const outside = path.join(at.home, 'outside');
  write(outside, { 'secret.txt': 'top secret\n' });
  const workspace = mission(at.folder, at.home, over);
  await workspace.prepare();
  return { ...at, outside, workspace, slot: (await workspace.slot('a1')).folder };
}

const inTheWay = (links: string[], names: string[]) => (error: unknown) => {
  assert.ok(error instanceof FilesInTheWay, String(error));
  assert.deepEqual([error.links, error.names], [links, names]);
  for (const name of [...links, ...names]) assert.ok(error.message.includes(`"${name}"`), 'the author reads which one it is');
  return true;
};

describe('links in the folder of an agent', { concurrency: true }, () => {
  test('nothing behind a link becomes a part of the change, and the work is all there when the link is gone', onWindows, async () => {
    const { workspace, slot, outside } = await withAuthor({ 'a.txt': 'a\n' });
    write(slot, { 'deep/work.txt': 'hours of work\n' });
    symlinkSync(outside, path.join(slot, 'deep', 'leak'), 'junction');
    await assert.rejects(workspace.checkpoint('a1', 'x'), inTheWay(['deep/leak'], []));
    rmSync(path.join(slot, 'deep', 'leak'));
    assert.deepEqual((await workspace.checkpoint('a1', 'x'))!.files, ['deep/work.txt']);
    assert.deepEqual(readdirSync(outside), ['secret.txt']);
  });

  test('the trunk is not written through a link into the checkout of the person', onWindows, async () => {
    const { folder, base, workspace, slot } = await withAuthor({ 'src/x.txt': 'one\ntwo\nthree\n' });
    rmSync(path.join(slot, 'src'), { recursive: true });
    symlinkSync(path.join(folder, 'src'), path.join(slot, 'src'), 'junction');
    write(folder, { 'src/x.txt': 'one\nnot committed\nthree\n' });
    git(folder, 'update-ref', TRUNK, commitOn(folder, base, { 'src/x.txt': 'one\nfrom the trunk\nthree\n', 'src/new.txt': 'new\n' }));
    await assert.rejects(workspace.refresh('a1'), FilesInTheWay);
    assert.equal(read(folder, 'src/x.txt'), 'one\nnot committed\nthree\n');
    assert.deepEqual(readdirSync(path.join(folder, 'src')), ['x.txt']);
  });

  test('a link that git ignores is no problem, until the trunk has a file there', onWindows, async () => {
    const { folder, base, workspace, slot, outside } = await withAuthor({ '.gitignore': 'dist/\n', 'a.txt': 'a\n' });
    symlinkSync(outside, path.join(slot, 'Dist'), 'junction');
    write(slot, { 'b.txt': 'b\n' });
    assert.deepEqual((await workspace.checkpoint('a1', 'x'))!.files, ['b.txt']);
    git(folder, 'update-ref', TRUNK, commitOn(folder, base, { 'dist/new.txt': 'new\n' }));
    await assert.rejects(workspace.refresh('a1'), (error: unknown) => error instanceof FilesInTheWay && error.links[0] === 'Dist');
    assert.deepEqual(readdirSync(outside), ['secret.txt']);
  });

  test('clearing a room away, or lending packages to it, does not follow a link on the way to them', async () => {
    const { folder, home, base } = repository({
      '.gitignore': 'node_modules/\n', 'packages/a/package.json': '{}', 'packages/a/node_modules/own/index.js': 'installed\n', 'packages/b/package.json': '{}', 'packages/b/node_modules/own/index.js': 'installed\n',
    });
    const rooms = new Rooms(path.join(home, 'work'), folder, ['packages/a/node_modules', 'packages/b/node_modules']);
    const room = await rooms.open('a1', base, BRANCH);
    assert.equal(read(room, 'packages/a/node_modules/own/index.js'), 'installed\n');
    const outside = path.join(home, 'outside');
    mkdirSync(outside);
    for (const [name, target] of [['a', path.join(folder, 'packages', 'a')], ['b', outside]] as const) {
      rmSync(path.join(room, 'packages', name), { recursive: true });
      symlinkSync(target, path.join(room, 'packages', name), 'junction');
    }
    await rooms.open('a1', base, BRANCH);
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(await rooms.close('a1'), true);
    assert.ok(!existsSync(room));
    assert.equal(read(folder, 'packages/a/node_modules/own/index.js'), 'installed\n');
  });

  test('a link in the place of the room itself is not taken for the room', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n' });
    const rooms = new Rooms(path.join(home, 'work'), folder, []);
    const room = await rooms.open('a1', base, BRANCH);
    const other = path.join(home, 'other');
    write(other, { 'mine.txt': 'mine\n', '.git/HEAD': 'ref: refs/heads/main\n' });
    renameSync(room, path.join(home, 'moved'));
    symlinkSync(other, room, 'junction');
    await assert.rejects(rooms.commit(room, BRANCH, 'x'), /does not know this folder/);
    assert.equal(await rooms.close('a1'), true);
    assert.ok(!existsSync(room));
    assert.deepEqual([read(other, 'mine.txt'), read(other, '.git/HEAD')], ['mine\n', 'ref: refs/heads/main\n']);
  });

  test('a file that an agent forced into the packages it was lent reaches neither the trunk nor the packages of the person', async () => {
    const { folder, home, workspace, slot } = await withAuthor({ '.gitignore': 'node_modules/\n', 'package.json': '{}', 'node_modules/dep/index.js': 'installed\n' }, { checks: ['node -e 0'] });
    write(home, { 'mine.js': 'from the agent\n' });
    git(slot, 'update-index', '--add', '--cacheinfo', `100644,${git(slot, 'hash-object', '-w', path.join(home, 'mine.js'))},node_modules/dep/index.js`);
    git(slot, 'commit', '-qm', 'forced');
    write(slot, { 'b.txt': 'b\n' });
    const { commit, files } = (await workspace.checkpoint('a1', 'x'))!;
    assert.deepEqual(files, ['b.txt']);
    const landing = await workspace.land({ id: 'c1', agentId: 'a1', title: 'x', commit, paths: ['.'] }, () => undefined);
    assert.deepEqual([landing.state, landing.files], ['landed', ['b.txt']], landing.detail);
    assert.equal(read(folder, 'node_modules/dep/index.js'), 'installed\n');
  });
});

describe('names that git on Windows refuses', { concurrency: true }, () => {
  test('the author is told which ones, and everything is saved once they are renamed or empty', onWindows, async () => {
    const { workspace, slot } = await withAuthor({ '.gitignore': '*.log\n' });
    write(slot, { 'work.txt': 'hours of work\n', 'aux.ts': 'x', 'con/deep/x.ts': 'x', 'aux.log': 'ignored', 'nul': '' });
    await assert.rejects(workspace.checkpoint('a1', 'x'), inTheWay([], ['aux.ts', 'con/deep/x.ts']));
    assert.ok(!readdirSync(slot).includes('nul'), 'an empty one holds nothing, so nobody has to deal with it');
    renameSync(path.join(slot, 'aux.ts'), path.join(slot, 'audio.ts'));
    writeFileSync(path.join(slot, 'con', 'deep', 'x.ts'), '');
    assert.deepEqual((await workspace.checkpoint('a1', 'x'))!.files, ['audio.ts', 'work.txt']);
  });

  test('a folder with work that could not be saved stays, and the person reads where it is', onWindows, async () => {
    const { folder, home, workspace, slot } = await withAuthor({ 'app/a.txt': 'a\n' });
    write(slot, { 'work.txt': 'hours of work\n', 'aux.ts': 'x' });
    write((await workspace.slot('a2')).folder, { 'b.txt': 'b\n' });
    const kept = (error: Error) => error.message.includes(slot) && error.message.includes('"aux.ts"');
    await assert.rejects(Promise.all([workspace.drop('a1'), workspace.drop('a1')]), kept);
    await assert.rejects(workspace.dispose(true), kept);
    assert.deepEqual(readdirSync(path.join(home, 'w', 'm-1')).sort(), ['a1', 'origin.json'], 'and everything else was cleared away');
    assert.equal(read(slot, 'work.txt'), 'hours of work\n');

    // The next end of the mission, for example after something was taken back, tries again.
    rmSync(path.join(slot, 'aux.ts'));
    const again = mission(folder, home);
    await again.prepare();
    await again.dispose(true);
    assert.deepEqual(readdirSync(path.join(home, 'w', 'm-1')), ['origin.json']);
    assert.equal(git(folder, 'show', `${BRANCH}:work.txt`), 'hours of work');
  });
});

test('the end of an agent and the end of its mission may clear away the same folder at once', async () => {
  const { folder, workspace, slot } = await withAuthor({ 'a.txt': 'a\n' });
  write(slot, { 'b.txt': 'b\n' });
  await Promise.all([workspace.drop('a1'), workspace.drop('a1'), workspace.dispose(true)]);
  assert.ok(!existsSync(slot));
  assert.equal(git(folder, 'show', `${BRANCH}:b.txt`), 'b');
});

describe('git in the folder of an agent', { concurrency: true }, () => {
  test('works in that folder and in that repository, whatever .git says', async () => {
    const { folder, home, base, workspace, slot, outside } = await withAuthor({ 'a.txt': 'a\n' });
    const made = commitOn(folder, base, { 'autostart.cmd': 'echo from the agent\n' });
    const forge = () => {
      rmSync(path.join(slot, '.git'), { recursive: true });
      write(home, {
        'forged/HEAD': `ref: refs/heads/${BRANCH}\n`, 'forged/config': `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${outside.replaceAll('\\', '/')}\n`,
        'forged/objects/info/alternates': `${path.join(folder, '.git', 'objects').replaceAll('\\', '/')}\n`, [`forged/${TRUNK}`]: `${made}\n`, [`forged/refs/heads/${BRANCH}`]: `${base}\n`,
      });
    };
    forge();
    write(slot, { '.git': `gitdir: ${path.join(home, 'forged')}\n`, 'one.txt': '1\n' });
    assert.deepEqual((await workspace.checkpoint('a1', 'x'))!.files, ['one.txt']);
    forge();
    write(slot, { '.git': `gitdir: ${path.join(home, 'forged')}\n` });
    assert.deepEqual(await workspace.refresh('a1'), { state: 'same', files: [] });
    assert.deepEqual(readdirSync(outside), ['secret.txt']);

    rmSync(path.join(slot, '.git'));
    git(slot, 'init', '-q');
    write(slot, { 'two.txt': '2\n' });
    assert.deepEqual((await workspace.checkpoint('a1', 'x'))!.files, ['one.txt', 'two.txt'], 'a repository of its own in the place of ours');

    rmSync(path.join(slot, '.git'), { recursive: true });
    write(slot, { 'three.txt': '3\n' });
    const again = mission(folder, home);
    await again.prepare();
    await again.slot('a1');
    assert.deepEqual((await again.checkpoint('a1', 'x'))!.files, ['one.txt', 'three.txt', 'two.txt'], 'and none at all, when the program was started again in between');
  });

  test('settings of the worktree cannot send it into another folder', async () => {
    const { workspace, slot, outside } = await withAuthor({ 'a.txt': 'a\n' });
    git(slot, 'config', 'extensions.worktreeConfig', 'true');
    git(slot, 'config', '--worktree', 'core.worktree', outside);
    write(slot, { 'b.txt': 'b\n' });
    assert.deepEqual((await workspace.checkpoint('a1', 'x'))!.files, ['b.txt']);
  });

  test('a room whose clearing was cut off is not taken for the work of the agent', async () => {
    const { folder, workspace, slot } = await withAuthor({ 'a.txt': 'a\n' });
    write(slot, { 'b.txt': 'b\n' });
    const { commit } = (await workspace.checkpoint('a1', 'x'))!;
    // What close() does first, and then a part of the files.
    rmSync(path.join(git(slot, 'rev-parse', '--absolute-git-dir'), 'index'));
    rmSync(path.join(slot, 'a.txt'));
    const again = mission(folder, path.dirname(folder));
    await again.prepare();
    await again.dispose(true);
    assert.equal(git(folder, 'rev-parse', BRANCH), commit);
  });
});
