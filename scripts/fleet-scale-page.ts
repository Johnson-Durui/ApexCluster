/**
 * The page of one mission as a process of its own, so that its work is not counted as work of the server. It loads the
 * state, follows the stream and applies every event with the same code as the real page, only without drawing.
 * Started by fleet-scale.ts with the address of the mission; it reports when it is told to end.
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { applyEvent, emptyMission } from '../src/fleet/state.js';
import type { FleetEvent, MissionState } from '../src/fleet/types.js';

export interface PageReport {
  /** The state over HTTP at the end: size, time until it is here, time to read it. */
  snapshot: { MB: number; fetchMs: number; parseMs: number };
  stream: { events: number; frames: number; resets: number; ms: number; longestFrameMs: number };
  /** The same mission from its first event on. */
  replay: { events: number; ms: number };
}
interface Snapshot { state: MissionState; seq: number }

const [site, id] = process.argv.slice(2) as [string, string];
const stream: PageReport['stream'] = { events: 0, frames: 0, resets: 0, ms: 0, longestFrameMs: 0 };
let current: Snapshot;
let over = false;

async function load(): Promise<PageReport['snapshot']> {
  const began = performance.now();
  const response = await fetch(`${site}/missions/${id}`);
  const text = await response.text();
  const fetched = performance.now();
  assert.equal(response.status, 200, text.slice(0, 500));
  current = JSON.parse(text) as Snapshot;
  return { MB: Buffer.byteLength(text) / 2 ** 20, fetchMs: fetched - began, parseMs: performance.now() - fetched };
}

function take(frame: string): 'reset' | undefined {
  const data = /^data: (.*)$/m.exec(frame)?.[1];
  if (!data) return;
  if (frame.includes('event: fleet_reset')) return 'reset';
  const began = performance.now();
  const { events } = JSON.parse(data) as { events: FleetEvent[] };
  for (const event of events) {
    assert.equal(event.seq, current.seq + 1, 'the stream has a hole');
    applyEvent(current.state, event);
    current.seq = event.seq;
  }
  const ms = performance.now() - began;
  stream.events += events.length;
  stream.frames += 1;
  stream.ms += ms;
  stream.longestFrameMs = Math.max(stream.longestFrameMs, ms);
}

/** Until the server closes the stream or says that the state has to be loaded again. */
async function follow(): Promise<void> {
  const page = new AbortController();
  const response = await fetch(`${site}/stream?mission=${id}&since=${current.seq}`, { signal: page.signal });
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of response.body!) {
    text += decoder.decode(chunk as Uint8Array, { stream: true });
    const frames = text.split('\n\n');
    text = frames.pop()!;
    if (frames.some(frame => take(frame) === 'reset')) {
      stream.resets += 1;
      page.abort();
      return;
    }
  }
}

async function replay(): Promise<PageReport['replay']> {
  const state = emptyMission(id);
  let ms = 0;
  let next = 0;
  for (let hasMore = true; hasMore;) {
    const text = await (await fetch(`${site}/missions/${id}/events?since=${next}&limit=500`)).text();
    const began = performance.now();
    const page = JSON.parse(text) as { items: FleetEvent[]; next: number; hasMore: boolean };
    for (const event of page.items) applyEvent(state, event);
    ms += performance.now() - began;
    ({ next, hasMore } = page);
  }
  return { events: next, ms };
}

/** The mission is over: what the page has made of the stream must be what the server has. */
async function report(last: number): Promise<PageReport> {
  while (current.seq < last) await pause(20);
  const followed = current;
  const snapshot = await load();
  assert.deepEqual(followed, current, 'the stream adds up to another state');
  return { snapshot, stream, replay: await replay() };
}

process.once('message', last => {
  over = true;
  void report(last as number).then(result => process.send!(result, () => process.exit(0)));
});
await load();
process.send!('ready');
while (!over) {
  await follow().catch(broken => { if (broken instanceof assert.AssertionError) throw broken; });
  // The server ends the stream when the program is started again in the middle of the run.
  if (!over) await load().catch(() => pause(200));
}
