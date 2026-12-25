// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MissionState } from '../../../src/fleet/types';
import { install } from './fleet';
import { MockEventSource, mockFetch } from './router';

const MISSION = '/api/fleet/missions/example-roomdesk';
/** The demo answers after a moment, like a server. */
const ask = async (path: string, init?: RequestInit): Promise<Response> => {
  const answer = mockFetch(path, init);
  await vi.advanceTimersByTimeAsync(1_000);
  return answer;
};
const mission = async () => (await (await ask(MISSION)).json() as { state: MissionState }).state;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('plays the example to its end, and the visitor can bring the changes in', async () => {
  install();
  const stream = new MockEventSource('/api/fleet/stream?since=0');
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  const { status, tickets } = await mission();
  expect(status).toBe('finished');
  const final = Object.values(tickets).find(ticket => ticket.kind === 'final')!;
  expect(final.answer).toBeNull();

  expect((await ask(`${MISSION}/tickets/${final.id}`, { method: 'POST', body: JSON.stringify({ answer: 'promote' }) })).ok).toBe(true);
  const after = await mission();
  expect(after.promoted!.commit).toBe(after.workspace!.tip);
  expect(after.tickets[final.id]).toMatchObject({ answer: 'promote', answeredBy: 'owner' });
  stream.close();
});
