import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { demoLanguage, layOut, startDemo } from '../scripts/demo.js';
import type { ReceiptEntry, ReceiptRecord } from '../src/receipts/types.js';
import { stopWorkbench } from '../src/server/main.js';
import { story } from '../demo/agent.js';
import { keepIdleOpen, tempDir } from './helpers.js';

test('npm run demo tells the truth: the first receipt is sent back by a real failing test, the second one passes', async t => {
  const { workbench, project, chatId, url } = await startDemo({ language: 'en', folder: path.join(tempDir('demo-'), 'demo'), thinking: 0 });
  t.after(() => stopWorkbench(workbench));
  keepIdleOpen(workbench.server);
  const { origin } = new URL(url);
  const chats = workbench.chats!;
  const get = async <T>(route: string) => await (await fetch(origin + route)).json() as T;
  const { token } = await get<{ token: string }>('/api/session');
  const post = async <T>(route: string, body: unknown) => {
    const answer = await fetch(origin + route, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workbench-token': token }, body: JSON.stringify(body) });
    assert.ok(answer.ok, await answer.clone().text());
    return await answer.json() as T;
  };
  const receipts = `/api/workspaces/${chats.get(chatId).workspaceId}/receipts`;
  const print = async () => {
    const { checks } = await get<{ checks: string[] }>(receipts);
    assert.deepEqual(checks, ['npm test', 'npm run build']);
    const { id } = await post<ReceiptEntry>(receipts, { checks, claim: 'All tests pass.', lang: 'en' });
    for (;;) {
      const { entry, record } = await get<{ entry: ReceiptEntry; record: ReceiptRecord }>(`${receipts}/${id}`);
      if (entry.state !== 'running') return record;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  const lastWords = () => chats.store.messages(chatId, { limit: 50 }).items.findLast(item => item.role !== 'user')!.text;

  await chats.idle();
  assert.match(lastWords(), /All tests pass\.$/);
  const first = await print();
  assert.equal(first.verdict, 'failed');
  assert.deepEqual(first.checks.map(check => check.outcome), ['failed', 'passed']);
  assert.deepEqual(first.checks[0]!.reasons?.lines, ['a meeting cannot begin before and end inside another']);
  assert.deepEqual(first.code.changed.map(file => file.path), ['src/booking.js'], 'files of the workbench itself are not part of the change');

  await post(`/api/chats/${chatId}/messages`, { text: 'Not done yet.', clientMessageId: 'second' });
  await chats.idle();
  assert.match(lastWords(), /there is a new test/);
  const second = await print();
  assert.equal(second.verdict, 'passed');
  assert.equal(second.checks[0]!.tests![0]!.passed, 5);
  assert.match(readFileSync(path.join(project, 'test', 'booking.test.js'), 'utf8'), /the minute the last one ends/);

  await post(`/api/chats/${chatId}/messages`, { text: 'And now add a calendar.', clientMessageId: 'third' });
  await chats.idle();
  assert.ok(lastWords().endsWith(story.en.rest));
  assert.deepEqual(chats.get(chatId).tasks.map(task => task.status), ['completed', 'completed', 'completed']);
});

test('the demo replaces its own folder and nothing else', () => {
  const folder = path.join(tempDir('demo-'), 'demo');
  layOut(folder, 'en');
  writeFileSync(path.join(folder, 'old.txt'), '');
  layOut(folder, 'zh');
  assert.equal(existsSync(path.join(folder, 'old.txt')), false);

  const foreign = path.join(tempDir('demo-'), 'work');
  mkdirSync(foreign);
  writeFileSync(path.join(foreign, 'thesis.txt'), 'years of work');
  assert.throws(() => layOut(foreign, 'en'), /was not made by the demo/);
  assert.equal(readFileSync(path.join(foreign, 'thesis.txt'), 'utf8'), 'years of work');
});

test('it speaks the language of the computer, or the one it is asked for', () => {
  assert.equal(demoLanguage([], 'zh-CN'), 'zh');
  assert.equal(demoLanguage([], 'de-DE'), 'en');
  assert.equal(demoLanguage(['--lang', 'en'], 'zh-CN'), 'en');
});
