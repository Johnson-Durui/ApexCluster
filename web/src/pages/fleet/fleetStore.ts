// One open mission: the snapshot from the server, then the events of its stream, applied with the same reducer as on the
// server. The reducer changes the state in place; the store hands it copies of exactly the parts it may touch. So every
// view is a value of its own, what did not change keeps its identity, and the painter hears which agents changed.
import { useSyncExternalStore } from 'react';
import { applyEvent } from '../../../../src/fleet/state';
import { FLEET_UPDATED, fleetApi, type AgentRow, type AlertLevel, type FleetEvent, type MissionSnapshot, type MissionState } from '../../lib/fleet-api';
import type { ConnState } from '../../components/shell/TopBar';
import { askingOf, flaggedOf } from './fleetModel';
import { troubleOf } from './trouble';

export interface FleetView {
  mission: MissionState | null;
  /** Number of the last event in `mission`. */
  seq: number;
  connection: ConnState;
  /** Why nothing new comes in, in the words of the server. */
  problem: string | null;
  /** Agents that wait for an answer of the person. */
  asking: ReadonlySet<string>;
  /** Agents with an open alert that is more than a note. */
  flagged: ReadonlyMap<string, AlertLevel>;
}
export interface FleetChange {
  /** Agents whose record changed; null: everything may have changed. */
  agents: ReadonlySet<string> | null;
  /** The new events, empty for a snapshot. */
  events: readonly FleetEvent[];
}
export interface FleetStore {
  get(): FleetView;
  /** Called after every change. React components use useFleet. */
  subscribe(listener: (change: FleetChange) => void): () => void;
  load(snapshot: MissionSnapshot): void;
  /** Events in order. Old ones are skipped; false: some are missing and a new snapshot is needed. */
  apply(events: readonly FleetEvent[]): boolean;
  setConnection(connection: ConnState, problem?: string | null): void;
}

const EMPTY: FleetView = { mission: null, seq: 0, connection: 'connecting', problem: null, asking: new Set(), flagged: new Map() };

export function createFleetStore(): FleetStore {
  let view = EMPTY;
  const listeners = new Set<(change: FleetChange) => void>();
  const publish = (next: FleetView, change: FleetChange) => {
    view = next;
    for (const listener of [...listeners]) listener(change);
  };
  return {
    get: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load({ state, seq }) {
      publish({ ...view, mission: state, seq, asking: askingOf(state), flagged: flaggedOf(state.alerts) }, { agents: null, events: [] });
    },
    apply(events) {
      const fresh = events.filter(event => event.seq > view.seq);
      if (!fresh.length) return true;
      if (!view.mission || fresh.some((event, index) => event.seq !== view.seq + index + 1)) return false;
      const { mission, touched } = applyBatch(view.mission, fresh);
      const asking = mission.tickets === view.mission.tickets && mission.candidates === view.mission.candidates ? view.asking : askingOf(mission);
      const flagged = mission.alerts === view.mission.alerts ? view.flagged : flaggedOf(mission.alerts);
      for (const id of [...asking, ...view.asking]) if (asking.has(id) !== view.asking.has(id)) touched.add(id);
      for (const id of [...flagged.keys(), ...view.flagged.keys()]) if (flagged.get(id) !== view.flagged.get(id)) touched.add(id);
      // The marks also say whether the mission goes on at all.
      const agents = mission.status === view.mission.status ? touched : null;
      publish({ ...view, mission, seq: fresh[fresh.length - 1]!.seq, asking, flagged }, { agents, events: fresh });
      return true;
    },
    setConnection(connection, problem = null) {
      if (view.connection === connection && view.problem === problem) return;
      publish({ ...view, connection, problem }, { agents: new Set(), events: [] });
    },
  };
}

/** The present view; the component renders again after every batch. */
export const useFleet = (store: FleetStore): FleetView => useSyncExternalStore(store.subscribe, store.get, store.get);

/** One level deep: rows hold lists and small records, and nothing below those is ever changed. */
const copy = <T extends object>(value: T): T => {
  if (Array.isArray(value)) return value.slice() as T;
  const next = { ...value };
  for (const [key, part] of Object.entries(next)) if (part && typeof part === 'object') (next as Record<string, unknown>)[key] = Array.isArray(part) ? part.slice() : { ...part };
  return next;
};
const copyRows = <T extends object>(rows: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, copy(row)]));

/** The agents whose record an event may change. The reducer also settles budgets with everybody above them. */
function concerned(mission: MissionState, event: FleetEvent): (string | null | undefined)[] {
  // What the reader cost comes out of what the lead still has.
  if (event.type === 'mission.limits' || event.type === 'reading.ended') return [mission.order[0]];
  if (event.type === 'candidate.state') return [mission.candidates[event.data.id]?.agentId];
  const data = event.data as { id?: string; agentId?: string; parentId?: string | null; from?: string; to?: string };
  return [data.id, data.agentId, data.parentId, data.from, data.to];
}

export function applyBatch(before: MissionState, events: readonly FleetEvent[]): { mission: MissionState; touched: Set<string> } {
  const mission: MissionState = {
    ...before, agents: { ...before.agents }, order: before.order.slice(), messages: before.messages.map(message => ({ ...message })),
    totals: { ...before.totals }, next: { ...before.next }, pauses: { ...before.pauses }, terms: { ...before.terms },
  };
  const touched = new Set<string>();
  const own = (id: string | null | undefined) => {
    for (let row: AgentRow | undefined = mission.agents[id ?? '']; row && !touched.has(row.id); row = mission.agents[row.parentId ?? '']) {
      mission.agents[row.id] = copy(row);
      touched.add(row.id);
    }
  };
  const has = (prefix: string) => events.some(event => event.type.startsWith(prefix));
  if (has('board.')) mission.board = before.board.slice();
  if (has('refusal.')) mission.refusals = before.refusals.slice();
  if (has('rule.')) mission.rules = copyRows(before.rules);
  if (has('alert.')) mission.alerts = copyRows(before.alerts);
  if (has('ticket.')) mission.tickets = copyRows(before.tickets);
  if (has('candidate.')) mission.candidates = copyRows(before.candidates);
  for (const event of events) {
    concerned(mission, event).forEach(own);
    applyEvent(mission, event);
    if (event.type === 'agent.created') touched.add(event.data.id);
  }
  return { mission, touched };
}

/** The part of EventSource that is used here. */
export interface EventStream {
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
}
export interface ConnectOptions {
  load?(id: string): Promise<MissionSnapshot>;
  open?(url: string): EventStream;
  /** Says whether anybody can see this page. */
  page?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
}
/** Events that come close together are applied together, so that a busy mission does not render for each of them. */
const BATCH_MS = 100;
const RETRY_MS = 2_500;
/** A record that cannot be read says so right after the stream has opened. Until then the old trouble stays on the page. */
const SOUND_MS = 300;

/**
 * Fills the store with a mission and keeps it up to date. Returns the teardown.
 *
 * A browser keeps at most six connections to one address, all its tabs together. Six pages that listen would leave none for
 * an order such as "Stop". So a page that nobody sees gives its connection back, and loads the mission again when it is seen.
 */
export function connectMission(store: FleetStore, id: string, { load = missionId => fleetApi.mission(missionId), open = url => new EventSource(url), page = globalThis.document }: ConnectOptions = {}): () => void {
  let closed = false;
  /** The record could not be written or read when it was last looked at. */
  let failed = false;
  let sound: ReturnType<typeof setTimeout> | undefined;
  let source: EventStream | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let flush: ReturnType<typeof setTimeout> | undefined;
  let queue: FleetEvent[] = [];

  const drop = () => {
    source?.close();
    source = null;
    clearTimeout(flush);
    clearTimeout(sound);
    flush = undefined;
    queue = [];
  };
  const hidden = () => page?.visibilityState === 'hidden';
  const again = (delay: number) => {
    drop();
    clearTimeout(retry);
    if (!closed) retry = setTimeout(() => void begin(), delay);
  };
  const take = () => {
    clearTimeout(flush);
    flush = undefined;
    const events = queue;
    queue = [];
    if (!store.apply(events)) again(0);
    else if (events.some(event => event.type.startsWith('ticket.') || event.type.startsWith('alert.'))) window.dispatchEvent(new Event(FLEET_UPDATED));
  };
  /** A page that is looked at again begins anew, also while the last beginning still waits for its answer. */
  let turn = 0;
  const begin = async () => {
    const mine = ++turn;
    try {
      const snapshot = await load(id);
      if (closed || mine !== turn) return;
      store.load(snapshot);
    } catch (cause) {
      if (closed || mine !== turn) return;
      store.setConnection('offline', troubleOf(cause));
      again(RETRY_MS);
      return;
    }
    if (hidden()) return;
    const current = open(fleetApi.streamUrl(id, store.get().seq));
    source = current;
    const live = () => {
      if (source !== current) return;
      failed = false;
      store.setConnection('live');
    };
    current.onopen = () => { if (failed) sound = setTimeout(live, SOUND_MS); else live(); };
    current.onerror = () => {
      if (source !== current) return;
      store.setConnection('recovering');
      again(RETRY_MS);
    };
    current.addEventListener('fleet_events', raw => {
      if (source !== current) return;
      queue.push(...(JSON.parse(raw.data) as { events: FleetEvent[] }).events);
      flush ??= setTimeout(take, BATCH_MS);
    });
    current.addEventListener('fleet_reset', () => { if (source === current) again(0); });
    current.addEventListener('fleet_failed', raw => {
      if (source !== current) return;
      // What came before the end still counts. And the mission may go on in another window, so this one looks again.
      take();
      again(RETRY_MS);
      failed = true;
      store.setConnection('offline', (JSON.parse(raw.data) as { reason: string }).reason);
    });
  };
  const seen = () => {
    if (!hidden()) again(0);
    else if (source) drop();
  };
  page?.addEventListener('visibilitychange', seen);
  store.setConnection('connecting');
  void begin();
  return () => {
    closed = true;
    page?.removeEventListener('visibilitychange', seen);
    drop();
    clearTimeout(retry);
  };
}
