/** The log of a mission: what was confirmed is there after any end, nothing is shown before it is, and one full disk stops one mission. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import files, { open, type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { EVENT_BYTES, lastOnDisk, openMissionLog, type FleetLog } from '../src/fleet/log.js';
import { applyEvent, emptyMission } from '../src/fleet/state.js';
import { DEFAULT_LIMITS, type FleetEvent, type FleetEventInput } from '../src/fleet/types.js';
import { tempDir } from './helpers.js';

const FIRST = 'events-0000000001.jsonl';
const folder = () => path.join(tempDir('fleet-log-'), 'm-1');
const seat = { runner: 'scripted', model: 'test', effort: 'low', family: 'test' } as const;
const created = (title = 'A mission'): FleetEventInput => ({
  type: 'mission.created', by: 'owner',
  data: {
    title, language: 'en', request: { text: 'Do it', ref: null, hash: 'x' }, limits: DEFAULT_LIMITS, profile: { lead: seat, manager: seat, worker: seat, checker: seat },
    workspace: null, checks: [], review: 'none', web: false, reader: null, simulated: true,
  },
});
/** The smallest event with a value that can be found again. */
const mark = (tokens: number): FleetEventInput => ({ type: 'mission.limits', by: 'owner', data: { limits: { tokens } } });
const word = (term: string, meaning: string): FleetEventInput => ({ type: 'term.added', by: 'program', data: { term, meaning, agentId: 'a1' } });
const marks = (count: number, from = 1) => Array.from({ length: count }, (_, index) => mark(from + index));

function readAll(log: FleetLog): FleetEvent[] {
  const events: FleetEvent[] = [];
  for (let since = 0; ;) {
    const page = log.page(since);
    events.push(...page.items);
    since = page.next;
    if (!page.hasMore) return events;
  }
}
const numbers = (events: FleetEvent[]) => events.map(event => event.seq);
const upTo = (last: number) => Array.from({ length: last }, (_, index) => index + 1);
const eventFiles = (dir: string) => readdirSync(path.join(dir, 'events'));
const snapshots = (dir: string) => readdirSync(dir).filter(name => /^snapshot-\d+\.json$/.test(name));
const added = (events: FleetEvent[]) => {
  const state = emptyMission('m-1');
  for (const event of events) applyEvent(state, event);
  return state;
};

/** The class behind every open file, so that a test can make the disk slow or full. */
async function fileHandles(): Promise<FileHandle> {
  const probe = await open(process.execPath, 'r');
  await probe.close();
  return Object.getPrototypeOf(probe) as FileHandle;
}
/** Writes that contain `text` stop half way, as on a full disk. */
async function fullDiskFor(t: TestContext, text: string): Promise<void> {
  const prototype = await fileHandles();
  const append = prototype.appendFile;
  t.mock.method(prototype, 'appendFile', async function (this: FileHandle, data: Buffer) {
    if (!data.includes(text)) return append.call(this, data);
    await append.call(this, data.subarray(0, data.length - 5));
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
}

test('two hundred writers at once share the flushes and keep one order', async t => {
  const flushes = t.mock.method(await fileHandles(), 'datasync');
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  await log.commit(created());
  const confirmed: number[] = [];
  await Promise.all(Array.from({ length: 200 }, async (_, writer) => {
    for (let round = 0; round < 25; round++) {
      const [event] = await log.commit(mark(writer * 100 + round));
      assert.ok(log.durableSeq >= event!.seq, 'a commit returns only when its event is on the disk');
      confirmed.push(event!.seq);
    }
  }));

  assert.deepEqual(confirmed, upTo(5_001).slice(1), 'confirmed in the order in which they were made');
  assert.ok(flushes.mock.callCount() < 200, `${flushes.mock.callCount()} flushes for 5,001 events`);
  const events = readAll(log);
  assert.deepEqual(numbers(events), upTo(5_001));
  assert.deepEqual(added(events), log.state);
  await log.close();
});

test('an event is shown to nobody before it is on the disk', async t => {
  const log = openMissionLog(folder(), 'm-1');
  await log.commit(created());
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let reached = () => {};
  const flushing = new Promise<void>(resolve => { reached = resolve; });
  t.mock.method(await fileHandles(), 'datasync', async () => { reached(); await held; });
  let woken = 0;
  let confirmed = false;
  log.subscribe(() => { woken++; });

  const commit = log.commit(mark(7)).then(() => { confirmed = true; });
  await flushing;
  assert.equal(log.state.limits.tokens, 7, 'the engine sees it at once');
  assert.deepEqual([log.lastSeq, log.durableSeq, woken, confirmed], [2, 1, 0, false]);
  assert.deepEqual(numbers(log.page(0).items), [1]);

  release();
  await commit;
  assert.deepEqual([log.durableSeq, woken], [2, 1]);
  assert.deepEqual(numbers(log.page(0).items), [1, 2]);
  await log.close();
});

test('an event that is added in the first moment after a flush is not left behind', { timeout: 60_000 }, async () => {
  const log = openMissionLog(folder(), 'm-1');
  await log.commit(created());
  for (let round = 0; round < 300; round++) {
    const follow = log.commit(mark(1)).then(() => log.append(mark(2)).seq);
    await log.flushed(await follow);
  }
  assert.equal(log.durableSeq, 601);
  await log.close();
});

test('after a restart the state, the numbers and the pages are the same, with and without a snapshot', async () => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1', { now: () => Date.UTC(2026, 11, 25) });
  await log.commit(created(), word('trunk', 'the branch that verified work lands on'), ...marks(20));
  await log.close();
  assert.deepEqual(snapshots(dir), ['snapshot-0000000022.json']);
  assert.equal(log.page(0).items[0]!.at, '2026-12-25T00:00:00.000Z', 'the time comes from the clock that was given');

  for (const without of [false, true]) {
    if (without) rmSync(path.join(dir, 'snapshot-0000000022.json'));
    const again = openMissionLog(dir, 'm-1');
    assert.deepEqual(again.state, log.state);
    assert.deepEqual([again.lastSeq, again.durableSeq], [22, 22]);
    assert.deepEqual(readAll(again), readAll(log));
    await again.close();
  }
  const third = openMissionLog(dir, 'm-1');
  assert.equal((await third.commit(mark(5)))[0]!.seq, 23);
  await third.close();
});

for (const [name, tail] of [['a line that was cut off', Buffer.from('{"type":"mission.li')], ['a block of zero bytes', Buffer.alloc(300)]] as const) {
  test(`${name} at the end is put beside the log and costs nothing else`, async () => {
    const dir = folder();
    const log = openMissionLog(dir, 'm-1');
    await log.commit(created(), ...marks(2));
    await log.close();
    appendFileSync(path.join(dir, 'events', FIRST), tail);

    const again = openMissionLog(dir, 'm-1');
    assert.equal(again.lastSeq, 3);
    assert.deepEqual(again.state, log.state);
    const aside = eventFiles(dir).filter(file => file.includes('.damaged-'));
    assert.equal(aside.length, 1);
    assert.deepEqual(readFileSync(path.join(dir, 'events', aside[0]!)), tail);
    await again.commit(mark(9));
    await again.close();
    assert.deepEqual(numbers(readAll(openMissionLog(dir, 'm-1'))), [1, 2, 3, 4]);
  });
}

test('a snapshot that cannot be read is put aside and the state comes from the events', async () => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  await log.commit(created(), ...marks(5));
  await log.close();
  writeFileSync(path.join(dir, 'snapshot-0000000006.json'), '\0\0\0');

  const again = openMissionLog(dir, 'm-1');
  assert.deepEqual(again.state, log.state);
  assert.deepEqual(snapshots(dir), []);
  assert.ok(readdirSync(dir).some(name => name.startsWith('snapshot-0000000006.json.damaged-')));
  await again.close();
});

test('a snapshot of an older version is not used and does no harm', async () => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  await log.commit(created(), ...marks(5));
  await log.close();
  writeFileSync(path.join(dir, 'snapshot-0000000006.json'), JSON.stringify({ version: 0, seq: 6, state: { old: true } }));
  const again = openMissionLog(dir, 'm-1');
  assert.deepEqual(again.state, log.state);
  await again.close();
});

test('events that a snapshot still knows are missing: the mission does not open without them, and says what can be done', async () => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  await log.commit(created(), ...marks(5));
  await log.close();
  // The last two events are lost; the snapshot still knows them.
  const file = path.join(dir, 'events', FIRST);
  writeFileSync(file, readFileSync(file, 'utf8').split('\n').slice(0, 4).map(line => `${line}\n`).join(''));

  assert.throws(() => openMissionLog(dir, 'm-1'), /快照记到第 6 条，文件里只到第 4 条.*events.*snapshot-0000000006\.json 移到别处/);
  assert.deepEqual(snapshots(dir), ['snapshot-0000000006.json'], 'the proof stays where it is');
  assert.equal(lastOnDisk(dir), 4);

  // The person has found nothing and goes on with what there is.
  renameSync(path.join(dir, 'snapshot-0000000006.json'), path.join(dir, 'gone.json'));
  const again = openMissionLog(dir, 'm-1');
  assert.deepEqual([again.lastSeq, again.state.limits.tokens], [4, 3]);
  await again.close();
});

test('a long mission is kept in files of two thousand events, with the last two snapshots', async () => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  await log.commit(created(), ...marks(2_500)); // more than one file holds, so the state runs ahead of the first flush
  assert.deepEqual(snapshots(dir), ['snapshot-0000002501.json']);
  for (let from = 2_501; from < 6_500; from += 500) await log.commit(...marks(500, from));
  assert.equal(log.lastSeq, 6_501);
  assert.deepEqual(eventFiles(dir), [FIRST, 'events-0000002001.jsonl', 'events-0000004001.jsonl', 'events-0000006001.jsonl']);
  assert.equal(readFileSync(path.join(dir, 'events', FIRST), 'utf8').trim().split('\n').length, 2_000);
  assert.equal(snapshots(dir).length, 2);
  for (const name of snapshots(dir)) {
    const saved = JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as { seq: number; state: unknown };
    assert.deepEqual(saved.state, added(readAll(log).slice(0, saved.seq)), 'a snapshot is the state after its own event, not after a later one');
  }

  assert.deepEqual(numbers(readAll(log)), upTo(6_501), 'pages go on from one file to the next');
  const across = log.page(1_990, 20);
  assert.deepEqual([numbers(across.items), across.next, across.hasMore], [upTo(2_010).slice(1_990), 2_010, true]);
  assert.deepEqual(log.page(6_501), { items: [], next: 6_501, hasMore: false });
  assert.deepEqual(openMissionLog(dir, 'm-1').state, log.state, 'after a kill: the last snapshot and the events that came after it');
  await log.close();

  const again = openMissionLog(dir, 'm-1');
  assert.deepEqual(again.state, log.state);
  assert.deepEqual(numbers(readAll(again)), upTo(6_501));
  await again.commit(mark(1));
  assert.equal(eventFiles(dir).length, 4, 'the newest file is continued');
  await again.close();
});

test('a page ends before it gets too large, but always carries one event', async () => {
  const log = openMissionLog(folder(), 'm-1');
  await log.commit(created(), ...['a', 'b', 'c'].map(term => word(term, '长'.repeat(10_000))));
  assert.deepEqual(numbers(log.page(1, 500, 70_000).items), [2, 3], 'counted in bytes, not in characters');
  assert.deepEqual(numbers(log.page(1, 500, 10).items), [2]);
  await log.close();
});

test('events that are missing or damaged in the middle stop the opening of this mission', async () => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  await log.commit(created(), ...marks(2_500));
  await log.close();
  for (const name of snapshots(dir)) rmSync(path.join(dir, name));
  const file = path.join(dir, 'events', FIRST);
  const whole = readFileSync(file, 'utf8');

  writeFileSync(file, whole.replace('"seq":700,', '"seq":7,'));
  assert.throws(() => openMissionLog(dir, 'm-1'), /第 700 条记录缺失或损坏/);
  writeFileSync(file, whole.split('\n').slice(0, 1_900).map(line => `${line}\n`).join(''));
  assert.throws(() => openMissionLog(dir, 'm-1'), /第 1901 条记录缺失或损坏/);
  renameSync(file, path.join(dir, 'gone.jsonl'));
  assert.throws(() => openMissionLog(dir, 'm-1'), /第 1 条记录缺失或损坏/);
  writeFileSync(file, whole);
  assert.equal(openMissionLog(dir, 'm-1').lastSeq, 2_501);
});

test('a full disk stops this mission and no other, and nothing that was refused comes back', async t => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  const other = openMissionLog(folder(), 'm-2');
  await Promise.all([log.commit(created()), other.commit(created())]);
  await fullDiskFor(t, 'NO ROOM');
  let woken = 0;
  log.subscribe(() => { woken++; });

  const refused = [log.commit(mark(1), word('NO ROOM', 'x')), log.flushed()];
  for (const result of await Promise.allSettled(refused)) {
    assert.equal(result.status, 'rejected');
    assert.match(String(result.reason), /写不进硬盘，已停下：ENOSPC/);
  }
  assert.equal(woken, 1, 'readers hear of it');
  assert.throws(() => log.append(mark(2)), /已停下/);
  await assert.rejects(log.commit(mark(2)), /已停下/);
  await log.flushed(1);
  assert.deepEqual(numbers(log.page(0).items), [1], 'what was not confirmed is not shown');
  await other.commit(mark(3));
  assert.equal(other.durableSeq, 2);
  await Promise.all([log.close(), other.close()]);

  assert.deepEqual(snapshots(dir), [], 'the state in memory was ahead of the disk and is not kept');
  const again = openMissionLog(dir, 'm-1');
  assert.deepEqual([again.lastSeq, again.state.limits.tokens], [1, DEFAULT_LIMITS.tokens]);
  assert.deepEqual(eventFiles(dir), [FIRST], 'the half of the batch that was written is gone');
  await again.commit(mark(4));
  await again.close();
});

test('a snapshot that cannot be written does not stop the mission', async t => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  const real = files.open;
  let refused = 0;
  t.mock.method(files, 'open', async (...args: Parameters<typeof files.open>) => {
    if (!String(args[0]).includes('snapshot-')) return real(...args);
    refused += 1;
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
  syncBuiltinESMExports();
  try {
    await log.commit(created(), ...marks(2_100));
    await log.commit(mark(1));
    await log.close();
    assert.equal(refused, 2, 'tried once when it was due and once at the end');
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(snapshots(dir), []);
  const again = openMissionLog(dir, 'm-1');
  assert.deepEqual([again.lastSeq, again.state.limits.tokens], [2_102, 1]);
  await again.close();
});

test('an event that is too large changes nothing, not even the events beside it', async () => {
  const log = openMissionLog(folder(), 'm-1');
  await log.commit(created());
  const large = word('large', 'x'.repeat(EVENT_BYTES));
  assert.throws(() => log.append(large), /事件超过 256 KB/);
  await assert.rejects(log.commit(mark(1), large), /事件超过 256 KB/);
  assert.deepEqual([log.lastSeq, log.state.limits.tokens], [1, DEFAULT_LIMITS.tokens]);
  await log.commit(mark(2));
  assert.equal(log.durableSeq, 2);
  await log.close();
});

test('what was recorded does not change with the objects it was made from, and the log gives the numbers', async () => {
  const log = openMissionLog(folder(), 'm-1');
  const evidence = ['src/a.ts'];
  await log.commit(created(), { type: 'board.posted', by: 'a1', data: { id: 'b1', agentId: 'a1', plain: 'The clock is in a.ts', detailRef: null, evidence } });
  const recorded = structuredClone(log.page(0).items);
  evidence.push('added later');
  assert.deepEqual(log.state.board[0]!.evidence, ['src/a.ts']);
  log.state.board[0]!.evidence.push('added by the engine');
  log.page(0).items[0]!.seq = 99;
  assert.deepEqual(log.page(0).items, recorded);

  const [copy] = await log.commit(recorded[0]!);
  assert.equal(copy!.seq, 3, 'also when the input is an event that already has one');
  await log.close();
});

test('an event that does not fit the state is refused and never reaches the disk', async () => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  const lead: FleetEventInput = {
    type: 'agent.created', by: 'program',
    data: {
      id: 'a1', parentId: null, place: '0', depth: 0, role: 'lead', title: 'Lead', goal: 'Do it', briefRef: 'x', added: [], seat, after: [], checks: null,
      grant: { write: false, paths: [], web: false, depth: 3, agents: 10, tokens: 1_000, usd: null },
    },
  };
  await log.commit(created(), lead);
  await assert.rejects(log.commit(mark(5), lead, mark(6)), /already an agent a1/);
  await log.flushed();
  assert.deepEqual([log.lastSeq, log.durableSeq, log.state.limits.tokens], [3, 3, 5], 'what came before it stands');
  assert.deepEqual(openMissionLog(dir, 'm-1').state, log.state);
  await log.close();
});

test('closing writes what is waiting, happens once, and leaves the pages readable', async () => {
  const dir = folder();
  const log = openMissionLog(dir, 'm-1');
  log.append(created());
  log.append(mark(3));
  const closing = log.close();
  assert.throws(() => log.append(mark(4)), /已经关闭/);
  await Promise.all([closing, log.close()]);
  assert.deepEqual([log.closed, log.durableSeq], [true, 2]);
  assert.deepEqual(numbers(log.page(0).items), [1, 2]);
  assert.deepEqual(snapshots(dir), ['snapshot-0000000002.json']);
});

test('a reader that throws does not disturb the others or the log', async () => {
  const log = openMissionLog(folder(), 'm-1');
  let woken = 0;
  log.subscribe(() => { throw new Error('a mistake in a reader'); });
  const leave = log.subscribe(() => { woken++; });
  await log.commit(created());
  leave();
  await log.commit(mark(1));
  assert.deepEqual([woken, log.failure], [1, undefined]);
  await log.close();
});

test('a process that is killed while it writes loses nothing that was confirmed', { timeout: 60_000 }, async () => {
  const dir = folder();
  const program = `
    import { openMissionLog } from ${JSON.stringify(new URL('../src/fleet/log.ts', import.meta.url).href)};
    const log = openMissionLog(${JSON.stringify(dir)}, 'm-1');
    if (!log.lastSeq) await log.commit(${JSON.stringify(created())});
    for (;;) {
      await Promise.all([1, 2, 3, 4, 5].map(async tokens => {
        const [event] = await log.commit({ type: 'mission.limits', by: 'owner', data: { limits: { tokens } } });
        process.stdout.write(event.seq + '\\n');
      }));
    }`;
  let before = 0;
  for (let round = 0; round < 3; round++) {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', program], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let said = '';
    await new Promise<void>(resolve => {
      child.stdout.setEncoding('utf8').on('data', (text: string) => { said += text; if (said.length > 2_000 * (round + 1)) resolve(); });
    });
    child.kill('SIGKILL');
    await once(child, 'close');

    const confirmed = Math.max(...said.split('\n').slice(0, -1).map(Number));
    const log = openMissionLog(dir, 'm-1');
    assert.ok(log.lastSeq >= confirmed, `${confirmed} was confirmed, ${log.lastSeq} is there`);
    assert.ok(confirmed > before);
    const events = readAll(log);
    assert.deepEqual(numbers(events), upTo(log.lastSeq));
    assert.deepEqual(added(events), log.state);
    before = log.lastSeq;
    await log.close();
  }
});
