import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApiChatBinding } from '../src/chat/api-driver.js';
import { WorkspaceGateway } from '../src/chat/gateway.js';
import { loadRoster } from '../src/chat/roster.js';
import { ChatRuntime } from '../src/chat/runtime.js';
import { ChatStore } from '../src/chat/store.js';
import { explainToolFailure } from '../src/chat/tool-feedback.js';
import { respondCodexRequest } from '../src/chat/drivers.js';
import type { AgentTask, ChatDriver, ChatRecord, ChatRole, DriverInput } from '../src/chat/types.js';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { loadModelRegistry } from '../src/providers/registry.js';
import { ScriptedProvider, type ProviderScript } from '../src/providers/scripted.js';
import type { ProviderEvent, ToolResultInput } from '../src/providers/types.js';
import { tempDir } from './helpers.js';

const models = loadModelRegistry('config');
const roster = loadRoster('config/roster.json', models);
const usage: ProviderEvent = { type: 'usage', input: 100, cachedInput: 0, output: 20 };
type Call = [name: string, args: unknown];

const say = (text: string): ProviderEvent[] => [{ type: 'text', delta: text }, usage, { type: 'end', reason: 'stop' }];
const use = (...calls: Call[]): ProviderEvent[] => [
  usage, ...calls.map(([name, args], index) => ({ type: 'tool_call' as const, callId: `call-${index}`, name, args })),
  { type: 'end', reason: 'tool_calls' },
];

/** A real project folder, the real file tools and a lead or builder whose model or command-line agent follows a script. */
function bench(t: TestContext, agent: ProviderScript | { cli: (input: DriverInput) => Promise<void> }, setup?: (parts: { registry: WorkspaceRegistry; workspaceId: string }) => void) {
  const base = tempDir('dmw-tool-errors-');
  const project = path.join(base, 'project');
  mkdirSync(path.join(project, 'src'), { recursive: true });
  writeFileSync(path.join(project, 'README.md'), '# Demo\n');
  writeFileSync(path.join(project, '.env'), 'TOKEN=never-shown\n');
  writeFileSync(path.join(project, 'src', 'index.ts'), 'export const answer = 41;\n');
  const registry = new WorkspaceRegistry(path.join(base, 'work'));
  const workspaceId = registry.grantLocalDirectory(project).id;
  setup?.({ registry, workspaceId });
  const store = new ChatStore(base);
  const workspace = new WorkspaceGateway(registry);
  const runtime = new ChatRuntime(typeof agent === 'function'
    ? { store, drivers: {}, workspace, handoffMs: 5, api: createApiChatBinding(roster, models, null, { offline: true, providerFor: model => new ScriptedProvider(agent, model.protocol) }) }
    : { store, workspace, handoffMs: 5, drivers: Object.fromEntries((['claude', 'astra', 'sol', 'grok'] as const).map(role => [role, {
      capability: { role, available: true, isolationVerified: true },
      invoke: async input => { await agent.cli(input); return { text: '', exitConfirmed: true }; },
    } satisfies ChatDriver])) as Record<ChatRole, ChatDriver> });
  t.after(() => runtime.shutdown());
  return { base, project, registry, workspaceId, store, runtime };
}

async function ask(fx: ReturnType<typeof bench>, team?: unknown): Promise<{ chat: ChatRecord; lead: AgentTask }> {
  const chat = fx.runtime.create({ workspaceId: fx.workspaceId, ...(team ? { team } : {}) });
  fx.runtime.send(chat.id, { text: '看看这个项目', clientMessageId: 'first' });
  await fx.runtime.idle();
  return { chat: fx.runtime.get(chat.id), lead: fx.runtime.get(chat.id).tasks[0]! };
}

const builder = { leadModel: 'gpt-6.2-sol', delegation: 'none', members: [], allowLeadWrite: true };

test('the lead reads why a tool call failed and carries on', async t => {
  const calls: Array<[Call, { ok: boolean; says: RegExp[] }]> = [
    [['file_read', { path: 'src/app.ts' }], { ok: false, says: [/src\/app\.ts/, /index\.ts/, /file_list/] }],
    [['file_read', { path: 'src/components/Button.tsx' }], { ok: false, says: [/Button\.tsx/, /index\.ts/] }],
    [['file_list', { path: '.' }], { ok: true, says: [/README\.md/, /src\/index\.ts/] }],
    [['file_read', { path: './src/index.ts' }], { ok: true, says: [/answer = 41/] }],
    [['file_read', {}], { ok: false, says: [/缺少参数 path/, /path（必填）/] }],
    [['file_read', { path: 'README.md', lines: 3 }], { ok: false, says: [/没有参数 lines/] }],
    [['file_read', { path: 'C:/Windows/win.ini' }], { ok: false, says: [/相对路径/] }],
    [['session_file_read', { fileId: 'nothing-here' }], { ok: false, says: [/会话文件不存在/] }],
    [['read_file', { path: 'README.md' }], { ok: false, says: [/没有名为 read_file 的工具/, /file_read/] }],
  ];
  const heard: ToolResultInput[] = [];
  const fx = bench(t, ({ input, turn }) => {
    heard.push(...input.toolResults ?? []);
    return turn <= calls.length ? use(calls[turn - 1]![0]) : say('看完了');
  });
  const { chat, lead } = await ask(fx);

  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(fx.store.messages(chat.id).items.at(-1)?.text, '看完了');
  assert.equal(heard.length, calls.length);
  calls.forEach(([[name], expected], index) => {
    const result = heard[index]!;
    assert.equal(result.isError === true, !expected.ok, `${name} #${index}: ${result.text}`);
    for (const words of expected.says) assert.match(result.text, words);
    assert.ok(!result.text.includes(fx.base), 'the model never sees where the project lies on this computer');
  });
  const failed = fx.store.events(chat.id).items.filter(event => event.type === 'tool_error');
  assert.equal(failed.length, calls.filter(([, expected]) => !expected.ok).length, 'every failed call stays in the record');
});

test('a builder with an old hash reads the file again and finishes the edit', async t => {
  const target = 'src/index.ts';
  const text = 'export const answer = 42;\n';
  const heard: ToolResultInput[][] = [];
  const fx = bench(t, ({ input, turn }) => {
    heard.push(input.toolResults ?? []);
    if (turn === 1) return use(['file_write', { path: target, text, expectedHash: null }]);
    if (turn === 2) return use(['file_read', { path: target }]);
    const hash = (JSON.parse(heard[2]![0]!.text) as { hash: string }).hash;
    return turn === 3 ? use(['file_write', { path: target, text, expectedHash: hash }]) : say('改好了');
  });
  const { lead } = await ask(fx, builder);

  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(readFileSync(path.join(fx.project, target), 'utf8'), text);
  assert.equal(heard[1]![0]!.isError, true);
  assert.match(heard[1]![0]!.text, /拒绝覆盖/);
  assert.match(heard[1]![0]!.text, /file_read/);
});

test('one failed call in a batch leaves the answers of the others in place', async t => {
  let heard: ToolResultInput[] = [];
  const fx = bench(t, ({ input, turn }) => {
    if (turn === 1) return use(['file_read', { path: 'missing.md' }], ['file_read', { path: 'README.md' }], ['file_list', {}]);
    heard = input.toolResults ?? [];
    return say('好');
  });
  const { lead } = await ask(fx);
  assert.equal(lead.status, 'completed', lead.error);
  assert.deepEqual(heard.map(item => [item.callId, item.isError === true]), [['call-0', true], ['call-1', false], ['call-2', false]]);
  assert.match(heard[1]!.text, /# Demo/);
});

test('the same call failing three times in a row ends the task and says why', async t => {
  const heard: string[] = [];
  let requests = 0;
  const fx = bench(t, ({ input }) => {
    requests++;
    heard.push(...(input.toolResults ?? []).map(result => result.text));
    return use(['file_read', { path: 'src/app.ts' }]);
  });
  const { lead } = await ask(fx);
  assert.equal(lead.status, 'failed');
  assert.equal(requests, 3);
  assert.match(heard[1]!, /同样的调用已经失败 2 次/);
  assert.match(lead.error ?? '', /file_read/);
  assert.match(lead.error ?? '', /3 次/);
  assert.match(lead.error ?? '', /src\/app\.ts/);
});

test('a call may fail again after the work moved on', async t => {
  const script: Call[] = [
    ['file_read', { path: 'src/new.ts' }], ['file_write', { path: 'src/a.ts', text: 'a\n', expectedHash: null }],
    ['file_read', { path: 'src/new.ts' }], ['file_write', { path: 'src/b.ts', text: 'b\n', expectedHash: null }],
    ['file_read', { path: 'src/new.ts' }], ['file_write', { path: 'src/new.ts', text: 'new\n', expectedHash: null }],
    ['file_read', { path: 'src/new.ts' }],
  ];
  const fx = bench(t, ({ turn }) => turn <= script.length ? use(script[turn - 1]!) : say('好'));
  const { lead } = await ask(fx, builder);
  assert.equal(lead.status, 'completed', lead.error);
});

test('nothing but failed calls ends the task as well, even when each one is different', async t => {
  let requests = 0;
  const fx = bench(t, () => use(['file_read', { path: `src/guess-${++requests}.ts` }]));
  const { lead } = await ask(fx);
  assert.equal(lead.status, 'failed');
  assert.equal(requests, 8);
  assert.match(lead.error ?? '', /连续 8 轮/);
});

test('asking again and again for protected files ends the task and names them', async t => {
  const wanted = ['.env', '.git/config', '../outside.txt'];
  const heard: ToolResultInput[] = [];
  const fx = bench(t, ({ input, turn }) => {
    heard.push(...input.toolResults ?? []);
    return use(['file_read', { path: wanted[turn - 1] ?? wanted[0]! }], ['file_read', { path: 'README.md' }]);
  });
  const { lead } = await ask(fx);
  assert.equal(lead.status, 'failed');
  assert.match(lead.error ?? '', /受保护/);
  assert.match(lead.error ?? '', /\.\.\/outside\.txt/);
  const refused = heard.filter(result => result.isError);
  assert.equal(refused.length, 2, 'the model is told twice before the task ends');
  assert.ok(refused.every(result => /不要再试/.test(result.text)));
  assert.ok(heard.every(result => !result.text.includes('never-shown')));
});

test('a revoked project ends the task instead of being answered', async t => {
  let requests = 0;
  const parts: { registry?: WorkspaceRegistry; workspaceId?: string } = {};
  const fx = bench(t, () => {
    if (++requests === 2) parts.registry!.revoke(parts.workspaceId!);
    return use(['file_read', { path: requests === 1 ? 'README.md' : 'src/index.ts' }]);
  }, value => Object.assign(parts, value));
  const { lead } = await ask(fx);
  assert.equal(lead.status, 'failed');
  assert.equal(requests, 2);
  assert.match(lead.error ?? '', /撤销/);
});

test('a finished report cannot slip past a write that failed in the same reply', async t => {
  const heard: ToolResultInput[][] = [];
  const fx = bench(t, ({ input, turn }) => {
    heard.push(input.toolResults ?? []);
    if (turn === 1) return use(['file_write', { path: 'README.md', text: '# New\n', expectedHash: null }], ['task_complete', { result: '已改好 README' }]);
    return use(['task_complete', { result: 'README 没有改动：文件在此期间变了' }]);
  });
  const { lead } = await ask(fx, builder);
  assert.equal(heard.length, 2, 'the report waits until the model has read that the write failed');
  assert.deepEqual(heard[1]!.map(item => item.isError === true), [true, true]);
  assert.match(heard[1]![1]!.text, /file_write/);
  assert.equal(lead.status, 'completed', lead.error);
  assert.match(lead.result ?? '', /没有改动/);
});

test('a command-line agent hears why a call failed, puts it right and finishes', async t => {
  const target = 'src/index.ts';
  const heard: string[] = [];
  const fx = bench(t, { cli: async input => {
    const call = async (name: string, args: unknown) => {
      const reply = await respondCodexRequest({ id: 1, method: 'item/tool/call', params: { threadId: 't', turnId: 'u', namespace: null, tool: name, arguments: args } }, input, 't', 'u') as { result: { success: boolean; contentItems: { text: string }[] } };
      if (!reply.result.success) heard.push(reply.result.contentItems[0]!.text);
      return reply.result.contentItems[0]!.text;
    };
    await call('file_read', { path: 'src/app.ts' });
    await call('file_write', { path: target, text: 'export const answer = 42;\n', expectedHash: null });
    const { hash } = JSON.parse(await call('file_read', { path: target })) as { hash: string };
    await call('file_write', { path: target, text: 'export const answer = 42;\n', expectedHash: hash });
    await call('task_complete', { result: '答案改成了 42' });
  } });
  const { lead } = await ask(fx, { ...builder, leadModel: 'sol' });

  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(readFileSync(path.join(fx.project, target), 'utf8'), 'export const answer = 42;\n');
  assert.equal(heard.length, 2, heard.join('\n'));
  assert.match(heard[0]!, /src 文件夹里有：index\.ts/);
  assert.match(heard[1]!, /拒绝覆盖/);
});

test('a command-line agent cannot hand in its result past a write that failed, but may explain it', async t => {
  const answers: string[] = [];
  const fx = bench(t, { cli: async input => {
    await assert.rejects(input.callTool('file_write', { path: 'README.md', text: '# New\n', expectedHash: null }));
    await input.callTool('task_complete', { result: '已改好 README' }).catch(error => { answers.push((error as Error).message); });
    await input.callTool('task_complete', { result: 'README 没有改动：文件在此期间变了' });
  } });
  const { lead } = await ask(fx, { ...builder, leadModel: 'sol' });
  assert.equal(answers.length, 1);
  assert.match(answers[0]!, /file_write/);
  assert.equal(lead.status, 'completed', lead.error);
  assert.match(lead.result ?? '', /没有改动/);
});

test('an answer never carries folders of this computer or the insides of the workbench', () => {
  const words = (error: unknown) => explainToolFailure('mcp_call', {}, error, []);
  assert.equal(words(new Error('无法读取 C:\\Users\\Jane Doe\\token.txt，请检查设置')), 'mcp_call 没有成功：无法读取 <本机路径>，请检查设置');
  assert.equal(words(new Error("open '/home/jane/token.txt' failed")), "mcp_call 没有成功：open '<本机路径>' failed");
  assert.match(words(new Error('HTTP 404 https://example.com/home/jane?x=1')), /https:\/\/example\.com\/home\/jane\?x=1/);
  const locked = Object.assign(new Error("EPERM: operation not permitted, rename 'C:\\Users\\Jane\\a.ts'"), { code: 'EPERM' });
  assert.match(words(locked), /正被别的程序占用/);
  assert.doesNotMatch(words(locked), /Jane/);
  assert.match(words(new TypeError("Cannot read properties of undefined (reading 'secret')")), /工具内部出错/);
  assert.doesNotMatch(words(new TypeError("Cannot read properties of undefined (reading 'secret')")), /secret/);
});
