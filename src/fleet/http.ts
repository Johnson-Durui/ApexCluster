/** Everything below /api/fleet. app.ts has checked Host, Origin, token and content type before a request arrives here. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod/v4';
import { encodeRfc5987 } from '../core/docs.js';
import { HttpError } from '../orchestrator/errors.js';
import { SECURITY_HEADERS } from '../server/security.js';
import { limitsSchema } from './config.js';
import { runSelfTest } from './selftest.js';
import type { Engine, FleetService } from './service.js';
import { streamFleet } from './sse.js';
import { OVER, type MissionState } from './types.js';

const PREFIX = '/api/fleet';
const MAX_BODY = 1_000_000;
const MAX_STREAMS = 24;
const ID = '([A-Za-z0-9][A-Za-z0-9._-]{0,99})';

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n\0]+$/, '必须是一行文字');
/** Checked for content but handed on as it was written: these are the person's own words. */
const words = (max: number) => z.string().max(max).refine(text => text.trim().length > 0, '不能为空');
const runnerSchema = z.enum(['api', 'claude-code', 'codex', 'scripted']);
const seatSchema = z.object({ runner: runnerSchema, model: line(200), effort: line(40), family: line(100) }).strict();
const missionSchema = z.object({
  title: line(200),
  request: words(60_000),
  language: z.enum(['zh', 'en']),
  workspaceId: line(100).nullable(),
  checks: z.array(line(2_000)).max(20),
  review: z.enum(['none', 'other-family']),
  web: z.boolean(),
  /** One more model reads what the agents write to each other. */
  reader: z.boolean().default(false),
  profile: z.object({ lead: seatSchema, manager: seatSchema, worker: seatSchema, checker: seatSchema }).strict(),
  limits: limitsSchema,
  confirmCost: z.boolean().default(false),
  clientRequestId: line(100),
}).strict();

const nothing = z.object({}).strict();
const controlSchema = z.object({ action: z.enum(['pause', 'resume', 'finish', 'stop']), agentId: line(100).optional() }).strict();
const answerSchema = z.object({ answer: words(20_000) }).strict();
const messageSchema = z.object({ to: line(100), text: words(20_000) }).strict();
const ruleSchema = z.object({ text: words(2_000), scope: line(100).nullable() }).strict();
/** The key of the pause, as it stands in the state. */
const resumeSchema = z.object({ key: line(400) }).strict();
const raiseSchema = z.object({ limits: limitsSchema }).strict();
const setupQuery = z.object({ workspace: line(100).optional() }).strict();
const since = z.coerce.number().int().min(0).default(0);
const eventsQuery = z.object({ since, limit: z.coerce.number().int().min(1).max(500).default(500) }).strict();
const streamQuery = z.object({ mission: line(100), since }).strict();

/** Answers to a ticket that let nothing go on. They must also be possible when the folder is gone. */
const ENDING_ANSWERS: readonly string[] = ['stop', 'drop', 'leave', 'ok'];

/**
 * A receipt quotes what commands of the project printed. It may be looked at here, but as a stranger: the browser gives it no
 * share in the address of the workbench and no way to call anything. Its own two buttons, print and save as picture, still work.
 */
const STRANGER = "sandbox allow-scripts allow-modals allow-downloads; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

/** name: the browser saves it under that name. shown: it opens the page instead. */
type Answer = { status?: number; json: unknown } | { type: string; content: string | Buffer; name?: string; shown?: boolean };
interface Call { ids: string[]; query: unknown; body: unknown }
/** What an order needs: see Act in service.ts. `about` is the id in the path that names what the order is about. */
interface Order<T> {
  check?(state: MissionState, input: T, about: string): void;
  goesOn?(input: T): boolean;
  run(engine: Engine, input: T, about: string): Promise<void>;
}
interface Route { method: 'GET' | 'POST'; path: RegExp; answer(call: Call): Promise<Answer> | Answer }

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new HttpError(400, result.error.issues.map(issue => [issue.path.join('.'), issue.message].filter(Boolean).join('：')).join('；'));
}

function known(rows: Record<string, unknown>, id: string, what: string): void {
  if (!Object.hasOwn(rows, id)) throw new HttpError(404, `没有这个${what}`);
}

function assertLiving(state: MissionState): void {
  if (OVER.includes(state.status)) throw new HttpError(409, '这个任务已经结束');
}

function routes(fleet: FleetService): Route[] {
  const list: Route[] = [];
  const on = (method: Route['method'], path: string, answer: Route['answer']) => {
    list.push({ method, path: new RegExp(`^${PREFIX}${path.replaceAll(':id', ID)}$`), answer });
  };

  on('GET', '', () => ({ json: { missions: fleet.list() } }));
  on('GET', '/summary', () => ({ json: fleet.summary() }));
  on('GET', '/setup', async ({ query }) => ({ json: await fleet.setup(parse(setupQuery, query).workspace) }));
  on('GET', '/selftest', () => ({ json: runSelfTest() }));
  on('POST', '/halt', async ({ body }) => {
    parse(nothing, body);
    return { json: { missions: await fleet.halt() } };
  });
  on('POST', '/missions', async ({ body }) => ({ status: 201, json: await fleet.create(parse(missionSchema, body)) }));

  on('GET', '/missions/:id', async ({ ids: [id] }) => ({ json: await fleet.snapshot(id!) }));
  on('GET', '/missions/:id/events', async ({ ids: [id], query }) => {
    const input = parse(eventsQuery, query);
    return { json: await fleet.events(id!, input.since, input.limit) };
  });
  on('GET', '/missions/:id/digest', async ({ ids: [id] }) => ({ json: await fleet.digest(id!) }));
  on('GET', '/missions/:id/agents/:id', async ({ ids: [id, agentId] }) => ({ json: await fleet.agent(id!, agentId!) }));
  on('GET', '/missions/:id/blobs/:id', async ({ ids: [id, ref] }) => ({ type: 'text/plain; charset=utf-8', content: await fleet.blob(id!, ref!) }));
  on('GET', '/missions/:id/receipts/:id', async ({ ids: [id, receiptId] }) => {
    const { html, name } = await fleet.receipt(id!, receiptId!);
    return { type: 'text/html; charset=utf-8', content: html, name, shown: true };
  });
  on('GET', '/missions/:id/report', async ({ ids: [id] }) => {
    const { markdown, name } = await fleet.report(id!);
    return { type: 'text/markdown; charset=utf-8', content: markdown, name };
  });

  /** An order of the person to one mission. The page sees what comes of it in the stream. */
  const order = <T>(path: string, schema: z.ZodType<T>, { check, goesOn, run }: Order<T>) => {
    on('POST', `/missions/:id${path}`, async ({ ids: [id, about = ''], body }) => {
      const input = parse(schema, body);
      return { json: await fleet.act(id!, { check: state => check?.(state, input, about), goesOn: goesOn?.(input), run: engine => run(engine, input, about) }) };
    });
  };
  order('/control', controlSchema, {
    check: (state, { action, agentId }) => {
      if (action !== 'stop') assertLiving(state); // in one that is over a change may be on its way back, and the engine knows
      if (agentId !== undefined) known(state.agents, agentId, '成员');
    },
    goesOn: ({ action }) => action === 'resume' || action === 'finish',
    run: (engine, { action, agentId }) => engine.control(action, agentId),
  });
  order('/tickets/:id', answerSchema, {
    check: (state, _input, ticketId) => known(state.tickets, ticketId, '问题'),
    goesOn: ({ answer }) => !ENDING_ANSWERS.includes(answer),
    run: (engine, { answer }, ticketId) => engine.answer(ticketId, answer),
  });
  order('/messages', messageSchema, {
    check: (state, { to }) => {
      assertLiving(state);
      known(state.agents, to, '成员');
    },
    run: (engine, { to, text }) => engine.say(to, text),
  });
  order('/rules', ruleSchema, {
    check: (state, { scope }) => {
      assertLiving(state);
      if (scope !== null) known(state.agents, scope, '成员');
    },
    run: (engine, { text, scope }) => engine.addRule(text, scope),
  });
  order('/rules/:id/revoke', nothing, { check: (state, _input, id) => known(state.rules, id, '规则'), run: (engine, _input, id) => engine.revokeRule(id) });
  order('/limits', raiseSchema, { check: assertLiving, goesOn: () => true, run: (engine, { limits }) => engine.setLimits(limits) });
  order('/runners/resume', resumeSchema, {
    check: (state, { key }) => {
      assertLiving(state);
      known(state.pauses, key, '暂停');
    },
    run: (engine, { key }) => engine.resumeRunner(key),
  });
  order('/alerts/:id/close', nothing, { check: (state, _input, id) => known(state.alerts, id, '告警'), run: (engine, _input, id) => engine.closeAlert(id) });
  order('/promote', nothing, { goesOn: () => true, run: engine => engine.promote() });
  order('/candidates/:id/take-back', nothing, {
    check: (state, _input, id) => known(state.candidates, id, '改动'),
    goesOn: () => true,
    run: (engine, _input, id) => engine.takeBack(id),
  });
  return list;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += (chunk as Buffer).length;
    if (bytes > MAX_BODY) throw new HttpError(413, '请求体过大');
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new HttpError(400, '请求体不是合法 JSON'); }
}

function send(res: ServerResponse, answer: Answer): void {
  const common = { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' };
  if ('json' in answer) {
    res.writeHead(answer.status ?? 200, { ...common, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(answer.json));
    return;
  }
  const file = answer.name ? { 'Content-Disposition': `${answer.shown ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeRfc5987(answer.name)}` } : {};
  res.writeHead(200, { ...common, 'Content-Type': answer.type, ...file, ...answer.shown ? { 'Content-Security-Policy': STRANGER } : {} });
  res.end(answer.content);
}

export function createFleetHttp(options: { fleet?: FleetService; unavailableReason?: string }) {
  const { fleet, unavailableReason = '集群不可用' } = options;
  const table = fleet ? routes(fleet) : [];
  let streams = 0;

  async function stream(service: FleetService, req: IncomingMessage, res: ServerResponse, query: unknown): Promise<void> {
    const input = parse(streamQuery, query);
    if (streams >= MAX_STREAMS) throw new HttpError(503, '打开的页面太多，请关掉几个');
    streams++;
    // An unknown mission has to become a 404 before the headers go out.
    const held = await service.hold(input.mission).catch(error => { streams--; throw error; });
    const release = () => { streams--; held.release(); };
    if (res.destroyed) { release(); return; }
    res.once('close', release);
    const last = Number(req.headers['last-event-id']);
    streamFleet(res, held.log, Number.isSafeInteger(last) && last > 0 ? last : input.since);
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return false;
    if (!fleet) throw new HttpError(503, unavailableReason);
    const query = Object.fromEntries(url.searchParams);
    if (req.method === 'GET' && url.pathname === `${PREFIX}/stream`) {
      await stream(fleet, req, res, query);
      return true;
    }
    const matching = table.filter(route => route.path.test(url.pathname));
    if (!matching.length) throw new HttpError(404, '没有这个集群接口');
    const route = matching.find(item => item.method === req.method);
    if (!route) throw new HttpError(405, '不支持的方法');
    const ids = route.path.exec(url.pathname)!.slice(1);
    const body = route.method === 'POST' ? await readBody(req) : undefined;
    send(res, await route.answer({ ids, query, body }));
    return true;
  };
}
