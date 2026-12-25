import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEvent, emptyMission } from '../../../../src/fleet/state';
import { FLEET_UPDATED, type FleetEvent, type MissionSnapshot, type MissionState } from '../../lib/fleet-api';
import { makeMission } from './fixture';
import { UNREACHABLE } from './trouble';
import { connectMission, createFleetStore, type EventStream, type FleetChange } from './fleetStore';

const events = makeMission({ agents: 150, seed: 4, language: 'zh', progress: 1 });
const after = (count: number): MissionState => {
  const state = emptyMission('example');
  for (const event of events.slice(0, count)) applyEvent(state, event);
  return state;
};
const snapshot = (count: number): MissionSnapshot => ({ state: after(count), seq: count });

function freeze(value: unknown): void {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
  Object.freeze(value);
  Object.values(value).forEach(freeze);
}

describe('the store', () => {
  // A frozen object throws when it is written to. So this also proves that the copies cover whatever the reducer touches.
  it('never changes a view that it has handed out, and ends where the reducer alone would', () => {
    const store = createFleetStore();
    store.load({ state: emptyMission('example'), seq: 0 });
    for (let from = 0; from < events.length; from += 7) {
      freeze(store.get().mission);
      expect(store.apply(events.slice(from, from + 7))).toBe(true);
    }
    expect(store.get().mission).toEqual(after(events.length));
    expect(store.get().seq).toBe(events.length);
  });

  it('does not touch the lead of an old view when the reader is paid', () => {
    const at = events.findIndex(event => event.type === 'reading.ended');
    const store = createFleetStore();
    store.load(snapshot(at));
    const before = store.get().mission!;
    freeze(before);
    store.apply([events[at]!]);
    const lead = before.order[0]!;
    expect(store.get().mission!.agents[lead]!.given.tokens).toBeGreaterThan(before.agents[lead]!.given.tokens);
    expect(store.get().mission).toEqual(after(at + 1));
  });

  it('names every agent whose record changed, and keeps the others as they are', () => {
    const store = createFleetStore();
    store.load(snapshot(800));
    const heard: FleetChange[] = [];
    store.subscribe(change => heard.push(change));
    for (let from = 800; from < 1_200; from += 10) {
      const before = store.get().mission!;
      store.apply(events.slice(from, from + 10));
      const now = store.get().mission!;
      const changed = heard.at(-1)!.agents!;
      for (const id of now.order) if (now.agents[id] !== before.agents[id]) expect(changed.has(id)).toBe(true);
      expect(changed.size).toBeLessThan(now.order.length);
    }
  });

  it('skips what it has and asks for a snapshot when something is missing', () => {
    const store = createFleetStore();
    expect(store.apply(events.slice(0, 1))).toBe(false);
    store.load(snapshot(100));
    const view = store.get();
    expect(store.apply(events.slice(50, 100))).toBe(true);
    expect(store.get()).toBe(view);
    expect(store.apply(events.slice(101, 103))).toBe(false);
    expect(store.get()).toBe(view);
    expect(store.apply(events.slice(90, 103))).toBe(true);
    expect(store.get().seq).toBe(103);
  });

  it('has every mark drawn again when the mission stops or goes on', () => {
    const store = createFleetStore();
    store.load(snapshot(300));
    const heard: FleetChange[] = [];
    store.subscribe(change => heard.push(change));
    store.apply([{ type: 'mission.status', by: 'program', at: events[300]!.at, seq: 301, data: { status: 'interrupted', why: null } }]);
    expect(heard.at(-1)!.agents).toBeNull();
  });

  it('tells the painter when an alert or a question of an agent opens and ends', () => {
    const store = createFleetStore();
    store.load(snapshot(300));
    const base = store.get().seq;
    const say = (offset: number, body: Pick<FleetEvent, 'type' | 'data'>) => ({ by: 'program', at: events[300]!.at, seq: base + offset, ...body }) as FleetEvent;
    const heard: FleetChange[] = [];
    store.subscribe(change => heard.push(change));
    store.apply([
      say(1, { type: 'alert.raised', data: { id: 'x1', kind: 'jargon', level: 'act', agentIds: ['a7'], args: {}, cause: [], key: 'x1', by: 'program', quote: null } }),
      say(2, { type: 'ticket.opened', data: { id: 'x2', kind: 'question', agentId: 'a8', question: '', options: [], ifNoAnswer: null, until: null, blocking: false, about: null } }),
    ]);
    expect(store.get().flagged.get('a7')).toBe('act');
    expect(store.get().asking.has('a8')).toBe(true);
    expect(heard.at(-1)!.agents!.has('a7')).toBe(true);
    store.apply([say(3, { type: 'alert.closed', data: { id: 'x1' } }), say(4, { type: 'ticket.answered', data: { id: 'x2', answer: '', by: 'owner' } })]);
    expect(store.get().flagged.has('a7')).toBe(false);
    expect(store.get().asking.has('a8')).toBe(false);
    expect([...heard.at(-1)!.agents!]).toEqual(expect.arrayContaining(['a7', 'a8']));
  });
});

describe('the connection', () => {
  class Stream implements EventStream {
    onopen: EventStream['onopen'] = null;
    onerror: EventStream['onerror'] = null;
    closed = false;
    private readonly listeners = new Map<string, (event: MessageEvent<string>) => void>();
    constructor(readonly url: string) { streams.push(this); }
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void) { this.listeners.set(type, listener); }
    close() { this.closed = true; }
    send(type: string, data: unknown) { this.listeners.get(type)!({ data: JSON.stringify(data) } as MessageEvent<string>); }
  }
  let streams: Stream[];
  let loaded: number;
  const connect = (load = async () => { loaded += 1; return snapshot(100); }) => {
    const store = createFleetStore();
    return { store, close: connectMission(store, 'example', { load, open: url => new Stream(url) }) };
  };
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
    streams = [];
    loaded = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('follows from the snapshot and applies what comes close together at once', async () => {
    const { store, close } = connect();
    await settle();
    expect(streams[0]!.url).toBe('/api/fleet/stream?mission=example&since=100');
    streams[0]!.onopen!(new Event('open'));
    expect(store.get().connection).toBe('live');
    let changes = 0;
    store.subscribe(() => { changes += 1; });
    streams[0]!.send('fleet_events', { events: events.slice(100, 110) });
    streams[0]!.send('fleet_events', { events: events.slice(110, 120) });
    expect(store.get().seq).toBe(100);
    await settle(100);
    expect(store.get().seq).toBe(120);
    expect(changes).toBe(1);
    close();
    expect(streams[0]!.closed).toBe(true);
  });

  it('loads again after a gap, after a reset and after a broken line, and keeps the picture meanwhile', async () => {
    const { store, close } = connect();
    await settle();
    streams[0]!.send('fleet_events', { events: events.slice(105, 110) });
    await settle(101);
    expect(loaded).toBe(2);
    streams[1]!.send('fleet_reset', { seq: 400 });
    await settle();
    expect(loaded).toBe(3);
    streams[2]!.onerror!(new Event('error'));
    expect(store.get().connection).toBe('recovering');
    expect(store.get().mission).not.toBeNull();
    await settle(2_500);
    expect(loaded).toBe(4);
    expect(streams.map(stream => stream.closed)).toEqual([true, true, true, false]);
    close();
  });

  it('has its own name for a program that is not there, whatever the browser calls it', async () => {
    const { store, close } = connect(async () => { throw new TypeError('Failed to fetch'); });
    await settle();
    expect(store.get()).toMatchObject({ connection: 'offline', problem: UNREACHABLE });
    close();
  });

  it('says why when the server cannot answer, and tries again', async () => {
    let answers = 0;
    const { store, close } = connect(async () => {
      answers += 1;
      if (answers === 1) throw new Error('没有这个任务');
      return snapshot(100);
    });
    await settle();
    expect(store.get()).toMatchObject({ connection: 'offline', problem: '没有这个任务' });
    await settle(2_500);
    streams[0]!.onopen!(new Event('open'));
    expect(store.get()).toMatchObject({ connection: 'live', problem: null });
    close();
  });

  it('keeps what came before the record failed, says why, and comes back by itself', async () => {
    const { store, close } = connect();
    await settle();
    streams[0]!.onopen!(new Event('open'));
    streams[0]!.send('fleet_events', { events: events.slice(100, 105) });
    streams[0]!.send('fleet_failed', { reason: '日志写不进去' });
    expect(store.get()).toMatchObject({ seq: 105, connection: 'offline', problem: '日志写不进去' });
    expect(streams[0]!.closed).toBe(true);
    // Still broken: the words stay, and nothing flickers.
    await settle(2_500);
    streams[1]!.onopen!(new Event('open'));
    expect(store.get()).toMatchObject({ connection: 'offline', problem: '日志写不进去' });
    streams[1]!.send('fleet_failed', { reason: '日志写不进去' });
    await settle(2_500);
    streams[2]!.onopen!(new Event('open'));
    await settle(300);
    expect(store.get()).toMatchObject({ connection: 'live', problem: null });
    close();
  });

  it('gives its connection back while nobody sees the page, and is up to date as soon as somebody does', async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const turnTo = async (state: DocumentVisibilityState) => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')); await settle(); };
    const store = createFleetStore();
    let have = 100;
    const close = connectMission(store, 'example', { load: async () => snapshot(have), open: url => new Stream(url), page });
    await settle();
    await turnTo('hidden');
    expect(streams.map(stream => stream.closed)).toEqual([true]);
    have = 120;
    await turnTo('visible');
    expect([store.get().seq, streams.map(stream => stream.closed)]).toEqual([120, [true, false]]);
    // Looked at twice before the first answer is there: still one connection.
    page.visibilityState = 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    await turnTo('visible');
    page.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(streams.filter(stream => !stream.closed)).toHaveLength(1);
    close();
    await turnTo('visible');
    expect(streams.filter(stream => !stream.closed)).toEqual([]);
  });

  it('shows a mission that was opened behind another page, but does not listen there', async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState });
    const store = createFleetStore();
    const close = connectMission(store, 'example', { load: async () => snapshot(100), open: url => new Stream(url), page });
    await settle();
    expect([store.get().seq, streams.length]).toEqual([100, 0]);
    close();
  });

  it('opens nothing after it was closed', async () => {
    const { close } = connect();
    close();
    await settle(10_000);
    expect(streams).toEqual([]);
  });

  it('lets the side bar count again when a question or an alert changed', async () => {
    const index = events.findIndex(event => event.type === 'ticket.opened');
    let updates = 0;
    window.addEventListener(FLEET_UPDATED, () => { updates += 1; });
    const { close } = connect(async () => snapshot(index));
    await settle();
    streams[0]!.send('fleet_events', { events: events.slice(index, index + 1) });
    await settle(100);
    expect(updates).toBe(1);
    close();
  });
});
