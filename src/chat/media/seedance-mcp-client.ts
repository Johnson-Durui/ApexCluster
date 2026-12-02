import { requestPinned } from '../extensions/mcp-client.js';
import { tryParseJsonFromText } from './helpers.js';

const SUPPORTED_MCP_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface McpRpcEnvelope {
  jsonrpc?: unknown;
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
}

export function parseSseOrJsonRpc(body: Buffer, contentType: string, expectedId: number): unknown {
  const lower = contentType.toLowerCase();
  const extract = (env: McpRpcEnvelope) => {
    if (env.jsonrpc !== '2.0' || env.id !== expectedId) throw new Error('Seedance MCP JSON-RPC 响应身份不匹配');
    if (env.error) {
      throw new Error(typeof env.error.message === 'string' ? env.error.message.slice(0, 500) : 'Seedance MCP 返回错误');
    }
    return env.result;
  };

  if (lower.includes('application/json')) {
    return extract(JSON.parse(body.toString('utf8')) as McpRpcEnvelope);
  }
  if (lower.includes('text/event-stream')) {
    let matched: McpRpcEnvelope | undefined;
    for (const frame of body.toString('utf8').split(/\r?\n\r?\n/)) {
      const data = frame
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, ''))
        .join('\n')
        .trim();
      if (!data) continue;
      const parsed = JSON.parse(data) as McpRpcEnvelope;
      if (parsed?.id === expectedId) matched = parsed;
    }
    if (!matched) throw new Error('Seedance MCP SSE 流中未收到匹配响应帧');
    return extract(matched);
  }
  throw new Error(`Seedance MCP 响应类型不受支持: ${contentType || 'unknown'}`);
}

export class StreamableMcpClient {
  private nextId = 0;
  private sessionId?: string;

  constructor(
    private readonly url: URL,
    private readonly opts: { token?: string; timeoutMs: number; maxBytes: number; signal: AbortSignal },
  ) {}

  private headers(): Record<string, string> {
    const value: Record<string, string> = {
      'content-type': 'application/json',
      // JianyingHubMCP strictly requires BOTH substrings in Accept header (406 otherwise).
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-03-26',
    };
    if (this.sessionId) value['mcp-session-id'] = this.sessionId;
    if (this.opts.token) value.authorization = `Bearer ${this.opts.token}`;
    return value;
  }

  private async exchange(payload: object, expectedId: number | null, timeoutOverrideMs?: number): Promise<unknown> {
    const res = await requestPinned(this.url, {
      method: 'POST',
      headers: this.headers(),
      body: Buffer.from(JSON.stringify(payload), 'utf8'),
      maxBytes: this.opts.maxBytes,
      timeoutMs: timeoutOverrideMs ?? this.opts.timeoutMs,
      signal: this.opts.signal,
      ...(expectedId === null ? {} : { sseExpectedId: expectedId }),
    });
    if (res.status === 401) {
      throw new Error('Seedance MCP 认证失败 (HTTP 401)，请配置 apiKeyEnv、tokenFilePath 或确认 JianyingHubMCP http-device-token');
    }
    if (res.status === 404) {
      throw new Error('Seedance MCP 端点返回 404（若为 JianyingHubMCP，请确认服务以 --http 模式启动并指向 /mcp）');
    }
    if (res.status >= 300 && res.status < 400) throw new Error('Seedance MCP 端点禁止重定向');
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Seedance MCP HTTP ${res.status}: ${res.body.toString('utf8').slice(0, 250)}`);
    }
    const sid = Array.isArray(res.headers['mcp-session-id']) ? res.headers['mcp-session-id'][0] : res.headers['mcp-session-id'];
    if (sid && /^[A-Za-z0-9._~-]{1,200}$/.test(sid)) this.sessionId ??= sid;
    if (expectedId === null) return {};
    return parseSseOrJsonRpc(res.body, String(res.headers['content-type'] ?? ''), expectedId);
  }

  async initialize(timeoutOverrideMs?: number): Promise<void> {
    const id = ++this.nextId;
    const result = (await this.exchange(
      {
        jsonrpc: '2.0',
        id,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'dual-model-workbench', version: '1' } },
      },
      id,
      timeoutOverrideMs,
    )) as { protocolVersion?: unknown };
    if (typeof result?.protocolVersion === 'string' && !SUPPORTED_MCP_VERSIONS.has(result.protocolVersion)) {
      throw new Error(`Seedance MCP 协议版本不受支持: ${result.protocolVersion}`);
    }
    await this.exchange({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, null, timeoutOverrideMs);
  }

  async listTools(timeoutOverrideMs?: number): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const id = ++this.nextId;
      const res = (await this.exchange(
        { jsonrpc: '2.0', id, method: 'tools/list', params: cursor ? { cursor } : {} },
        id,
        timeoutOverrideMs,
      )) as { tools?: unknown; nextCursor?: unknown };
      if (!Array.isArray(res?.tools)) throw new Error('Seedance MCP tools/list 返回无效');
      for (const item of res.tools) {
        if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
          const raw = item as Record<string, unknown>;
          tools.push({
            name: raw.name as string,
            ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
            ...(raw.inputSchema && typeof raw.inputSchema === 'object' ? { inputSchema: raw.inputSchema as Record<string, unknown> } : {}),
          });
        }
      }
      cursor = typeof res.nextCursor === 'string' && res.nextCursor ? res.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutOverrideMs?: number): Promise<{
    isError: boolean;
    text: string;
    payload?: Record<string, unknown>;
  }> {
    const id = ++this.nextId;
    const raw = (await this.exchange(
      { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
      id,
      timeoutOverrideMs,
    )) as { isError?: unknown; content?: unknown; structuredContent?: unknown };
    const textParts = Array.isArray(raw?.content)
      ? raw.content
          .filter(
            (block): block is { type: 'text'; text: string } =>
              Boolean(block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string'),
          )
          .map(block => block.text)
      : [];
    const text = textParts.join('\n');
    let payload: Record<string, unknown> | undefined;
    if (raw?.structuredContent && typeof raw.structuredContent === 'object' && !Array.isArray(raw.structuredContent)) {
      payload = raw.structuredContent as Record<string, unknown>;
    } else {
      const parsed = tryParseJsonFromText(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
    }
    return { isError: raw?.isError === true, text, payload };
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await requestPinned(this.url, {
        method: 'DELETE',
        headers: this.headers(),
        maxBytes: 4 * 1024,
        timeoutMs: 3_000,
        signal: AbortSignal.timeout(3_000),
      });
    } catch {
      /* best-effort session teardown */
    }
  }
}

export function formatGuidanceIfBlocked(payload: Record<string, unknown> | undefined, fallbackText: string): string | null {
  if (!payload) return null;
  const status = String(payload.status ?? payload.state ?? '').toLowerCase();
  const code = String(payload.code ?? payload.errorCode ?? '').toLowerCase();
  const guidance = typeof payload.userGuidance === 'string' ? payload.userGuidance.trim() : '';
  const browserAction = payload.browserAction;
  const resumeAction = payload.resumeAction;
  const blocked =
    status === 'not_submitted' ||
    status === 'needs_input' ||
    status === 'browser_open_required' ||
    code === 'hub_not_authorized' ||
    code === 'browser_open_required' ||
    payload.authorized === false ||
    Boolean(browserAction) ||
    (Array.isArray(payload.interactions) && payload.interactions.length > 0);
  if (!blocked) return null;

  const parts: string[] = ['Seedance / JianyingHub 需要交互操作后才能继续'];
  if (guidance) parts.push(`提示: ${guidance}`);
  if (browserAction) {
    const ba =
      typeof browserAction === 'string'
        ? browserAction
        : typeof (browserAction as { url?: unknown }).url === 'string'
          ? String((browserAction as { url: string }).url)
          : JSON.stringify(browserAction).slice(0, 240);
    parts.push(`浏览器操作: ${ba}`);
  }
  if (resumeAction && typeof resumeAction === 'object') {
    parts.push(`恢复动作: ${JSON.stringify(resumeAction).slice(0, 200)}`);
  }
  if (!guidance && !browserAction && fallbackText) parts.push(fallbackText.slice(0, 240));
  return parts.join('；');
}

export function filterArgsBySchema(args: Record<string, unknown>, schema?: Record<string, unknown>): Record<string, unknown> {
  const props = schema?.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props) || schema?.additionalProperties !== false) return args;
  const allowed = new Set(Object.keys(props));
  return Object.fromEntries(Object.entries(args).filter(([key]) => allowed.has(key)));
}
