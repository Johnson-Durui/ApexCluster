/** /api/fleet behind the real server, on a port of its own. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { createFleetHttp } from '../src/fleet/http.js';
import type { FleetEvent, MissionState } from '../src/fleet/types.js';
import { createApp } from '../src/server/app.js';
import { keepIdleOpen, makeHarness } from './helpers.js';

export interface Snapshot { state: MissionState; seq: number }
export type Site = Awaited<ReturnType<typeof serve>>;

export async function serve(t: TestContext, fleetHttp: ReturnType<typeof createFleetHttp>) {
  const { config, orch, bus, dir } = makeHarness();
  let handler: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>;
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  keepIdleOpen(server);
  config.port = (server.address() as { port: number }).port;
  const token = randomUUID();
  handler = createApp({ config, orchestrator: orch, bus, token, staticDir: path.join(dir, 'static'), fleetHttp });
  const close = async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  };
  t.after(close);
  const request = (url: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${config.port}/api${url}`, init);
  const post = (url: string, body?: unknown, headers: Record<string, string> = {}) => request(`/fleet${url}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-workbench-token': token, ...headers }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const get = async <T>(url: string): Promise<T> => {
    const response = await request(`/fleet${url}`);
    assert.equal(response.status, 200, `${url}: ${await response.clone().text()}`);
    return await response.json() as T;
  };
  /** The answer must have this status; its error text is returned. */
  const refusal = async (status: number, answer: Promise<Response>): Promise<string> => {
    const response = await answer;
    const text = await response.text();
    assert.equal(response.status, status, text);
    return (JSON.parse(text) as { error: string }).error;
  };
  /** Asks again until the mission looks like this. */
  const until = async (id: string, what: string, done: (state: MissionState) => unknown, patienceMs = 150_000): Promise<MissionState> => {
    const end = Date.now() + patienceMs;
    for (;;) {
      const { state } = await get<Snapshot>(`/missions/${id}`);
      if (done(state)) return state;
      if (Date.now() > end) throw new Error(`It never happened: ${what}\n${outline(state)}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  /** All events of a mission, page by page. */
  const events = async (id: string): Promise<FleetEvent[]> => {
    const all: FleetEvent[] = [];
    for (let since = 0, more = true; more;) {
      const page = await get<{ items: FleetEvent[]; next: number; hasMore: boolean }>(`/missions/${id}/events?since=${since}&limit=100`);
      all.push(...page.items);
      since = page.next;
      more = page.hasMore;
    }
    return all;
  };
  return { request, post, get, refusal, until, events, close };
}

/** Where a mission stands, for the message of a test that failed. */
export function outline(state: MissionState): string {
  return [
    `${state.status} ${state.why ?? ''}`,
    ...state.order.map(id => state.agents[id]!).map(row => `${row.id} ${row.place} ${row.role} "${row.title}" ${row.status} ${row.wait?.for ?? ''} ${row.why ?? ''} steps ${row.steps}`),
    ...Object.values(state.candidates).map(row => `${row.id} ${row.agentId} "${row.title}" ${row.state} ${row.why ?? ''} ${row.verdict ?? ''}`),
    ...Object.values(state.tickets).map(row => `${row.id} ${row.kind} ${row.agentId ?? ''} "${row.question.slice(0, 200)}" -> ${row.answer ?? 'open'}`),
    ...Object.values(state.alerts).map(row => `${row.id} ${row.kind} ${row.level} ${JSON.stringify(row.args)}`),
    ...state.refusals.map(row => `${row.id} ${row.agentId} ${row.op} ${row.target}: ${row.text}`),
  ].join('\n');
}
