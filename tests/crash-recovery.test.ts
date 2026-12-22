/**
 * 进程被结束或机器断电之后，再启动时：一行没写完只损失那一行，一个聊天坏了只停那一个。
 * 每个用例先做出真实的残局（截断、空字节），再像重新启动那样从硬盘读回来。
 */
import assert from 'node:assert/strict';
import fs, { appendFileSync, existsSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { ChatRuntime } from '../src/chat/runtime.js';
import { ChatStore } from '../src/chat/store.js';
import type { ChatDriver, ChatRole } from '../src/chat/types.js';
import { createApp } from '../src/server/app.js';
import { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { EventBus } from '../src/orchestrator/events.js';
import { RunStore } from '../src/orchestrator/store.js';
import { makeHarness, runInput, tempDir } from './helpers.js';

const apiRoster = { version: 1, roster: {}, modelHashes: {}, registryHash: 'test' } as never;
const file = (root: string, chatId: string, ...parts: string[]) => path.join(root, 'chats', chatId, ...parts);
const cut = (target: string, bytes: number) => truncateSync(target, readFileSync(target).length - bytes);
const aside = (folder: string) => readdirSync(folder).filter(name => name.includes('.damaged-'));

for (const mode of ['cli', 'api'] as const) {
  test(`${mode}: a message whose last bytes are missing is completed when the state already knows it`, () => {
    const root = tempDir('crash-message-'); const store = new ChatStore(root);
    const chat = store.create(mode === 'api' ? { apiRoster } : {});
    store.appendMessage(chat, { role: 'user', text: '第一条' });
    const second = store.appendMessage(chat, { role: 'user', text: '把“库存,”改成 {"a":1}', turnId: 'turn-2', accepted: true });
    cut(file(root, chat.id, 'messages', 'messages-000001.jsonl'), 12);

    const restarted = new ChatStore(root); const again = restarted.get(chat.id);
    assert.equal(again.messageSeq, 2);
    assert.deepEqual(restarted.messages(chat.id).items.map(item => [item.seq, item.id, item.text]), [[1, again.constraintMessageIds[0], '第一条'], [2, second.id, second.text]]);
    assert.equal(aside(file(root, chat.id, 'messages')).length, 1, 'the damaged bytes are kept next to the file');
    restarted.appendMessage(again, { role: 'user', text: '第三条' });
    assert.deepEqual(new ChatStore(root).messages(chat.id).items.map(item => item.text), ['第一条', second.text, '第三条']);
  });

  test(`${mode}: a message that was never accepted is taken off again`, () => {
    const root = tempDir('crash-message-new-'); const store = new ChatStore(root);
    const chat = store.create(mode === 'api' ? { apiRoster } : {});
    store.appendMessage(chat, { role: 'user', text: '第一条' });
    appendFileSync(file(root, chat.id, 'messages', 'messages-000001.jsonl'), '{"role":"user","text":"没写');
    const restarted = new ChatStore(root); const again = restarted.get(chat.id);
    assert.equal(again.messageSeq, 1);
    restarted.appendMessage(again, { role: 'user', text: '第二条' });
    assert.deepEqual(new ChatStore(root).get(chat.id).messageSeq, 2);
    assert.match(readFileSync(path.join(file(root, chat.id, 'messages'), aside(file(root, chat.id, 'messages'))[0]!), 'utf8'), /没写/);
  });

  test(`${mode}: zero bytes left by a power cut end the logs, they do not end the chat`, () => {
    const root = tempDir('crash-zeros-'); const store = new ChatStore(root);
    const chat = store.create(mode === 'api' ? { apiRoster } : {});
    store.appendMessage(chat, { role: 'user', text: '第一条' });
    store.commitEvent(chat, { type: 'task_updated', data: { id: 'a' } });
    for (const log of [['messages', 'messages-000001.jsonl'], ['events', 'events-000001.jsonl'], ...(mode === 'api' ? [['state.jsonl']] : [])]) {
      appendFileSync(file(root, chat.id, ...log), Buffer.alloc(300));
    }
    const restarted = new ChatStore(root); const again = restarted.get(chat.id);
    assert.deepEqual(restarted.messages(chat.id).items.map(item => item.text), ['第一条']);
    assert.deepEqual(restarted.events(chat.id).items.map(event => event.type), ['task_updated']);
    restarted.commitEvent(again, { type: 'task_updated', data: { id: 'b' } });
    assert.equal(new ChatStore(root).get(chat.id).seq, 2);
  });
}

test('events that never reached the disk leave their numbers behind, so that an open page keeps following', () => {
  const root = tempDir('crash-events-cli-'); const store = new ChatStore(root); const chat = store.create();
  for (let index = 1; index <= 4; index++) store.commitEvent(chat, { type: 'task_updated', data: { index } });
  const events = file(root, chat.id, 'events', 'events-000001.jsonl');
  const lines = readFileSync(events, 'utf8').split('\n');
  writeFileSync(events, `${lines.slice(0, 2).join('\n')}\n${lines[2]!.slice(0, 20)}`);

  const restarted = new ChatStore(root); const again = restarted.get(chat.id);
  assert.equal(again.seq, 4);
  assert.deepEqual(restarted.events(chat.id).items.map(event => [event.seq, event.type]), [[1, 'task_updated'], [2, 'task_updated'], [3, 'log_gap'], [4, 'log_gap']]);
  assert.equal(restarted.commitEvent(again, { type: 'task_updated', data: {} }).seq, 5);
});

test('an API chat gets lost events back from its state log', () => {
  const root = tempDir('crash-events-api-'); const store = new ChatStore(root); const chat = store.create({ apiRoster });
  store.commitEvent(chat, { type: 'tool_started', data: { name: 'file_write' } });
  store.appendEvent(chat, { type: 'stream_delta', data: { text: '半句' } });
  store.commitEvent(chat, { type: 'tool_result', data: { name: 'file_write' } });
  const events = file(root, chat.id, 'events', 'events-000001.jsonl');
  truncateSync(events, readFileSync(events, 'utf8').split('\n')[0]!.length + 10);
  const restarted = new ChatStore(root); restarted.get(chat.id);
  assert.deepEqual(restarted.events(chat.id).items.map(event => [event.seq, event.type]), [[1, 'tool_started'], [2, 'log_gap'], [3, 'tool_result']]);
});

test('a state log cut in its last line keeps the event of that line as evidence', () => {
  const root = tempDir('crash-state-'); const store = new ChatStore(root); const chat = store.create({ apiRoster });
  store.commitEvent(chat, { type: 'task_updated', data: { id: 'a' } });
  chat.title = '改过的标题';
  store.commitEvent(chat, { type: 'tool_started', invocationId: 'inv', data: { name: 'exec', toolCallId: 'inv:1' } });
  cut(file(root, chat.id, 'state.jsonl'), 9);
  const restarted = new ChatStore(root); const again = restarted.get(chat.id);
  assert.equal(again.title, '新聊天', 'the state goes back by one step');
  assert.deepEqual(restarted.events(chat.id).items.map(event => event.type), ['task_updated', 'tool_started'], 'recovery must still see that a tool had begun');
  assert.equal(aside(file(root, chat.id)).length, 1);
  assert.equal(new ChatStore(root).get(chat.id).seq, 2, 'and the next start finds nothing to repair');
});

const roles: ChatRole[] = ['claude', 'astra', 'sol', 'grok'];
const runtimeFor = (root: string) => new ChatRuntime({
  store: new ChatStore(root), handoffMs: 5,
  drivers: Object.fromEntries(roles.map(role => [role, { capability: { role, available: true, isolationVerified: true }, invoke: async () => ({ text: '好了', exitConfirmed: true }) } satisfies ChatDriver])) as Record<ChatRole, ChatDriver>,
});

test('a damaged chat stays in the list with its reason and does not keep the others from starting', async () => {
  const root = tempDir('crash-runtime-'); const first = runtimeFor(root);
  const [torn, empty, tampered, healthy] = ['消息断了', '快照空了', '序号坏了', '好好的'].map(title => {
    const chat = first.create({ title }); first.send(chat.id, { text: `${title}的问题`, clientMessageId: title }); return chat.id;
  }) as [string, string, string, string];
  await first.idle();
  cut(file(root, torn, 'messages', 'messages-000001.jsonl'), 12);
  writeFileSync(file(root, empty, 'chat.json'), Buffer.alloc(400));
  const messages = file(root, tampered, 'messages', 'messages-000001.jsonl');
  writeFileSync(messages, readFileSync(messages, 'utf8').replace('"seq":1', '"seq":7'));

  const second = runtimeFor(root); second.recover(); await second.idle();
  const listed = new Map(second.list().map(item => [item.id, item]));
  assert.equal(listed.size, 4, 'nothing disappears');
  assert.equal(listed.get(healthy)!.problem, undefined);
  assert.equal(listed.get(torn)!.problem, undefined);
  assert.deepEqual(second.store.messages(torn).items.map(item => item.text), ['消息断了的问题', '好了']);
  assert.match(listed.get(empty)!.problem!, /chat\.json/);
  assert.match(listed.get(tampered)!.problem!, /序号/);
  assert.equal(listed.get(tampered)!.title, '序号坏了');
  assert.throws(() => second.get(tampered), (error: Error & { status?: number }) => error.status === 409 && /序号/.test(error.message));
  assert.throws(() => second.get('00000000-0000-4000-8000-000000000000'), (error: Error & { status?: number }) => error.status === 404);
  second.send(healthy, { text: '继续', clientMessageId: 'next' }); await second.idle();
  assert.equal(second.get(healthy).turns.length, 2);
  await second.shutdown();
});

test('a write that stops halfway, as on a full disk, leaves no half line behind', t => {
  const root = tempDir('crash-full-'); const store = new ChatStore(root); const chat = store.create({ apiRoster });
  store.appendMessage(chat, { role: 'user', text: '第一条' });
  const original = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target: fs.PathOrFileDescriptor, data: string, ...rest: []) => {
    if (typeof target !== 'number' || !String(data).includes('第二条')) return original(target, data, ...rest);
    original(target, String(data).slice(0, 30));
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
  syncBuiltinESMExports();
  try { assert.throws(() => store.appendMessage(chat, { role: 'user', text: '第二条' }), /ENOSPC/); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  store.appendMessage(chat, { role: 'user', text: '第三条' });
  const restarted = new ChatStore(root);
  assert.equal(restarted.get(chat.id).messageSeq, 2);
  assert.deepEqual(restarted.messages(chat.id).items.map(item => item.text), ['第一条', '第三条']);
});

test('a damaged review run is skipped at the start; a cut event log goes on', () => {
  const h = makeHarness();
  const broken = h.orch.createRun(runInput('all-agree')); const other = h.orch.createRun(runInput('all-agree'));
  h.bus.publish(other.id, 'run.updated', { note: 1 });
  cut(path.join(h.store.runDir(broken.id), 'run.json'), 40);
  cut(path.join(h.store.runDir(other.id), 'events.jsonl'), 5);

  const store = new RunStore(h.config.dataDir); const bus = new EventBus(store);
  const orch = new Orchestrator({ config: h.config, store, bus, adapterFor: () => { throw new Error('nothing may start here'); } });
  orch.recover();
  assert.deepEqual(orch.listRuns().map(run => run.id), [other.id]);
  assert.throws(() => orch.getRun(broken.id), (error: Error & { status?: number }) => error.status === 409 && /run\.json/.test(error.message));
  assert.ok(existsSync(path.join(store.runDir(broken.id), 'run.json')), 'the damaged file stays where it is');
  const seqs = bus.replay(other.id, 0).map(event => event.seq);
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1));
});
