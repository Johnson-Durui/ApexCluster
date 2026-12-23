import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createApiChatBinding } from '../src/chat/api-driver.js';
import { bootstrapChats } from '../src/chat/bootstrap.js';
import { fillSeats } from '../src/chat/default-team.js';
import { loadRoster, resolveSeat } from '../src/chat/roster.js';
import type { ChatTeamConfiguration } from '../src/chat/team.js';
import { newPipelineState } from '../src/pipeline/state.js';
import { ChatStore, type ChatSummary } from '../src/chat/store.js';
import type { AgentTask, ChatRecord } from '../src/chat/types.js';
import { loadModelRegistry, modelSpecHash } from '../src/providers/registry.js';
import { ScriptedProvider } from '../src/providers/scripted.js';
import { providerSdkVersions } from '../src/providers/verification.js';
import { makeHarness, tempDir } from './helpers.js';
import { ask, bench, builder, say, serve } from './fixtures/scripted-chat.js';

const models = loadModelRegistry('config');
const shipped = loadRoster('config/roster.json', models);
const allBut = (provider: string) => [...models.values()].filter(model => model.provider !== provider).map(model => model.id);
const reaching = (...providers: string[]) => createApiChatBinding(shipped, models, null, { offline: true, providerFor: model => {
  if (!providers.includes(model.provider)) throw new Error('no key for this model');
  return new ScriptedProvider(() => say('unused'), model.protocol);
} });
const teamOf = (api: ReturnType<typeof reaching>) => Object.fromEntries(api.roster.seats.map(seat => [seat.id, seat.bindings.default.model]));

test('the shipped team keeps its seats and fills them with models that work on this computer', () => {
  for (const provider of new Set([...models.values()].map(model => model.provider))) {
    const api = fillSeats(reaching(provider));
    for (const seat of api.roster.seats) for (const phase of [undefined, 'cluster', 'implementation', 'demo'] as const) {
      const capability = api.resolveDriver(resolveSeat(api.roster, seat.id, phase)!).capability;
      assert.ok(capability.available, `${provider}: ${seat.id} ${capability.reason}`);
    }
    assert.deepEqual(api.seatChanges, shipped.seats.filter(seat => models.get(seat.bindings.default.model)!.provider !== provider)
      .map(seat => ({ seatId: seat.id, from: seat.bindings.default.model, to: teamOf(api)[seat.id] })));
  }
  assert.deepEqual(teamOf(fillSeats(reaching('openai'))),
    { claude: 'gpt-6.2-astra', astra: 'gpt-6.2-astra', opus: 'gpt-6.2-sol', carbon: 'gpt-6.2-sol', sol: 'gpt-6.2-sol' });
  assert.deepEqual(teamOf(fillSeats(reaching('anthropic'))),
    { claude: 'claude-fable-5-2', astra: 'claude-fable-5-2', opus: 'claude-opus-5-5', carbon: 'claude-opus-5-5', sol: 'claude-sonnet-5-5' });
  // Nothing to say when everybody is there, and nothing to choose from when nobody is.
  for (const api of [reaching('openai', 'anthropic', 'google'), reaching()]) {
    assert.equal(fillSeats(api).roster, shipped);
    assert.equal(fillSeats(api).seatChanges, undefined);
  }
});

test('with the key of one vendor the first message is answered, and the page is told who sits where', async t => {
  const asked: string[] = [];
  const fx = bench(t, turn => { asked.push(turn.init.model.id); return say('你好。'); }, { offline: allBut('openai'), fillSeats: true });
  const call = await serve(t, fx);
  const { teamConfiguration } = await call<{ teamConfiguration: ChatTeamConfiguration }>('/api/chat-capabilities');
  assert.equal(teamConfiguration.defaultRoster.leadModel, 'gpt-6.2-astra');
  assert.ok(teamConfiguration.defaultRoster.seats.every(seat => seat.available));
  assert.deepEqual(teamConfiguration.defaultRoster.changes?.[0], { seatId: 'claude', from: 'claude-fable-5-2', to: 'gpt-6.2-astra' });
  const chat = await call<ChatRecord>('/api/chats', { workspaceId: fx.workspaceId });
  await call(`/api/chats/${chat.id}/messages`, { text: '你好', clientMessageId: 'first', confirmCost: true });
  await fx.runtime.idle();
  assert.deepEqual(asked, ['gpt-6.2-astra']);
  assert.equal(fx.runtime.get(chat.id).turns[0]?.status, 'completed');
});

test('the server fills the shipped team from the checked models, but follows a team that the owner wrote', t => {
  const kept = Object.fromEntries([...models.values()].map(model => [model.apiKeyEnv, process.env[model.apiKeyEnv]]));
  for (const name of Object.keys(kept)) delete process.env[name];
  process.env.OPENAI_API_KEY = 'not-a-key';
  t.after(() => { for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  const proof = JSON.stringify({
    version: 1, checkedAt: new Date().toISOString(), sdkVersions: providerSdkVersions(),
    models: [...models.values()].filter(model => model.provider === 'openai')
      .map(model => ({ id: model.id, provider: model.provider, status: 'verified', specHash: modelSpecHash(model) })),
  });
  const lead = (settings: object) => {
    const cwd = tempDir('dmw-first-message-');
    mkdirSync(path.join(cwd, 'data', 'chat', 'capabilities'), { recursive: true });
    writeFileSync(path.join(cwd, 'data', 'chat', 'capabilities', 'models.api.json'), proof);
    mkdirSync(path.join(cwd, 'config'));
    writeFileSync(path.join(cwd, 'config', 'chat.config.json'), JSON.stringify({ driverMode: 'api', ...settings }));
    const started = bootstrapChats(makeHarness().config, 'bridge', cwd);
    assert.ok(started.runtime);
    t.after(() => started.runtime!.shutdown());
    return started.runtime!.teamConfiguration().defaultRoster;
  };
  assert.equal(lead({}).leadModel, 'gpt-6.2-astra');
  const own = lead({ rosterFile: path.resolve('config/roster.json') });
  assert.equal(own.leadModel, 'claude-fable-5-2');
  assert.equal(own.changes, undefined);
});

test('a team that a scene picks by itself is used only when everybody in it can be reached', async t => {
  const fx = bench(t, () => say('好的。'), { offline: allBut('openai'), fillSeats: true });
  const call = await serve(t, fx);
  const wish = { autoSceneRoute: true, autoScenePrompt: '帮我设计一个产品落地页' };
  const preview = await call<{ teamNote?: string }>('/api/chat-route/preview', { prompt: wish.autoScenePrompt });
  assert.match(preview.teamNote ?? '', /claude-opus-5-5/, 'the composer can say it before the message is sent');
  const complete = bench(t, () => say('好的。'), { fillSeats: true });
  assert.equal((await complete.runtime.previewRoute({ prompt: wish.autoScenePrompt })).teamNote, undefined);
  const created = await call<ChatRecord>('/api/chats', wish);
  const later = await call<ChatRecord>('/api/chats', {});
  await call(`/api/chats/${later.id}/messages`, { text: wish.autoScenePrompt, clientMessageId: 'first', confirmCost: true, autoSceneRoute: true });
  await fx.runtime.idle();
  for (const chat of [created, fx.runtime.get(later.id)]) {
    assert.equal(chat.team, undefined);
    assert.equal(chat.sceneProfile?.scene, 'design');
    assert.match(chat.sceneProfile.teamNote ?? '', /claude-opus-5-5/);
    assert.equal(resolveSeat(chat.apiRoster!.roster, chat.apiRoster!.roster.rootSeat)!.binding.model, 'gpt-6.2-astra');
  }
  await assert.rejects(call('/api/chats', { team: { ...builder, leadModel: 'claude-opus-5-5' } }), /503/, 'somebody who names a model gets it or is told');
});

test('until its first message is accepted a chat is not finished, and its team can be chosen again', async t => {
  const fx = bench(t, () => say('好的。'), { offline: allBut('openai') });
  const call = await serve(t, fx);
  const inList = async (id: string) => (await call<ChatSummary[]>('/api/chats')).find(chat => chat.id === id)!;
  const chat = await call<ChatRecord>('/api/chats', { title: '第一次', workspaceId: fx.workspaceId });
  const send = () => call(`/api/chats/${chat.id}/messages`, { text: '你好', clientMessageId: 'first', confirmCost: true });
  await assert.rejects(send(), /503/);
  assert.equal((await inList(chat.id)).status, 'idle');
  const again = await call<ChatRecord>(`/api/chats/${chat.id}/setup`, { title: '第二次', team: builder });
  assert.deepEqual([again.title, again.workspaceId, again.team?.lead.model], ['第二次', undefined, 'gpt-6.2-sol']);
  await send();
  await fx.runtime.idle();
  assert.equal((await inList(chat.id)).status, 'completed');
  await assert.rejects(call(`/api/chats/${chat.id}/setup`, { team: builder }), /409.*已经开始/);
  assert.equal(new ChatStore(fx.base).get(chat.id).team?.lead.model, 'gpt-6.2-sol');
});

test('the list says who has to act and how a finished turn was checked', t => {
  const store = new ChatStore(tempDir('dmw-chat-list-'));
  const chat = store.create({ pipeline: { ...newPipelineState({ preset: 'single-provider' }), stage: 'gate-a' } });
  const at = new Date().toISOString();
  chat.turns.push({ id: 'turn', rootTaskId: 'root', status: 'completed', createdAt: at });
  chat.tasks.push({ id: 'root', turnId: 'turn', role: 'claude', status: 'completed', acceptance: { state: 'unchecked', reason: '没有交给别人检查' } } as AgentTask);
  store.save(chat);
  const entry = () => (({ status, gate, acceptance }) => ({ status, gate, acceptance }))(store.list()[0]!);
  assert.deepEqual(entry(), { status: 'waiting_user', gate: 'A', acceptance: { state: 'unchecked', reason: '没有交给别人检查' } });
  chat.pipeline!.stage = 'completed';
  store.save(chat);
  assert.deepEqual(entry(), { status: 'completed', gate: undefined, acceptance: { state: 'unchecked', reason: '没有交给别人检查' } });
});

test('everybody who answers the person is told to use the language of the last message', async t => {
  const rule = /回答和提问都用用户最近一条消息的语言/;
  const heard: string[] = [];
  const fx = bench(t, turn => { heard.push(turn.init.system); return say('Done.'); });
  await ask(fx);
  await ask(fx, builder);
  assert.equal(heard.length, 2);
  for (const system of heard) assert.match(system, rule);
  let told = '';
  const cli = bench(t, { cli: async input => { told = input.systemPrompt; } });
  await ask(cli);
  assert.match(told, rule);
});
