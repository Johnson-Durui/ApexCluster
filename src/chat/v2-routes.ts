import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod/v4';
import { HttpError } from '../orchestrator/errors.js';
import { SECURITY_HEADERS } from '../server/security.js';
import {
  buildReviewNotesDispatch,
  getGitDiff,
  getGitStatus,
  listWorkspaceDirectory,
  readWorkspaceTextFile,
} from './git-diff.js';
import { browseLocalFolders, grantWorkspaceFromBrowser } from './local-picker.js';
import { readSharedMemory, writeSharedMemory } from './memory.js';
import { discoverWorkspacePorts } from './ports.js';
import type { ReceiptDesk } from '../receipts/desk.js';
import type { ChatRuntime } from './runtime.js';
import type { TerminalManager } from './terminal.js';
import { buildTelemetrySummary, searchSessionVault } from './vault.js';
import type { WorkspaceRegistry } from './workspace.js';
import { createWorktree, detectWorkspaceConfigs, listWorktrees, removeWorktree } from './worktree.js';

export interface V2RoutesOptions {
  runtime?: ChatRuntime;
  registry?: WorkspaceRegistry;
  terminals: TerminalManager;
  receipts: ReceiptDesk;
  dataRoot: string;
  unavailableReason?: string;
}

const ID_RE = '[A-Za-z0-9._-]+';

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(value));
}

async function readJsonBody(req: IncomingMessage, maxBytes = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += (chunk as Buffer).length;
    if (bytes > maxBytes) throw new HttpError(413, '请求体过大');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

function asHttpError(err: unknown, fallbackStatus = 400): HttpError {
  if (err instanceof HttpError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  const status = /不存在|未找到/.test(msg) ? 404 : /已存在|占用|上限/.test(msg) ? 409 : fallbackStatus;
  return new HttpError(status, msg);
}

const grantSchema = z.object({
  path: z.string().trim().min(1).max(2_000),
  label: z.string().trim().min(1).max(120).optional(),
}).strict();

const worktreeCreateSchema = z.object({
  name: z.string().trim().min(1).max(64),
  branch: z.string().trim().min(1).max(128).optional(),
  baseRef: z.string().trim().min(1).max(128).optional(),
}).strict();

const reviewNotesSchema = z.object({
  notes: z.array(z.object({
    file: z.string().trim().min(1).max(1_000),
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    comment: z.string().trim().min(1).max(4_000),
    codeSnippet: z.string().max(4_000).optional(),
  }).strict()).min(1).max(50),
  targetLab: z.string().trim().min(1).max(80).optional(),
  mode: z.enum(['active', 'critique']).default('active'),
}).strict();

const terminalCreateSchema = z.object({
  workspaceId: z.string().trim().min(1).max(100).optional(),
  cwd: z.string().trim().min(1).max(2_000).optional(),
  label: z.string().trim().min(1).max(80).optional(),
  initialCommand: z.string().max(4_000).optional(),
}).strict();

const terminalInputSchema = z.object({
  data: z.string().max(64_000),
}).strict();

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n\0]+$/, '必须是一行文字');
const receiptOrderSchema = z.object({
  checks: z.array(line(2_000)).min(1).max(20),
  setup: z.array(line(2_000)).max(5).optional(),
  link: z.array(line(500)).max(5).optional(),
  claim: z.string().trim().min(1).max(2_000).optional(),
  by: line(120).optional(),
  timeoutMinutes: z.number().int().min(1).max(240).optional(),
  lang: z.enum(['zh', 'en']).default('zh'),
}).strict();

const memoryPutSchema = z.object({
  workspaceId: z.string().trim().min(1).max(100).optional(),
  soul: z.string().max(128 * 1024),
  memory: z.string().max(128 * 1024),
}).strict();

export function createV2Routes(options: V2RoutesOptions) {
  const requireRegistry = () => {
    if (!options.registry) throw new HttpError(503, options.unavailableReason ?? '本地工作区不可用');
    return options.registry;
  };
  const requireRuntime = () => {
    if (!options.runtime) throw new HttpError(503, options.unavailableReason ?? '聊天运行层不可用');
    return options.runtime;
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    const pathname = url.pathname;

    // 1. Browser-native folder picker & port discovery
    if (pathname === '/api/workspaces/browse') {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      try {
        sendJson(res, 200, browseLocalFolders(url.searchParams.get('dir') ?? undefined));
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }
    if (pathname === '/api/workspaces/grant') {
      if (method !== 'POST') throw new HttpError(405, '只支持 POST');
      const input = grantSchema.parse(await readJsonBody(req));
      try {
        sendJson(res, 200, grantWorkspaceFromBrowser(requireRegistry(), input.path, input.label));
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }
    if (pathname === '/api/workspaces/ports') {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      sendJson(res, 200, await discoverWorkspacePorts());
      return true;
    }

    // 2. Workspace config importer / detector
    if (pathname === '/api/workspace-config/detect') {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      const workspaceId = url.searchParams.get('workspaceId')?.trim();
      if (!workspaceId) throw new HttpError(400, '缺少 workspaceId 参数');
      try {
        const ws = requireRegistry().assert(workspaceId);
        sendJson(res, 200, { detected: detectWorkspaceConfigs(ws.path) });
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }

    // 3. Workspace-scoped worktrees, git status/diff, file explorer & review notes
    const wtBase = new RegExp(`^/api/workspaces/(${ID_RE})/worktrees$`).exec(pathname);
    if (wtBase) {
      const workspaceId = wtBase[1]!;
      try {
        if (method === 'GET') { sendJson(res, 200, await listWorktrees(requireRegistry(), workspaceId)); return true; }
        if (method === 'POST') {
          const input = worktreeCreateSchema.parse(await readJsonBody(req));
          sendJson(res, 201, await createWorktree(requireRegistry(), workspaceId, input));
          return true;
        }
        throw new HttpError(405, '不支持的方法');
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }
    const wtItem = new RegExp(`^/api/workspaces/(${ID_RE})/worktrees/(${ID_RE})$`).exec(pathname);
    if (wtItem) {
      if (method !== 'DELETE') throw new HttpError(405, '只支持 DELETE');
      const body = z.object({ force: z.boolean().optional() }).strict().parse(await readJsonBody(req));
      const force = body.force === true || url.searchParams.get('force') === '1';
      try {
        sendJson(res, 200, await removeWorktree(requireRegistry(), wtItem[1]!, wtItem[2]!, force));
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }

    const gitStatus = new RegExp(`^/api/workspaces/(${ID_RE})/git/status$`).exec(pathname);
    if (gitStatus) {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      try {
        sendJson(res, 200, await getGitStatus(requireRegistry(), gitStatus[1]!));
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }
    const gitDiff = new RegExp(`^/api/workspaces/(${ID_RE})/git/diff$`).exec(pathname);
    if (gitDiff) {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      try {
        sendJson(res, 200, await getGitDiff(requireRegistry(), gitDiff[1]!, url.searchParams.get('path') ?? undefined));
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }
    const filesList = new RegExp(`^/api/workspaces/(${ID_RE})/files$`).exec(pathname);
    if (filesList) {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      try {
        sendJson(res, 200, listWorkspaceDirectory(requireRegistry(), filesList[1]!, url.searchParams.get('dir') ?? undefined));
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }
    const filesRead = new RegExp(`^/api/workspaces/(${ID_RE})/files/read$`).exec(pathname);
    if (filesRead) {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      const filePath = url.searchParams.get('path');
      if (!filePath) throw new HttpError(400, '缺少 path 参数');
      try {
        sendJson(res, 200, readWorkspaceTextFile(requireRegistry(), filesRead[1]!, filePath));
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }
    const reviewDispatch = new RegExp(`^/api/workspaces/(${ID_RE})/review-notes/dispatch$`).exec(pathname);
    if (reviewDispatch) {
      if (method !== 'POST') throw new HttpError(405, '只支持 POST');
      const input = reviewNotesSchema.parse(await readJsonBody(req));
      try {
        sendJson(res, 200, buildReviewNotesDispatch(requireRegistry(), reviewDispatch[1]!, input));
        return true;
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }

    // Receipts for the code in a granted folder
    const receipts = new RegExp(`^/api/workspaces/(${ID_RE})/receipts(?:/(${ID_RE})(?:/(stop|page))?)?$`).exec(pathname);
    if (receipts) {
      const [, workspaceId, id, action] = receipts;
      try {
        const workspace = requireRegistry().assert(workspaceId!);
        if (!id && method === 'GET') { sendJson(res, 200, options.receipts.overview(workspace)); return true; }
        if (!id && method === 'POST') { sendJson(res, 201, options.receipts.start(workspace, receiptOrderSchema.parse(await readJsonBody(req)))); return true; }
        if (id && !action && method === 'GET') { sendJson(res, 200, options.receipts.read(workspace, id)); return true; }
        if (id && action === 'stop' && method === 'POST') {
          await readJsonBody(req);
          await options.receipts.stop(workspace.id, id);
          sendJson(res, 200, options.receipts.read(workspace, id));
          return true;
        }
        if (id && action === 'page' && method === 'GET') {
          const { name, html } = options.receipts.page(workspace, id);
          res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
          res.end(html);
          return true;
        }
        throw new HttpError(405, '不支持的方法');
      } catch (err) {
        throw err instanceof z.ZodError ? err : asHttpError(err, 400);
      }
    }

    // 4. Interactive streaming workspace terminals
    if (pathname === '/api/terminals') {
      if (method === 'GET') { sendJson(res, 200, { terminals: options.terminals.list() }); return true; }
      if (method === 'POST') {
        const input = terminalCreateSchema.parse(await readJsonBody(req));
        try {
          const terminal = options.terminals.create(input);
          sendJson(res, 201, { ...terminal, terminal });
          return true;
        } catch (err) {
          throw asHttpError(err, 400);
        }
      }
      throw new HttpError(405, '不支持的方法');
    }
    const termRoute = new RegExp(`^/api/terminals/(${ID_RE})(?:/(input|stop|snapshot|stream))?$`).exec(pathname);
    if (termRoute) {
      const id = termRoute[1]!;
      const action = termRoute[2];
      try {
        if (!action && method === 'DELETE') {
          await readJsonBody(req);
          sendJson(res, 200, options.terminals.delete(id));
          return true;
        }
        if (action === 'input' && method === 'POST') {
          const input = terminalInputSchema.parse(await readJsonBody(req));
          options.terminals.sendInput(id, input.data);
          sendJson(res, 200, { ok: true });
          return true;
        }
        if (action === 'stop' && method === 'POST') {
          await readJsonBody(req);
          const terminal = options.terminals.stop(id);
          sendJson(res, 200, { ok: true, stopped: true, terminal });
          return true;
        }
        if (action === 'snapshot' && method === 'GET') {
          sendJson(res, 200, options.terminals.snapshot(id));
          return true;
        }
        if (action === 'stream' && method === 'GET') {
          const snap = options.terminals.snapshot(id);
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store',
            Connection: 'keep-alive',
          });
          res.write(': open\n\n');
          res.write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`);
          const unsub = options.terminals.subscribe(id, (ev) => {
            if (res.destroyed) return;
            res.write(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          });
          const ping = setInterval(() => { if (!res.destroyed) res.write(': ping\n\n'); }, 15_000);
          const cleanup = () => { clearInterval(ping); unsub(); };
          req.once('close', cleanup);
          res.once('close', cleanup);
          return true;
        }
        throw new HttpError(405, '不支持的终端接口方法');
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }

    // 5. Shared cross-lab memory (SOUL.md / MEMORY.md)
    if (pathname === '/api/memory') {
      try {
        if (method === 'GET') {
          sendJson(res, 200, readSharedMemory(options.dataRoot, url.searchParams.get('workspaceId') ?? undefined));
          return true;
        }
        if (method === 'PUT') {
          const input = memoryPutSchema.parse(await readJsonBody(req));
          sendJson(res, 200, writeSharedMemory(options.dataRoot, input));
          return true;
        }
        throw new HttpError(405, '不支持的方法');
      } catch (err) {
        throw asHttpError(err, 400);
      }
    }

    // 6. Session vault search & 6-Lab telemetry HUD
    if (pathname === '/api/vault/search') {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      const q = url.searchParams.get('q') ?? '';
      sendJson(res, 200, searchSessionVault(requireRuntime(), q));
      return true;
    }
    if (pathname === '/api/telemetry/summary') {
      if (method !== 'GET') throw new HttpError(405, '只支持 GET');
      sendJson(res, 200, await buildTelemetrySummary(requireRuntime()));
      return true;
    }

    return false;
  };
}
