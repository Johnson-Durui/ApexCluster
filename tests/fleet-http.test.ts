/** /api/fleet behind the real server: what the page may send, what comes back, and one whole mission with prepared answers. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { AgentView } from '../src/fleet/agent-view.js';
import { assembleFleet, type FleetOptions } from '../src/fleet/assemble.js';
import { createFleetHttp } from '../src/fleet/http.js';
import { quietStep, type StepOutput } from '../src/fleet/output.js';
import { ScriptedRunner } from '../src/fleet/runners/scripted.js';
import type { FleetEvent, MissionState, MissionSummary } from '../src/fleet/types.js';
import { fleetKit, order, profile, PROJECT, RECEIPT, seat, type FleetKit } from './fleet-service-kit.js';
import { serve, type Site, type Snapshot } from './fleet-site.js';
import { makeHarness, tempDir } from './helpers.js';

async function withFakes(t: TestContext): Promise<Site & { kit: FleetKit; begin(patch?: Parameters<typeof order>[0]): Promise<Snapshot> }> {
  const kit = fleetKit();
  const site = await serve(t, createFleetHttp({ fleet: kit.service }));
  t.after(() => kit.service.shutdown());
  return {
    ...site, kit,
    begin: async patch => {
      const response = await site.post('/missions', order(patch));
      assert.equal(response.status, 201, await response.clone().text());
      return await response.json() as Snapshot;
    },
  };
}

test('only the page itself may change something, and wrong requests are told apart', async t => {
  const { request, post, refusal, kit } = await withFakes(t);
  await refusal(403, post('/missions', order(), { 'x-workbench-token': '' }));
  await refusal(404, request('/fleet/nothing'));
  await refusal(405, request('/fleet/halt'));
  await refusal(400, post('/missions', '{'));
  assert.match(await refusal(400, post('/missions', { ...order(), title: ' ' })), /title/);
  assert.match(await refusal(400, post('/missions', { ...order(), surprise: 1 })), /surprise/);
  assert.match(await refusal(400, post('/missions', { ...order(), limits: { agents: 1_000_000 } })), /limits\.agents/);
  assert.match(await refusal(400, post('/missions', order({ profile: profile(seat('claude-code', 'claude')) }))), /费用/);
  await refusal(404, request('/fleet/missions/m-20260101-00000000'));
  await refusal(404, request('/fleet/missions/..%2f..%2fsecrets'));
  assert.equal(existsSync(kit.root), false);
});

test('a mission is ordered once, listed, and read in pages', async t => {
  const { get, post, request, refusal } = await withFakes(t);
  const input = order({ workspaceId: PROJECT.id, checks: ['npm test'] });
  const made = await (await post('/missions', input)).json() as Snapshot;
  const { id } = made.state;
  assert.equal((await (await post('/missions', input)).json() as Snapshot).state.id, id);

  const { missions } = await get<{ missions: MissionSummary[] }>('');
  assert.deepEqual(missions.map(item => [item.id, item.status, item.simulated]), [[id, 'running', true]]);
  assert.deepEqual(await get('/summary'), { running: 1, tickets: 0, alerts: 0 });
  assert.equal((await get<{ git: boolean }>(`/setup?workspace=${PROJECT.id}`)).git, true);
  await refusal(404, request('/fleet/setup?workspace=gone'));
  assert.deepEqual(Object.keys(await get<object>('/selftest')).sort(), ['checkedEvents', 'falseAlarms', 'planted']);

  const first = await get<{ items: FleetEvent[]; next: number; hasMore: boolean }>(`/missions/${id}/events?since=0&limit=1`);
  assert.deepEqual([first.items.map(item => item.type), first.next, first.hasMore], [['mission.created'], 1, true]);
  const rest = await get<{ items: FleetEvent[]; hasMore: boolean }>(`/missions/${id}/events?since=${first.next}`);
  assert.deepEqual([rest.items.at(-1)?.seq, rest.hasMore], [made.seq, false]);
  await refusal(400, request(`/fleet/missions/${id}/events?since=-1`));
  await refusal(400, request(`/fleet/missions/${id}/events?limit=501`));
});

test('texts come as plain text, and a receipt opens as a page that may call nothing', async t => {
  const { begin, request, refusal } = await withFakes(t);
  const { state } = await begin({ workspaceId: PROJECT.id });
  const text = await request(`/fleet/missions/${state.id}/blobs/${state.request.ref}`);
  assert.equal(await text.text(), state.request.text);
  assert.match(text.headers.get('content-type')!, /^text\/plain/);
  assert.equal(text.headers.get('x-content-type-options'), 'nosniff');
  await refusal(404, request(`/fleet/missions/${state.id}/blobs/${'0'.repeat(64)}`));

  const receipt = await request(`/fleet/missions/${state.id}/receipts/c1-receipt`);
  assert.equal(await receipt.text(), RECEIPT.html.toString());
  assert.equal(receipt.headers.get('content-disposition'), `inline; filename*=UTF-8''${encodeURIComponent(RECEIPT.name)}`);
  // It quotes the output of the project's commands, so it must not share the address of the workbench.
  const policy = receipt.headers.get('content-security-policy')!.split('; ');
  assert.ok(policy.includes('sandbox allow-scripts allow-modals allow-downloads'), policy.join('; '));
  assert.ok(policy.includes("default-src 'none'"), policy.join('; '));
  assert.ok(!policy.some(part => /allow-same-origin|connect-src|form-action/.test(part)), policy.join('; '));
  await refusal(404, request(`/fleet/missions/${state.id}/receipts/c2-receipt`));
});

test('every order of the person reaches the engine, with the words as they were written', async t => {
  const { begin, post, kit } = await withFakes(t);
  const { state: { id } } = await begin({ workspaceId: PROJECT.id });
  const [engine] = kit.engines;
  const { log } = engine!.deps;
  log.append({ type: 'ticket.opened', by: 'a1', data: { id: 't1', kind: 'question', agentId: 'a1', question: '用哪种货币？', options: [], ifNoAnswer: null, until: null, blocking: true, about: null } });
  log.append({ type: 'rule.added', by: 'owner', data: { id: 'r1', text: '不改格式', origin: { kind: 'owner', quote: '不改格式' }, scope: null, expiresAt: null } });
  log.append({ type: 'alert.raised', by: 'program', data: { id: 'w1', kind: 'jargon', level: 'look', agentIds: ['a1'], args: {}, cause: [1], key: 'jargon:x', by: 'program', quote: null } });
  log.append({ type: 'runner.paused', by: 'program', data: { key: 'api|openai', runner: 'api', family: 'openai', model: null, until: null, reason: 'rate_limited' } });
  log.append({ type: 'candidate.made', by: 'a1', data: { id: 'c1', agentId: 'a1', title: '提醒', commit: 'b'.repeat(40), files: ['a.ts'] } });

  const orders: [url: string, body: unknown, call: unknown[]][] = [
    ['/control', { action: 'pause' }, ['control', 'pause', undefined]],
    ['/control', { action: 'stop', agentId: 'a1' }, ['control', 'stop', 'a1']],
    ['/tickets/t1', { answer: ' 人民币\n' }, ['answer', 't1', ' 人民币\n']],
    ['/messages', { to: 'a1', text: '先做提醒' }, ['say', 'a1', '先做提醒']],
    ['/rules', { text: '不加依赖', scope: 'a1' }, ['addRule', '不加依赖', 'a1']],
    ['/rules/r1/revoke', undefined, ['revokeRule', 'r1']],
    ['/limits', { limits: { agents: 20, usd: null } }, ['setLimits', { agents: 20, usd: null }]],
    ['/runners/resume', { key: 'api|openai' }, ['resumeRunner', 'api|openai']],
    ['/alerts/w1/close', undefined, ['closeAlert', 'w1']],
    ['/promote', undefined, ['promote']],
    ['/candidates/c1/take-back', undefined, ['takeBack', 'c1']],
  ];
  for (const [url, body, call] of orders) {
    const response = await post(`/missions/${id}${url}`, body);
    assert.deepEqual([url, response.status, await response.json()], [url, 200, { seq: log.durableSeq }]);
    assert.deepEqual(engine!.calls.at(-1), call);
  }
});

test('an order that makes no sense is refused before the engine hears of it', async t => {
  const { begin, post, refusal, kit } = await withFakes(t);
  const { state: { id } } = await begin();
  const url = `/missions/${id}`;
  await refusal(404, post(`${url}/control`, { action: 'stop', agentId: 'a9' }));
  await refusal(404, post(`${url}/messages`, { to: 'constructor', text: '你好' }));
  await refusal(404, post(`${url}/tickets/t9`, { answer: '好' }));
  await refusal(404, post(`${url}/candidates/c9/take-back`));
  await refusal(400, post(`${url}/control`, { action: 'explode' }));
  await refusal(400, post(`${url}/messages`, { to: 'a1', text: '  ' }));
  await refusal(404, post(`${url}/runners/resume`, { key: 'api|nobody' }));
  await refusal(400, post(`${url}/runners/resume`));
  await refusal(400, post(`${url}/promote`, { force: true }));
  assert.deepEqual(kit.engines[0]!.calls, [['start']]);

  assert.equal((await post(`${url}/control`, { action: 'finish' })).status, 200);
  assert.match(await refusal(409, post(`${url}/control`, { action: 'resume' })), /已经结束/);
  assert.equal((await post(`${url}/control`, { action: 'stop' })).status, 200); // a change may be on its way back, so the engine decides
  assert.match(await refusal(409, post(`${url}/messages`, { to: 'a1', text: '还在吗' })), /已经结束/);
});

test('stop everything answers with what it stopped', async t => {
  const { begin, post, get } = await withFakes(t);
  const ids = [(await begin()).state.id, (await begin()).state.id];
  const { missions } = await (await post('/halt')).json() as { missions: MissionSummary[] };
  assert.deepEqual(new Set(missions.map(item => `${item.id} ${item.status}`)), new Set(ids.map(id => `${id} stopped`)));
  assert.equal((await get<{ running: number }>('/summary')).running, 0);
});

test('a page follows a mission from the number it knows, and lets go of it when it leaves', { timeout: 60_000 }, async t => {
  const { begin, request, refusal, kit } = await withFakes(t);
  const { state: { id }, seq } = await begin();
  await refusal(404, request('/fleet/stream?mission=m-20260101-00000000'));
  await refusal(400, request('/fleet/stream'));

  const page = new AbortController();
  const response = await request(`/fleet/stream?mission=${id}&since=0`, { signal: page.signal, headers: { 'last-event-id': String(seq) } });
  assert.match(response.headers.get('content-type')!, /^text\/event-stream/);
  kit.engines[0]!.write('finished');
  const reader = response.body!.getReader();
  let text = '';
  while (!text.includes('fleet_events')) text += Buffer.from((await reader.read()).value!).toString();
  const { events } = JSON.parse(/event: fleet_events\ndata: (.*)\n/.exec(text)![1]!) as { events: FleetEvent[] };
  assert.deepEqual(events.map(event => [event.seq, event.type]), [[seq + 1, 'mission.status']], 'what the browser has seen counts more than the address');

  const closed = async () => {
    await kit.service.closeIdle(Date.now() + 6 * 60_000);
    return kit.engines[0]!.calls.some(([name]) => name === 'shutdown');
  };
  assert.equal(await closed(), false, 'a page still looks at it');
  page.abort();
  await reader.read().catch(() => undefined);
  while (!await closed()) await new Promise(resolve => setImmediate(resolve));
});

const assembled = (patch: Partial<FleetOptions> = {}, cwd = tempDir('fleet-http-')): FleetOptions => ({
  cwd, dataRoot: path.join(cwd, 'data'), workbench: makeHarness().config, models: cwd, api: null, workspaces: { list: () => [] }, ...patch,
});

test('a whole mission: the lead asks, the person answers, and the result can be taken along', { timeout: 60_000 }, async t => {
  const report: NonNullable<StepOutput['report']> = {
    outcome: 'completed', plain: '提醒已经设计好。', result: '# 方案\n\n超出时提醒。\n\n## 工作台记录的事实\n\n全部通过。', verdict: 'none', claims: [], failures: [], decisions: ['按月计算'], open: [],
  };
  const steps = [
    quietStep({ summary: '先问一件事。', next: 'wait', askOwner: [{ question: '用哪种货币？', options: ['人民币', '美元'], ifNoAnswer: null, blocking: true }] }),
    quietStep({ summary: '做完了。', next: 'done', report }),
  ];
  const prompts: string[] = [];
  const runner = new ScriptedRunner(({ prompt }) => {
    prompts.push(prompt);
    return { json: steps[prompts.length - 1], usage: { input: 900, cachedInput: 0, cacheWrite: 0, output: 100, reasoning: 0 } };
  });
  const { fleet, fleetHttp } = assembleFleet(assembled({ overrides: { runners: new Map([['scripted', runner]]) } }));
  assert.ok(fleet);
  t.after(() => fleet.shutdown());
  const { get, post, request } = await serve(t, fleetHttp);

  const setup = await get<{ profile: MissionState['profile']; runners: { kind: string }[] }>('/setup');
  assert.deepEqual(setup.runners.map(({ kind }) => kind), ['scripted']);
  const { state: { id } } = await (await post('/missions', order({ profile: setup.profile }))).json() as Snapshot;
  const until = async (done: (state: MissionState) => boolean): Promise<MissionState> => {
    for (;;) {
      const { state } = await get<Snapshot>(`/missions/${id}`);
      if (done(state)) return state;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  const asking = await until(state => Object.keys(state.tickets).length > 0 && state.agents.a1!.status === 'waiting');
  const [ticket] = Object.values(asking.tickets);
  assert.deepEqual(await get('/summary'), { running: 1, tickets: 1, alerts: 0 });
  assert.deepEqual((await get<{ needs: { id: string }[] }>(`/missions/${id}/digest`)).needs.map(need => need.id), [ticket!.id]);
  assert.equal((await post(`/missions/${id}/tickets/${ticket!.id}`, { answer: '人民币' })).status, 200);

  const over = await until(({ status }) => status === 'finished');
  assert.equal(over.simulated, true);
  assert.match(prompts[1]!, /人民币/);
  const lead = await get<AgentView>(`/missions/${id}/agents/a1`);
  assert.deepEqual([lead.brief, lead.result], [over.request.text, report.result]);
  assert.deepEqual(lead.steps.map(({ n, status, said, tokens }) => [n, status, said, tokens]), [[1, 'ok', '先问一件事。', 1000], [2, 'ok', '做完了。', 1000]]);

  const file = await request(`/fleet/missions/${id}/report`);
  assert.match(file.headers.get('content-type')!, /^text\/markdown/);
  assert.equal(file.headers.get('content-disposition'), `attachment; filename*=UTF-8''${encodeURIComponent('预算提醒.md')}`);
  const text = await file.text();
  const at = (words: string) => {
    assert.ok(text.includes(words), `${words} is missing in:\n${text}`);
    return text.indexOf(words);
  };
  assert.ok(at('> 超出预算时提醒我。\n> 不要改数据格式。') < at('提醒已经设计好。') && at('按月计算') < at('\n## 工作台记录的事实\n') && at('\n## 工作台记录的事实\n') < at('2000 tokens'));
  assert.ok(at('演示') < at('提醒已经设计好。'));
  assert.equal(text.split('\n## 工作台记录的事实\n').length, 2, 'the lead cannot write a second record of the program');
});

test('a mistake in the settings switches off the fleet and nothing else', async t => {
  const cwd = tempDir('fleet-http-');
  mkdirSync(path.join(cwd, 'config'));
  writeFileSync(path.join(cwd, 'config', 'fleet.config.json'), '{"heavy":0}');
  const { fleet, fleetHttp } = assembleFleet(assembled({ overrides: { runners: new Map() } }, cwd));
  assert.equal(fleet, undefined);
  const { request, refusal } = await serve(t, fleetHttp);
  assert.match(await refusal(503, request('/fleet')), /fleet\.config\.json.*heavy/);
  assert.equal((await request('/runs')).status, 200);
});
