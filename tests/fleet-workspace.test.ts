import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Gate } from '../src/fleet/heavy.js';
import { createFleetWorkspace, describeSource, type FleetWorkspaceDeps } from '../src/fleet/workspace.js';
import { ENVIRONMENT, ReceiptDesk } from '../src/receipts/desk.js';
import { tempDir } from './helpers.js';
import { commitAll, commitOn, git, read, repository, write } from './fleet-repository.js';

const nothing = () => undefined;
const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
const page = (at: number, text: string) => `${TEN.map((line, i) => i === at - 1 ? text : line).join('\n')}\n`;

/** Everything a mission needs around one source folder. Call it again with the same folders for "after a restart". */
function mission(source: string, home: string, over: Partial<FleetWorkspaceDeps> = {}) {
  const temp = path.join(home, 'tmp');
  mkdirSync(temp, { recursive: true });
  const receipts = new ReceiptDesk(path.join(home, 'receipts'), { ...ENVIRONMENT, TEMP: temp, TMP: temp, TMPDIR: temp });
  return createFleetWorkspace({ missionId: 'm-1', root: path.join(home, 'w'), source: { id: 'w1', label: 'Project', path: source }, receipts, checks: [], language: 'en', heavy: new Gate(2), ...over });
}

describe('the files of a mission', { concurrency: 5 }, () => {
  test('from a slot over the lane to the branch of the person, with a real receipt', async () => {
    const { folder, home, base } = repository({ '.gitignore': 'node_modules/\n', 'package.json': '{}', 'a.txt': 'a\n', 'check.js': "require('dep'); process.exit(require('fs').existsSync('b.txt') ? 0 : 1);\n", 'node_modules/dep/index.js': '' });
    const files = mission(folder, home, { checks: ['node check.js'] });
    assert.deepEqual(await files.prepare(), { id: 'w1', label: 'Project', path: folder, base, branch: 'fleet', trunk: 'flt/m-1/trunk', tip: base });

    const slot = await files.slot('a1');
    assert.equal(slot.branch, 'flt/m-1/a1');
    assert.deepEqual(await files.slot('a1'), slot, 'the same one until it is dropped');
    assert.equal(await files.checkpoint('a1', 'nothing yet'), null);
    write(slot.folder, { 'b.txt': 'b\n', '中文.txt': 'new\n' });
    const work = (await files.checkpoint('a1', 'Add b'))!;
    assert.deepEqual(work.files, ['b.txt', '中文.txt']);
    assert.match(work.patch, /\+\+\+ b\/b\.txt[\s\S]*\+b\n/);
    assert.match(work.patch, /中文\.txt/);

    let testing = 0;
    const landing = await files.land({ id: 'c1', agentId: 'a1', title: 'Add b', commit: work.commit, paths: ['b.txt', '中文.txt'] }, () => { testing++; });
    assert.deepEqual([landing.state, landing.verdict, testing], ['landed', 'passed', 1], landing.detail);
    assert.equal(files.info.tip, landing.commit);
    assert.match(files.receipt(landing.receiptId!)!.html.toString(), /project/, 'the paper names the project, not a folder of ours');
    assert.equal(files.receipt('c9-20260101T000000-abcdef'), null);
    const reading = await files.reading();
    assert.equal(reading.commit, landing.commit);
    assert.equal(read(reading.folder, 'b.txt'), 'b\n');
    reading.release();

    assert.equal(existsSync(path.join(folder, 'b.txt')), false);
    assert.equal(git(folder, 'rev-parse', 'HEAD'), base, 'nothing of this reached the person');
    assert.deepEqual(await files.promote(), { commit: landing.commit });
    assert.equal(read(folder, 'b.txt'), 'b\n');
    assert.equal(git(folder, 'status', '--porcelain'), '');
    assert.deepEqual(await files.promote(), { commit: landing.commit }, 'a second time there is nothing to do');

    await files.dispose(true);
    assert.deepEqual(readdirSync(path.join(home, 'w', 'm-1')), ['origin.json']);
    assert.equal(git(folder, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'), 'fleet\nflt/m-1/trunk');
    assert.equal(git(folder, 'worktree', 'list').split('\n').length, 1);
    assert.ok(existsSync(path.join(folder, 'node_modules/dep/index.js')));
    assert.ok(files.receipt(landing.receiptId!));
    await assert.rejects(files.slot('a1'), /closed/);
    assert.equal((await files.prepare()).tip, landing.commit, 'it can be opened again');
  });

  test('a conflict: the marks are in the files, the author merges, and the trunk still has no merge commit', async () => {
    const { folder, home, base } = repository({ 'a.txt': page(0, ''), 'b.txt': 'b\n' });
    const files = mission(folder, home);
    await files.prepare();
    const one = await files.slot('a1');
    const two = await files.slot('a2');
    write((await files.slot('a3')).folder, { 'c.txt': 'three\n' });
    write(one.folder, { 'a.txt': page(1, 'one') });
    write(two.folder, { 'a.txt': page(1, 'two'), 'b.txt': 'two\n' });
    const land = async (agentId: string, id: string) => files.land({ id, agentId, title: id, commit: (await files.checkpoint(agentId, id))!.commit, paths: ['.'] }, nothing);
    assert.equal((await land('a1', 'c1')).state, 'landed');
    const back = await land('a2', 'c2');
    assert.deepEqual([back.state, back.why, back.files], ['returned', 'conflict', ['a.txt']]);

    assert.deepEqual(await files.refresh('a2'), { state: 'conflict', files: ['a.txt'] });
    assert.match(read(two.folder, 'a.txt'), /^<<<<<<< HEAD\ntwo\n[\s\S]*=======\none\n>>>>>>> refs\/heads\/flt\/m-1\/trunk\n/);
    const hasty = await land('a2', 'c3');
    assert.deepEqual([hasty.state, hasty.why, hasty.files], ['returned', 'conflict', ['a.txt']], 'nobody resolved it');
    write(two.folder, { 'a.txt': page(1, 'one and two') });
    const merged = (await files.checkpoint('a2', 'merged'))!;
    assert.deepEqual(merged.files, ['a.txt', 'b.txt']);
    assert.doesNotMatch(merged.patch, /<<<<<<</);
    const landing = await land('a2', 'c4');
    assert.equal(landing.state, 'landed', landing.detail);
    assert.equal(git(folder, 'show', 'flt/m-1/trunk:a.txt'), page(1, 'one and two').trim());
    assert.equal(git(folder, 'rev-list', '--count', '--no-merges', `${base}..flt/m-1/trunk`), '2');
    assert.equal(git(folder, 'rev-list', '--count', `${base}..flt/m-1/trunk`), '2');
    assert.deepEqual(await files.refresh('a3'), { state: 'clean', files: ['a.txt', 'b.txt'] });
    assert.deepEqual(await files.refresh('a3'), { state: 'same', files: [] });
    assert.deepEqual((await files.checkpoint('a3', 'three'))!.files, ['c.txt']);
  });

  test('names that differ in case are not merged over each other', { skip: process.platform === 'linux' }, async () => {
    const { folder, home } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await files.prepare();
    const { folder: own } = await files.slot('a1');
    write(own, { 'docs/guide.md': 'mine\n' });
    git(folder, 'update-ref', 'refs/heads/flt/m-1/trunk', commitOn(folder, 'fleet', { 'docs/Guide.md': 'theirs\n' }));
    assert.deepEqual(await files.refresh('a1'), { state: 'same', files: [] });
    assert.equal(read(own, 'docs/guide.md'), 'mine\n');
  });

  test('readers share a room; it changes only when nobody is in it', async () => {
    const { folder, home, base } = repository({ 'a.txt': '0\n' });
    const files = mission(folder, home);
    await files.prepare();
    let last = base;
    const land = async (text: string) => {
      last = commitOn(folder, last, { 'a.txt': `${text}\n` });
      const { commit } = await files.land({ id: `c${text}`, agentId: 'a1', title: text, commit: last, paths: ['.'] }, nothing);
      last = commit!;
    };
    const [first, same] = await Promise.all([files.reading(), files.reading()]);
    assert.equal(first.folder, same.folder);
    await land('1');
    const second = await files.reading();
    assert.notEqual(second.folder, first.folder);
    assert.deepEqual([read(first.folder, 'a.txt'), read(second.folder, 'a.txt')], ['0\n', '1\n']);
    await land('2');
    const late = await files.reading();
    assert.equal(late.commit, second.commit, 'both rooms are in use, so the newer one has to do');
    first.release();
    first.release();
    assert.equal((await files.reading()).folder, second.folder, 'the other reader is still in the first room, however often one of them leaves');
    same.release();
    writeFileSync(path.join(first.folder, 'left-behind.txt'), '');
    const fresh = await files.reading();
    assert.deepEqual([fresh.folder, fresh.commit, read(fresh.folder, 'a.txt')], [first.folder, last, '2\n']);
    assert.ok(!existsSync(path.join(fresh.folder, 'left-behind.txt')));
  });

  test('after a crash everything goes on where it was', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n' });
    const before = mission(folder, home);
    await before.prepare();
    const slot = await before.slot('a1');
    write(slot.folder, { 'a.txt': 'not committed\n' });
    const candidate = { id: 'c1', agentId: 'a2', title: 'Second', commit: commitOn(folder, base, { 'b.txt': 'b\n' }), paths: ['.'] };
    const landing = await before.land(candidate, nothing);
    git(folder, 'commit', '-q', '--allow-empty', '-m', 'the person goes on');
    writeFileSync(path.join(folder, '.git/refs/heads/flt/m-1/trunk.lock'), '');

    const after = mission(folder, home);
    const info = await after.prepare();
    assert.deepEqual([info.base, info.branch, info.tip], [base, 'fleet', landing.commit], 'it began where it began, not where the person is now');
    assert.deepEqual(await after.slot('a1'), slot);
    assert.deepEqual((await after.checkpoint('a1', 'found'))!.files, ['a.txt']);
    assert.deepEqual(await after.land(candidate, nothing), landing);
    const { commit } = (await after.checkpoint('a1', 'found'))!;
    assert.equal((await after.land({ id: 'c2', agentId: 'a1', title: 'First', commit, paths: ['a.txt'] }, nothing)).state, 'landed', 'the lock of the program that was killed is gone');
    const own = git(folder, 'rev-parse', 'HEAD');
    assert.deepEqual([await after.promote(), git(folder, 'rev-parse', 'fleet')], [{ ahead: own }, own], 'the branch waits until the trunk has the commits of the person');
    assert.equal((await after.takeIn(own)).state, 'landed');
    assert.deepEqual(await after.promote(), { commit: after.info.tip });
    assert.deepEqual([git(folder, 'rev-parse', 'fleet'), git(folder, 'status', '--porcelain')], [after.info.tip, '']);
  });

  test('closed, and opened again in the same program', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await Promise.all([files.prepare(), files.prepare()]);
    const one = await files.land({ id: 'c1', agentId: 'a1', title: 'One', commit: commitOn(folder, base, { 'b.txt': 'b\n' }), paths: ['.'] }, nothing);
    const slot = await files.slot('a2');
    write(slot.folder, { 'c.txt': 'c\n' });
    const { commit } = (await files.checkpoint('a2', 'Two'))!;

    await files.dispose(false);
    const waiting = await files.land({ id: 'c2', agentId: 'a2', title: 'Two', commit, paths: ['.'] }, nothing);
    assert.deepEqual([waiting.state, waiting.why], ['held', 'error']);
    assert.ok(existsSync(slot.folder));
    await files.prepare();
    assert.equal((await files.accept('c2')).state, 'landed');
    (await files.reading()).release();

    await files.dispose(true);
    await files.dispose(true);
    assert.ok(!existsSync(slot.folder));
    await files.prepare();
    const back = await files.takeBack('c1', one.commit!);
    assert.equal(back.state, 'landed', back.detail);
    const reading = await files.reading();
    assert.equal(reading.commit, back.commit);
    assert.deepEqual(readdirSync(reading.folder).sort(), ['.git', 'a.txt', 'c.txt']);
    reading.release();

    // Whoever knows the trunk only up to some commit can ask what came after it.
    const again = mission(folder, home);
    await again.prepare();
    const since = async (commit: string) => (await again.landedSince(commit)).map(({ candidateId, takenBack, landing }) => [candidateId, takenBack, landing.state, landing.commit, landing.files]);
    assert.deepEqual((await since(base)).map(([id, takenBack]) => [id, takenBack]), [['c1', false], ['c2', false], ['c1', true]]);
    assert.deepEqual(await since(one.commit!), [['c2', false, 'landed', git(folder, 'rev-parse', `${back.commit}^`), ['c.txt']], ['c1', true, 'landed', back.commit, ['b.txt']]]);
    assert.deepEqual(await since(back.commit!), []);
  });

  test('dropping a slot keeps a branch only while it holds work that has not landed', async () => {
    const { folder, home } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await files.prepare();
    const branches = () => git(folder, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/flt').split('\n');
    const landed = await files.slot('a1');
    write(landed.folder, { 'b.txt': 'b\n' });
    const { commit } = (await files.checkpoint('a1', 'b'))!;
    assert.equal((await files.land({ id: 'c1', agentId: 'a1', title: 'b', commit, paths: ['.'] }, nothing)).state, 'landed');
    write((await files.slot('a2')).folder, { 'c.txt': 'half done\n' });
    await files.slot('a3');
    for (const id of ['a1', 'a2', 'a3', 'a4']) await files.drop(id);
    assert.deepEqual(branches(), ['flt/m-1/a2', 'flt/m-1/trunk']);
    assert.equal(git(folder, 'show', 'flt/m-1/a2:c.txt'), 'half done');
    assert.equal(read((await files.slot('a2')).folder, 'c.txt'), 'half done\n', 'and the agent could go on with it');
    await files.dispose(true);
    assert.deepEqual(branches(), ['flt/m-1/a2', 'flt/m-1/trunk']);
  });

  test('the end of a mission and the end of an agent may clear away the same branch', async () => {
    const { folder, home } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await files.prepare();
    const agents = ['a1', 'a2', 'a3', 'a4'];
    await Promise.all(agents.map(id => files.slot(id)));
    await Promise.all(agents.map(id => files.drop(id)));
    for (const id of agents) git(folder, 'branch', `flt/m-1/${id}`, 'flt/m-1/trunk');
    await Promise.all([...agents, ...agents].map(id => files.drop(id)));
    assert.equal(git(folder, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/flt'), 'flt/m-1/trunk');
    await files.dispose(true);
  });

  test('a branch whose folder was already gone when the program ended is cleared away at the end', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await files.prepare();
    const slot = await files.slot('a1');
    write(slot.folder, { 'b.txt': 'b\n' });
    const { commit } = (await files.checkpoint('a1', 'b'))!;
    await files.land({ id: 'c1', agentId: 'a1', title: 'b', commit, paths: ['b.txt'] }, nothing);
    await files.drop('a1');
    // Killed after the folder went and before the branch did. The other one holds something that never landed.
    git(folder, 'branch', 'flt/m-1/a1', commit);
    git(folder, 'branch', 'flt/m-1/a2', commitOn(folder, base, { 'c.txt': 'never landed\n' }));
    git(folder, 'branch', 'flt/m-10/a1', commit);
    const again = mission(folder, home);
    await again.prepare();
    await again.dispose(true);
    assert.deepEqual(git(folder, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/flt').split('\n'), ['flt/m-1/a2', 'flt/m-1/trunk', 'flt/m-10/a1'], 'and what belongs to another mission is not touched');
  });

  test('a trunk that somebody has deleted begins again where it ended, or the mission says that it cannot go on', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await files.prepare();
    const { commit: tip } = await files.land({ id: 'c1', agentId: 'a1', title: 'b', commit: commitOn(folder, base, { 'b.txt': 'b\n' }), paths: ['.'] }, nothing);
    await files.dispose(true);
    git(folder, 'branch', '-D', 'flt/m-1/trunk');
    const source = { id: 'w1', label: 'Project', path: folder };
    const again = mission(folder, home, { source: { ...source, tip } });
    assert.equal((await again.prepare()).tip, tip);
    assert.deepEqual((await again.landedSince(base)).map(({ candidateId }) => candidateId), ['c1']);
    await again.dispose(true);
    git(folder, 'branch', '-D', 'flt/m-1/trunk');
    await assert.rejects(mission(folder, home, { source: { ...source, tip: 'f'.repeat(40) } }).prepare(), /trunk was deleted, and its last commit f{12} is not in git any more, so this mission cannot go on/);
  });

  test('work that the person took back is gone from the folder of its author, and can still be found', async () => {
    const { folder, home } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await files.prepare();
    const slot = await files.slot('a1');
    write(slot.folder, { 'a.txt': 'mine\n', 'b.txt': 'mine\n' });
    const { commit } = (await files.checkpoint('a1', 'b'))!;
    const landing = await files.land({ id: 'c1', agentId: 'a1', title: 'b', commit, paths: ['.'] }, nothing);
    assert.equal((await files.takeBack('c1', landing.commit!)).state, 'landed');
    write(slot.folder, { 'c.txt': 'half done\n' });
    await files.startOver('a1');
    assert.deepEqual([read(slot.folder, 'a.txt'), existsSync(path.join(slot.folder, 'b.txt')), existsSync(path.join(slot.folder, 'c.txt'))], ['a\n', false, false]);
    assert.equal(await files.checkpoint('a1', 'nothing'), null, 'so it is not handed in a second time');
    assert.equal(git(folder, 'show', 'flt/m-1/a1^:c.txt'), 'half done');
  });

  test('whoever checks a change sees exactly that commit, whatever its author does meanwhile', async () => {
    const { folder, home } = repository({ '.gitignore': 'notes.txt\n', 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await files.prepare();
    const slot = await files.slot('a1');
    write(slot.folder, { 'b.txt': 'handed in\n', 'notes.txt': 'only here\n' });
    const { commit } = (await files.checkpoint('a1', 'b'))!;
    write(slot.folder, { 'b.txt': 'later\n' });
    const [one, two] = await Promise.all([files.viewing(commit), files.viewing(git(folder, 'rev-parse', 'flt/m-1/trunk'))]);
    assert.deepEqual(readdirSync(one.folder).sort(), ['.git', '.gitignore', 'a.txt', 'b.txt']);
    assert.equal(read(one.folder, 'b.txt'), 'handed in\n');
    assert.ok(!existsSync(path.join(two.folder, 'b.txt')), 'and two of them do not share a folder');
    assert.deepEqual((await files.changeOf(commit))!.files, ['b.txt']);
    one.release(true); // a program may still be in there
    two.release();
    const next = await files.viewing(commit);
    assert.notEqual(next.folder, one.folder);
    next.release();
  });

  test('the packages are lent also when the person is on a branch now whose .gitignore does not name them', async () => {
    const { folder, home } = repository({ '.gitignore': 'node_modules/\n', 'package.json': '{}', 'node_modules/dep/index.js': 'dep\n' });
    const files = mission(folder, home);
    await files.prepare();
    await files.dispose(true);
    git(folder, 'switch', '-q', '-c', 'old');
    write(folder, { '.gitignore': 'nothing\n' });
    git(folder, 'commit', '-q', '-am', 'an old state');
    const again = mission(folder, home);
    await again.prepare();
    assert.equal(read((await again.slot('a1')).folder, 'node_modules/dep/index.js'), 'dep\n');
  });

  test('what stands in the mission is known at once, also while a folder for readers is written out', async () => {
    const { folder, home } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    await files.prepare();
    let isWritten = false;
    const reading = files.reading().then(room => { isWritten = true; return room; });
    await files.prepare();
    assert.equal(isWritten, false);
    (await reading).release();
  });

  test('two missions that bring their work into one folder at the same moment: one is there, and nothing of the other is left', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n' });
    const both = await Promise.all(['m-1', 'm-2'].map(async (missionId, index) => {
      const files = mission(folder, home, { missionId });
      await files.prepare();
      await files.land({ id: 'c1', agentId: 'a1', title: missionId, commit: commitOn(folder, base, { [`${missionId}.txt`]: 'x\n' }), paths: ['.'] }, nothing);
      return { files, own: `m-${index + 1}.txt` };
    }));
    const ends = await Promise.all(both.map(({ files }) => files.promote()));
    assert.equal(ends.filter(end => 'commit' in end).length, 1);
    const winner = both[ends.findIndex(end => 'commit' in end)]!.own;
    assert.deepEqual([git(folder, 'status', '--porcelain'), readdirSync(folder).sort()], ['', ['.git', 'a.txt', winner]]);
    assert.deepEqual(ends.find(end => 'ahead' in end), { ahead: git(folder, 'rev-parse', 'HEAD') }, 'the other one takes these commits in first');
  });

  test('promote refuses with a reason and leaves the folder of the person as it is', async () => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const files = mission(folder, home);
    await files.prepare();
    await files.land({ id: 'c1', agentId: 'a1', title: 'c', commit: commitOn(folder, base, { 'a.txt': 'x\n', 'c.txt': 'c\n' }), paths: ['.'] }, nothing);
    write(folder, { 'b.txt': 'edited\n' });
    await assert.rejects(files.promote(), /1 uncommitted files: b\.txt/);
    git(folder, 'checkout', '-q', '--', 'b.txt');
    git(folder, 'checkout', '-q', '-b', 'other');
    await assert.rejects(files.promote(), /began on the branch fleet, and your folder is now on: other/);
    git(folder, 'checkout', '-q', 'fleet');
    write(folder, { 'c.txt': 'mine\n', 'unrelated.txt': 'mine\n' });
    await assert.rejects(files.promote(), /Git did not do it[\s\S]*c\.txt/);
    assert.deepEqual([read(folder, 'c.txt'), read(folder, 'a.txt'), git(folder, 'rev-parse', 'HEAD')], ['mine\n', 'a\n', base]);
    git(folder, 'clean', '-fq', 'c.txt');
    assert.deepEqual(await files.promote(), { commit: files.info.tip }, 'a new file of the person that is not in the way does not matter');
    assert.equal(read(folder, 'unrelated.txt'), 'mine\n');
  });

  test('while the person has the trunk checked out nothing lands, and the engine is told where', async t => {
    const { folder, home, base } = repository({ 'a.txt': 'a\n' });
    const files = mission(folder, home);
    t.after(() => files.dispose(false));
    await files.prepare();
    const told: (string | null)[] = [];
    let first: (value: unknown) => void = nothing;
    const blocked = new Promise(resolve => { first = resolve; });
    files.onBlocked = where => { told.push(where); first(where); };
    git(folder, 'switch', '-q', 'flt/m-1/trunk');
    const landing = files.land({ id: 'c1', agentId: 'a1', title: 'b', commit: commitOn(folder, base, { 'b.txt': 'b\n' }), paths: ['.'] }, nothing);
    assert.equal(await Promise.race([blocked, landing.then(() => 'it landed')]), folder);
    git(folder, 'switch', '-q', 'fleet');
    assert.deepEqual([(await landing).state, told[1], git(folder, 'status', '--porcelain')], ['landed', null, '']);
  });

  test('a folder inside a repository: names, claims and checks count from there', async () => {
    const { folder, home } = repository({ 'top.txt': 't\n', 'app/a.txt': 'a\n', 'app/check.js': "process.exit(require('fs').existsSync('b.txt') ? 0 : 1);\n" });
    const files = mission(path.join(folder, 'app'), home, { checks: ['node check.js'] });
    await files.prepare();
    const { folder: own } = await files.slot('a1');
    assert.deepEqual(readdirSync(own), ['a.txt', 'check.js']);
    write(own, { 'b.txt': 'b\n' });
    const { commit, files: names } = (await files.checkpoint('a1', 'b'))!;
    assert.deepEqual(names, ['b.txt']);
    const landing = await files.land({ id: 'c1', agentId: 'a1', title: 'b', commit, paths: ['.'] }, nothing);
    assert.deepEqual([landing.state, landing.files], ['landed', ['b.txt']], landing.detail);
    write(path.dirname(own), { 'top.txt': 'x\n' });
    const above = (await files.checkpoint('a1', 'top'))!;
    const outside = await files.land({ id: 'c2', agentId: 'a1', title: 'top', commit: above.commit, paths: ['.'] }, nothing);
    assert.deepEqual([outside.why, outside.files], ['outside-claim', ['../top.txt']]);
  });

  test('without git agents read the folder itself, and nobody writes', async () => {
    const home = tempDir('flt-');
    const folder = path.join(home, 'plain');
    write(folder, { 'a.txt': 'a\n', 'package.json': '{"scripts":{"test":"node x"}}' });
    assert.deepEqual(await describeSource(folder), { git: false, branch: null, base: null, uncommitted: 0, checks: [] });
    const files = mission(folder, home, { language: 'zh' });
    assert.deepEqual(await files.prepare(), { id: 'w1', label: 'Project', path: folder, base: null, branch: null, trunk: null, tip: null });
    const reading = await files.reading();
    assert.deepEqual([reading.folder, reading.commit], [folder, '']);
    reading.release();
    await assert.rejects(files.slot('a1'), /不是 Git 仓库.*可以读，不能改/);
    await assert.rejects(files.promote(), /不是 Git 仓库/);
    const landing = await files.land({ id: 'c1', agentId: 'a1', title: 'x', commit: 'x', paths: [] }, nothing);
    assert.deepEqual([landing.state, landing.why], ['dropped', 'error']);
    await files.dispose(true);
    assert.deepEqual(readdirSync(folder).sort(), ['a.txt', 'package.json']);
  });

  test('what a mission would find in a folder', async () => {
    const { folder, home, base } = repository({ '.gitignore': 'ignored/\n', 'package.json': '{"scripts":{"test":"node x","lint":"node y"}}' });
    assert.deepEqual(await describeSource(folder), { git: true, branch: 'fleet', base, uncommitted: 0, checks: ['npm test', 'npm run lint'] });
    write(folder, { 'new.txt': '', 'ignored/x.txt': '' });
    assert.equal((await describeSource(folder)).uncommitted, 1, 'agents would not see this file');
    assert.equal((await describeSource(path.join(folder, 'ignored'))).base, null, 'nothing of it is in the commit');
    git(folder, 'checkout', '-q', '--detach');
    assert.equal((await describeSource(folder)).branch, null);
    git(folder, 'branch', 'flt');
    await assert.rejects(mission(folder, home).prepare(), /branch called flt/);
    git(home, 'init', '-q', 'empty');
    assert.deepEqual(await describeSource(path.join(home, 'empty')), { git: true, branch: git(path.join(home, 'empty'), 'symbolic-ref', '--short', 'HEAD'), base: null, uncommitted: 0, checks: [] });
    assert.throws(() => mission(folder, home, { missionId: '../m' }), /branch/);
    commitAll(folder, 'later');
  });
});
