import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CapabilityCall } from '../src/chat/capability-contract.js';
import type { ChatAttachment, ChatRecord } from '../src/chat/types.js';
import {
  createResilientImageInspector,
  defaultGptImageMediaConfig,
  gptImageMediaSchema,
  GptImageProvider,
  inspectImageLocal,
  isGptImageModel,
} from '../src/chat/media/index.js';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

// Minimal valid 2x3 JPEG (SOI + SOF0 + SOS + dummy entropy + EOI)
function makeMinimalJpeg(width = 2, height = 3): Buffer {
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof0, sos, Buffer.from([0x00, 0x7f, 0xff, 0xd9])]);
}

// Minimal valid VP8L lossless WebP (width x height)
function makeMinimalWebpLossless(width = 4, height = 6): Buffer {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  const vp8l = Buffer.alloc(10);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(bits >>> 0, 1);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + 8 + vp8l.length, 4);
  header.write('WEBP', 8, 'ascii');
  const chunkHead = Buffer.alloc(8);
  chunkHead.write('VP8L', 0, 'ascii');
  chunkHead.writeUInt32LE(vp8l.length, 4);
  return Buffer.concat([header, chunkHead, vp8l]);
}

// Minimal valid VP8 lossy WebP (width x height)
function makeMinimalWebpLossy(width = 16, height = 12): Buffer {
  const vp8 = Buffer.alloc(12);
  vp8[0] = 0x10; // keyframe bit = 0
  vp8[3] = 0x9d;
  vp8[4] = 0x01;
  vp8[5] = 0x2a;
  vp8.writeUInt16LE(width, 6);
  vp8.writeUInt16LE(height, 8);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + 8 + vp8.length, 4);
  header.write('WEBP', 8, 'ascii');
  const chunkHead = Buffer.alloc(8);
  chunkHead.write('VP8 ', 0, 'ascii');
  chunkHead.writeUInt32LE(vp8.length, 4);
  return Buffer.concat([header, chunkHead, vp8]);
}

// Minimal valid VP8X extended WebP with VP8L payload
function makeMinimalWebpExtended(width = 20, height = 10): Buffer {
  const vp8x = Buffer.alloc(10);
  const wMinus = width - 1;
  const hMinus = height - 1;
  vp8x[4] = wMinus & 0xff;
  vp8x[5] = (wMinus >> 8) & 0xff;
  vp8x[6] = (wMinus >> 16) & 0xff;
  vp8x[7] = hMinus & 0xff;
  vp8x[8] = (hMinus >> 8) & 0xff;
  vp8x[9] = (hMinus >> 16) & 0xff;
  const vp8xHead = Buffer.alloc(8);
  vp8xHead.write('VP8X', 0, 'ascii');
  vp8xHead.writeUInt32LE(vp8x.length, 4);

  const vp8l = Buffer.alloc(6);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  const vp8lHead = Buffer.alloc(8);
  vp8lHead.write('VP8L', 0, 'ascii');
  vp8lHead.writeUInt32LE(vp8l.length, 4);

  const body = Buffer.concat([vp8xHead, vp8x, vp8lHead, vp8l]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, body]);
}

const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

const emptyChat = (): ChatRecord => ({
  version: 1,
  id: 'chat-img',
  title: 'test',
  createdAt: '',
  updatedAt: '',
  seq: 0,
  messageSeq: 0,
  turns: [],
  tasks: [],
  invocations: [],
  tickets: [],
  artifacts: [],
  checkpoints: [],
  constraintMessageIds: [],
});

const makeContext = (signal = new AbortController().signal): CapabilityCall => ({
  chat: emptyChat(),
  task: {
    id: 'task-1',
    turnId: 'turn-1',
    role: 'claude',
    goal: 'image test',
    status: 'running',
    createdAt: '',
    updatedAt: '',
    segment: 1,
    invocationIds: [],
    noProgressSegments: 0,
    mode: 'read',
  },
  invocation: {
    id: 'inv-1',
    taskId: 'task-1',
    segment: 1,
    status: 'running',
    startedAt: '',
    toolCount: 0,
    promptVersion: 'v1',
    inputEstimate: 0,
    contextWindow: null,
    contextUsed: null,
  },
  toolCallId: 'tc-1',
  signal,
});

function makeTmpRoot(prefix: string): string {
  const base = path.join(process.cwd(), '.test-tmp');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(path.join(base, prefix));
}

test('gptImageMediaSchema enforces frozen defaults, strict keys and secret-free args', () => {
  const defaults = defaultGptImageMediaConfig();
  assert.deepEqual(defaults, {
    enabled: true,
    mode: 'local-http',
    model: 'gpt-image-2.6-sunburst',
    endpoint: 'http://127.0.0.1:8045/v1/images/generations',
    editEndpoint: 'http://127.0.0.1:8045/v1/images/edits',
    apiKeyEnv: '',
    allowPaidCalls: false,
    command: '',
    args: [],
    quality: 'high',
    complexity: 'medium',
    outputFormat: 'png',
    timeoutMs: 180_000,
    maxOutputBytes: 33_554_432,
  });

  const apiPreset = defaultGptImageMediaConfig('openai-api');
  assert.equal(apiPreset.endpoint, 'https://api.openai.com/v1/images/generations');
  assert.equal(apiPreset.apiKeyEnv, 'OPENAI_API_KEY');
  assert.equal(apiPreset.allowPaidCalls, false);

  assert.equal(isGptImageModel('gpt-image-2.6-sunburst'), true);
  assert.equal(isGptImageModel('gpt-image-2.6-flare'), true);
  assert.equal(isGptImageModel('dall-e-3'), false);

  assert.throws(() => gptImageMediaSchema.parse({ unknownKey: true }));
  assert.throws(() => gptImageMediaSchema.parse({ args: ['--api-key=sk-secret'] }), /凭据/);
  assert.throws(() => gptImageMediaSchema.parse({ timeoutMs: 300_001 }));
});

test('inspectImageLocal validates PNG/JPEG/WebP structure fail-closed and rejects corrupt bytes', () => {
  assert.deepEqual(inspectImageLocal(VALID_PNG, 'ok.png'), {
    mime: 'image/png',
    width: 1,
    height: 1,
    bytes: VALID_PNG.length,
  });

  const jpeg = makeMinimalJpeg(320, 240);
  assert.deepEqual(inspectImageLocal(jpeg, 'ok.jpg'), {
    mime: 'image/jpeg',
    width: 320,
    height: 240,
    bytes: jpeg.length,
  });

  const webpLossless = makeMinimalWebpLossless(64, 48);
  assert.deepEqual(inspectImageLocal(webpLossless, 'lossless.webp'), {
    mime: 'image/webp',
    width: 64,
    height: 48,
    bytes: webpLossless.length,
  });

  const webpLossy = makeMinimalWebpLossy(128, 96);
  assert.deepEqual(inspectImageLocal(webpLossy, 'lossy.webp'), {
    mime: 'image/webp',
    width: 128,
    height: 96,
    bytes: webpLossy.length,
  });

  const webpExt = makeMinimalWebpExtended(400, 300);
  assert.deepEqual(inspectImageLocal(webpExt, 'ext.webp'), {
    mime: 'image/webp',
    width: 400,
    height: 300,
    bytes: webpExt.length,
  });

  // Fail-closed corruption checks
  assert.throws(() => inspectImageLocal(Buffer.alloc(0), 'empty.png'));
  assert.throws(() => inspectImageLocal(Buffer.from('not an image'), 'fake.png'));
  assert.throws(() => inspectImageLocal(VALID_PNG.subarray(0, 28), 'trunc.png'));
  const badCrcPng = Buffer.from(VALID_PNG);
  badCrcPng[29] = badCrcPng[29]! ^ 0xff;
  assert.throws(() => inspectImageLocal(badCrcPng, 'badcrc.png'), /CRC/);
  assert.throws(() => inspectImageLocal(jpeg.subarray(0, jpeg.length - 2), 'no-eoi.jpg'), /EOI/);
  assert.throws(() => inspectImageLocal(webpLossless.subarray(0, webpLossless.length - 4), 'trunc.webp'), /截断/);
  assert.throws(() => inspectImageLocal(makeMinimalJpeg(20_000, 10), 'too-wide.jpg'), /超出/);
});

test('createResilientImageInspector falls back on 503/offline but preserves 415/422 validation errors', async () => {
  const signal = new AbortController().signal;

  // Offline 503 fallback succeeds for valid PNG
  const offlineInspector = createResilientImageInspector(async () => {
    const err = new Error('文档容器未就绪') as Error & { status?: number };
    err.status = 503;
    throw err;
  });
  const localResult = await offlineInspector({ name: 'a.png', mime: 'image/png', bytes: VALID_PNG }, signal);
  assert.equal(localResult.mime, 'image/png');
  assert.equal(localResult.width, 1);

  // Declared MIME mismatch fails closed during local fallback
  await assert.rejects(
    offlineInspector({ name: 'a.jpg', mime: 'image/jpeg', bytes: VALID_PNG }, signal),
    /不一致/,
  );

  // Network ECONNREFUSED falls back cleanly
  const refusedInspector = createResilientImageInspector(async () => {
    const err = new Error('fetch failed') as Error & { code?: string };
    err.code = 'ECONNREFUSED';
    throw err;
  });
  assert.equal((await refusedInspector({ name: 'a.png', mime: 'application/octet-stream', bytes: VALID_PNG }, signal)).width, 1);

  // Worker reachable 422 corruption error MUST NOT fall back silently
  const strictInspector = createResilientImageInspector(async () => {
    const err = new Error('文档服务：损坏图片') as Error & { status?: number };
    err.status = 422;
    throw err;
  });
  await assert.rejects(strictInspector({ name: 'a.png', mime: 'image/png', bytes: VALID_PNG }, signal), /损坏图片/);
});

test('GptImageProvider local-http supports 2.6 sunburst/flare, omits response_format, handles b64_json, url download and reference edit without paid gate', async () => {
  const root = makeTmpRoot('gpt-img-http-');
  const seenRequests: Array<{ url: string; contentType: string; json?: Record<string, unknown>; rawBody?: string }> = [];
  const webpBytes = makeMinimalWebpLossless(32, 32);

  let port = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/download/flare.webp') {
      res.setHeader('content-type', 'image/webp');
      return res.end(webpBytes);
    }
    if (req.method === 'GET' && req.url === '/download/oversized.png') {
      res.setHeader('content-type', 'image/png');
      return res.end(Buffer.alloc(4096));
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const contentType = String(req.headers['content-type'] ?? '');
    if (contentType.includes('application/json')) {
      const json = JSON.parse(rawBody) as Record<string, unknown>;
      seenRequests.push({ url: req.url ?? '', contentType, json });
      if (json.model === 'gpt-image-2.6-flare') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${port}/download/flare.webp` }] }));
      }
      if (json.prompt === 'oversized-url') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${port}/download/oversized.png` }] }));
      }
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ data: [{ b64_json: VALID_PNG.toString('base64') }] }));
    }
    seenRequests.push({ url: req.url ?? '', contentType, rawBody });
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ data: [{ b64_json: VALID_PNG.toString('base64') }] }));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  port = address.port;

  const refMeta: ChatAttachment = {
    id: 'ref-1',
    name: 'source.png',
    bytes: VALID_PNG.length,
    hash: sha(VALID_PNG),
    mime: 'image/png',
    createdAt: '',
    source: 'upload',
    messageIds: ['m1'],
  };

  try {
    const provider = new GptImageProvider({
      workRoot: root,
      readFile: (_chat, id) => {
        if (id !== 'ref-1') throw new Error('missing');
        return { metadata: refMeta, bytes: VALID_PNG };
      },
    });

    const baseCfg = gptImageMediaSchema.parse({
      enabled: true,
      mode: 'local-http',
      model: 'gpt-image-2.6-sunburst',
      endpoint: `http://127.0.0.1:${address.port}/v1/images/generations`,
      editEndpoint: `http://127.0.0.1:${address.port}/v1/images/edits`,
      allowPaidCalls: false,
      apiKeyEnv: '',
      quality: 'xhigh',
      complexity: 'high',
      outputFormat: 'png',
    });

    assert.equal(provider.definitions(baseCfg).length, 1);
    const sunburstReply = await provider.call('image_generate', { prompt: 'cyberpunk skyline', size: '1536x1024' }, makeContext(), baseCfg);
    assert.equal(sunburstReply.files?.[0]?.mime, 'image/png');
    assert.deepEqual(sunburstReply.files?.[0]?.bytes, VALID_PNG);
    const req1 = seenRequests.at(-1)!.json!;
    assert.equal(req1.model, 'gpt-image-2.6-sunburst');
    assert.equal(Object.hasOwn(req1, 'response_format'), false, 'gpt-image-* MUST omit response_format');
    assert.equal(req1.quality, 'xhigh');
    assert.equal(req1.complexity, 'high');
    assert.equal(req1.output_format, 'png');

    // Auto quality/complexity omitted; flare returns url which gets downloaded & inspected
    const flareCfg = { ...baseCfg, model: 'gpt-image-2.6-flare', quality: 'auto' as const, complexity: 'auto' as const, outputFormat: 'webp' as const };
    const flareReply = await provider.call('image_generate', { prompt: 'fast sketch' }, makeContext(), flareCfg);
    assert.equal(flareReply.files?.[0]?.mime, 'image/webp');
    assert.deepEqual(flareReply.files?.[0]?.bytes, webpBytes);
    const req2 = seenRequests.at(-1)!.json!;
    assert.equal(Object.hasOwn(req2, 'quality'), false);
    assert.equal(Object.hasOwn(req2, 'complexity'), false);
    assert.equal(req2.output_format, 'webp');

    // Non-gpt-image model retains response_format: 'b64_json'
    const legacyCfg = { ...baseCfg, model: 'sdxl-local' };
    await provider.call('image_generate', { prompt: 'legacy' }, makeContext(), legacyCfg);
    assert.equal(seenRequests.at(-1)!.json!.response_format, 'b64_json');

    // URL download enforces maxOutputBytes
    const smallLimitCfg = { ...baseCfg, maxOutputBytes: 1024 };
    await assert.rejects(
      provider.call('image_generate', { prompt: 'oversized-url' }, makeContext(), smallLimitCfg),
      /字节上限/,
    );

    // Reference image edit sends multipart to editEndpoint and records inputHashes
    const editReply = await provider.call(
      'image_generate',
      { prompt: 'add neon rain', referenceFileId: 'ref-1' },
      makeContext(),
      baseCfg,
    );
    assert.equal(seenRequests.at(-1)!.url, '/v1/images/edits');
    assert.match(seenRequests.at(-1)!.contentType, /^multipart\/form-data;/);
    assert.match(seenRequests.at(-1)!.rawBody ?? '', /name="model"\r\n\r\ngpt-image-2\.6-sunburst/);
    assert.deepEqual(editReply.files?.[0]?.inputHashes, [refMeta.hash]);

    // Paid gates for openai-api and non-loopback endpoints
    const unpaidApi = defaultGptImageMediaConfig('openai-api');
    assert.deepEqual(provider.definitions(unpaidApi), []);
    assert.equal(provider.status(unpaidApi).state, 'disabled');
    await assert.rejects(provider.call('image_generate', { prompt: 'blocked' }, makeContext(), unpaidApi), /allowPaidCalls/);

    const unpaidRemoteLocalHttp = { ...baseCfg, endpoint: 'https://images.example.com/v1/images/generations', allowPaidCalls: false };
    assert.deepEqual(provider.definitions(unpaidRemoteLocalHttp), []);
    await assert.rejects(provider.call('image_generate', { prompt: 'blocked' }, makeContext(), unpaidRemoteLocalHttp), /allowPaidCalls/);

    // openai-api mode with allowPaidCalls: true requires configured apiKeyEnv and sends Bearer token
    const apiEnv = 'DMW_TEST_GPT_IMAGE_KEY';
    const paidApiCfg = gptImageMediaSchema.parse({
      enabled: true,
      mode: 'openai-api',
      model: 'gpt-image-2.6-sunburst',
      endpoint: `http://127.0.0.1:${port}/v1/images/generations`,
      apiKeyEnv: apiEnv,
      allowPaidCalls: true,
    });
    const providerMissingKey = new GptImageProvider({
      workRoot: root,
      readFile: () => ({ metadata: refMeta, bytes: VALID_PNG }),
      env: {},
    });
    assert.equal(providerMissingKey.status(paidApiCfg).state, 'unconfigured');
    await assert.rejects(providerMissingKey.call('image_generate', { prompt: 'missing key' }, makeContext(), paidApiCfg), /DMW_TEST_GPT_IMAGE_KEY/);

    const providerWithKey = new GptImageProvider({
      workRoot: root,
      readFile: () => ({ metadata: refMeta, bytes: VALID_PNG }),
      env: { [apiEnv]: 'test-openai-bearer' },
    });
    const paidReply = await providerWithKey.call('image_generate', { prompt: 'paid ok' }, makeContext(), paidApiCfg);
    assert.deepEqual(paidReply.files?.[0]?.bytes, VALID_PNG);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test('GptImageProvider local-cli runs with shell:false, stages reference image, and cleans temp dir', async () => {
  const root = makeTmpRoot('gpt-img-cli-');
  const scriptPath = path.join(root, 'stub-gpt-image.mjs');
  writeFileSync(
    scriptPath,
    `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
if (!req.prompt || !req.outputPath) process.exit(2);
if (req.referencePath && !existsSync(req.referencePath)) process.exit(3);
const png = Buffer.from('${VALID_PNG.toString('base64')}', 'base64');
if (process.argv.includes('--stdout-b64')) {
  process.stdout.write(JSON.stringify({ b64_json: png.toString('base64') }));
} else {
  writeFileSync(req.outputPath, png);
}
`,
    'utf8',
  );

  const refMeta: ChatAttachment = {
    id: 'ref-cli',
    name: 'in.png',
    bytes: VALID_PNG.length,
    hash: sha(VALID_PNG),
    mime: 'image/png',
    createdAt: '',
    source: 'upload',
    messageIds: ['m1'],
  };

  try {
    const provider = new GptImageProvider({
      workRoot: root,
      readFile: () => ({ metadata: refMeta, bytes: VALID_PNG }),
    });

    const cfgFile = gptImageMediaSchema.parse({
      enabled: true,
      mode: 'local-cli',
      model: 'gpt-image-2.6-sunburst',
      command: scriptPath,
      args: ['--out', '{{output}}'],
    });
    const res1 = await provider.call('image_generate', { prompt: 'cli output file', referenceFileId: 'ref-cli' }, makeContext(), cfgFile);
    assert.deepEqual(res1.files?.[0]?.bytes, VALID_PNG);
    assert.deepEqual(res1.files?.[0]?.inputHashes, [refMeta.hash]);

    const cfgStdout = { ...cfgFile, args: ['--stdout-b64'] };
    const res2 = await provider.call('image_generate', { prompt: 'cli stdout b64' }, makeContext(), cfgStdout);
    assert.deepEqual(res2.files?.[0]?.bytes, VALID_PNG);

    // Temp job directories MUST be cleaned up in finally
    const tmpDir = path.join(root, 'gpt-image-tmp');
    assert.deepEqual(readdirSync(tmpDir), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
