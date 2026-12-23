import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ChatMessage, ChatRecord } from '../src/chat/types.js';
import { bench, builder, cast, serve } from './fixtures/scripted-chat.js';

const button = "export const Button = ({ label }: { label: string }) => <button>{label}</button>;\n";

test('a task gets from the request to the files on disk the way models really work: with a wrong path, a new folder and a question', async t => {
  const fx = bench(t, cast({ 'gpt-6.2-sol': function* (scene) {
    const [listing, missing] = yield [['file_list', { path: 'src' }], ['file_read', { path: 'src/components/Button.tsx' }]];
    assert.match(listing!.text, /legacy\.ts/);
    assert.equal(missing!.isError, true, 'a file that is not there is an answer, not the end');
    const [index, legacy] = yield [['file_read', { path: 'src/index.ts' }], ['file_read', { path: 'src/legacy.ts' }]];
    const [written, edited] = yield [
      ['file_write', { path: 'src/components/Button.tsx', text: button, expectedHash: null }],
      ['file_edit', { path: 'src/index.ts', expectedHash: index!.data.hash, edits: [{ oldText: 'answer = 41', newText: 'answer = 42' }] }],
    ];
    assert.deepEqual([written!.isError, edited!.isError], [false, false], `${written!.text} ${edited!.text}`);
    yield ['ask_user', { question: 'src/legacy.ts 没有地方在用，可以删掉吗？' }];
    assert.match(scene.turn.init.system + (scene.turn.input.text ?? ''), /\byes\b/, 'the short answer reaches the model that asked');
    const [removed] = yield ['file_delete', { path: 'src/legacy.ts', expectedHash: legacy!.data.hash }];
    assert.equal(removed!.isError, false, removed!.text);
    return '按钮加好了，答案改成 42，旧文件已删除。';
  } }), { setup: ({ project }) => writeFileSync(path.join(project, 'src', 'legacy.ts'), 'export {};\n') });
  const call = await serve(t, fx);
  const look = async (id: string) => {
    const { chat, messages } = await call<{ chat: ChatRecord; messages: ChatMessage[] }>(`/api/chats/${id}`);
    return { chat, said: messages.map(message => message.text) };
  };

  const { id } = await call<ChatRecord>('/api/chats', { workspaceId: fx.workspaceId, team: builder });
  await call(`/api/chats/${id}/messages`, { text: '加一个按钮组件，答案改成 42，清掉没用的文件。', clientMessageId: 'task', confirmCost: true });
  await fx.runtime.idle();
  const waiting = await look(id);
  assert.equal(waiting.chat.turns[0]!.status, 'waiting_user', waiting.chat.tasks[0]!.error);
  assert.ok(existsSync(path.join(fx.project, 'src', 'legacy.ts')), 'nothing is removed before the answer');

  await call(`/api/chats/${id}/messages`, { text: 'yes', clientMessageId: 'answer', confirmCost: true });
  await fx.runtime.idle();
  const done = await look(id);
  assert.equal(done.chat.turns.length, 1);
  assert.equal(done.chat.turns[0]!.status, 'completed', done.chat.tasks[0]!.error);
  assert.deepEqual(done.said, ['加一个按钮组件，答案改成 42，清掉没用的文件。', 'yes', '按钮加好了，答案改成 42，旧文件已删除。']);
  assert.deepEqual(done.chat.tasks[0]!.acceptance, { state: 'unchecked', reason: '团队里没有人负责检查' });
  assert.equal(fx.read('src/components/Button.tsx'), button);
  assert.equal(fx.read('src/index.ts'), 'export const answer = 42;\n');
  assert.equal(existsSync(path.join(fx.project, 'src', 'legacy.ts')), false);
});
