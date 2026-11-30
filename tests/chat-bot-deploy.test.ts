import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  BotClientError,
  BotDeployManager,
  assertBotEndpoint,
  botServiceConfigSchema,
  defaultBotServiceConfig,
  defaultBotsConfig,
  listBotModels,
  parseBotsConfig,
  sendBotDirectMessage,
  type CommandRunner,
} from '../src/chat/bots/index.js';

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function startHttpServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; port: number; baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    server,
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      }),
  };
}

async function readBodyJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

test('bot config defaults use official APIs and SSRF validator rejects unsafe endpoints', () => {
  const defaults = defaultBotsConfig();
  assert.equal(defaults.grokbot.port, 18782);
  assert.equal(defaults.grokbot.model, 'grok-4.7');
  assert.equal(defaults.grokbot.upstreamBaseUrl, 'https://api.x.ai/v1');
  assert.equal(defaults.grokbot.apiKeyEnv, 'XAI_API_KEY');

  assert.equal(defaults.muse.port, 18783);
  assert.equal(defaults.muse.model, 'muse-spark-1.3');
  assert.equal(defaults.muse.upstreamBaseUrl, 'https://api.meta.ai/v1');
  assert.equal(defaults.muse.apiKeyEnv, 'META_MODEL_API_KEY');

  // Allowed: HTTPS public URLs and loopback HTTP URLs.
  assert.equal(assertBotEndpoint('https://api.x.ai/v1').protocol, 'https:');
  assert.equal(assertBotEndpoint('https://api.meta.ai/v1').protocol, 'https:');
  assert.equal(assertBotEndpoint('http://127.0.0.1:18782').hostname, '127.0.0.1');
  assert.equal(assertBotEndpoint('http://localhost:18783').hostname, 'localhost');
  assert.equal(assertBotEndpoint('http://[::1]:18782').hostname, '[::1]');

  // Rejected: external HTTP, cloud metadata/private IPs, credentials, fragments.
  const unsafeUrls = [
    'http://api.x.ai/v1',
    'http://example.com/v1',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.1:8080/v1',
    'https://192.168.1.20/v1',
    'https://172.16.0.5/v1',
    'https://user:pass@127.0.0.1:18782/v1',
    'https://api.x.ai/v1#frag',
    'file:///etc/passwd',
  ];
  for (const unsafe of unsafeUrls) {
    assert.throws(() => assertBotEndpoint(unsafe), /HTTPS|loopback|private|credentials|valid/i, `must reject ${unsafe}`);
    assert.throws(
      () => botServiceConfigSchema.parse({ ...defaultBotServiceConfig('grokbot'), upstreamBaseUrl: unsafe }),
      `schema must reject upstreamBaseUrl ${unsafe}`,
    );
  }

  const parsed = parseBotsConfig({ grokbot: { port: 19991, mockMode: true } });
  assert.equal(parsed.grokbot.port, 19991);
  assert.equal(parsed.grokbot.mockMode, true);
  assert.equal(parsed.muse.port, 18783);
});

test('local mock deployment runs grokbot and muse end-to-end with session history and clean dispose', async () => {
  const manager = new BotDeployManager({
    env: {},
    config: {
      grokbot: { mode: 'local', port: 0, mockMode: true },
      muse: { mode: 'local', port: 0, mockMode: true },
    },
  });

  let grokPid: number | undefined;
  let musePid: number | undefined;

  try {
    const [grokStatus, museStatus] = await Promise.all([manager.deploy('grokbot'), manager.deploy('muse')]);
    grokPid = grokStatus.pid;
    musePid = museStatus.pid;

    assert.equal(grokStatus.running, true);
    assert.equal(grokStatus.healthy, true);
    assert.equal(grokStatus.mode, 'local');
    assert.equal(grokStatus.serviceMode, 'mock');
    assert.equal(grokStatus.model, 'grok-4.7');
    assert.ok(grokPid && isProcessAlive(grokPid));

    assert.equal(museStatus.running, true);
    assert.equal(museStatus.healthy, true);
    assert.equal(museStatus.mode, 'local');
    assert.equal(museStatus.serviceMode, 'mock');
    assert.equal(museStatus.model, 'muse-spark-1.3');
    assert.ok(musePid && isProcessAlive(musePid));

    const allStatuses = await manager.statusAll();
    assert.equal(allStatuses.length, 2);
    assert.ok(allStatuses.every(item => item.healthy && item.running));

    const [grokModels, museModels] = await Promise.all([
      listBotModels(grokStatus.endpoint),
      listBotModels(museStatus.endpoint),
    ]);
    assert.ok(grokModels.includes('grok-4.7'));
    assert.ok(museModels.includes('muse-spark-1.3'));

    // Multi-turn direct chat continuity in mock mode.
    const grokTurn1 = await sendBotDirectMessage({
      botId: 'grokbot',
      message: 'Remember code-phrase alpha-9',
      sessionId: 'sess-grok-1',
      deployer: manager,
    });
    assert.equal(grokTurn1.botId, 'grokbot');
    assert.equal(grokTurn1.mode, 'mock');
    assert.equal(grokTurn1.sessionId, 'sess-grok-1');
    assert.match(grokTurn1.content, /grokbot:mock:grok-4\.7/);
    assert.match(grokTurn1.content, /alpha-9/);
    assert.ok(grokTurn1.usage && (grokTurn1.usage.totalTokens ?? 0) > 0);

    const grokTurn2 = await sendBotDirectMessage({
      botId: 'grokbot',
      message: 'Repeat what I said earlier',
      sessionId: 'sess-grok-1',
      deployer: manager,
    });
    assert.match(grokTurn2.content, /context turns: 1/);
    assert.match(grokTurn2.content, /alpha-9/);

    const museTurn1 = await sendBotDirectMessage({
      botId: 'muse',
      message: 'Plan an afternoon walk',
      sessionId: 'sess-muse-1',
      deployer: manager,
    });
    assert.equal(museTurn1.botId, 'muse');
    assert.equal(museTurn1.mode, 'mock');
    assert.match(museTurn1.content, /muse:mock:muse-spark-1\.3/);
    assert.match(museTurn1.content, /Plan an afternoon walk/);

    const stoppedGrok = await manager.stop('grokbot');
    assert.equal(stoppedGrok.running, false);
    assert.equal(stoppedGrok.healthy, false);
    assert.equal(stoppedGrok.mode, 'stopped');
    assert.equal(isProcessAlive(grokPid), false, 'grokbot child process must exit on stop()');
  } finally {
    await manager.dispose();
  }

  assert.ok(musePid);
  assert.equal(isProcessAlive(musePid), false, 'muse child process must exit on dispose()');
});

test('local deployment forwards to loopback OpenAI upstream with auth and bounded session history', async () => {
  const captured: Array<{ auth: string; model: unknown; messages: Array<{ role: string; content: string }> }> = [];

  const fakeUpstream = await startHttpServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    const body = await readBodyJson(req);
    const messages = Array.isArray(body.messages) ? (body.messages as Array<{ role: string; content: string }>) : [];
    captured.push({
      auth: String(req.headers.authorization ?? ''),
      model: body.model,
      messages,
    });
    const last = messages[messages.length - 1]?.content ?? '';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-local-upstream',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: `upstream(${String(body.model)})#${messages.length}:${last}` },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }),
    );
  });

  const manager = new BotDeployManager({
    env: {
      XAI_API_KEY: 'local-test-xai-token',
      META_MODEL_API_KEY: 'local-test-muse-token',
    },
    config: {
      grokbot: {
        mode: 'local',
        port: 0,
        mockMode: false,
        upstreamBaseUrl: `${fakeUpstream.baseUrl}/v1`,
      },
      muse: {
        mode: 'local',
        port: 0,
        mockMode: false,
        upstreamBaseUrl: `${fakeUpstream.baseUrl}/v1`,
      },
    },
  });

  const pids: number[] = [];
  try {
    const [grokStatus, museStatus] = await Promise.all([manager.deploy('grokbot'), manager.deploy('muse')]);
    if (grokStatus.pid) pids.push(grokStatus.pid);
    if (museStatus.pid) pids.push(museStatus.pid);

    assert.equal(grokStatus.upstreamConfigured, true);
    assert.equal(grokStatus.serviceMode, 'upstream');
    assert.equal(museStatus.upstreamConfigured, true);
    assert.equal(museStatus.serviceMode, 'upstream');

    const g1 = await sendBotDirectMessage({
      botId: 'grokbot',
      message: 'first question',
      sessionId: 'upstream-sess-1',
      deployer: manager,
    });
    assert.equal(g1.mode, 'upstream');
    assert.equal(g1.content, 'upstream(grok-4.7)#1:first question');
    assert.deepEqual(g1.usage, { promptTokens: 12, completionTokens: 8, totalTokens: 20 });

    const g2 = await sendBotDirectMessage({
      botId: 'grokbot',
      message: 'follow-up question',
      sessionId: 'upstream-sess-1',
      deployer: manager,
    });
    assert.equal(g2.content, 'upstream(grok-4.7)#3:follow-up question');
    assert.equal(captured[0]?.auth, 'Bearer local-test-xai-token');
    assert.equal(captured[1]?.messages.length, 3);
    assert.equal(captured[1]?.messages[0]?.content, 'first question');
    assert.equal(captured[1]?.messages[1]?.role, 'assistant');
    assert.equal(captured[1]?.messages[2]?.content, 'follow-up question');

    const m1 = await sendBotDirectMessage({
      botId: 'muse',
      message: 'hello muse',
      sessionId: 'muse-upstream-1',
      deployer: manager,
    });
    assert.equal(m1.mode, 'upstream');
    assert.equal(m1.content, 'upstream(muse-spark-1.3)#1:hello muse');
    assert.equal(captured[2]?.auth, 'Bearer local-test-muse-token');

    // Verify per-session history is bounded to max 20 prior turns (40 historical + 1 current = 41 messages).
    for (let i = 1; i <= 22; i += 1) {
      await sendBotDirectMessage({
        botId: 'muse',
        message: `turn-${i}`,
        sessionId: 'bounded-history',
        deployer: manager,
      });
    }
    const lastCaptured = captured[captured.length - 1];
    assert.ok(lastCaptured);
    assert.equal(lastCaptured.messages.length, 41, 'session history must be capped at 20 turns (40 msgs) + current prompt');
    assert.equal(lastCaptured.messages[0]?.content, 'turn-2');
    assert.equal(lastCaptured.messages[lastCaptured.messages.length - 1]?.content, 'turn-22');
  } finally {
    await manager.dispose();
    await fakeUpstream.close();
  }

  for (const pid of pids) {
    assert.equal(isProcessAlive(pid), false, `child process ${pid} must not leak`);
  }
});

test('missing API key returns actionable HTTP 503 error when mock mode is disabled', async () => {
  const manager = new BotDeployManager({
    env: {},
    config: {
      grokbot: { mode: 'local', port: 0, mockMode: false },
      muse: { mode: 'local', port: 0, mockMode: false },
    },
  });

  try {
    const [grokStatus, museStatus] = await Promise.all([manager.deploy('grokbot'), manager.deploy('muse')]);
    assert.equal(grokStatus.healthy, true);
    assert.equal(grokStatus.upstreamConfigured, false);
    assert.equal(museStatus.healthy, true);
    assert.equal(museStatus.upstreamConfigured, false);

    await assert.rejects(
      sendBotDirectMessage({ botId: 'grokbot', message: 'hello', deployer: manager }),
      (error: unknown) => {
        assert.ok(error instanceof BotClientError);
        assert.equal(error.code, 'missing_api_key');
        assert.equal(error.statusCode, 503);
        assert.match(error.message, /XAI_API_KEY/);
        assert.match(error.message, /GROKBOT_UPSTREAM_URL/);
        return true;
      },
    );

    await assert.rejects(
      sendBotDirectMessage({ botId: 'muse', message: 'hello', deployer: manager }),
      (error: unknown) => {
        assert.ok(error instanceof BotClientError);
        assert.equal(error.code, 'missing_api_key');
        assert.equal(error.statusCode, 503);
        assert.match(error.message, /META_MODEL_API_KEY/);
        assert.match(error.message, /MUSE_UPSTREAM_URL/);
        return true;
      },
    );
  } finally {
    await manager.dispose();
  }
});

test('direct client enforces SSRF endpoint checks and supports autoDeployIfStopped', async () => {
  await assert.rejects(
    sendBotDirectMessage({
      botId: 'grokbot',
      message: 'test',
      config: { endpoint: 'http://example.com' },
    }),
    (error: unknown) => {
      assert.ok(error instanceof BotClientError);
      assert.equal(error.code, 'invalid_endpoint');
      assert.equal(error.statusCode, 400);
      return true;
    },
  );

  const manager = new BotDeployManager({
    env: {},
    config: {
      grokbot: { mode: 'local', port: 0, mockMode: true, autoDeployIfStopped: false },
    },
  });

  try {
    await assert.rejects(
      sendBotDirectMessage({ botId: 'grokbot', message: 'hello', deployer: manager }),
      (error: unknown) => {
        assert.ok(error instanceof BotClientError);
        assert.equal(error.code, 'bot_not_deployed');
        assert.equal(error.statusCode, 503);
        return true;
      },
    );

    const autoResult = await sendBotDirectMessage({
      botId: 'grokbot',
      message: 'auto-start check',
      deployer: manager,
      config: { autoDeployIfStopped: true },
    });
    assert.equal(autoResult.botId, 'grokbot');
    assert.equal(autoResult.mode, 'mock');
    assert.match(autoResult.content, /auto-start check/);
  } finally {
    await manager.dispose();
  }
});

test('auto mode uses structured Docker Compose argv when available and falls back to local Node when unavailable', async () => {
  const healthServer = await startHttpServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          bot: 'grokbot',
          version: '1.0.0',
          model: 'grok-4.7',
          mode: 'mock',
          upstreamConfigured: false,
          uptimeSec: 1,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const dockerCalls: Array<{ command: string; args: readonly string[] }> = [];
  const fakeRunner: CommandRunner = async (command, args) => {
    dockerCalls.push({ command, args: [...args] });
    return { exitCode: 0, stdout: 'ok', stderr: '' };
  };

  const dockerManager = new BotDeployManager({
    env: {},
    dockerDetector: async () => true,
    commandRunner: fakeRunner,
    config: {
      grokbot: { mode: 'auto', port: healthServer.port, mockMode: true },
    },
  });

  try {
    const deployed = await dockerManager.deploy('grokbot');
    assert.equal(deployed.mode, 'docker');
    assert.equal(deployed.healthy, true);
    assert.equal(dockerCalls.length, 1);
    assert.equal(dockerCalls[0]?.command, 'docker');
    assert.deepEqual(dockerCalls[0]?.args.slice(0, 2), ['compose', '-f']);
    assert.deepEqual(dockerCalls[0]?.args.slice(3), ['--profile', 'grokbot', 'up', '-d', '--build']);

    await dockerManager.stop('grokbot');
    assert.equal(dockerCalls.length, 2);
    assert.deepEqual(dockerCalls[1]?.args.slice(3), ['--profile', 'grokbot', 'stop', 'grokbot']);
  } finally {
    await dockerManager.dispose();
    await healthServer.close();
  }

  // Fallback path when Docker is unavailable in auto mode.
  const fallbackManager = new BotDeployManager({
    env: {},
    dockerDetector: async () => false,
    config: {
      muse: { mode: 'auto', port: 0, mockMode: true },
    },
  });

  let fallbackPid: number | undefined;
  try {
    const deployed = await fallbackManager.deploy('muse');
    fallbackPid = deployed.pid;
    assert.equal(deployed.mode, 'local');
    assert.equal(deployed.healthy, true);
    assert.ok(fallbackPid && isProcessAlive(fallbackPid));
  } finally {
    await fallbackManager.dispose();
  }
  assert.ok(fallbackPid);
  assert.equal(isProcessAlive(fallbackPid), false);
});
