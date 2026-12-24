import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { fleetApi } from './fleet-api';

const answer = vi.fn();
beforeEach(() => {
  answer.mockReset().mockImplementation(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', answer);
});
afterEach(() => { vi.unstubAllGlobals(); });

const sent = () => {
  const [url, options] = answer.mock.calls.at(-1)! as [string, RequestInit | undefined];
  return { url, method: options?.method ?? 'GET', body: options?.body ? JSON.parse(String(options.body)) as unknown : undefined };
};

describe('calls of the fleet page', () => {
  it('put ids into the path, never as they are', async () => {
    await fleetApi.agent('m 1', 'a/2');
    expect(sent()).toMatchObject({ url: '/api/fleet/missions/m%201/agents/a%2F2', method: 'GET' });
    expect(fleetApi.streamUrl('m&1', 12)).toBe('/api/fleet/stream?mission=m%261&since=12');
    expect(fleetApi.receiptUrl('m1', 'c1-r')).toBe('/api/fleet/missions/m1/receipts/c1-r');
  });

  it('ask for the setup of a project only when there is one', async () => {
    await fleetApi.setup(null);
    expect(sent().url).toBe('/api/fleet/setup');
    await fleetApi.setup('room desk');
    expect(sent().url).toBe('/api/fleet/setup?workspace=room%20desk');
  });

  it('send orders with exactly the fields the server takes', async () => {
    await fleetApi.control('m1', 'pause');
    expect(sent()).toEqual({ url: '/api/fleet/missions/m1/control', method: 'POST', body: { action: 'pause' } });
    await fleetApi.control('m1', 'stop', 'a7');
    expect(sent().body).toEqual({ action: 'stop', agentId: 'a7' });
    await fleetApi.say('m1', 'a7', 'Please hurry');
    expect(sent()).toMatchObject({ url: '/api/fleet/missions/m1/messages', body: { to: 'a7', text: 'Please hurry' } });
    await fleetApi.addRule('m1', 'No new packages', null);
    expect(sent()).toMatchObject({ url: '/api/fleet/missions/m1/rules', body: { text: 'No new packages', scope: null } });
    await fleetApi.resumeRunner('m1', 'api|openai');
    expect(sent()).toEqual({ url: '/api/fleet/missions/m1/runners/resume', method: 'POST', body: { key: 'api|openai' } });
    await fleetApi.takeBack('m1', 'c3');
    expect(sent()).toMatchObject({ url: '/api/fleet/missions/m1/candidates/c3/take-back', method: 'POST' });
  });

  it('give long texts back as they are, and the reason when there is none', async () => {
    answer.mockResolvedValueOnce(new Response('# Brief\n{"not": "parsed"}'));
    expect(await fleetApi.blob('m1', 'brief-a1')).toBe('# Brief\n{"not": "parsed"}');
    answer.mockResolvedValueOnce(new Response('{"error":"没有这段文字"}', { status: 404 }));
    const failure = await fleetApi.blob('m1', 'gone').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ message: '没有这段文字', status: 404 });
  });
});
