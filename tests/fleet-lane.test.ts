import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { Gate } from '../src/fleet/heavy.js';
import { Lane, receiptPage, type Candidate, type FleetReceipts, type LaneSetup } from '../src/fleet/lane.js';
import { FleetGit } from '../src/fleet/git.js';
import { installedPackages, Rooms } from '../src/fleet/slots.js';
import { ReceiptDesk, type ReceiptOrder } from '../src/receipts/desk.js';
import type { ReceiptEntry, ReceiptRecord } from '../src/receipts/types.js';
import { commitOn, git, repository } from './fleet-repository.js';

const TRUNK = 'refs/heads/flt/m/trunk';
const nothing = () => undefined;

/** A desk that writes down what the test wants, about the tree that really lies in the room. */
class FakeDesk implements FleetReceipts {
  readonly orders: ReceiptOrder[] = [];
  /** Changes the next papers, one after the other; an empty list means "passed". */
  readonly answers: Partial<ReceiptRecord>[] = [];
  /** Runs while the checks run. */
  during: () => Promise<void> | void = nothing;
  intact = true;
  private readonly papers = new Map<string, ReceiptRecord>();

  start(room: { id: string; path: string }, order: ReceiptOrder): ReceiptEntry {
    this.orders.push(order);
    const id = `20261225T000000-${String(this.orders.length).padStart(6, '0')}`;
    const record = {
      code: { tree: git(room.path, 'write-tree'), base: order.base, changed: [] },
      setup: [], checks: order.checks.map(command => ({ command, outcome: 'passed' })), marks: [], accepted: false, verdict: 'passed', seal: 'seal', ...this.answers.shift(),
    } as unknown as ReceiptRecord;
    this.papers.set(`${room.id}/${id}`, record);
    return this.entry(id);
  }
  async settled(): Promise<void> { await this.during(); }
  read(room: { id: string }, id: string) { return { entry: this.entry(id), record: this.papers.get(`${room.id}/${id}`) ?? null, intact: this.intact }; }
  page(room: { id: string }, id: string) {
    if (!this.papers.has(`${room.id}/${id}`)) throw new Error('unknown');
    return { name: `${id}.html`, html: Buffer.from('paper') };
  }
  async stop(): Promise<void> { this.during = nothing; }
  private entry(id: string): ReceiptEntry { return { id, source: 'workbench', state: 'done', startedAt: '', checks: [] }; }
}

const FILES = { 'a.txt': 'a\n', 'b.txt': 'b\n', 'src/one.js': '1\n', 'src/two.js': '2\n' };

async function lane(over: Partial<LaneSetup> = {}, files: Record<string, string> = FILES) {
  const { folder, home, base } = repository(files);
  git(folder, 'update-ref', TRUNK, base);
  const rooms = new Rooms(path.join(home, 'work'), folder, await installedPackages(await FleetGit.open(folder), base));
  const desk = new FakeDesk();
  const landed: string[] = [];
  const setup: LaneSetup = { missionId: 'm', rooms, room: 'lane/project', trunk: TRUNK, base, inside: '', checks: ['node check.js'], language: 'en', receipts: desk, heavy: new Gate(1), landed: commit => { landed.push(commit); }, blocked: nothing, ...over };
  let number = 0;
  const change = (content: Record<string, string | null>, more: Partial<Candidate> = {}): Candidate =>
    ({ id: `c${++number}`, agentId: `a${number}`, title: `Task ${number}`, commit: commitOn(folder, base, content), paths: ['.'], ...more });
  return { lane: new Lane(setup), setup, desk, folder, home, base, rooms, landed, change, tip: () => git(folder, 'rev-parse', TRUNK), file: (name: string, at = TRUNK) => git(folder, 'show', `${at}:${name}`) };
}

describe('the lane into the trunk', { concurrency: 6 }, () => {
  test('changes land one after the other as plain commits that name their origin and their receipt', async () => {
    const { lane: way, desk, folder, base, change, landed, tip, file } = await lane();
    const seen: string[] = [];
    const first = change({ 'a.txt': 'first\n' });
    const [one, two, three] = await Promise.all([
      way.land(first, () => seen.push('c1')),
      way.land(change({ 'b.txt': 'second\n' }, { title: 'Two\nlines  of title' }), () => seen.push('c2')),
      way.land(change({ 'src/one.js': 'third\n' }, { priority: true }), () => seen.push('c3')),
    ]);
    assert.deepEqual(seen, ['c1', 'c3', 'c2'], 'what has priority goes before what still waits');
    assert.deepEqual([one, two, three].map(({ state, why, verdict }) => [state, why, verdict]), Array(3).fill(['landed', null, 'passed']));
    assert.deepEqual(one.files, ['a.txt']);
    assert.deepEqual(landed, [one.commit, three.commit, two.commit]);
    assert.equal(tip(), two.commit);
    assert.deepEqual([file('a.txt'), file('b.txt'), file('src/one.js')], ['first', 'second', 'third']);
    assert.equal(git(folder, 'log', '--format=%s', `${base}..${TRUNK}`), 'Two lines of title\nTask 3\nTask 1');
    assert.equal(git(folder, 'rev-list', '--merges', '--count', TRUNK), '0');
    assert.deepEqual(desk.orders.map(order => order.base), [base, one.commit, three.commit]);
    const message = git(folder, 'log', '-1', '--format=%B', one.commit!).split('\n');
    for (const line of ['Fleet-Task: c1', 'Fleet-Agent: a1', `Fleet-Candidate: ${first.commit}`, `Receipt: ${one.receiptId}`, 'Receipt-Seal: seal']) assert.ok(message.includes(line), line);
    assert.equal(receiptPage(desk, 'm', one.receiptId!)?.html.toString(), 'paper');
    for (const wrong of ['c1-20261225T000000-ffffff', '../m-c1-20261225T000000-000001', 'x']) assert.equal(receiptPage(desk, 'm', wrong), null);
    assert.equal(git(folder, 'status', '--porcelain'), '');
  });

  test('what does not fit goes back with names, and nothing is run for it', async () => {
    const { lane: way, desk, folder, base, change, tip, rooms } = await lane();
    const landing = await way.land(change({ 'a.txt': 'first\n', 'docs/Guide.md': 'x\n' }, { title: 'The first one' }), nothing);
    const clash = await way.land(change({ 'a.txt': 'second\n' }), nothing);
    assert.deepEqual([clash.state, clash.why, clash.files], ['returned', 'conflict', ['a.txt']]);
    assert.match(clash.detail, /a\.txt[\s\S]*The first one/, 'the author learns who was there before');

    const outside = await way.land(change({ 'src/one.js': 'x\n', 'b.txt': 'x\n', 'SRC/new.js': 'x\n' }, { paths: ['src'] }), nothing);
    assert.deepEqual([outside.why, outside.files], ['outside-claim', ['b.txt']]);
    assert.match(outside.detail, /\(src\)/);

    const marks = await way.land(change({ 'b.txt': `<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> ${TRUNK}\n`, 'src/two.js': 'about\n=======\n' }), nothing);
    assert.deepEqual([marks.why, marks.files], ['conflict', ['b.txt']]);

    // A folder with a repository of its own is only a number in the tree.
    git(folder, 'update-index', '--add', '--cacheinfo', `160000,${base},vendor/lib`);
    const nested = git(folder, 'commit-tree', git(folder, 'write-tree'), '-p', base, '-m', 'nested');
    git(folder, 'read-tree', base);
    const inner = await way.land(change({}, { commit: nested }), nothing);
    assert.deepEqual([inner.state, inner.why, inner.files], ['returned', 'names', ['vendor/lib']]);

    if (process.platform !== 'linux') {
      const names = await way.land(change({ 'docs/guide.md': 'x\n' }), nothing);
      assert.deepEqual([names.why, names.files], ['names', ['docs/guide.md']]);
    }
    const again = await way.land(change({ 'a.txt': 'first\n' }), nothing);
    assert.deepEqual([again.state, again.why], ['dropped', null], 'the same change by somebody else: nothing is left to land');
    assert.equal(tip(), landing.commit);
    assert.equal(desk.orders.length, 1);
    assert.ok(existsSync(rooms.folder('lane/project')));
  });

  test('with the real receipt tool: a check that fails sends the change back with the end of its output', async () => {
    const { home, setup, change, tip, file, landed } = await lane({ checks: [`node -e "const text = require('fs').readFileSync('a.txt', 'utf8'); console.log('looking at ' + text); process.exit(text.includes('bad') ? 1 : 0)"`] });
    const desk = new ReceiptDesk(path.join(home, 'receipts'));
    const real = new Lane({ ...setup, receipts: desk });
    const bad = await real.land(change({ 'a.txt': 'bad\n' }), nothing);
    assert.deepEqual([bad.state, bad.why, bad.verdict, bad.commit], ['returned', 'checks', 'failed', null], bad.detail);
    assert.match(bad.detail, /The end of the output[\s\S]*looking at bad/);
    assert.deepEqual(landed, []);
    const good = await real.land(change({ 'a.txt': 'good\n' }, { author: '1.2 Prices' }), nothing);
    assert.deepEqual([good.state, good.verdict], ['landed', 'passed'], good.detail);
    assert.equal(tip(), good.commit);
    assert.equal(file('a.txt'), 'good');
    const page = receiptPage(desk, 'm', good.receiptId!)!.html.toString();
    assert.match(page, /project/);
    assert.match(page, /1\.2 Prices/, 'the receipt names the author, not its id');
  });

  test('something may come up while the checks run: then the change goes back, and the trunk is where it was', async () => {
    const { lane: way, desk, base, change, tip, landed } = await lane();
    const words: string[] = [];
    desk.during = () => { words.push('the owner says something'); desk.during = nothing; };
    const first = change({ 'a.txt': 'x\n' });
    const back = await way.land(first, nothing, () => !words.length);
    assert.deepEqual([back.state, back.why, back.verdict, tip(), landed], ['returned', 'owner', 'passed', base, []]);
    assert.equal((await way.land(first, nothing, () => true)).commit, tip());
    assert.notEqual(tip(), base);
  });

  test('open questions hold a change until a person accepts it, also after a restart', async () => {
    const { lane: way, setup, desk, change, tip, base } = await lane();
    const doubt = { verdict: 'doubt', marks: [{ level: 'doubt', kind: 'no-tests', command: 'node check.js' }, { level: 'note', kind: 'moved-on', paths: ['noise'] }] } as const;
    desk.answers.push({ ...doubt, marks: [...doubt.marks] }, {}, { ...doubt, marks: [...doubt.marks] });
    const held = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    assert.deepEqual([held.state, held.why, held.verdict], ['held', 'doubt', 'doubt']);
    assert.match(held.detail, /without running a single test/);
    assert.doesNotMatch(held.detail, /noise/);
    assert.equal(tip(), base);

    const accepted = await new Lane(setup).accept('c1');
    assert.deepEqual([accepted.state, accepted.verdict, accepted.receiptId], ['landed', 'doubt', held.receiptId]);
    assert.equal(desk.orders.length, 1, 'nothing has moved, so its receipt still counts');
    assert.equal((await way.accept('c1')).commit, accepted.commit, 'a second time finds it on the trunk');

    // Something lands while the next one waits for the person: the receipt is about an older state, and the checks run again.
    desk.answers.unshift({ ...doubt, marks: [...doubt.marks] });
    const later = await way.land(change({ 'b.txt': 'x\n' }), nothing);
    assert.equal(later.state, 'held');
    assert.equal((await way.land(change({ 'src/one.js': 'x\n' }), nothing)).state, 'landed');
    const last = await way.accept('c2');
    assert.deepEqual([last.state, last.verdict], ['landed', 'doubt']);
    assert.notEqual(last.receiptId, later.receiptId);
    assert.deepEqual([(await way.accept('c9')).state, (await way.accept('c9')).why], ['dropped', 'error']);
  });

  test('a check that rewrites files before one that asks git for changes: the person hears that the second one cannot fail', async () => {
    const { lane: way, desk, change, tip, base } = await lane({ checks: ['node build.mjs', 'git diff --exit-code'] });
    const rewrote = { marks: [{ level: 'note', kind: 'rewrote', command: 'node build.mjs', paths: ['page.html'] }] } as unknown as ReceiptRecord;
    desk.answers.push(rewrote, rewrote);
    const held = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    assert.deepEqual([held.state, held.why, tip()], ['held', 'doubt', base]);
    assert.match(held.detail, /page\.html[\s\S]*"git diff --exit-code" could not see this\..*node build\.mjs && git diff --exit-code$/);
    assert.equal((await way.accept('c1')).state, 'landed');
    const { lane: other, desk: papers, change: more } = await lane({ checks: ['node build.mjs', 'npm test'] });
    papers.answers.push(rewrote);
    assert.deepEqual([(await other.land(more({ 'a.txt': 'x\n' }), nothing)).state], ['landed'], 'without such a check it is only a note');
  });

  test('a yes that the end of the program cut off still counts for the same questions', async () => {
    const { lane: way, setup, desk, folder, base, change, tip } = await lane();
    const doubt = () => ({ verdict: 'doubt', marks: [{ level: 'doubt', kind: 'no-tests', command: 'node check.js' }] }) as unknown as ReceiptRecord;
    desk.answers.push(doubt(), {}, doubt());
    assert.equal((await way.land(change({ 'a.txt': 'x\n' }), nothing)).why, 'doubt');
    // The trunk moves on, so after the yes the checks run once more, and the program ends in the middle of them.
    await way.land(change({ 'b.txt': 'x\n' }), nothing);
    const started = new Promise<void>(resolve => { desk.during = () => { resolve(); return new Promise<void>(end => { desk.stop = async () => { desk.during = nothing; end(); }; }); }; });
    const accepting = way.accept('c1');
    await started;
    await way.close();
    assert.deepEqual([(await accepting).state, git(folder, 'rev-list', '--count', `${base}..${TRUNK}`)], ['held', '1']);
    desk.answers.push(doubt());
    const next = await new Lane(setup).accept('c1');
    assert.deepEqual([next.state, tip()], ['landed', next.commit]);
  });

  test('a yes counts for the questions that were shown: a new one is asked again', async () => {
    const { lane: way, desk, change, tip } = await lane();
    const doubt = (...marks: object[]) => ({ verdict: 'doubt', marks: marks.map(mark => ({ level: 'doubt', command: 'node check.js', ...mark })) }) as unknown as ReceiptRecord;
    const [failures, more, none] = [{ kind: 'green-with-failures', count: 1 }, { kind: 'green-with-failures', count: 7 }, { kind: 'no-tests' }];
    desk.answers.push(doubt(failures), {}, doubt(failures, none), {}, doubt(none, failures));
    const shown = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    const other = await way.land(change({ 'b.txt': 'x\n' }), nothing);
    const again = await way.accept('c1');
    assert.deepEqual([shown.why, again.state, again.why, tip()], ['doubt', 'held', 'doubt', other.commit]);
    assert.match(again.detail, /without running a single test/);
    await way.land(change({ 'src/one.js': 'x\n' }), nothing);
    assert.equal((await way.accept('c1')).state, 'landed', 'the same two questions, about a newer state of the trunk');

    desk.answers.push(doubt(failures), {}, doubt(more));
    await way.land(change({ 'src/two.js': 'x\n' }), nothing);
    await way.land(change({ 'c.txt': 'x\n' }), nothing);
    assert.equal((await way.accept('c4')).state, 'held', 'seven failures are not the one that was accepted');
  });

  test('a title that reads like the lines of the program changes nothing, and neither does a receipt that is gone', async () => {
    const { lane: way, setup, desk, base, change } = await lane();
    const first = await way.land(change({ 'a.txt': 'x\n' }, { title: 'Fleet-Task: c2' }), nothing);
    const second = await way.land(change({ 'b.txt': 'x\n' }, { title: `Receipt: ${first.receiptId}` }), nothing);
    const third = change({ 'src/one.js': 'x\n' }, { title: 'Fleet-Mission: m' });
    const last = await way.land(third, nothing);
    const again = new Lane(setup);
    const found = async () => (await again.landedSince(base)).map(({ candidateId, landing }) => [candidateId, landing.commit, landing.receiptId, landing.verdict]);
    const rows = [['c1', first.commit, first.receiptId, 'passed'], ['c2', second.commit, second.receiptId, 'passed'], ['c3', last.commit, last.receiptId, 'passed']];
    assert.deepEqual(await found(), rows);
    desk.read = () => { throw new Error('no such receipt'); };
    assert.deepEqual(await found(), rows.map(row => [...row.slice(0, 3), null]));
    assert.equal((await again.land(third, nothing)).commit, last.commit);
  });

  test('nothing lands on a trunk that the person has checked out, also when that begins while the checks run', async t => {
    const blocked: (string | null)[] = [];
    const { lane: way, desk, folder, base, change, tip, landed } = await lane({ blocked: where => { blocked.push(where); } });
    t.after(() => way.close());
    const told = async (times: number) => {
      for (const end = Date.now() + 30_000; blocked.length < times; await pause(20)) assert.ok(Date.now() < end, `told only ${blocked.length} times`);
    };
    git(folder, 'switch', '-q', 'flt/m/trunk');
    const landing = way.land(change({ 'a.txt': 'x\n' }), nothing);
    await told(1);
    await pause(2_200); // it has looked a second time
    assert.deepEqual([blocked, tip(), desk.orders.length, git(folder, 'status', '--porcelain')], [[folder], base, 0, '']);

    desk.during = () => { git(folder, 'switch', '-q', 'flt/m/trunk'); desk.during = nothing; };
    git(folder, 'switch', '-q', 'fleet');
    await told(3);
    assert.deepEqual([blocked, landed, git(folder, 'status', '--porcelain')], [[folder, null, folder], [], '']);
    git(folder, 'switch', '-q', 'fleet');
    assert.deepEqual([(await landing).state, blocked.at(-1), desk.orders.length], ['landed', null, 1]);

    git(folder, 'switch', '-q', 'flt/m/trunk');
    const waiting = way.land(change({ 'b.txt': 'x\n' }), nothing);
    await told(5);
    assert.deepEqual(await Promise.race([way.landedSince(base).then(rows => rows.map(({ candidateId }) => candidateId)), pause(5_000, 'it waits')]), ['c1'], 'what is on the trunk can be read meanwhile, or no pause could end');
    await way.close();
    assert.equal((await waiting).state, 'held', 'closing does not wait for the person');
  });

  test('what the person has committed comes in as a merge, after the same checks, and never by half', async () => {
    const { lane: way, setup, desk, folder, base, change, tip, file } = await lane();
    const landing = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    const own = commitOn(folder, commitOn(folder, base, { 'b.txt': 'one\n' }), { 'b.txt': 'mine\n', 'docs/new.md': 'mine\n' });
    desk.answers.push({ verdict: 'failed' });
    const failed = await way.takeIn(own);
    assert.deepEqual([failed.state, failed.why, failed.files, tip()], ['returned', 'checks', ['b.txt', 'docs/new.md'], landing.commit]);

    const joined = await way.takeIn(own);
    assert.deepEqual([joined.state, joined.verdict, joined.files, joined.commit], ['landed', 'passed', ['b.txt', 'docs/new.md'], tip()]);
    assert.deepEqual([desk.orders.at(-1)!.base, git(folder, 'rev-parse', `${TRUNK}^1`, `${TRUNK}^2`).split('\n')], [landing.commit, [landing.commit, own]]);
    assert.deepEqual([file('a.txt'), file('b.txt')], ['x', 'mine']);
    assert.equal((await new Lane(setup).takeIn(own)).commit, joined.commit, 'a second time finds it on the trunk');

    const clash = await way.takeIn(commitOn(folder, own, { 'a.txt': 'mine\n' }));
    assert.deepEqual([clash.state, clash.why, clash.files, tip()], ['returned', 'conflict', ['a.txt'], joined.commit]);
    const checks = desk.orders.length;
    const same = await way.takeIn(commitOn(folder, own, { 'a.txt': 'x\n' }));
    assert.deepEqual([same.state, same.verdict, desk.orders.length], ['landed', null, checks], 'both made the same change: nothing to check, but the branch of the person can move forward now');
  });

  test('commits of the person are not taken for landings, whatever their messages say', async () => {
    const { lane: way, folder, base, change } = await lane();
    const landing = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    const copy = git(folder, 'commit-tree', `${commitOn(folder, base, { 'b.txt': 'x\n' })}^{tree}`, '-p', base, '-m', git(folder, 'log', '-1', '--format=%B', landing.commit!).replace('Fleet-Task: c1', 'Fleet-Task: c2'));
    const joined = await way.takeIn(copy);
    assert.deepEqual((await way.landedSince(base)).map(({ candidateId, landing: { commit } }) => [candidateId, commit]), [['c1', landing.commit], [`own-${copy.slice(0, 12)}`, joined.commit]]);
  });

  test('a receipt that is not about this tree, or is not whole, lands nothing', async () => {
    const { lane: way, desk, change, tip, base } = await lane();
    desk.answers.push({ code: { tree: 'f'.repeat(40), base, changed: [{ status: 'A', path: 'sneaked-in.txt' }] } } as unknown as ReceiptRecord);
    const other = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    assert.deepEqual([other.state, other.why], ['held', 'error']);
    assert.match(other.detail, /sneaked-in\.txt/);
    desk.answers.push({ code: { tree: 'f'.repeat(40), base, changed: [] } } as unknown as ReceiptRecord);
    assert.deepEqual((await way.land(change({ '.gitattributes': '* text\n' }), nothing)).state, 'returned', 'the author changed the rules, so the author can put it right');
    desk.answers.push({ verdict: 'unfinished' });
    const unfinished = change({ 'a.txt': 'y\n' });
    assert.deepEqual((await way.land(unfinished, nothing)).state, 'held');
    desk.answers.push({ verdict: 'doubt' });
    const second = await way.accept(unfinished.id);
    assert.deepEqual([second.state, second.why], ['held', 'doubt'], 'the person has not seen these questions yet');
    desk.intact = false;
    assert.match((await way.land(change({ 'a.txt': 'z\n' }), nothing)).detail, /changed after it had been printed/);
    assert.equal(tip(), base);
  });

  test('when the trunk moves while the checks run, they run again on the new state', async () => {
    const { lane: way, desk, folder, base, change, tip, file } = await lane();
    desk.during = () => {
      if (desk.orders.length > 1) return;
      git(folder, 'update-ref', TRUNK, commitOn(folder, base, { 'b.txt': 'by hand\n' }));
    };
    const landing = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    assert.equal(landing.state, 'landed');
    assert.equal(desk.orders.length, 2);
    assert.equal(desk.orders[1]!.base, git(folder, 'rev-parse', `${tip()}^`));
    assert.deepEqual([file('a.txt'), file('b.txt')], ['x', 'by hand']);
  });

  test('a change that landed right before a crash is found and not landed twice', async () => {
    const { lane: way, setup, desk, change, tip } = await lane();
    const candidate = change({ 'a.txt': 'x\n' });
    const landing = await way.land(candidate, nothing);
    const again = await new Lane(setup).land(candidate, nothing);
    assert.deepEqual(again, landing);
    assert.equal(tip(), landing.commit);
    assert.equal(desk.orders.length, 1);
  });

  test('taking back: only that change goes, with checks of its own, and the work can land again', async () => {
    const { lane: way, desk, folder, change, tip, file } = await lane();
    const work = change({ 'a.txt': 'x\n', 'new.test.js': 'test\n' }, { title: 'Add a test' });
    const first = await way.land(work, nothing);
    const second = await way.land(change({ 'b.txt': 'y\n' }), nothing);
    desk.answers.push({ verdict: 'doubt', marks: [{ level: 'doubt', kind: 'no-tests', command: 'node check.js' }, { level: 'doubt', kind: 'tests-removed', paths: ['new.test.js'] }] } as unknown as ReceiptRecord);
    const back = await way.takeBack('c1', first.commit!);
    assert.match(back.detail, /without running a single test/, 'what the run itself leaves open is news');
    assert.doesNotMatch(back.detail, /new\.test\.js/, 'that its own tests are gone is not');
    assert.deepEqual([back.state, back.verdict, back.files], ['landed', 'doubt', ['a.txt', 'new.test.js']], 'its tests go with it, and that is what was asked for');
    assert.deepEqual([file('a.txt'), file('b.txt')], ['a', 'y']);
    assert.equal(git(folder, 'log', '-1', '--format=%s', TRUNK), 'Take back: Add a test');
    assert.equal((await way.takeBack('c1', first.commit!)).commit, back.commit);

    const again = await way.land({ ...work, id: 'c7' }, nothing);
    assert.equal(again.state, 'landed');
    assert.equal(file('a.txt'), 'x');

    desk.answers.push({ verdict: 'failed' });
    assert.deepEqual([(await way.takeBack('c2', second.commit!)).state, tip()], ['returned', again.commit]);
    const later = commitOn(folder, tip(), { 'b.txt': 'built on it\n' });
    assert.equal((await way.land(change({}, { commit: later, title: 'Built on it' }), nothing)).state, 'landed');
    const stuck = await way.takeBack('c2', second.commit!);
    assert.deepEqual([stuck.state, stuck.why, stuck.files], ['returned', 'conflict', ['b.txt']]);
    assert.match(stuck.detail, /Built on it/);
    git(folder, 'update-ref', TRUNK, commitOn(folder, tip(), { 'b.txt': 'b\n' }));
    const nothingLeft = await way.takeBack('c2', second.commit!);
    assert.deepEqual([nothingLeft.state, /Nothing of it is on the trunk any more/.test(nothingLeft.detail)], ['dropped', true]);
    const unknown = await way.takeBack('c2', commitOn(folder, tip(), {}));
    assert.deepEqual([unknown.state, unknown.why], ['held', 'error']);
  });

  test('a change whose author was stopped ends, wherever it is, and the others go on', async () => {
    const { lane: way, desk, change, tip, base, file } = await lane();
    let started: () => void = nothing;
    let end: () => void = nothing;
    const running = new Promise<void>(resolve => { started = resolve; });
    desk.during = () => new Promise<void>(resolve => { end = resolve; started(); });
    desk.stop = async () => { desk.during = nothing; end(); };
    const [first, second, third] = [change({ 'a.txt': 'x\n' }), change({ 'b.txt': 'x\n' }), change({ 'src/one.js': 'x\n' })].map(candidate => ({ id: candidate.id, ends: way.land(candidate, nothing) }));
    await running;
    await way.cancel(second!.id); // it has not begun
    assert.equal(tip(), base);
    await way.cancel(first!.id); // its checks run
    assert.deepEqual([(await first!.ends).state, (await second!.ends).state, (await third!.ends).state], ['dropped', 'dropped', 'landed']);
    assert.deepEqual([file('a.txt'), file('b.txt'), file('src/one.js'), desk.orders.length], ['a', 'b', 'x', 2]);
  });

  test('a trial says what the checks found and moves nothing, and its receipt counts when the change lands', async () => {
    const { lane: way, desk, folder, change, tip, base } = await lane();
    const tests = [{ unit: 'tests', passed: 57, failed: 1, total: 58 }, { unit: 'packages', passed: 3, failed: 0, total: 3 }];
    desk.answers.push({ verdict: 'doubt', marks: [{ level: 'doubt', kind: 'green-with-failures', command: 'node check.js', count: 1 }], checks: [{ command: 'node check.js', outcome: 'passed', tests }] } as unknown as ReceiptRecord);
    const candidate = change({ 'a.txt': 'x\n' });
    const trial = await way.test(candidate);
    assert.deepEqual([trial.state, trial.verdict, trial.tests, tip()], ['tested', 'doubt', [{ command: 'node check.js', passed: 57, total: 58 }], base]);
    assert.match(trial.detail, /1/, 'and what they leave open');
    assert.equal(desk.orders[0]!.tree, git(folder, 'rev-parse', `${candidate.commit}^{tree}`), 'the checks are about what git holds');
    assert.deepEqual([(await way.land({ ...candidate, receiptId: trial.receiptId }, nothing)).why, desk.orders.length], ['doubt', 1]);
    const good = change({ 'b.txt': 'x\n' });
    const passed = await way.test(good);
    assert.deepEqual([(await way.land({ ...good, receiptId: passed.receiptId }, nothing)).state, desk.orders.length], ['landed', 2], 'nothing has moved, so it is not checked again');
  });

  test('the questions of a held change: one about the check itself comes first, and what does not fit is counted', async () => {
    const { lane: way, desk, change } = await lane();
    const many = Array.from({ length: 400 }, (_, i) => ({ level: 'doubt', kind: 'green-with-failures', command: `node check-number-${i}.js`, count: 1 }));
    desk.answers.push({ verdict: 'doubt', marks: [...many, { level: 'doubt', kind: 'check-edited', command: 'node check.js', path: 'check.js' }] } as unknown as ReceiptRecord);
    const { why, detail } = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    assert.equal(why, 'doubt');
    assert.match(detail.split('\n')[0]!, /^ *check\.js decides how/);
    assert.match(detail, /\(\d+ more characters did not fit here\)$/);
  });

  test('closing ends the checks and holds what waits, so that nothing is lost', async () => {
    const { lane: way, setup, desk, change, tip, base } = await lane();
    let started: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    let end: () => void = nothing;
    desk.during = () => new Promise<void>(resolve => { end = resolve; started(); });
    desk.stop = async () => { end(); };
    const all = [way.land(change({ 'a.txt': 'x\n' }), nothing), way.land(change({ 'b.txt': 'x\n' }), nothing)];
    await running;
    await way.close();
    for (const landing of await Promise.all(all)) assert.deepEqual([landing.state, landing.why], ['held', 'error']);
    assert.equal(tip(), base);
    desk.during = nothing;
    assert.equal((await new Lane(setup).accept('c2')).state, 'landed');
  });

  test('closing does not wait for the checks of other missions', async () => {
    let asked: () => void = nothing;
    const inLine = new Promise<void>(resolve => { asked = resolve; });
    // A gate that never opens: somebody else is inside.
    const heavy = { run: () => { asked(); return new Promise<never>(() => undefined); } } as unknown as Gate;
    const { lane: way, desk, change } = await lane({ heavy });
    const waiting = way.land(change({ 'a.txt': 'x\n' }), nothing);
    await inLine;
    await way.close();
    assert.equal((await waiting).state, 'held');
    assert.equal(desk.orders.length, 0);
  });

  test('packages: linked as they are installed, and installed anew where a lock file changed', async () => {
    const files = { ...FILES, '.gitignore': 'node_modules\n', 'package.json': '{}', 'package-lock.json': '{}', 'web/package.json': '{}', 'web/package-lock.json': '{}', 'node_modules/x/index.js': '', 'web/node_modules/y/index.js': '' };
    const { lane: way, desk, folder, change } = await lane({}, files);
    await way.land(change({ 'a.txt': 'x\n' }), nothing);
    await way.land(change({ 'web/package-lock.json': '{"new":1}' }), nothing);
    assert.deepEqual(desk.orders.map(({ link, setup }) => ({ link, setup })), [
      { link: ['node_modules', 'web/node_modules'], setup: undefined },
      { link: ['node_modules'], setup: ['cd "web" && npm ci'] },
    ]);
    const bare = await way.land(change({ '.gitignore': '' }), nothing);
    assert.deepEqual([bare.state, bare.files], ['returned', ['node_modules', 'web/node_modules']]);
    assert.equal(desk.orders.length, 2);
    // The person moves to another state of the project and installs what belongs to that one.
    writeFileSync(path.join(folder, 'package-lock.json'), '{"other":1}');
    await way.land(change({ 'b.txt': 'x\n' }), nothing);
    assert.deepEqual([desk.orders[2]!.link, desk.orders[2]!.setup], [[], ['npm ci', 'cd "web" && npm ci']]);
  });

  test('a mission without checks lands without a receipt and says so', async () => {
    const { lane: way, desk, change, folder } = await lane({ checks: [] });
    const landing = await way.land(change({ 'a.txt': 'x\n' }), nothing);
    assert.deepEqual([landing.state, landing.receiptId, landing.verdict], ['landed', null, null]);
    assert.equal(desk.orders.length, 0);
    assert.doesNotMatch(git(folder, 'log', '-1', '--format=%B', TRUNK), /Receipt/);
  });
});
