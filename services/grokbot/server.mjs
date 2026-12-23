import http from 'node:http';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';

const BOT_ID = 'grokbot';
const VERSION = '1.0.0';
const DEFAULT_PORT = 18782;
const DEFAULT_MODEL = 'grok-4.7';
const DEFAULT_UPSTREAM_URL = 'https://api.x.ai/v1';
const FALLBACK_MODELS = ['grok-4.7', 'grok-4.6', 'grok-4.5'];
const MAX_SESSIONS = 100;
const MAX_TURNS_PER_SESSION = 20;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

function normalizeHost(hostname) {
  return hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

function isLoopbackHost(hostname) {
  const host = normalizeHost(hostname);
  if (host === 'localhost' || host === '::1') return true;
  if (isIP(host) === 4) {
    const parts = host.split('.').map(Number);
    return parts.length === 4 && parts[0] === 127 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
  }
  return false;
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(v => !Number.isInteger(v) || v < 0 || v > 255)) return true;
  const [a, b, c] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isPrivateIpv6(raw) {
  const ip = raw.toLowerCase().split('%')[0] ?? '';
  if (ip.startsWith('::ffff:')) return isPrivateIpv4(ip.slice(7));
  if (
    ip === '::' ||
    ip === '::1' ||
    /^f[cd]/.test(ip) ||
    /^fe[89a-f]/.test(ip) ||
    /^ff/.test(ip) ||
    ip.startsWith('2001:db8:')
  ) {
    return true;
  }
  const first = Number.parseInt(ip.split(':')[0] || '0', 16);
  return !Number.isFinite(first) || first < 0x2000 || first > 0x3fff;
}

function assertSafeUpstreamUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid GROKBOT_UPSTREAM_URL: must be a valid absolute URL');
  }
  if (url.username || url.password || url.hash) {
    throw new Error('Invalid GROKBOT_UPSTREAM_URL: credentials and fragments are forbidden');
  }
  const host = normalizeHost(url.hostname);
  const local = isLoopbackHost(host);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('Invalid GROKBOT_UPSTREAM_URL: only HTTPS or loopback HTTP is allowed');
  }
  const ipType = isIP(host);
  if (ipType === 4 && isPrivateIpv4(host) && !local) {
    throw new Error('Invalid GROKBOT_UPSTREAM_URL: non-loopback private IPv4 targets are forbidden');
  }
  if (ipType === 6 && isPrivateIpv6(host) && !local) {
    throw new Error('Invalid GROKBOT_UPSTREAM_URL: non-loopback private IPv6 targets are forbidden');
  }
  return url.toString().replace(/\/+$/, '');
}

function parsePort(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return parsed;
}

function parseTimeoutMs(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 300000) return fallback;
  return parsed;
}

const bindHost = (process.env.GROKBOT_HOST || process.env.HOST || '127.0.0.1').trim();
const configuredPort = parsePort(process.env.GROKBOT_PORT ?? process.env.PORT, DEFAULT_PORT);
const defaultModel = (process.env.GROKBOT_MODEL || DEFAULT_MODEL).trim();
const upstreamBaseUrl = assertSafeUpstreamUrl((process.env.GROKBOT_UPSTREAM_URL || DEFAULT_UPSTREAM_URL).trim());
const apiKey = (process.env.XAI_API_KEY || process.env.GROKBOT_API_KEY || '').trim();
const mockMode = ['1', 'true', 'yes'].includes((process.env.BOT_MOCK_MODE || '').trim().toLowerCase());
const upstreamTimeoutMs = parseTimeoutMs(process.env.GROKBOT_TIMEOUT_MS, 60000);
const serviceMode = mockMode ? 'mock' : 'upstream';
const upstreamConfigured = apiKey.length > 0;
const allowRemote = ['1', 'true', 'yes'].includes((process.env.BOT_ALLOW_REMOTE || '').trim().toLowerCase());
const startedAtMs = Date.now();

/** @type {Map<string, Array<{ role: 'user' | 'assistant', content: string }>>} */
const sessions = new Map();

function getSessionHistory(sessionId) {
  const existing = sessions.get(sessionId);
  if (!existing) return [];
  // Refresh insertion order for bounded LRU eviction.
  sessions.delete(sessionId);
  sessions.set(sessionId, existing);
  return existing;
}

function appendSessionTurn(sessionId, userContent, assistantContent) {
  const existing = sessions.get(sessionId) ?? [];
  sessions.delete(sessionId);
  existing.push({ role: 'user', content: userContent });
  existing.push({ role: 'assistant', content: assistantContent });
  const maxMessages = MAX_TURNS_PER_SESSION * 2;
  const trimmed = existing.length > maxMessages ? existing.slice(existing.length - maxMessages) : existing;
  sessions.set(sessionId, trimmed);
  while (sessions.size > MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey === undefined) break;
    sessions.delete(oldestKey);
  }
}

function sendJson(res, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

/**
 * The bridge pays with the user's key and has no login, so it must be sure that no web page is asking:
 * a page can reach this port by a rebound name (Host), across origins (Origin), or with a plain form (content type).
 */
function refuse(req) {
  const address = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/.exec((req.headers.host || '').toLowerCase());
  const hostname = address ? normalizeHost(address[1]) : '';
  // Only names can be rebound. Where other machines may connect, a plain address is therefore still safe.
  if (!isLoopbackHost(hostname) && !(allowRemote && isIP(hostname))) {
    return { status: 403, code: 'forbidden_host', message: 'This bridge only answers requests addressed to this machine' };
  }
  const origin = req.headers.origin;
  if (origin !== undefined && origin.toLowerCase() !== `http://${address[0]}`) {
    return { status: 403, code: 'forbidden_origin', message: 'This bridge does not answer web pages' };
  }
  const type = (req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (req.method === 'POST' && type !== 'application/json') {
    return { status: 415, code: 'unsupported_media_type', message: 'Send the request body as application/json' };
  }
  return null;
}

async function readJsonBody(req) {
  const contentLength = Number(req.headers['content-length'] ?? '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    const error = new Error('Request payload exceeds 2 MiB limit');
    error.statusCode = 413;
    throw error;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_REQUEST_BYTES) {
      const error = new Error('Request payload exceeds 2 MiB limit');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    const error = new Error('Request body must be valid JSON');
    error.statusCode = 400;
    throw error;
  }
}

function normalizeMessages(rawMessages) {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0 || rawMessages.length > 200) {
    return null;
  }
  const normalized = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== 'object') return null;
    const role = item.role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') return null;
    let content = '';
    if (typeof item.content === 'string') {
      content = item.content;
    } else if (Array.isArray(item.content)) {
      content = item.content
        .filter(part => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text)
        .join('\n');
    } else {
      return null;
    }
    normalized.push({ role, content });
  }
  return normalized;
}

function buildContextMessages(incomingMessages, sessionId) {
  const systemMessages = incomingMessages.filter(msg => msg.role === 'system');
  const nonSystem = incomingMessages.filter(msg => msg.role !== 'system');
  const hasPriorConversation = nonSystem.some(msg => msg.role === 'assistant');
  if (!sessionId || hasPriorConversation) {
    return incomingMessages;
  }
  const history = getSessionHistory(sessionId);
  if (history.length === 0) return incomingMessages;
  return [...systemMessages, ...history, ...nonSystem];
}

function extractLatestUserContent(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return messages[i].content;
  }
  return '';
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(text.length / 4));
}

function buildMockReply(model, mergedMessages, sessionId) {
  const latestUser = extractLatestUserContent(mergedMessages);
  const priorUsers = mergedMessages.filter(msg => msg.role === 'user').slice(0, -1);
  const contextNote = priorUsers.length > 0
    ? ` (context turns: ${priorUsers.length}; earlier: ${priorUsers.map(m => m.content.slice(0, 60)).join(' | ')})`
    : '';
  const content = `[${BOT_ID}:mock:${model}]${contextNote} Echo: ${latestUser}`;
  const promptTokens = estimateTokens(mergedMessages.map(m => m.content).join('\n'));
  const completionTokens = estimateTokens(content);
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    mode: 'mock',
    ...(sessionId ? { session_id: sessionId } : {}),
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

async function readBoundedText(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('Upstream response exceeded size limit');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > maxBytes) throw new Error('Upstream response exceeded size limit');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function extractAssistantText(payload) {
  const choice = Array.isArray(payload?.choices) ? payload.choices[0] : null;
  const content = choice?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(part => part && typeof part === 'object' && typeof part.text === 'string')
      .map(part => part.text)
      .join('\n');
  }
  return '';
}

async function handleChatCompletions(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    const statusCode = typeof error?.statusCode === 'number' ? error.statusCode : 400;
    sendJson(res, statusCode, {
      error: { code: statusCode === 413 ? 'payload_too_large' : 'invalid_request', message: error.message },
    });
    return;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(res, 400, { error: { code: 'invalid_request', message: 'Request body must be a JSON object' } });
    return;
  }
  if (body.stream === true) {
    sendJson(res, 400, {
      error: { code: 'streaming_not_supported', message: 'Set stream: false when calling local grokbot bridge' },
    });
    return;
  }
  const incomingMessages = normalizeMessages(body.messages);
  if (!incomingMessages) {
    sendJson(res, 400, {
      error: { code: 'invalid_messages', message: 'messages must be a non-empty array of chat message objects' },
    });
    return;
  }
  let sessionId;
  if (body.session_id !== undefined && body.session_id !== null && body.session_id !== '') {
    if (typeof body.session_id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(body.session_id)) {
      sendJson(res, 400, {
        error: { code: 'invalid_session_id', message: 'session_id must be 1-128 safe characters' },
      });
      return;
    }
    sessionId = body.session_id;
  }
  const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : defaultModel;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(requestedModel)) {
    sendJson(res, 400, { error: { code: 'invalid_model', message: 'Invalid model identifier' } });
    return;
  }

  const mergedMessages = buildContextMessages(incomingMessages, sessionId);
  const latestUserContent = extractLatestUserContent(incomingMessages);

  if (mockMode) {
    const reply = buildMockReply(requestedModel, mergedMessages, sessionId);
    if (sessionId && latestUserContent) {
      appendSessionTurn(sessionId, latestUserContent, reply.choices[0].message.content);
    }
    sendJson(res, 200, reply);
    return;
  }

  if (!upstreamConfigured) {
    sendJson(res, 503, {
      error: {
        code: 'missing_api_key',
        type: 'configuration_error',
        bot: BOT_ID,
        message:
          'Missing upstream API key for grokbot. Set XAI_API_KEY (or GROKBOT_API_KEY) for https://api.x.ai/v1, configure GROKBOT_UPSTREAM_URL with a valid key, or set BOT_MOCK_MODE=1 for offline testing.',
        envVars: ['XAI_API_KEY', 'GROKBOT_API_KEY'],
        upstreamUrlEnv: 'GROKBOT_UPSTREAM_URL',
      },
    });
    return;
  }

  const targetUrl = `${upstreamBaseUrl}/chat/completions`;
  const upstreamPayload = {
    model: requestedModel,
    messages: mergedMessages,
    stream: false,
    ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
    ...(typeof body.max_tokens === 'number' ? { max_tokens: body.max_tokens } : {}),
  };

  try {
    const upstreamResponse = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(upstreamPayload),
      redirect: 'error',
      signal: AbortSignal.timeout(upstreamTimeoutMs),
    });
    const rawText = await readBoundedText(upstreamResponse, MAX_RESPONSE_BYTES);
    let parsed;
    try {
      parsed = rawText ? JSON.parse(rawText) : {};
    } catch {
      parsed = null;
    }
    if (!upstreamResponse.ok) {
      const upstreamMessage =
        typeof parsed?.error?.message === 'string'
          ? parsed.error.message.slice(0, 500)
          : `Upstream returned HTTP ${upstreamResponse.status}`;
      sendJson(res, upstreamResponse.status >= 400 && upstreamResponse.status < 600 ? upstreamResponse.status : 502, {
        error: {
          code: 'upstream_error',
          bot: BOT_ID,
          status: upstreamResponse.status,
          message: upstreamMessage,
        },
      });
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      sendJson(res, 502, {
        error: { code: 'invalid_upstream_response', bot: BOT_ID, message: 'Upstream did not return valid JSON' },
      });
      return;
    }
    const assistantText = extractAssistantText(parsed);
    if (sessionId && latestUserContent && assistantText) {
      appendSessionTurn(sessionId, latestUserContent, assistantText);
    }
    sendJson(res, 200, {
      ...parsed,
      mode: 'upstream',
      ...(sessionId ? { session_id: sessionId } : {}),
    });
  } catch (error) {
    const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    sendJson(res, isTimeout ? 504 : 502, {
      error: {
        code: isTimeout ? 'upstream_timeout' : 'upstream_unreachable',
        bot: BOT_ID,
        message: isTimeout ? 'Upstream request timed out' : 'Failed to reach configured grokbot upstream',
      },
    });
  }
}

async function handle(req, res) {
  const refusal = refuse(req);
  if (refusal) {
    sendJson(res, refusal.status, { error: { code: refusal.code, message: refusal.message } });
    return;
  }
  // The routes are fixed texts. Building a URL from the request line would only add targets such as "//" that throw.
  const pathname = (req.url || '').split('?', 1)[0];
  if (req.method === 'GET' && pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      bot: BOT_ID,
      version: VERSION,
      model: defaultModel,
      mode: serviceMode,
      upstreamConfigured,
      uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
    });
    return;
  }
  if (req.method === 'GET' && pathname === '/v1/models') {
    const models = [...new Set([defaultModel, ...FALLBACK_MODELS])];
    const created = Math.floor(startedAtMs / 1000);
    sendJson(res, 200, {
      object: 'list',
      data: models.map(id => ({ id, object: 'model', created, owned_by: 'xai' })),
    });
    return;
  }
  if (req.method === 'POST' && pathname === '/v1/chat/completions') {
    await handleChatCompletions(req, res);
    return;
  }
  sendJson(res, 404, { error: { code: 'not_found', message: `Route not found: ${req.method} ${pathname}` } });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    process.stderr.write(`grokbot: a request failed: ${error?.message ?? error}\n`);
    if (res.headersSent) res.destroy();
    else sendJson(res, 500, { error: { code: 'internal_error', message: 'The bridge could not handle this request' } });
  });
});

function fail(message) {
  process.stderr.write(`grokbot: ${message}\n`);
  process.exitCode = 1;
}

server.on('error', error => {
  if (error.code === 'EADDRINUSE') fail(`${bindHost}:${configuredPort} is already in use. Stop the program that uses it or choose another port with GROKBOT_PORT.`);
  else if (error.code === 'EACCES') fail(`This system does not allow listening on ${bindHost}:${configuredPort}. Choose another port with GROKBOT_PORT.`);
  else fail(`cannot listen on ${bindHost}:${configuredPort}: ${error.message}`);
});

if (!isLoopbackHost(bindHost) && !allowRemote) {
  fail(`refusing to listen on ${bindHost}: everyone who can reach that address could spend with your key. Set GROKBOT_HOST=127.0.0.1, or BOT_ALLOW_REMOTE=1 if that is what you want.`);
} else {
  server.listen(configuredPort, bindHost, () => {
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : configuredPort;
    process.stdout.write(
      `${JSON.stringify({ event: 'listening', bot: BOT_ID, host: bindHost, port: actualPort, mode: serviceMode })}\n`,
    );
  });
}

function shutdown() {
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
