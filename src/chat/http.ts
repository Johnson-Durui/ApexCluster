import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { z } from 'zod/v4';
import { pipelineCreateSchema, pipelineGateActionSchema, type PipelineGateId } from '../pipeline/state.js';
import { HttpError } from '../orchestrator/errors.js';
import { safePlanFeedback } from './plans.js';
import { explanationOf } from './tool-feedback.js';
import { SECURITY_HEADERS, allowedHosts } from '../server/security.js';
import { botChatMessageSchema, botDeployModeSchema, botIdSchema } from './bots/index.js';
import { fabelWorkflowPlanSchema } from './fabel-orchestrator.js';
import type { VideoMediaStatusResponse, VideoProviderRuntimeStatus } from './media/index.js';
import { EFFORT_LEVELS } from './scene-router.js';
import type { ChatRuntime } from './runtime.js';
import { chatTeamInputSchema } from './team.js';
import { ReceiptDesk } from '../receipts/desk.js';
import { installedAgents } from '../receipts/agents.js';
import { TerminalManager } from './terminal.js';
import { createV2Routes } from './v2-routes.js';
import type { WorkspaceGrant, WorkspaceRegistry } from './workspace.js';

interface Selection { requestId: string; status: 'pending' | 'selected' | 'cancelled'; expiresAt: number; workspace?: WorkspaceGrant }
/** 浏览器只能发起选择；只有启动器的私有 stdin 协议能提交原生对话框结果。 */
export class NativeDirectorySelector {
  private transport?: (requestId: string) => void;
  private readonly selections = new Map<string, Selection>();
  constructor(private readonly registry: WorkspaceRegistry) {}
  setTransport(transport: (requestId: string) => void) { this.transport = transport; }
  get available() { return !!this.transport; }
  request() {
    if (!this.transport) throw new HttpError(503, '请从便携启动器打开工作台，以使用原生目录选择');
    if ([...this.selections.values()].some(s => s.status === 'pending' && s.expiresAt > Date.now())) throw new HttpError(409, '已有目录选择窗口，请先完成该选择');
    const requestId = this.registry.issueNativeSelectionRequest();
    const selection: Selection = { requestId, status: 'pending', expiresAt: Date.now() + 120_000 };
    this.selections.set(requestId, selection); this.transport(requestId); return selection;
  }
  result(requestId: string): Selection {
    const selection = this.selections.get(requestId); if (!selection) throw new HttpError(404, '目录选择请求不存在');
    if (selection.status === 'pending' && selection.expiresAt <= Date.now()) selection.status = 'cancelled';
    return selection;
  }
  completeFromHost(requestId: string, selectedPath: string | null) {
    const selection = this.result(requestId);
    // A native dialog may return after timeout/cancellation; discard its path without killing the desktop host.
    if (selection.status === 'cancelled') return selection;
    if (selection.status !== 'pending') throw new HttpError(409, '目录选择请求已结束');
    if (!selectedPath) selection.status = 'cancelled';
    else { selection.workspace = this.registry.grantFromNativeSelection(selectedPath, requestId); selection.status = 'selected'; }
    return selection;
  }
}
export interface VideoMediaControl {
  status(signal?: AbortSignal): Promise<VideoMediaStatusResponse>;
  startMinimax(signal?: AbortSignal): Promise<VideoProviderRuntimeStatus>;
  stopMinimax(): Promise<VideoProviderRuntimeStatus>;
}
export interface ChatHttpOptions {
  runtime?: ChatRuntime; registry?: WorkspaceRegistry; picker?: NativeDirectorySelector;
  bridgeToken: string; port: number; dataRoot: string; unavailableReason?: string;
  runner?: { available: boolean; reason?: string; platforms?: import('./runner-contract.js').RunnerAvailability[]; commands?: import('./runner-contract.js').RunnerCommandInfo[] };
  mediaVideo?: VideoMediaControl;
  terminals?: TerminalManager;
  receipts?: ReceiptDesk;
}
function requestAbortSignal(res: ServerResponse): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onClose = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', onClose);
  return { signal: controller.signal, cleanup: () => res.off('close', onClose) };
}
function parseSingleByteRange(header: string, total: number): { start: number; end: number } | null {
  if (total <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const [, startRaw, endRaw] = match;
  if (!startRaw && !endRaw) return null;
  let start: number;
  let end: number;
  if (!startRaw) {
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else if (!endRaw) {
    start = Number(startRaw);
    end = total - 1;
  } else {
    start = Number(startRaw);
    end = Math.min(total - 1, Number(endRaw));
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || start > end) return null;
  return { start, end };
}
function send(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage, maxBytes = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of req) { bytes += (chunk as Buffer).length; if (bytes > maxBytes) throw new HttpError(413, '请求体过大'); chunks.push(chunk as Buffer); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, '请求体不是合法JSON'); }
}
const number = (value: string | null, fallback: number, max = Number.MAX_SAFE_INTEGER) => { if (value === null) return fallback; if (!/^\d+$/.test(value)) throw new HttpError(400, '分页参数应为非负整数'); const n = Number(value); if (!Number.isSafeInteger(n) || n > max) throw new HttpError(400, '分页参数超出范围'); return n; };
const idPattern = '[A-Za-z0-9_-]+';
const chatSetupSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  workspaceId: z.string().max(100).optional(),
  pipeline: pipelineCreateSchema.optional(),
  team: chatTeamInputSchema.optional(),
  autoScenePrompt: z.string().max(100_000).optional(),
  autoSceneRoute: z.boolean().optional(),
  fabelOrchestrate: z.boolean().optional(),
  fabelPlan: fabelWorkflowPlanSchema.optional(),
  directBot: botIdSchema.optional(),
}).strict();
export function createChatHttp(options: ChatHttpOptions) {
  const runtime = () => { if (!options.runtime) throw new HttpError(503, options.unavailableReason ?? '聊天运行层不可用'); return options.runtime; };
  const registry = () => { if (!options.registry) throw new HttpError(503, options.unavailableReason ?? '本地工作区不可用'); return options.registry; };
  const v2Routes = createV2Routes({
    runtime: options.runtime,
    registry: options.registry,
    terminals: options.terminals ?? new TerminalManager(options.registry),
    receipts: options.receipts ?? new ReceiptDesk(path.join(options.dataRoot, 'receipts')),
    dataRoot: options.dataRoot,
    unavailableReason: options.unavailableReason,
  });
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1'); const method = req.method ?? 'GET'; const pathname = url.pathname;
    if (await v2Routes(req, res)) return true;
    if (pathname.startsWith('/internal/chat-tools/')) {
      const match = new RegExp(`^/internal/chat-tools/(${idPattern})/(${idPattern})$`).exec(pathname);
      if (method !== 'POST' || !match || req.headers.origin || !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress ?? '') || !allowedHosts(options.port).includes(req.headers.host ?? '')) throw new HttpError(403, '内部工具入口拒绝请求');
      const expected = createHmac('sha256', options.bridgeToken).update(`${match[1]}\n${match[2]}`).digest('hex');
      const supplied = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (supplied.length !== expected.length || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) throw new HttpError(403, '内部工具身份无效');
      const input = z.object({ name: z.string().min(1).max(100), arguments: z.unknown() }).strict().parse(await body(req));
      try { send(res, 200, await runtime().callTool(match[1]!, match[2]!, input.name, input.arguments)); }
      catch (error) {
        const feedback = safePlanFeedback(error, input.name);
        const text = explanationOf(error);
        if (feedback) send(res, feedback.status, { planError: { code: feedback.code, details: feedback.details } });
        else if (text) send(res, 200, { text, isError: true });
        else throw error;
      }
      return true;
    }
    if (pathname === '/api/chat-capabilities' && method === 'GET') {
      const [services, exec] = await Promise.all([options.runtime?.serviceCapabilities(), options.runtime?.execCapabilities()]);
      send(res, 200, { drivers: options.runtime?.capabilities() ?? [], services: services ?? [], exec,
        apiConfiguration: options.runtime?.apiConfiguration?.(exec),
        teamConfiguration: options.runtime?.teamConfiguration?.(),
        runner: options.runner ?? { available: false, reason: '测试runner尚未验证' }, nativePicker: options.picker?.available ?? false,
        dataRoot: options.dataRoot, unavailableReason: options.unavailableReason, installed: installedAgents() });
      return true;
    }
    if (pathname === '/api/chat-settings') {
      if (method === 'GET') { send(res, 200, runtime().serviceSettings()); return true; }
      if (method === 'PUT') { send(res, 200, await runtime().configureServices(await body(req))); return true; }
    }
    if (pathname === '/api/media/video/status') {
      if (method !== 'GET') throw new HttpError(405, '视频状态接口只接受GET');
      if (!options.mediaVideo) throw new HttpError(503, options.unavailableReason ?? '视频媒体控制服务不可用');
      const { signal, cleanup } = requestAbortSignal(res);
      try { send(res, 200, await options.mediaVideo.status(signal)); return true; }
      finally { cleanup(); }
    }
    if (pathname === '/api/media/video/minimax/start') {
      if (method !== 'POST') throw new HttpError(405, 'MiniMax 启动接口只接受POST');
      z.object({}).strict().parse(await body(req));
      if (!options.mediaVideo) throw new HttpError(503, options.unavailableReason ?? '视频媒体控制服务不可用');
      const { signal, cleanup } = requestAbortSignal(res);
      try {
        const status = await options.mediaVideo.startMinimax(signal);
        send(res, 200, { ok: true, status });
        return true;
      } catch (error) {
        if (error instanceof HttpError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new HttpError(/未找到|不存在|未配置|无效|必须|只允许/.test(message) ? 400 : 500, message);
      } finally { cleanup(); }
    }
    if (pathname === '/api/media/video/minimax/stop') {
      if (method !== 'POST') throw new HttpError(405, 'MiniMax 停止接口只接受POST');
      z.object({}).strict().parse(await body(req));
      if (!options.mediaVideo) throw new HttpError(503, options.unavailableReason ?? '视频媒体控制服务不可用');
      try {
        const status = await options.mediaVideo.stopMinimax();
        send(res, 200, { ok: true, status });
        return true;
      } catch (error) {
        if (error instanceof HttpError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new HttpError(/未找到|不存在|未配置|无效|必须|只允许/.test(message) ? 400 : 500, message);
      }
    }
    if (pathname === '/api/chat-route/preview') {
      if (method !== 'POST') throw new HttpError(405, '路由预览接口只接受POST');
      const input = z.object({
        prompt: z.string().max(100_000),
        chatId: z.string().min(1).max(100).optional(),
        hasAttachments: z.boolean().optional(),
        explicitTeamOrBot: z.boolean().optional(),
      }).strict().parse(await body(req));
      send(res, 200, await runtime().previewRoute(input));
      return true;
    }
    if (pathname === '/api/fabel/orchestrate') {
      if (method !== 'POST') throw new HttpError(405, 'Fabel 编排接口只接受POST');
      const input = z.object({
        prompt: z.string().trim().min(1).max(100_000),
        chatId: z.string().min(1).max(100).optional(),
        applyToChat: z.boolean().optional(),
        model: z.string().trim().min(1).max(160).optional(),
        effort: z.enum(EFFORT_LEVELS).optional(),
        offline: z.boolean().optional(),
        createChat: z.boolean().optional(),
        title: z.string().trim().min(1).max(200).optional(),
        workspaceId: z.string().max(100).optional(),
      }).strict().parse(await body(req));
      const result = await runtime().orchestrateFabel(input);
      send(res, input.createChat ? 201 : 200, result);
      return true;
    }
    if (pathname === '/api/bots') {
      if (method !== 'GET') throw new HttpError(405, 'Bot 状态接口只接受GET');
      send(res, 200, await runtime().botsStatus());
      return true;
    }
    const botRoute = new RegExp(`^/api/bots/(${idPattern})/(deploy|stop|chat)$`).exec(pathname);
    if (botRoute) {
      if (method !== 'POST') throw new HttpError(405, '该 Bot 接口只接受POST');
      const parsedId = botIdSchema.safeParse(botRoute[1]);
      if (!parsedId.success) throw new HttpError(404, `未知 Bot：${botRoute[1]}`);
      const botId = parsedId.data;
      const botAction = botRoute[2];
      if (botAction === 'deploy') {
        const input = z.object({
          mode: botDeployModeSchema.optional(),
          port: z.number().int().min(0).max(65535).optional(),
          upstreamBaseUrl: z.string().url().max(2_000).optional(),
          model: z.string().min(1).max(160).optional(),
          mockMode: z.boolean().optional(),
          readyTimeoutMs: z.number().int().min(1_000).max(120_000).optional(),
        }).strict().parse(await body(req));
        send(res, 200, await runtime().deployBot(botId, input));
        return true;
      }
      if (botAction === 'stop') {
        z.object({}).strict().parse(await body(req));
        send(res, 200, await runtime().stopBot(botId));
        return true;
      }
      const input = z.object({
        message: z.string().trim().min(1).max(200_000),
        sessionId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(),
        chatId: z.string().min(1).max(100).optional(),
        history: z.array(botChatMessageSchema).max(100).optional(),
        model: z.string().min(1).max(160).optional(),
        autoDeployIfStopped: z.boolean().optional(),
      }).strict().parse(await body(req));
      send(res, 200, await runtime().chatWithBot(botId, input));
      return true;
    }
    if (pathname === '/api/skills/catalog') {
      if (method !== 'GET') throw new HttpError(405, '内置 Skill 目录接口只接受GET');
      send(res, 200, runtime().builtinSkillsCatalog());
      return true;
    }
    const skillDetail = new RegExp(`^/api/skills/catalog/(${idPattern})$`).exec(pathname);
    if (skillDetail) {
      if (method !== 'GET') throw new HttpError(405, '内置 Skill 详情接口只接受GET');
      send(res, 200, runtime().builtinSkillDetail(skillDetail[1]!));
      return true;
    }
    if (pathname === '/api/workspaces' && method === 'GET') { send(res, 200, registry().list()); return true; }
    if (pathname === '/api/workspaces/select' && method === 'POST') { z.object({}).strict().parse(await body(req)); if (!options.picker) throw new HttpError(503, '原生目录选择不可用'); send(res, 202, options.picker.request()); return true; }
    const selection = new RegExp(`^/api/workspaces/select/(${idPattern})$`).exec(pathname);
    if (selection && method === 'GET') { if (!options.picker) throw new HttpError(503, '原生目录选择不可用'); send(res, 200, options.picker.result(selection[1]!)); return true; }
    const workspace = new RegExp(`^/api/workspaces/(${idPattern})$`).exec(pathname);
    if (workspace && method === 'DELETE') { z.object({}).strict().parse(await body(req)); registry().revoke(workspace[1]!); options.runtime?.revokeWorkspace(workspace[1]!); send(res, 200, { revoked: true }); return true; }
    if (pathname === '/api/chats') {
      if (method === 'GET') { send(res, 200, runtime().list()); return true; }
      if (method === 'POST') {
        send(res, 201, await runtime().createAsync(chatSetupSchema.parse(await body(req)))); return true;
      }
    }
    const pipelineGate = new RegExp(`^/api/chats/(${idPattern})/gates/(A|B)$`).exec(pathname);
    if (pipelineGate) {
      if (method !== 'POST') throw new HttpError(405, '该流水线关卡接口只接受POST');
      const decision = pipelineGateActionSchema.parse(await body(req));
      send(res, 200, runtime().decidePipelineGate(pipelineGate[1]!, pipelineGate[2]! as PipelineGateId, decision)); return true;
    }
    const chat = new RegExp(`^/api/chats/(${idPattern})(?:/(setup|messages|answers|cancel|events|artifacts|attachments|trace)(?:/(${idPattern}))?)?$`).exec(pathname);
    if (!chat) return false;
    const rt = runtime(); const id = chat[1]!; const action = chat[2]; rt.get(id);
    if (!action && method === 'GET') { const page = rt.store.messages(id); const record = rt.get(id); send(res, 200, { chat: record, messages: page.items, nextBefore: page.nextBefore, capabilities: rt.chatCapabilities(id), streams: rt.streams(id), recentEvents: rt.store.events(id, Math.max(0, record.seq - 500), 500).items }); return true; }
    if (action === 'setup' && method === 'POST') { send(res, 200, rt.setUp(id, chatSetupSchema.parse(await body(req)))); return true; }
    if (action === 'messages' && method === 'GET') { send(res, 200, rt.store.messages(id, { before: url.searchParams.has('before') ? number(url.searchParams.get('before'), 0) : undefined, limit: number(url.searchParams.get('limit'), 50, 50) })); return true; }
    if (action === 'messages' && method === 'POST') {
      const input = z.object({
        text: z.string().min(1).max(100_000),
        clientMessageId: z.string().min(1).max(100),
        confirmCost: z.boolean().optional(),
        attachmentIds: z.array(z.string()).max(10).optional(),
        directBot: botIdSchema.optional(),
        autoDeployIfStopped: z.boolean().optional(),
        bypassSmallModelGuard: z.boolean().optional(),
        smallModelGuard: z.boolean().optional(),
        autoScenePrompt: z.string().max(100_000).optional(),
        autoSceneRoute: z.boolean().optional(),
        fabelOrchestrate: z.boolean().optional(),
      }).strict().parse(await body(req));
      send(res, 202, await rt.sendAsync(id, input));
      return true;
    }
    if (action === 'answers' && method === 'POST') { send(res, 202, rt.answer(id, z.object({ ticketId: z.string(), text: z.string().min(1).max(100_000), clientMessageId: z.string().min(1).max(100) }).strict().parse(await body(req)))); return true; }
    if (action === 'cancel' && method === 'POST') { z.object({}).strict().parse(await body(req)); send(res, 200, rt.cancel(id)); return true; }
    if (action === 'trace' && method === 'GET') {
      const page = rt.store.events(id, number(url.searchParams.get('since'), 0), 500);
      send(res, 200, { ...page, schemaVersion: 1 }); return true;
    }
    if (action === 'attachments') {
      if (!chat[3] && method === 'GET') { send(res, 200, rt.files.list(rt.get(id), true)); return true; }
      if (!chat[3] && method === 'POST') {
        const input = z.object({ name: z.string().min(1).max(160), base64: z.string(), clientUploadId: z.string().min(1).max(100) }).strict().parse(await body(req, 28 * 1024 * 1024 + 4096));
        send(res, 201, rt.upload(id, input)); return true;
      }
      if (chat[3] && method === 'DELETE') { z.object({}).strict().parse(await body(req)); rt.removeUpload(id, chat[3]); send(res, 200, { removed: true }); return true; }
      if (chat[3] && method === 'GET') {
        const file = rt.files.read(rt.get(id), chat[3], true); const preview = url.searchParams.get('preview') === '1';
        const isVideoPreview = /^video\/(mp4|webm)$/.test(file.metadata.mime);
        const canPreview = /^image\/(png|jpeg|gif|webp)$/.test(file.metadata.mime) || isVideoPreview || file.metadata.mime.startsWith('text/plain');
        if (preview && !canPreview) throw new HttpError(415, '此文件请下载后打开，浏览器不直接执行主动内容');
        const commonHeaders = { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Disposition': `${preview ? 'inline' : 'attachment'}; filename="file"; filename*=UTF-8''${encodeURIComponent(file.metadata.name)}` };
        if (preview && isVideoPreview) {
          const rawRange = Array.isArray(req.headers.range) ? req.headers.range[0] : req.headers.range;
          if (rawRange) {
            const parsed = parseSingleByteRange(rawRange, file.bytes.length);
            if (!parsed) {
              res.writeHead(416, { ...commonHeaders, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${file.bytes.length}`, 'Content-Length': '0' });
              res.end(); return true;
            }
            const slice = file.bytes.subarray(parsed.start, parsed.end + 1);
            res.writeHead(206, { ...commonHeaders, 'Accept-Ranges': 'bytes', 'Content-Type': file.metadata.mime, 'Content-Length': String(slice.length), 'Content-Range': `bytes ${parsed.start}-${parsed.end}/${file.bytes.length}` });
            res.end(slice); return true;
          }
          res.writeHead(200, { ...commonHeaders, 'Accept-Ranges': 'bytes', 'Content-Type': file.metadata.mime, 'Content-Length': String(file.bytes.length) });
          res.end(file.bytes); return true;
        }
        res.writeHead(200, { ...commonHeaders, 'Content-Type': preview ? file.metadata.mime : 'application/octet-stream', 'Content-Length': String(file.bytes.length) }); res.end(file.bytes); return true;
      }
    }
    if (action === 'artifacts' && chat[3] && method === 'GET') {
      const artifact = rt.get(id).artifacts.find(a => a.id === chat[3]); if (!artifact) throw new HttpError(404, '文件不存在');
      const data = artifact.fileId ? rt.files.read(rt.get(id), artifact.fileId).bytes : rt.store.readBlob(id, artifact.relativePath);
      res.writeHead(200, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length), 'Content-Disposition': `attachment; filename="artifact"; filename*=UTF-8''${encodeURIComponent(artifact.name)}` }); res.end(data); return true;
    }
    if (action === 'events' && method === 'GET') {
      let since = number(req.headers['last-event-id'] ? String(req.headers['last-event-id']) : url.searchParams.get('since'), 0);
      if (since > rt.get(id).seq) since = 0;
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      // An SSE comment flushes the headers now, so EventSource opens on an idle chat instead of after the first ping.
      res.write(': open\n\n');
      const write = (event: import('./types.js').ChatEvent) => { if (event.seq <= since || res.destroyed) return; since = event.seq; res.write(`id: ${event.seq}\nevent: chat_event\ndata: ${JSON.stringify(event)}\n\n`); };
      // 每次重放最多500。live时订阅，恢复过程中没有await，不存在订阅缝隙。
      const page = rt.store.events(id, since, 500); page.items.forEach(write);
      if (page.hasMore) { res.write(`event: chat_more\ndata: ${JSON.stringify({ since })}\n\n`); res.end(); return true; }
      const unsubscribe = rt.subscribe(id, write); const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
      const close = () => { clearInterval(ping); unsubscribe(); }; req.once('close', close); res.once('close', close); return true;
    }
    throw new HttpError(405, '该聊天接口不支持此方法');
  };
}
