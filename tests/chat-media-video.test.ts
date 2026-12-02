import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CapabilityCall } from '../src/chat/capability-contract.js';
import type { ChatAttachment, ChatRecord } from '../src/chat/types.js';
import {
  buildMinimaxComfyGraph,
  defaultVideoMediaConfig,
  extractComfyVideoOutput,
  resolveFfmpegBinaries,
  resolveMinimaxInstallDir,
  snapMinimaxDim,
  snapMinimaxLength,
  videoMediaSchema,
  VideoServiceManager,
} from '../src/chat/media/index.js';
import { extractVideoBytesFromRecord } from '../src/chat/media/helpers.js';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const MINIMAL_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
]);

const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

const emptyChat = (): ChatRecord => ({
  version: 1,
  id: 'chat-vid',
  title: 'video test',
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
    id: 'task-v',
    turnId: 'turn-v',
    role: 'claude',
    goal: 'video test',
    status: 'running',
    createdAt: '',
    updatedAt: '',
    segment: 1,
    invocationIds: [],
    noProgressSegments: 0,
    mode: 'read',
  },
  invocation: {
    id: 'inv-v',
    taskId: 'task-v',
    segment: 1,
    status: 'running',
    startedAt: '',
    toolCount: 0,
    promptVersion: 'v1',
    inputEstimate: 0,
    contextWindow: null,
    contextUsed: null,
  },
  toolCallId: 'tc-v',
  signal,
});

function makeTmpRoot(prefix: string): string {
  const base = path.join(process.cwd(), '.test-tmp');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(path.join(base, prefix));
}

function makeAttachmentReader(files: Record<string, { name: string; mime: string; bytes: Buffer }>) {
  return (_chat: ChatRecord, fileId: string) => {
    const item = files[fileId];
    if (!item) throw new Error(`missing file ${fileId}`);
    const metadata: ChatAttachment = {
      id: fileId,
      name: item.name,
      bytes: item.bytes.length,
      hash: sha(item.bytes),
      mime: item.mime,
      createdAt: '',
      source: 'upload',
      messageIds: ['m1'],
    };
    return { metadata, bytes: item.bytes };
  };
}

test('videoMediaSchema matches frozen defaults and validates bounds strictly', () => {
  const cfg = defaultVideoMediaConfig();
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.provider, 'builtin-ffmpeg');
  assert.equal(cfg.timeoutMs, 600_000);
  assert.equal(cfg.maxOutputBytes, 104_857_600);
  assert.equal(cfg.builtin.motionEffect, 'ken-burns');
  assert.equal(cfg.minimax.endpoint, 'http://127.0.0.1:8188');
  assert.equal(cfg.minimax.installDir, '');
  assert.equal(cfg.minimax.unetModel, 'minimax_h3_fl2va_pruned_int8_convrot.safetensors');
  assert.equal(cfg.minimax.loraModel, 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors');
  assert.equal(cfg.minimax.clipModel, 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors');
  assert.equal(cfg.minimax.videoVaeModel, 'minimax_h3_video_vae_int8_convrot.safetensors');
  assert.equal(cfg.minimax.audioVaeModel, 'minimax_h3_audio_vae_fp32.safetensors');
  assert.equal(cfg.seedance.transport, 'mcp-http');
  assert.equal(cfg.seedance.endpoint, 'http://127.0.0.1:19876/mcp');
  assert.equal(cfg.seedance.jianyingKind, 'hub');
  assert.equal(cfg.flow.transport, 'local-http');
  assert.equal(cfg.flow.model, 'veo-3.1-lite');
  assert.equal(cfg.flow.allowPaidCalls, false);

  assert.throws(() => videoMediaSchema.parse({ unknown: 1 }));
  assert.throws(() => videoMediaSchema.parse({ seedance: { args: ['--token=secret'] } }), /凭据/);
});

test('MiniMax-H3 snapping math, 15-17 node ComfyUI graph builder and SaveVideo output parsing', () => {
  assert.equal(snapMinimaxDim(850), 864);
  assert.equal(snapMinimaxDim(480), 480);
  assert.equal(snapMinimaxDim(16), 32);
  assert.equal(snapMinimaxLength(5), 124);
  assert.equal(snapMinimaxLength(10), 243);
  assert.equal(snapMinimaxLength(15), 362);

  const cfg = defaultVideoMediaConfig().minimax;
  const baseParams = {
    prompt: 'ocean waves at sunset',
    width: 864,
    height: 480,
    length: 124,
    steps: 8,
    seed: 42,
    enableAudio: true,
    filenamePrefix: 'DMW/test',
    unetModel: cfg.unetModel,
    loraModel: cfg.loraModel,
    clipModel: cfg.clipModel,
    videoVaeModel: cfg.videoVaeModel,
    audioVaeModel: cfg.audioVaeModel,
  };

  // T2V with audio -> 15 nodes
  const t2v = buildMinimaxComfyGraph(baseParams);
  assert.equal(Object.keys(t2v).length, 15);
  assert.equal(t2v['6']?.class_type, 'MiniMaxH3ImageToVideo');
  assert.equal(t2v['14']?.inputs.fps, 24);
  assert.deepEqual(t2v['14']?.inputs.audio, ['13', 0]);
  assert.equal(t2v['15']?.class_type, 'SaveVideo');

  // I2V -> 16 nodes
  const i2v = buildMinimaxComfyGraph({ ...baseParams, firstFrameRef: 'dmw/first.png' });
  assert.equal(Object.keys(i2v).length, 16);
  assert.equal(i2v['16']?.class_type, 'LoadImage');
  assert.deepEqual(i2v['6']?.inputs.first_frame, ['16', 0]);

  // FL2V -> 17 nodes
  const fl2v = buildMinimaxComfyGraph({ ...baseParams, firstFrameRef: 'dmw/a.png', lastFrameRef: 'dmw/b.png' });
  assert.equal(Object.keys(fl2v).length, 17);
  assert.deepEqual(fl2v['6']?.inputs.first_frame, ['16', 0]);
  assert.deepEqual(fl2v['6']?.inputs.last_frame, ['17', 0]);

  // SaveVideo puts mp4 under outputs["15"].images[0]
  const extracted = extractComfyVideoOutput({
    outputs: { '15': { images: [{ filename: 'DMW_00001_.mp4', subfolder: 'DMW', type: 'output' }], animated: [true] } },
  });
  assert.deepEqual(extracted, { filename: 'DMW_00001_.mp4', subfolder: 'DMW', type: 'output' });
});

test('builtin-ffmpeg discovers binaries under search root, runs storyboard/procedural/abort cleanly and cleans temp dir', async () => {
  const root = makeTmpRoot('vid-ffmpeg-');
  const fakeToolsRoot = path.join(root, 'media-tools', 'ffmpeg-pkg', 'build', 'bin');
  mkdirSync(fakeToolsRoot, { recursive: true });
  const fakeExe = path.join(fakeToolsRoot, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  writeFileSync(fakeExe, 'stub');

  const discovered = resolveFfmpegBinaries(defaultVideoMediaConfig().builtin, {
    env: {},
    searchRoots: [path.join(root, 'media-tools')],
  });
  assert.equal(discovered.ffmpegPath, fakeExe);

  // Stub Node script acting as ffmpeg (verifies argv, abort kill, temp cleanup)
  const stubFfmpeg = path.join(root, 'stub-ffmpeg.mjs');
  const argsLog = path.join(root, 'ffmpeg-args.json');
  writeFileSync(
    stubFfmpeg,
    `
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args));
if (args.some(a => a.includes('hang-forever'))) {
  setTimeout(() => {}, 60_000);
} else {
  const out = args[args.length - 1];
  writeFileSync(out, Buffer.from('${MINIMAL_MP4.toString('base64')}', 'base64'));
}
`,
    'utf8',
  );

  try {
    const manager = new VideoServiceManager({
      workRoot: root,
      readFile: makeAttachmentReader({
        img1: { name: 'a.png', mime: 'image/png', bytes: VALID_PNG },
        img2: { name: 'b.png', mime: 'image/png', bytes: VALID_PNG },
        aud1: { name: 'bgm.mp3', mime: 'audio/mpeg', bytes: Buffer.from('ID3-stub') },
      }),
    });
    const cfg = videoMediaSchema.parse({
      enabled: true,
      provider: 'builtin-ffmpeg',
      builtin: { ffmpegPath: stubFfmpeg },
    });

    // 2-frame storyboard + xfade + audio
    const reply = await manager.call(
      'video_generate',
      { prompt: 'storyboard scene', imageFileIds: ['img1', 'img2'], audioFileId: 'aud1', durationSec: 4, motionEffect: 'ken-burns' },
      makeContext(),
      cfg,
    );
    assert.equal(reply.files?.[0]?.mime, 'video/mp4');
    assert.equal(reply.files?.[0]?.inputHashes?.length, 2); // img1/img2 share hash + aud1
    const recordedArgs = JSON.parse(await import('node:fs').then(m => m.readFileSync(argsLog, 'utf8'))) as string[];
    assert.ok(recordedArgs.some(a => a.includes('xfade=transition=fade')));
    assert.ok(recordedArgs.includes('-c:a'));

    // Prompt-only procedural card
    const cardReply = await manager.call('video_generate', { prompt: 'abstract waves', durationSec: 3 }, makeContext(), cfg);
    assert.equal(cardReply.files?.[0]?.mime, 'video/mp4');
    const cardArgs = JSON.parse(await import('node:fs').then(m => m.readFileSync(argsLog, 'utf8'))) as string[];
    assert.ok(cardArgs.includes('lavfi'));

    // AbortSignal kills hung FFmpeg process and cleans up temp directory
    const hangStub = path.join(root, 'stub-ffmpeg-hang.mjs');
    writeFileSync(hangStub, 'setTimeout(() => {}, 60_000);\n', 'utf8');
    const hangCfg = videoMediaSchema.parse({ enabled: true, provider: 'builtin-ffmpeg', builtin: { ffmpegPath: hangStub } });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 120);
    await assert.rejects(manager.call('video_generate', { prompt: 'cancel me' }, makeContext(ac.signal), hangCfg), /取消/);

    // Temp work dir is cleaned up in finally
    assert.deepEqual(readdirSync(path.join(root, 'video-tmp')), []);

    // Real local FFmpeg smoke test when installed on machine
    const realBins = resolveFfmpegBinaries(defaultVideoMediaConfig().builtin);
    if (realBins.ffmpegPath && existsSync(realBins.ffmpegPath)) {
      const realCfg = videoMediaSchema.parse({ enabled: true, provider: 'builtin-ffmpeg' });
      const realCard = await manager.call(
        'video_generate',
        { prompt: 'sunrise gradient', width: 320, height: 180, fps: 12, durationSec: 1 },
        makeContext(),
        realCfg,
      );
      assert.equal(realCard.files?.[0]?.mime, 'video/mp4');
      assert.ok((realCard.files?.[0]?.bytes.byteLength ?? 0) > 256);

      const realBoard = await manager.call(
        'video_generate',
        { prompt: 'two slide demo', imageFileIds: ['img1', 'img2'], width: 320, height: 180, fps: 12, durationSec: 2, motionEffect: 'zoom-in' },
        makeContext(),
        realCfg,
      );
      assert.equal(realBoard.files?.[0]?.mime, 'video/mp4');
      assert.ok((realBoard.files?.[0]?.bytes.byteLength ?? 0) > 256);
      assert.deepEqual(readdirSync(path.join(root, 'video-tmp')), []);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('MiniMax-H3 client runs full ComfyUI FL2V flow, sends /interrupt on abort, manages child lifecycle and never kills external process', async () => {
  const root = makeTmpRoot('vid-minimax-');
  let uploads = 0;
  let interrupts = 0;
  let historyPolls = 0;
  let submittedGraph: Record<string, any> | undefined;
  let hangHistory = false;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/system_stats') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ system: { os: 'nt' } }));
    }
    if (req.method === 'GET' && url.pathname === '/queue') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
    }
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      for await (const _chunk of req) { /* consume */ }
      uploads++;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ name: `frame-${uploads}.png`, subfolder: 'dmw', type: 'input' }));
    }
    if (req.method === 'POST' && url.pathname === '/prompt') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: Record<string, any> };
      submittedGraph = parsed.prompt;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ prompt_id: 'pid-123' }));
    }
    if (req.method === 'GET' && url.pathname === '/history/pid-123') {
      historyPolls++;
      res.setHeader('content-type', 'application/json');
      if (hangHistory || historyPolls < 2) return res.end(JSON.stringify({}));
      return res.end(
        JSON.stringify({
          'pid-123': {
            status: { status_str: 'success', completed: true },
            outputs: { '15': { images: [{ filename: 'h3_out.mp4', subfolder: 'DMW', type: 'output' }], animated: [true] } },
          },
        }),
      );
    }
    if (req.method === 'GET' && url.pathname === '/view') {
      assert.equal(url.searchParams.get('filename'), 'h3_out.mp4');
      res.setHeader('content-type', 'video/mp4');
      return res.end(MINIMAL_MP4);
    }
    if (req.method === 'POST' && url.pathname === '/interrupt') {
      interrupts++;
      res.statusCode = 200;
      return res.end('{}');
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  const manager = new VideoServiceManager({
    workRoot: root,
    readFile: makeAttachmentReader({
      f1: { name: 'first.png', mime: 'image/png', bytes: VALID_PNG },
      f2: { name: 'last.png', mime: 'image/png', bytes: VALID_PNG },
    }),
  });

  try {
    const cfg = videoMediaSchema.parse({
      enabled: true,
      provider: 'minimax',
      minimax: {
        endpoint: `http://127.0.0.1:${addr.port}`,
        installDir: root,
        pollIntervalMs: 200,
      },
    });

    const reply = await manager.call(
      'video_generate',
      { prompt: 'cinematic dragon', firstFrameFileId: 'f1', lastFrameFileId: 'f2', durationSec: 5, width: 850, height: 480 },
      makeContext(),
      cfg,
    );
    assert.equal(uploads, 2);
    assert.equal(submittedGraph?.['6']?.inputs.width, 864);
    assert.equal(submittedGraph?.['6']?.inputs.length, 124);
    assert.equal(submittedGraph?.['16']?.inputs.image, 'dmw/frame-1.png');
    assert.equal(submittedGraph?.['17']?.inputs.image, 'dmw/frame-2.png');
    assert.equal(reply.files?.[0]?.mime, 'video/mp4');
    assert.deepEqual(reply.files?.[0]?.bytes, MINIMAL_MP4);

    // Abort triggers POST /interrupt
    hangHistory = true;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 120);
    await assert.rejects(manager.call('video_generate', { prompt: 'abort me' }, makeContext(ac.signal), cfg), /取消/);
    await new Promise(r => setTimeout(r, 80));
    assert.ok(interrupts >= 1, 'abort should trigger ComfyUI /interrupt');

    // External unmanaged server MUST NOT be killed by stopMinimax()
    const stopRes = await manager.stopMinimax(cfg);
    assert.equal(stopRes.running, true);
    assert.equal(stopRes.managedByWorkbench, false);
    assert.match(stopRes.detail, /非托管/);
  } finally {
    await manager.dispose();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  // Managed start/stop lifecycle with mock ComfyUI child process
  const mockComfyScript = path.join(root, 'mock-comfy-server.mjs');
  writeFileSync(
    mockComfyScript,
    `
import { createServer } from 'node:http';
const port = Number(process.argv[2]);
const server = createServer((req, res) => {
  if (req.url === '/system_stats') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ ok: true })); }
  if (req.url === '/queue') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ queue_running: [], queue_pending: [] })); }
  res.statusCode = 404; res.end();
});
server.listen(port, '127.0.0.1');
`,
    'utf8',
  );

  // Pick a free ephemeral port
  const probeSrv = createServer();
  await new Promise<void>(resolve => probeSrv.listen(0, '127.0.0.1', resolve));
  const freePort = (probeSrv.address() as { port: number }).port;
  await new Promise<void>(resolve => probeSrv.close(() => resolve()));

  const managedManager = new VideoServiceManager({
    workRoot: root,
    readFile: makeAttachmentReader({}),
    minimaxSpawnResolver: (_cfg, url) => ({
      command: process.execPath,
      args: [mockComfyScript, url.port],
      cwd: root,
      env: { ...process.env },
    }),
  });

  try {
    const managedCfg = videoMediaSchema.parse({
      enabled: true,
      provider: 'minimax',
      minimax: { endpoint: `http://127.0.0.1:${freePort}`, installDir: root, startupTimeoutMs: 10_000, pollIntervalMs: 200 },
    });

    // Offline + autoStart=false MUST NOT silently fall back to builtin-ffmpeg!
    await assert.rejects(
      managedManager.call('video_generate', { prompt: 'no fallback' }, makeContext(), managedCfg),
      /未运行/,
    );

    const started = await managedManager.startMinimax(managedCfg);
    assert.equal(started.running, true);
    assert.equal(started.managedByWorkbench, true);
    assert.ok(started.pid && started.pid > 0);

    const stopped = await managedManager.stopMinimax(managedCfg);
    assert.equal(stopped.running, false);
    assert.equal(stopped.managedByWorkbench, false);
  } finally {
    await managedManager.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Seedance adapter supports Streamable HTTP MCP (SSE + Bearer tokenFilePath + JianyingHub guidance + custom tool), local-http and local-cli', async () => {
  const root = makeTmpRoot('vid-seedance-');
  const tokenFile = path.join(root, 'http-device-token');
  writeFileSync(tokenFile, 'test-device-token-43chars', 'utf8');
  const exportedVideoPath = path.join(root, 'jianying-exported.mp4');
  writeFileSync(exportedVideoPath, MINIMAL_MP4);

  let mode: 'custom' | 'jianying-ok' | 'jianying-blocked' = 'custom';
  let getTaskPolls = 0;

  const mcpServer = createServer(async (req, res) => {
    if (req.method === 'DELETE') {
      res.statusCode = 204;
      return res.end();
    }
    // Enforce JianyingHubMCP strict headers
    const accept = String(req.headers.accept ?? '');
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
      res.statusCode = 406;
      return res.end(JSON.stringify({ error: 'accept_json_and_sse_required' }));
    }
    if (req.headers.authorization !== 'Bearer test-device-token-43chars') {
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: 'authorization_required' }));
    }

    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as any;

    if (rpc.method === 'initialize') {
      res.setHeader('content-type', 'application/json');
      res.setHeader('mcp-session-id', 'seedance-sess-1');
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'mock-seedance' } } }));
    }
    if (rpc.method === 'notifications/initialized') {
      res.statusCode = 202;
      return res.end();
    }
    if (rpc.method === 'tools/list') {
      res.setHeader('content-type', 'application/json');
      const tools =
        mode === 'custom'
          ? [{ name: 'seedance_generate', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, durationSec: { type: 'number' } }, additionalProperties: false } }]
          : [
              { name: 'get_jianying_state', inputSchema: { type: 'object' } },
              { name: 'create_and_submit_task', inputSchema: { type: 'object' } },
              { name: 'get_task', inputSchema: { type: 'object' } },
              { name: 'export_video', inputSchema: { type: 'object' } },
            ];
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools } }));
    }
    if (rpc.method === 'tools/call') {
      res.setHeader('content-type', 'text/event-stream');
      const toolName = rpc.params?.name;
      // Send a progress notification frame before the matching response frame
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 50 } })}\n\n`);
      let result: unknown;
      if (toolName === 'seedance_generate') {
        result = { content: [{ type: 'text', text: JSON.stringify({ videoBase64: MINIMAL_MP4.toString('base64') }) }], isError: false };
      } else if (toolName === 'get_jianying_state') {
        result = { content: [{ type: 'text', text: JSON.stringify({ authorized: true, kind: 'hub' }) }], isError: false };
      } else if (toolName === 'create_and_submit_task') {
        if (mode === 'jianying-blocked') {
          result = {
            content: [{
              type: 'text',
              text: JSON.stringify({
                status: 'not_submitted',
                userGuidance: '请先在浏览器中打开剪映画布并登录',
                browserAction: { url: 'http://127.0.0.1:19876/launch/abc' },
                resumeAction: { tool: 'resume_open_and_submit_task', arguments: { resumeToken: 'tok' } },
              }),
            }],
            isError: false,
          };
        } else {
          result = { content: [{ type: 'text', text: JSON.stringify({ status: 'submitted', taskId: 'jy-task-1', workspaceId: 'ws-1' }) }], isError: false };
        }
      } else if (toolName === 'get_task') {
        getTaskPolls++;
        result = {
          content: [{ type: 'text', text: JSON.stringify(getTaskPolls < 2 ? { status: 'running' } : { status: 'completed' }) }],
          isError: false,
        };
      } else if (toolName === 'export_video') {
        result = { content: [{ type: 'text', text: JSON.stringify({ videoPath: exportedVideoPath }) }], isError: false };
      }
      return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result })}\n\n`);
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>(resolve => mcpServer.listen(0, '127.0.0.1', resolve));
  const mcpPort = (mcpServer.address() as { port: number }).port;

  // Local CLI stub for Seedance
  const cliStub = path.join(root, 'seedance-cli.mjs');
  writeFileSync(
    cliStub,
    `
import { writeFileSync } from 'node:fs';
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
writeFileSync(req.outputPath, Buffer.from('${MINIMAL_MP4.toString('base64')}', 'base64'));
`,
    'utf8',
  );

  const manager = new VideoServiceManager({ workRoot: root, readFile: makeAttachmentReader({}) });

  try {
    // 1. Custom MCP tool via SSE
    const customCfg = videoMediaSchema.parse({
      enabled: true,
      provider: 'seedance',
      seedance: {
        transport: 'mcp-http',
        endpoint: `http://127.0.0.1:${mcpPort}/mcp`,
        mcpToolName: 'seedance_generate',
        tokenFilePath: tokenFile,
        pollIntervalMs: 200,
      },
    });
    const probeCustom = await manager.probeAll(customCfg);
    assert.equal(probeCustom.providers.seedance.ready, true);
    const r1 = await manager.call('video_generate', { prompt: 'dance shot' }, makeContext(), customCfg);
    assert.deepEqual(r1.files?.[0]?.bytes, MINIMAL_MP4);

    // 2. JianyingHubMCP full flow (get_jianying_state -> create_and_submit_task -> get_task -> export_video)
    mode = 'jianying-ok';
    const jyCfg = videoMediaSchema.parse({
      enabled: true,
      provider: 'seedance',
      seedance: {
        transport: 'mcp-http',
        endpoint: `http://127.0.0.1:${mcpPort}/mcp`,
        tokenFilePath: tokenFile,
        pollIntervalMs: 200,
      },
    });
    const r2 = await manager.call('video_generate', { prompt: 'jianying canvas clip' }, makeContext(), jyCfg);
    assert.deepEqual(r2.files?.[0]?.bytes, MINIMAL_MP4);

    // 3. JianyingHubMCP interactive browserAction surfaces clean guidance error without hanging
    mode = 'jianying-blocked';
    await assert.rejects(
      manager.call('video_generate', { prompt: 'needs browser' }, makeContext(), jyCfg),
      /请先在浏览器中打开剪映画布并登录.*launch\/abc/,
    );

    // 4. local-http async REST transport
    let restPolls = 0;
    const restSeedance = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/v1/seedance/generate') {
        for await (const _c of req) { /* drain */ }
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ jobId: 'sd-99', status: 'queued' }));
      }
      if (req.method === 'GET' && req.url === '/v1/seedance/status/sd-99') {
        restPolls++;
        res.setHeader('content-type', 'application/json');
        return res.end(
          JSON.stringify(
            restPolls < 2
              ? { status: 'running' }
              : { status: 'completed', videoBase64: MINIMAL_MP4.toString('base64') },
          ),
        );
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>(resolve => restSeedance.listen(0, '127.0.0.1', resolve));
    const restPort = (restSeedance.address() as { port: number }).port;
    try {
      const httpCfg = videoMediaSchema.parse({
        enabled: true,
        provider: 'seedance',
        seedance: {
          transport: 'local-http',
          endpoint: `http://127.0.0.1:${restPort}/v1/seedance/generate`,
          statusEndpoint: `http://127.0.0.1:${restPort}/v1/seedance/status/{id}`,
          pollIntervalMs: 200,
        },
      });
      const rHttp = await manager.call('video_generate', { prompt: 'rest seedance' }, makeContext(), httpCfg);
      assert.deepEqual(rHttp.files?.[0]?.bytes, MINIMAL_MP4);
      assert.ok(restPolls >= 2);
    } finally {
      await new Promise<void>(resolve => restSeedance.close(() => resolve()));
    }

    // 5. local-cli transport
    const cliCfg = videoMediaSchema.parse({
      enabled: true,
      provider: 'seedance',
      seedance: { transport: 'local-cli', command: cliStub, args: ['--out', '{{output}}'] },
    });
    const r3 = await manager.call('video_generate', { prompt: 'cli seedance' }, makeContext(), cliCfg);
    assert.deepEqual(r3.files?.[0]?.bytes, MINIMAL_MP4);
  } finally {
    await manager.dispose();
    await new Promise<void>(resolve => mcpServer.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test('Flow adapter supports loopback local-http (sync & async) without paid gate, enforces allowPaidCalls on remote https, and supports local-cli', async () => {
  const root = makeTmpRoot('vid-flow-');
  let polls = 0;

  const restServer = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'POST' && req.url === '/v1/videos/generations') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: string; model: string };
      assert.equal(body.model, 'veo-3.1-lite');
      if (body.prompt === 'async-flow') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ taskId: 'flow-job-9', status: 'queued' }));
      }
      res.setHeader('content-type', 'video/mp4');
      return res.end(MINIMAL_MP4);
    }
    if (req.method === 'GET' && req.url === '/v1/videos/status/flow-job-9') {
      polls++;
      res.setHeader('content-type', 'application/json');
      if (polls < 2) return res.end(JSON.stringify({ status: 'running' }));
      return res.end(JSON.stringify({ status: 'completed', videoBase64: MINIMAL_MP4.toString('base64') }));
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>(resolve => restServer.listen(0, '127.0.0.1', resolve));
  const port = (restServer.address() as { port: number }).port;

  const cliStub = path.join(root, 'flow-cli.mjs');
  writeFileSync(
    cliStub,
    `
import { writeFileSync } from 'node:fs';
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
writeFileSync(req.outputPath, Buffer.from('${MINIMAL_MP4.toString('base64')}', 'base64'));
`,
    'utf8',
  );

  const manager = new VideoServiceManager({ workRoot: root, readFile: makeAttachmentReader({}) });

  try {
    const loopbackCfg = videoMediaSchema.parse({
      enabled: true,
      provider: 'flow',
      flow: {
        transport: 'local-http',
        endpoint: `http://127.0.0.1:${port}/v1/videos/generations`,
        statusEndpoint: `http://127.0.0.1:${port}/v1/videos/status/{id}`,
        allowPaidCalls: false,
        pollIntervalMs: 200,
      },
    });

    // Sync binary response on loopback skips paid gate
    const syncReply = await manager.call('video_generate', { prompt: 'sync-flow' }, makeContext(), loopbackCfg);
    assert.deepEqual(syncReply.files?.[0]?.bytes, MINIMAL_MP4);

    // Async submit + poll
    const asyncReply = await manager.call('video_generate', { prompt: 'async-flow' }, makeContext(), loopbackCfg);
    assert.deepEqual(asyncReply.files?.[0]?.bytes, MINIMAL_MP4);
    assert.ok(polls >= 2);

    // Remote HTTPS endpoint MUST require allowPaidCalls: true (fails closed before any network call)
    const remoteUnpaid = videoMediaSchema.parse({
      enabled: true,
      provider: 'flow',
      flow: {
        transport: 'local-http',
        endpoint: 'https://video.example.com/v1/videos/generations',
        allowPaidCalls: false,
      },
    });
    const remoteProbe = await manager.probeAll(remoteUnpaid);
    assert.equal(remoteProbe.providers.flow.ready, false);
    assert.match(remoteProbe.providers.flow.detail, /allowPaidCalls/);
    await assert.rejects(manager.call('video_generate', { prompt: 'blocked' }, makeContext(), remoteUnpaid), /allowPaidCalls/);

    // Explicit provider override via args.provider routes strictly to flow local-cli even if default is builtin-ffmpeg
    const mixedCfg = videoMediaSchema.parse({
      enabled: true,
      provider: 'builtin-ffmpeg',
      flow: { transport: 'local-cli', command: cliStub, args: ['--model', '{{model}}'] },
    });
    const cliReply = await manager.call('video_generate', { prompt: 'override flow', provider: 'flow' }, makeContext(), mixedCfg);
    assert.equal((cliReply.data as { provider: string }).provider, 'flow');
    assert.deepEqual(cliReply.files?.[0]?.bytes, MINIMAL_MP4);

    // Startup validation (validateOptionalFiles=false) tolerates missing local binaries/paths
    assert.doesNotThrow(() =>
      manager.validate(
        videoMediaSchema.parse({
          enabled: true,
          provider: 'flow',
          flow: { transport: 'local-cli', command: '' },
        }),
        false,
      ),
    );
  } finally {
    await manager.dispose();
    await new Promise<void>(resolve => restServer.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test('portable install discovery (MINIMAX_H3_DIR / MEDIA_TOOLS_DIR / shallow drive scan) and remote localPath fail-closed gate', async () => {
  const root = makeTmpRoot('vid-discovery-');
  const fakeDrive = path.join(root, 'fake-drive');
  const minimaxDir = path.join(fakeDrive, 'workspace', 'MiniMax-H3');
  const mainPy = path.join(minimaxDir, 'ComfyUI_windows_portable', 'ComfyUI', 'main.py');
  mkdirSync(path.dirname(mainPy), { recursive: true });
  writeFileSync(mainPy, '# comfy stub\n', 'utf8');

  const toolsBin = path.join(fakeDrive, 'workspace', 'media-tools', 'ffmpeg-pkg', 'bin');
  mkdirSync(toolsBin, { recursive: true });
  const fakeFfmpeg = path.join(toolsBin, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  writeFileSync(fakeFfmpeg, 'stub', 'utf8');

  const localMp4 = path.join(root, 'secret-local.mp4');
  writeFileSync(localMp4, MINIMAL_MP4);

  try {
    // MINIMAX_H3_DIR env override
    assert.equal(resolveMinimaxInstallDir('', { MINIMAX_H3_DIR: minimaxDir }, []), minimaxDir);
    // Shallow drive scan discovers depth-1 MiniMax-H3 without hardcoded host paths
    assert.equal(resolveMinimaxInstallDir('', {}, [fakeDrive]), minimaxDir);

    // VideoServiceManager.probeAll honors MINIMAX_H3_DIR when installDir is ''
    const envManager = new VideoServiceManager({
      workRoot: root,
      readFile: makeAttachmentReader({}),
      env: { MINIMAX_H3_DIR: minimaxDir },
    });
    const probed = await envManager.probeAll(
      videoMediaSchema.parse({ enabled: true, provider: 'minimax', minimax: { endpoint: 'http://127.0.0.1:1', installDir: '' } }),
    );
    assert.equal(probed.providers.minimax.installDirExists, true);

    // MEDIA_TOOLS_DIR and shallow drive scan discover FFmpeg cleanly
    assert.equal(
      resolveFfmpegBinaries(defaultVideoMediaConfig().builtin, { env: { MEDIA_TOOLS_DIR: path.join(fakeDrive, 'workspace', 'media-tools') }, searchDrives: [] }).ffmpegPath,
      fakeFfmpeg,
    );
    assert.equal(
      resolveFfmpegBinaries(defaultVideoMediaConfig().builtin, { env: {}, searchDrives: [fakeDrive] }).ffmpegPath,
      fakeFfmpeg,
    );

    // Remote/non-loopback responses MUST NOT read arbitrary local files by default
    const ac = new AbortController();
    const blocked = await extractVideoBytesFromRecord(
      { videoPath: localMp4 },
      { maxBytes: 1024 * 1024, timeoutMs: 5_000, signal: ac.signal },
    );
    assert.equal(blocked, null, 'allowLocalPath defaults to false so remote payloads cannot read local disk');

    const allowed = await extractVideoBytesFromRecord(
      { videoPath: localMp4 },
      { maxBytes: 1024 * 1024, timeoutMs: 5_000, signal: ac.signal, allowLocalPath: true },
    );
    assert.deepEqual(allowed?.bytes, MINIMAL_MP4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
