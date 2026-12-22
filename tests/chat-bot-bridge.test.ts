/** The bridges spend with the user's key, so a web page must not be able to use them and no request may end them. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const BOTS = [
  { id: 'grokbot', prefix: 'GROKBOT', keyEnv: 'XAI_API_KEY' },
  { id: 'muse', prefix: 'MUSE', keyEnv: 'META_MODEL_API_KEY' },
] as const;
type Bot = typeof BOTS[number];

const FAKE_KEY = 'fake-key-for-the-bridge-test';
const START_TIMEOUT = 60_000;

function bridgeEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TMP', 'TEMP', 'HOME']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return { ...env, ...extra };
}

function spawnBridge(bot: Bot, env: Record<string, string>): { child: ChildProcess; output: () => { stdout: string; stderr: string } } {
  const child = spawn(process.execPath, [fileURLToPath(new URL(`../services/${bot.id}/server.mjs`, import.meta.url))], {
    env: bridgeEnv(env), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout!.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  return { child, output: () => ({ stdout, stderr }) };
}

async function startBridge(bot: Bot, env: Record<string, string> = {}): Promise<{ port: number; child: ChildProcess; stop: () => Promise<void> }> {
  const { child, output } = spawnBridge(bot, { [`${bot.prefix}_PORT`]: '0', ...env });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`bridge did not start: ${output().stderr}`)), START_TIMEOUT);
    child.stdout!.on('data', () => {
      const line = output().stdout.split('\n').find(item => item.includes('"listening"'));
      if (!line) return;
      clearTimeout(timer);
      resolve((JSON.parse(line) as { port: number }).port);
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`bridge exited (${code}): ${output().stderr}`)); });
  });
  return { port, child, stop: async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    child.kill('SIGKILL');
    await exited;
  } };
}

async function runToExit(bot: Bot, env: Record<string, string>): Promise<{ code: number | null; stderr: string; stdout: string }> {
  const { child, output } = spawnBridge(bot, env);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`bridge kept running: ${output().stdout}${output().stderr}`)); }, START_TIMEOUT);
    child.once('close', code => { clearTimeout(timer); resolve({ code, ...output() }); });
  });
}

/** Writes the request line itself: `fetch` would clean up the very requests this test is about. */
function rawRequest(port: number, head: string[], body = ''): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write([...head, ...(body ? [`Content-Length: ${Buffer.byteLength(body)}`] : []), 'Connection: close', '', body].join('\r\n'));
    });
    let text = '';
    socket.setEncoding('utf8').on('data', chunk => { text += chunk; });
    socket.once('error', reject);
    socket.once('close', () => resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0), body: text.split('\r\n\r\n').slice(1).join('\r\n\r\n') }));
  });
}

async function fakeUpstream(): Promise<{ url: string; calls: string[]; close: () => Promise<void> }> {
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    calls.push(String(req.headers.authorization));
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'paid answer' } }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, calls,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

const QUESTION = JSON.stringify({ messages: [{ role: 'user', content: 'spend' }] });

for (const bot of BOTS) {
  test(`${bot.id}: a web page cannot spend with the key`, async () => {
    const upstream = await fakeUpstream();
    const bridge = await startBridge(bot, { [bot.keyEnv]: FAKE_KEY, [`${bot.prefix}_UPSTREAM_URL`]: upstream.url });
    const ask = (headers: Record<string, string>) => rawRequest(bridge.port, [
      'POST /v1/chat/completions HTTP/1.1',
      ...Object.entries({ Host: `127.0.0.1:${bridge.port}`, 'Content-Type': 'application/json', ...headers }).filter(([, value]) => value).map(([key, value]) => `${key}: ${value}`),
    ], QUESTION);
    try {
      const refused: Array<[string, Record<string, string>, number]> = [
        ['a name that was rebound to this machine', { Host: 'evil.example:18782' }, 403],
        ['a name that only starts like this machine', { Host: '127.0.0.1.evil.example' }, 403],
        ['user info in front of the host', { Host: `127.0.0.1:${bridge.port}@evil.example` }, 403],
        ['a foreign page', { Origin: 'https://evil.example' }, 403],
        ['a sandboxed page', { Origin: 'null' }, 403],
        ['another program on this machine that shows web pages', { Origin: 'http://127.0.0.1:3000' }, 403],
        ['a form or a no-cors request', { 'Content-Type': 'text/plain' }, 415],
        ['a body without a type', { 'Content-Type': '' }, 415],
        ['a type that only looks like JSON', { 'Content-Type': 'application/jsonp' }, 415],
      ];
      for (const [name, headers, status] of refused) {
        const answer = await ask(headers);
        assert.equal(answer.status, status, `${name}: ${answer.body}`);
        assert.ok(JSON.parse(answer.body).error.code, name);
      }
      assert.deepEqual(upstream.calls, [], 'a refused request must not reach the provider');

      const accepted: Array<Record<string, string>> = [{}, { Host: `localhost:${bridge.port}` }, { Host: `[::1]:${bridge.port}` }, { Origin: `http://127.0.0.1:${bridge.port}` },
        // Docker publishes the container's port under a port of the user's choice.
        { Host: '127.0.0.1:28782' }, { 'Content-Type': 'application/json; charset=utf-8' }];
      for (const headers of accepted) {
        const answer = await ask(headers);
        assert.equal(answer.status, 200, `${JSON.stringify(headers)}: ${answer.body}`);
      }
      assert.deepEqual(upstream.calls, accepted.map(() => `Bearer ${FAKE_KEY}`));
    } finally {
      await bridge.stop();
      await upstream.close();
    }
  });

  test(`${bot.id}: no request line ends the process`, async () => {
    const bridge = await startBridge(bot, { BOT_MOCK_MODE: '1' });
    try {
      for (const target of ['//', '/\\', '///x', '//evil.example/health', '*', 'http://[', '/%', '/%zz', '/nothing']) {
        const answer = await rawRequest(bridge.port, [`GET ${target} HTTP/1.1`, `Host: 127.0.0.1:${bridge.port}`]);
        assert.ok(answer.status === 400 || answer.status === 404, `${target} → ${answer.status} ${answer.body}`);
        assert.equal(bridge.child.exitCode, null, `${target} ended the bridge`);
      }
      const noHost = await rawRequest(bridge.port, ['GET /health HTTP/1.0']);
      assert.equal(noHost.status, 403);
      const health = await rawRequest(bridge.port, ['GET /health?from=test HTTP/1.1', `Host: 127.0.0.1:${bridge.port}`]);
      assert.equal(health.status, 200);
      assert.equal(JSON.parse(health.body).bot, bot.id);
    } finally {
      await bridge.stop();
    }
  });

  test(`${bot.id}: other addresses need an explicit word, a used port is said in one sentence`, async () => {
    for (const host of ['0.0.0.0', '::', '192.0.2.10', 'my-machine.local']) {
      const refused = await runToExit(bot, { [`${bot.prefix}_HOST`]: host, [`${bot.prefix}_PORT`]: '0', BOT_MOCK_MODE: '1' });
      assert.equal(refused.code, 1, host);
      assert.equal(refused.stdout, '', 'must not have listened');
      assert.match(refused.stderr, /BOT_ALLOW_REMOTE=1/);
      assert.equal(refused.stderr.trim().split('\n').length, 1, refused.stderr);
    }
    // The IPv4 loopback address in IPv6 dress: not on the list, yet nobody outside can reach what this test opens.
    const allowed = await startBridge(bot, { [`${bot.prefix}_HOST`]: '::ffff:127.0.0.1', BOT_MOCK_MODE: '1', BOT_ALLOW_REMOTE: '1' });
    try {
      const byName = await rawRequest(allowed.port, ['GET /health HTTP/1.1', 'Host: evil.example']);
      assert.equal(byName.status, 403, 'a name can be rebound, also when other machines may connect');
      const byAddress = await rawRequest(allowed.port, ['GET /health HTTP/1.1', 'Host: 192.0.2.10:18782']);
      assert.equal(byAddress.status, 200);
    } finally {
      await allowed.stop();
    }

    const occupied = net.createServer();
    await new Promise<void>(resolve => occupied.listen(0, '127.0.0.1', resolve));
    const port = (occupied.address() as AddressInfo).port;
    try {
      const taken = await runToExit(bot, { [`${bot.prefix}_PORT`]: String(port), BOT_MOCK_MODE: '1' });
      assert.equal(taken.code, 1);
      assert.match(taken.stderr, new RegExp(`127\\.0\\.0\\.1:${port} is already in use.*${bot.prefix}_PORT`));
      assert.equal(taken.stderr.trim().split('\n').length, 1, taken.stderr);
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()));
    }
  });
}
