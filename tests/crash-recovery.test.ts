/**
 * 进程被结束或机器断电之后，再启动时：一行没写完只损失那一行，一个聊天坏了只停那一个。
 * 每个用例先做出真实的残局（截断、空字节、只写了一半的集成），再像重新启动那样从硬盘读回来。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { emptyExtensionConfig, ExtensionHost } from '../src/chat/extensions/index.js';
import { ChatRuntime } from '../src/chat/runtime.js';
import { ChatStore } from '../src/chat/store.js';
import type { ChatDriver, ChatRole } from '../src/chat/types.js';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { notices } from '../src/core/files.js';
import { createApp } from '../src/server/app.js';
import { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { EventBus } from '../src/orchestrator/events.js';
import { RunStore } from '../src/orchestrator/store.js';
import { ReceiptDesk } from '../src/receipts/desk.js';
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

const project = (root: string, name: string, files: Record<string, string>) => {
  const folder = path.join(root, name); mkdirSync(folder, { recursive: true });
  for (const [relative, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(folder, relative)), { recursive: true }); writeFileSync(path.join(folder, relative), text); }
  return folder;
};

test('a cut list of folders costs nothing but the folder in the cut line, and that one only until it is chosen again', () => {
  const root = tempDir('crash-folders-'); const managed = path.join(root, 'managed'); const list = path.join(managed, 'workspaces.json');
  const registry = new WorkspaceRegistry(managed);
  const [first, second, third] = ['一', '二', '三'].map(name => registry.grantLocalDirectory(project(root, name, { 'a.txt': name })));
  registry.revoke(second!.id);
  const raw = readFileSync(list, 'utf8');
  writeFileSync(list, raw.slice(0, raw.lastIndexOf('"active"') + 5));

  const restarted = new WorkspaceRegistry(managed);
  assert.deepEqual(restarted.list().map(item => [item.id, item.active]), [[first!.id, true], [second!.id, false], [third!.id, false]]);
  assert.equal(aside(managed).length, 1);
  assert.match(notices.at(-1)!, /授权名单.*找回 1 个/);
  assert.throws(() => restarted.assert(third!.id), /撤销/, 'what was not finished gives no access');
  assert.equal(restarted.grantLocalDirectory(third!.path).id, third!.id, 'its chats find it again');

  writeFileSync(list, raw.slice(0, raw.lastIndexOf('"path"')));
  assert.deepEqual(new WorkspaceRegistry(managed).list().map(item => item.id), [first!.id, second!.id]);
  writeFileSync(list, Buffer.alloc(500));
  assert.deepEqual(new WorkspaceRegistry(managed).list(), []);
});

/** 真的结束一个正在集成的进程：在第 stopBefore 次改名之前退出，后面的收尾代码一行都不会跑。 */
const CRASH = `
  import fs from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  const [moduleUrl, managed, input, stopBefore] = process.argv.slice(1);
  const { WorkspaceRegistry } = await import(moduleUrl);
  const { baseline, edited, files } = JSON.parse(fs.readFileSync(input, 'utf8'));
  const registry = new WorkspaceRegistry(managed);
  const rename = fs.renameSync; let count = 0;
  fs.renameSync = (from, to) => { if (!String(to).endsWith('.integration') && ++count >= Number(stopBefore)) process.exit(7); rename(from, to); };
  syncBuiltinESMExports();
  registry.integrateEdit(baseline.workspaceId, baseline, edited, files);
`;

/** 改动依次写入 a.ts、new.ts、z.ts。改名的顺序：记录、a.ts、new.ts、z.ts、记录。 */
function interrupted(stopBefore: number) {
  const root = tempDir('crash-integration-'); const managed = path.join(root, 'managed');
  const before = { 'src/a.ts': '原来的 a\n', 'src/z.ts': '原来的 z\n' }; const folder = project(root, '项目', before);
  const registry = new WorkspaceRegistry(managed); const grant = registry.grantLocalDirectory(folder);
  const baseline = registry.freeze(grant.id, 'task'); const copy = registry.createEditCopy(baseline);
  const after = { 'src/a.ts': '改过的 a\n', 'src/new.ts': '新文件\n', 'src/z.ts': '改过的 z\n' };
  project(root, path.relative(root, copy.path), after);
  const edited = registry.freezeCopy(copy); const files = Object.keys(after); const input = path.join(root, 'input.json');
  writeFileSync(input, JSON.stringify({ baseline, edited, files }));
  const { PATH, SystemRoot, TEMP, TMP } = process.env;
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', CRASH, pathToFileURL(path.resolve('src/chat/workspace.ts')).href, managed, input, String(stopBefore)],
    { encoding: 'utf8', env: { PATH, SystemRoot, TEMP, TMP }, windowsHide: true });
  assert.equal(child.status, 7, child.stderr);
  const now = () => Object.fromEntries(readdirSync(path.join(folder, 'src')).sort().map(name => [`src/${name}`, readFileSync(path.join(folder, 'src', name), 'utf8')]));
  const journal = () => { const journals = path.join(managed, 'integration', grant.id); const name = readdirSync(journals).find(item => item.endsWith('.json'))!; return { file: path.join(journals, name), ...JSON.parse(readFileSync(path.join(journals, name), 'utf8')) as { id: string; state: string } }; };
  return { managed, folder, grant, before, after, now, journal, integrate: (target: WorkspaceRegistry) => target.integrateEdit(grant.id, baseline, edited, files) };
}

test('an integration that was cut off halfway is taken back at the next start and can be repeated', () => {
  for (const [stopBefore, written] of [[2, 0], [4, 2]] as const) {
    const f = interrupted(stopBefore);
    const left = f.now(); assert.equal(Object.keys(left).filter(name => name.endsWith('.tmp')).length, 1, 'the crash really happened between copying and renaming');
    assert.equal(left['src/a.ts'], written ? f.after['src/a.ts'] : f.before['src/a.ts']);
    assert.equal(left['src/z.ts'], f.before['src/z.ts']);
    const restarted = new WorkspaceRegistry(f.managed); restarted.settleIntegrations();
    assert.deepEqual(f.now(), f.before);
    assert.equal(f.journal().state, 'rolled_back');
    if (written) assert.match(notices.at(-1)!, /「项目」.*2 个.*退回/);
    f.integrate(restarted);
    assert.deepEqual(f.now(), f.after);
  }
});

test('an integration that was cut off after its last file counts as done', () => {
  const f = interrupted(5);
  assert.deepEqual(f.now(), f.after); assert.equal(f.journal().state, 'pending');
  assert.equal(f.integrate(new WorkspaceRegistry(f.managed)).journalId, f.journal().id);
  assert.equal(f.journal().state, 'applied');
  assert.deepEqual(f.now(), f.after);
});

test('files that somebody changed after the crash are left alone, and the message says where the old content is', () => {
  const f = interrupted(4); writeFileSync(path.join(f.folder, 'src', 'a.ts'), '自己又改了\n');
  const left = f.now(); const restarted = new WorkspaceRegistry(f.managed); restarted.settleIntegrations();
  assert.deepEqual(f.now(), left);
  const { id, file: record } = f.journal();
  for (const text of [notices.at(-1)!, (() => { try { f.integrate(restarted); return ''; } catch (error) { return (error as Error).message; } })()]) {
    assert.match(text, /src\/a\.ts 后来又改过.*未收口的集成 journal/);
    assert.ok(text.includes(path.join(path.dirname(record), id, 'backups')) && text.endsWith(record));
  }
  assert.equal(readFileSync(path.join(path.dirname(record), id, 'backups', 'src', 'a.ts'), 'utf8'), f.before['src/a.ts']);
  rmSync(record);
  assert.throws(() => f.integrate(restarted), /原工作区在集成前发生变化/);

  const damaged = interrupted(4); writeFileSync(damaged.journal().file, Buffer.alloc(200));
  assert.throws(() => damaged.integrate(new WorkspaceRegistry(damaged.managed)), /看不出写到了哪里.*journal/);
});

test('a lock that a crash left behind does not block a project', () => {
  const f = interrupted(3); const locks = path.join(f.managed, 'locks'); const lock = path.join(locks, `${f.grant.id}.integration`);
  assert.ok(existsSync(lock), 'the ended process still holds it');
  rmSync(lock, { recursive: true });
  // 旧版本的锁文件；进程号后来给了别的程序（十分钟后作废）；给了我们自己；标记没有写完。
  writeFileSync(path.join(locks, `${f.grant.id}.lock`), '1\n');
  const leave = (pid: number, minutes: number, text = '') => {
    mkdirSync(lock); const marker = path.join(lock, `owner-${pid}-${randomUUID()}.json`); writeFileSync(marker, text);
    const when = new Date(Date.now() - minutes * 60_000); utimesSync(marker, when, when);
  };
  const registry = new WorkspaceRegistry(f.managed);
  for (const [pid, minutes] of [[process.ppid, 11], [process.pid, 0]] as const) {
    leave(pid, minutes); f.integrate(registry); assert.equal(existsSync(lock), false);
  }
  assert.deepEqual(f.now(), f.after);
});

test('cut settings of the extensions cost the settings, not the chats', async () => {
  const root = tempDir('crash-settings-'); const configFile = path.join(root, 'extensions.json');
  const start = () => new ExtensionHost({ configFile, readFile: () => { throw new Error('unused'); }, listFiles: () => [], env: {} });
  await start().configure({ version: 1, mcp: [{ id: 'exa', transport: 'http', url: 'http://127.0.0.1:18782/mcp', toolAllowlist: ['search'], toolAccess: { search: 'read' } }] });
  assert.equal(start().settings().mcp.length, 1);
  cut(configFile, 5);
  assert.deepEqual(start().settings(), emptyExtensionConfig());
  assert.match(notices.at(-1)!, /扩展服务的设置读不出来/); assert.equal(aside(root).length, 1);
});

test('a receipt keeps its place in the pile when writing down what went wrong stops halfway', async t => {
  const root = tempDir('crash-receipt-'); const workspace = { id: 'room', path: path.join(root, 'removed') };
  const desk = new ReceiptDesk(path.join(root, 'receipts')); const { id } = desk.start(workspace, { checks: ['npm test'], lang: 'zh' });
  const write = fs.writeFileSync; let stopped = 0;
  t.mock.method(fs, 'writeFileSync', (target: fs.PathOrFileDescriptor, data: string, ...rest: []) => {
    if (!String(data).includes('"problem"')) return write(target, data, ...rest);
    stopped++; write(target, String(data).slice(0, 10)); throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  while (desk.read(workspace, id).entry.state === 'running') await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(stopped, 1);
  assert.deepEqual(desk.read(workspace, id).entry.checks, ['npm test']);
});
