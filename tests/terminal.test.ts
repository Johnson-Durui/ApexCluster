import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { TerminalManager } from '../src/chat/terminal.js';
import { HttpError } from '../src/orchestrator/errors.js';
import { tempDir } from './helpers.js';

test('输入 exit 之后继续按回车：得到一句说明，服务照常运行', { timeout: 120_000 }, async () => {
  const terminals = new TerminalManager(undefined, tempDir('terminal-exit-'));
  try {
    const { id } = terminals.create();
    terminals.sendInput(id, 'exit\n');
    // 写进已关闭管道的错误晚一步才到；没人接，它会结束整个进程，这里就是这个测试。
    let refused: unknown;
    for (const deadline = Date.now() + 90_000; !refused && Date.now() < deadline; await delay(5)) {
      try { terminals.sendInput(id, '\n'); } catch (error) { refused = error; }
    }
    assert.ok(refused instanceof HttpError);
    assert.equal(refused.status, 409);
    assert.match(refused.message, /已经结束.*新开/);
    while (terminals.snapshot(id).status === 'running') await delay(20);
    assert.equal(terminals.snapshot(id).exitCode, 0);
  } finally {
    await terminals.dispose();
  }
});
