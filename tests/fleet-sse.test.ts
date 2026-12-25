/** The stream of a mission to the page: nothing is lost or sent twice, and a page that does not read costs no memory. */
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { rmSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import http, { type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { openMissionLog, type FleetLog } from '../src/fleet/log.js';
import { streamFleet } from '../src/fleet/sse.js';
import type { FleetEvent, FleetEventInput } from '../src/fleet/types.js';
import { tempDir } from './helpers.js';

interface Frame { id: number; event: string; data: { events?: FleetEvent[]; seq?: number; reason?: string } }

function framesOf(text: string): Frame[] {
  return text.split('\n\n').filter(part => part.startsWith('id: ')).map(part => {
    const [id, event, data] = part.split('\n').map(line => line.slice(line.indexOf(': ') + 2));
    return { id: Number(id), event: event!, data: JSON.parse(data!) as Frame['data'] };
  });
}
const numbers = (frames: Frame[]) => frames.flatMap(frame => (frame.data.events ?? []).map(event => event.seq));
const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => first + index);

/** A response that takes everything until it is told not to. */
class Page extends EventEmitter {
  status = 0;
  text = '';
  reading = true;
  ended = false;
  destroyed = false;
  headers: Record<string, string> = {};
  writeHead(status: number, headers: Record<string, string>) { this.status = status; this.headers = headers; return this; }
  write(text: string) {
    assert.ok(!this.ended && !this.destroyed, 'nothing is written to a page that is gone');
    this.text += text;
    return this.reading;
  }
  end() { this.ended = true; this.emit('close'); }
  destroy() { this.destroyed = true; this.emit('close'); }
  readOn() { this.reading = true; this.emit('drain'); }
  get frames() { return framesOf(this.text); }
  /** The frames that came since the last call. */
  take() { const { frames } = this; this.text = ''; return frames; }
}
/** Pages and logs are put away even when a test fails: a timer that is left would keep the whole run waiting. */
const follow = (t: TestContext, log: FleetLog, since: number) => {
  const page = new Page();
  t.after(() => page.destroy());
  streamFleet(page as unknown as ServerResponse, log, since);
  return page;
};
const mark = (tokens: number): FleetEventInput => ({ type: 'mission.limits', by: 'owner', data: { limits: { tokens } } });
const marks = (count: number) => Array.from({ length: count }, (_, index) => mark(index));
async function logOf(t: TestContext, events: number, dir = path.join(tempDir('fleet-sse-'), 'm-1')): Promise<FleetLog> {
  const log = openMissionLog(dir, 'm-1');
  t.after(() => log.close());
  await log.commit(...marks(events));
  return log;
}
const stopTime = (t: TestContext) => t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
async function fileHandles(): Promise<FileHandle> {
  const probe = await open(process.execPath, 'r');
  await probe.close();
  return Object.getPrototypeOf(probe) as FileHandle;
}

test('a page gets the headers at once and everything after its number, in frames of at most two hundred events', async t => {
  const log = await logOf(t, 450);
  const page = follow(t, log, 30);
  assert.equal(page.status, 200);
  assert.match(page.headers['Content-Type']!, /^text\/event-stream/);
  assert.ok(page.text.startsWith(': open\n\n'));
  assert.deepEqual(page.frames.map(frame => [frame.event, frame.id]), [['fleet_events', 230], ['fleet_events', 430], ['fleet_events', 450]]);
  assert.deepEqual(numbers(page.frames), range(31, 450));
});

test('events that come close together are one frame', async t => {
  stopTime(t);
  const log = await logOf(t, 3);
  const page = follow(t, log, 3);
  await log.commit(mark(1));
  t.mock.timers.tick(60);
  await log.commit(mark(2));
  assert.deepEqual(page.frames, []);
  t.mock.timers.tick(40);
  assert.deepEqual(page.take().map(frame => [frame.id, frame.data.events!.length]), [[5, 2]]);
  await log.commit(mark(3));
  t.mock.timers.tick(100);
  assert.deepEqual(numbers(page.frames), [6]);
});

test('no event is sent before it is on the disk', async t => {
  stopTime(t);
  const log = await logOf(t, 1);
  const page = follow(t, log, 1);
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let reached = () => {};
  const flushing = new Promise<void>(resolve => { reached = resolve; });
  t.mock.method(await fileHandles(), 'datasync', async () => { reached(); await held; });

  const commit = log.commit(mark(1));
  await flushing;
  t.mock.timers.tick(1_000);
  const late = follow(t, log, 0);
  assert.deepEqual([numbers(page.frames), numbers(late.frames)], [[], [1]]);

  release();
  await commit;
  t.mock.timers.tick(100);
  assert.deepEqual([numbers(page.frames), numbers(late.frames)], [[2], [1, 2]]);
});

test('a page that reads slowly is not written to until it has caught up, and misses nothing', async t => {
  stopTime(t);
  const log = await logOf(t, 10);
  const page = follow(t, log, 10);
  page.reading = false;
  await log.commit(mark(1));
  t.mock.timers.tick(100);
  assert.deepEqual(numbers(page.take()), [11]);
  await log.commit(...marks(1_000));
  t.mock.timers.tick(30_000);
  assert.equal(page.text, '', 'no events and no ping');

  page.emit('drain'); // it took one frame and is full again
  assert.deepEqual(numbers(page.take()), range(12, 211));
  page.readOn();
  assert.deepEqual(numbers(page.take()), range(212, 1_011));
});

test('a page that is far behind is told to load the state again, and then goes on from there', async t => {
  stopTime(t);
  const log = await logOf(t, 1);
  const page = follow(t, log, 1);
  page.reading = false;
  await log.commit(mark(1));
  t.mock.timers.tick(100);
  page.take();
  await log.commit(...marks(4_001));
  page.readOn();
  assert.deepEqual(page.take(), [{ id: 4_003, event: 'fleet_reset', data: { seq: 4_003 } }]);
  await log.commit(mark(2));
  t.mock.timers.tick(100);
  assert.deepEqual(numbers(page.frames), [4_004]);
  assert.deepEqual(numbers(follow(t, log, 4).frames), range(5, 4_004), 'four thousand events are still sent one by one');
});

test('a page that knows more than the disk loads the state again', async t => {
  const log = await logOf(t, 5);
  const page = follow(t, log, 9);
  assert.deepEqual(page.frames, [{ id: 5, event: 'fleet_reset', data: { seq: 5 } }]);
});

test('when the disk refuses, the page gets what was confirmed and then the reason', async t => {
  stopTime(t);
  const log = await logOf(t, 1);
  const page = follow(t, log, 1);
  await log.commit(mark(1));
  t.mock.method(await fileHandles(), 'datasync', async () => { throw new Error('ENOSPC: no space left on device'); });
  await assert.rejects(log.commit(mark(2)));
  t.mock.timers.tick(100);
  assert.deepEqual(page.frames.map(frame => frame.event), ['fleet_events', 'fleet_failed']);
  assert.deepEqual(numbers(page.frames), [2]);
  assert.match(page.frames[1]!.data.reason!, /ENOSPC/);
  assert.ok(page.ended);
  t.mock.timers.tick(60_000); // Page.write refuses a ping after the end
});

test('events that can no longer be read end the stream with a reason, not with an exception', async t => {
  const dir = path.join(tempDir('fleet-sse-'), 'm-1');
  await (await logOf(t, 2_500, dir)).close();
  const again = openMissionLog(dir, 'm-1');
  t.after(() => again.close());
  rmSync(path.join(dir, 'events', 'events-0000000001.jsonl'));
  const page = follow(t, again, 0);
  assert.deepEqual(page.frames.map(frame => frame.event), ['fleet_failed']);
  assert.ok(page.ended);
});

test('closing the log sends the rest and ends the stream, so that the page connects to the log that follows', async t => {
  stopTime(t);
  const log = await logOf(t, 1);
  const page = follow(t, log, 1);
  log.append(mark(1));
  await log.close();
  t.mock.timers.tick(100);
  assert.deepEqual([page.frames.map(frame => frame.event), numbers(page.frames), page.ended], [['fleet_events'], [2], true]);
});

test('a quiet stream is kept open by pings, a page that is gone costs nothing more, and one that is stuck is cut off', async t => {
  stopTime(t);
  const log = await logOf(t, 1);
  const subscribe = log.subscribe.bind(log);
  let readers = 0;
  t.mock.method(log, 'subscribe', (wake: () => void) => {
    const leave = subscribe(wake);
    readers++;
    return () => { leave(); readers--; };
  });
  const quiet = follow(t, log, 1);
  const stuck = follow(t, log, 1);
  stuck.reading = false;
  await log.commit(mark(1));
  t.mock.timers.tick(100);
  quiet.take();
  t.mock.timers.tick(45_000);
  assert.equal(quiet.text, ': ping\n\n'.repeat(3));
  assert.ok(!stuck.destroyed);
  t.mock.timers.tick(30_000);
  assert.ok(stuck.destroyed);

  quiet.destroy();
  await log.commit(mark(2));
  t.mock.timers.tick(60_000); // Page.write refuses anything after the end
  assert.equal(readers, 0, 'the log forgets them');
});

test('a window that is asleep when its stream ends is cut off, so that the mission does not stay in use because of it', async t => {
  stopTime(t);
  const log = await logOf(t, 1);
  const page = follow(t, log, 1);
  let gone = false;
  page.once('close', () => { gone = true; });
  page.end = () => { page.ended = true; }; // nobody takes it
  page.reading = false;
  await log.close();
  t.mock.timers.tick(100);
  assert.ok(page.ended && !gone);
  t.mock.timers.tick(90_000);
  assert.ok(gone);
});

test('over a real connection: a page that stops reading does not fill the memory, and later gets everything', { timeout: 20_000 }, async t => {
  const log = await logOf(t, 1);
  let response: ServerResponse | undefined;
  const server = http.createServer((_request, res) => { response = res; streamFleet(res, log, 1); });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const request = http.get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port });
  const [incoming] = await once(request, 'response') as [http.IncomingMessage];
  incoming.pause();
  const pad = 'x'.repeat(10_000);
  let highest = 0;
  for (let round = 0; round < 30; round++) {
    await log.commit(...Array.from({ length: 100 }, (_, index): FleetEventInput => ({ type: 'term.added', by: 'program', data: { term: `t${index}`, meaning: pad, agentId: 'a1' } })));
    highest = Math.max(highest, response!.writableLength);
  }
  assert.ok(highest < 1024 * 1024, `${highest} bytes were held for a page that does not read; 30 MB were recorded`);

  await log.close(); // ends the stream, but not before the page has everything
  const parts: string[] = [];
  for await (const part of incoming.setEncoding('utf8')) parts.push(part as string);
  assert.deepEqual(numbers(framesOf(parts.join(''))), range(2, 3_001));
});
