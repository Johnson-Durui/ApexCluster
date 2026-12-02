import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveCommand, runProcess, type ResolvedCommand } from '../../adapters/process.js';
import { assertEndpoint, requestPinned } from '../extensions/mcp-client.js';
import { fileMime } from '../session-files.js';
import type { VideoAspectRatio } from './types.js';

export const sha256 = (value: Buffer | Uint8Array | string): string =>
  createHash('sha256').update(value).digest('hex');

export function isLoopbackUrl(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || host.startsWith('127.');
}

export function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function readSafeLocalFile(filePath: string, maxBytes: number): Buffer {
  if (!path.isAbsolute(filePath)) throw new Error('媒体输出文件路径必须是绝对路径');
  const stat = lstatSync(filePath);
  if (stat.isSymbolicLink()) throw new Error('拒绝读取符号链接媒体文件');
  if (!stat.isFile()) throw new Error('媒体输出路径不是普通文件');
  if (stat.size <= 0 || stat.size > maxBytes) throw new Error(`媒体输出文件为空或超过字节上限 (${maxBytes})`);
  const bytes = readFileSync(filePath);
  if (bytes.length <= 0 || bytes.length > maxBytes) throw new Error(`媒体输出文件为空或超过字节上限 (${maxBytes})`);
  return bytes;
}

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('调用已取消'));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('调用已取消'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export type MultipartPart =
  | { name: string; value: string }
  | { name: string; filename: string; contentType: string; data: Buffer };

export function buildMultipartFormData(parts: MultipartPart[]): { body: Buffer; contentType: string } {
  const boundary = `dmw-${randomUUID().replace(/-/g, '')}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    if ('value' in part) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value}\r\n`,
          'utf8',
        ),
      );
    } else {
      const safeFilename = part.filename.replace(/["\r\n]/g, '_');
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${safeFilename}"\r\nContent-Type: ${part.contentType}\r\n\r\n`,
          'utf8',
        ),
      );
      chunks.push(part.data);
      chunks.push(Buffer.from('\r\n', 'utf8'));
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

export function resolveAspectDimensions(
  aspectRatio: VideoAspectRatio | undefined,
  fallbackW: number,
  fallbackH: number,
  preset: 'hd' | 'minimax',
): { width: number; height: number } {
  if (!aspectRatio) return { width: fallbackW, height: fallbackH };
  const table: Record<VideoAspectRatio, [number, number]> =
    preset === 'minimax'
      ? { '16:9': [864, 480], '9:16': [480, 864], '1:1': [640, 640], '4:3': [768, 576], '3:4': [576, 768] }
      : { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1024, 1024], '4:3': [960, 720], '3:4': [720, 960] };
  const [width, height] = table[aspectRatio];
  return { width, height };
}

export function assertVideoBytes(
  bytes: Buffer,
  name: string,
  maxBytes: number,
): { mime: 'video/mp4' | 'video/webm' | 'video/quicktime'; extension: 'mp4' | 'webm' | 'mov' } {
  if (!bytes.length || bytes.length > maxBytes) {
    throw new Error(`视频输出为空或超过上限 (${maxBytes} bytes)`);
  }
  const mime = fileMime(name, bytes);
  if (mime === 'video/mp4') return { mime, extension: 'mp4' };
  if (mime === 'video/webm') return { mime, extension: 'webm' };
  if (mime === 'video/quicktime') return { mime, extension: 'mov' };
  throw new Error(`视频字节格式校验失败，检测到 ${mime}（仅接受 MP4/WebM/MOV）`);
}

export function resolveBearerToken(opts: {
  apiKeyEnv?: string;
  tokenFilePath?: string;
  defaultTokenFilePath?: string;
  env?: NodeJS.ProcessEnv;
}): { token?: string; source?: string } {
  const env = opts.env ?? process.env;
  const envName = opts.apiKeyEnv?.trim();
  if (envName) {
    const value = env[envName]?.trim();
    if (!value) throw new Error(`环境变量 ${envName} 未设置`);
    return { token: value, source: `env:${envName}` };
  }
  const explicitFile = opts.tokenFilePath?.trim();
  if (explicitFile) {
    if (!existsSync(explicitFile)) throw new Error(`令牌文件不存在: ${explicitFile}`);
    const stat = lstatSync(explicitFile);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`令牌路径无效: ${explicitFile}`);
    const value = readFileSync(explicitFile, 'utf8').trim();
    if (!value) throw new Error(`令牌文件为空: ${explicitFile}`);
    return { token: value, source: `file:${explicitFile}` };
  }
  if (opts.defaultTokenFilePath && existsSync(opts.defaultTokenFilePath)) {
    try {
      const stat = lstatSync(opts.defaultTokenFilePath);
      if (!stat.isSymbolicLink() && stat.isFile()) {
        const value = readFileSync(opts.defaultTokenFilePath, 'utf8').trim();
        if (value) return { token: value, source: `file:${opts.defaultTokenFilePath}` };
      }
    } catch {
      /* Ignore unreadable optional default token path; caller sees 401 guidance if auth is required. */
    }
  }
  return {};
}

export function resolveCliExecutable(command: string, env: NodeJS.ProcessEnv = process.env): ResolvedCommand | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  if (path.isAbsolute(trimmed) || trimmed.includes(path.sep) || trimmed.includes('/')) {
    const resolved = path.resolve(trimmed);
    if (!isRegularFile(resolved)) return null;
    if (/\.(c|m)?js$/i.test(resolved)) {
      return { file: process.execPath, prefixArgs: [resolved], via: 'node-shim' };
    }
    return { file: resolved, prefixArgs: [], via: 'direct' };
  }
  return resolveCommand(trimmed, { env });
}

export function tryParseJsonFromText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const lines = trimmed.split(/\r?\n/).map(line => line.trim()).filter(Boolean).reverse();
    for (const line of lines) {
      if (line.startsWith('{') && line.endsWith('}')) {
        try {
          return JSON.parse(line) as unknown;
        } catch {
          /* continue */
        }
      }
    }
    return undefined;
  }
}

export function decodeStrictBase64(raw: string, maxBytes: number): Buffer {
  const cleaned = raw.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new Error('返回的 base64 媒体数据无效');
  }
  const bytes = Buffer.from(cleaned, 'base64');
  if (!bytes.length || bytes.length > maxBytes) {
    throw new Error(`解码后的媒体数据为空或超过上限 (${maxBytes} bytes)`);
  }
  return bytes;
}

export async function downloadPinnedBinary(
  rawUrl: string,
  opts: { maxBytes: number; timeoutMs: number; signal: AbortSignal; authOrigin?: string; authToken?: string },
): Promise<Buffer> {
  const parsed = assertEndpoint(rawUrl);
  const headers: Record<string, string> = {};
  if (opts.authToken && opts.authOrigin && parsed.origin === opts.authOrigin) {
    headers.authorization = `Bearer ${opts.authToken}`;
  }
  const response = await requestPinned(parsed, {
    method: 'GET',
    headers,
    maxBytes: opts.maxBytes,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  });
  if (response.status >= 300 && response.status < 400) throw new Error('媒体下载端点禁止重定向');
  if (response.status < 200 || response.status >= 300) throw new Error(`媒体下载 HTTP ${response.status}`);
  if (!response.body.length) throw new Error('媒体下载响应为空');
  return response.body;
}

export async function extractVideoBytesFromRecord(
  raw: unknown,
  opts: {
    maxBytes: number;
    timeoutMs: number;
    signal: AbortSignal;
    authOrigin?: string;
    authToken?: string;
    /** Opt-in: only allow reading local filesystem paths for trusted local CLI or loopback endpoints. */
    allowLocalPath?: boolean;
  },
): Promise<{ bytes: Buffer; filename: string } | null> {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const candidates: Array<Record<string, unknown>> = [rec];
  if (rec.result && typeof rec.result === 'object' && !Array.isArray(rec.result)) {
    candidates.push(rec.result as Record<string, unknown>);
  }
  if (rec.output && typeof rec.output === 'object' && !Array.isArray(rec.output)) {
    candidates.push(rec.output as Record<string, unknown>);
  }
  if (Array.isArray(rec.data) && rec.data[0] && typeof rec.data[0] === 'object') {
    candidates.push(rec.data[0] as Record<string, unknown>);
  }
  if (Array.isArray(rec.videoPreviews) && rec.videoPreviews[0] && typeof rec.videoPreviews[0] === 'object') {
    candidates.push(rec.videoPreviews[0] as Record<string, unknown>);
  }
  for (const item of candidates) {
    const b64 = item.videoBase64 ?? item.video_base64 ?? item.imageBase64 ?? item.image_base64 ?? item.b64_json ?? item.base64;
    if (typeof b64 === 'string' && b64.trim()) {
      const name = typeof item.filename === 'string' ? item.filename : 'media.bin';
      return { bytes: decodeStrictBase64(b64, opts.maxBytes), filename: name };
    }
    const url =
      item.videoUrl ??
      item.video_url ??
      item.imageUrl ??
      item.image_url ??
      item.downloadUrl ??
      item.download_url ??
      item.url;
    if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) {
      const bytes = await downloadPinnedBinary(url.trim(), opts);
      return { bytes, filename: path.basename(new URL(url.trim()).pathname) || 'media.bin' };
    }
    if (opts.allowLocalPath === true) {
      const localPath =
        item.videoPath ??
        item.video_path ??
        item.imagePath ??
        item.image_path ??
        item.outputPath ??
        item.output_path ??
        item.filePath ??
        item.path;
      if (typeof localPath === 'string' && localPath.trim()) {
        return { bytes: readSafeLocalFile(localPath.trim(), opts.maxBytes), filename: path.basename(localPath.trim()) };
      }
    }
  }
  return null;
}

export async function runRestVideoRequest(opts: {
  endpoint: string;
  statusEndpoint?: string;
  payload: Record<string, unknown>;
  authToken?: string;
  timeoutMs: number;
  pollIntervalMs: number;
  maxOutputBytes: number;
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; filename: string; raw?: Record<string, unknown> }> {
  const url = assertEndpoint(opts.endpoint);
  const startedAt = Date.now();
  const remainingMs = () => Math.max(1_000, opts.timeoutMs - (Date.now() - startedAt));
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, video/mp4, video/webm, application/octet-stream',
  };
  if (opts.authToken) headers.authorization = `Bearer ${opts.authToken}`;

  const initial = await requestPinned(url, {
    method: 'POST',
    headers,
    body: Buffer.from(JSON.stringify(opts.payload), 'utf8'),
    maxBytes: opts.maxOutputBytes,
    timeoutMs: remainingMs(),
    signal: opts.signal,
  });
  if (initial.status >= 300 && initial.status < 400) throw new Error('视频服务端点禁止重定向');
  if (initial.status < 200 || initial.status >= 300) {
    const snippet = initial.body.toString('utf8').slice(0, 300).trim();
    throw new Error(`视频服务 HTTP ${initial.status}${snippet ? `: ${snippet}` : ''}`);
  }
  const contentType = String(initial.headers['content-type'] ?? '').toLowerCase();
  if (contentType.startsWith('video/') || contentType.includes('application/octet-stream')) {
    const ext = contentType.includes('webm') ? 'webm' : contentType.includes('quicktime') ? 'mov' : 'mp4';
    return { bytes: initial.body, filename: `video.${ext}` };
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(initial.body.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    throw new Error('视频服务未返回合法 JSON 或视频字节');
  }

  const direct = await extractVideoBytesFromRecord(body, {
    maxBytes: opts.maxOutputBytes,
    timeoutMs: remainingMs(),
    signal: opts.signal,
    authOrigin: url.origin,
    authToken: opts.authToken,
    allowLocalPath: isLoopbackUrl(url),
  });
  if (direct) return { ...direct, raw: body };

  const taskId = [body.taskId, body.task_id, body.jobId, body.job_id, body.id].find(
    (v): v is string => typeof v === 'string' && v.trim().length > 0,
  );
  const explicitStatusUrl = [body.statusUrl, body.status_url, body.pollUrl, body.poll_url].find(
    (v): v is string => typeof v === 'string' && /^https?:\/\//i.test(v.trim()),
  );
  if (!taskId && !explicitStatusUrl) {
    const errMsg = typeof body.error === 'string' ? body.error : typeof body.message === 'string' ? body.message : '';
    throw new Error(`视频服务未返回视频结果或异步任务 ID${errMsg ? `: ${errMsg}` : ''}`);
  }

  const pollUrlRaw = explicitStatusUrl
    ? explicitStatusUrl.trim()
    : opts.statusEndpoint?.trim()
      ? opts.statusEndpoint.includes('{id}')
        ? opts.statusEndpoint.replaceAll('{id}', encodeURIComponent(taskId!))
        : `${opts.statusEndpoint.replace(/\/+$/, '')}/${encodeURIComponent(taskId!)}`
      : `${opts.endpoint.replace(/\/+$/, '')}/${encodeURIComponent(taskId!)}`;
  const pollUrl = assertEndpoint(pollUrlRaw);

  for (;;) {
    if (Date.now() - startedAt > opts.timeoutMs) throw new Error('视频生成轮询超时');
    await sleepAbortable(opts.pollIntervalMs, opts.signal);
    const pollHeaders: Record<string, string> = { accept: 'application/json, video/mp4, video/webm' };
    if (opts.authToken && pollUrl.origin === url.origin) pollHeaders.authorization = `Bearer ${opts.authToken}`;
    const pollRes = await requestPinned(pollUrl, {
      method: 'GET',
      headers: pollHeaders,
      maxBytes: opts.maxOutputBytes,
      timeoutMs: remainingMs(),
      signal: opts.signal,
    });
    if (pollRes.status >= 300 && pollRes.status < 400) throw new Error('视频状态端点禁止重定向');
    if (pollRes.status < 200 || pollRes.status >= 300) {
      throw new Error(`视频状态查询 HTTP ${pollRes.status}: ${pollRes.body.toString('utf8').slice(0, 200)}`);
    }
    const pollType = String(pollRes.headers['content-type'] ?? '').toLowerCase();
    if (pollType.startsWith('video/') || pollType.includes('application/octet-stream')) {
      return { bytes: pollRes.body, filename: pollType.includes('webm') ? 'video.webm' : 'video.mp4' };
    }
    const statusJson = JSON.parse(pollRes.body.toString('utf8')) as Record<string, unknown>;
    const state = String(statusJson.status ?? statusJson.state ?? '').toLowerCase();
    if (['failed', 'error', 'cancelled', 'canceled', 'rejected'].includes(state)) {
      const reason =
        typeof statusJson.error === 'string'
          ? statusJson.error
          : typeof (statusJson.error as { message?: unknown } | undefined)?.message === 'string'
            ? String((statusJson.error as { message: string }).message)
            : typeof statusJson.message === 'string'
              ? statusJson.message
              : state;
      throw new Error(`视频生成任务失败: ${reason.slice(0, 400)}`);
    }
    const extracted = await extractVideoBytesFromRecord(statusJson, {
      maxBytes: opts.maxOutputBytes,
      timeoutMs: remainingMs(),
      signal: opts.signal,
      authOrigin: url.origin,
      authToken: opts.authToken,
      allowLocalPath: isLoopbackUrl(url) && isLoopbackUrl(pollUrl),
    });
    if (extracted) return { ...extracted, raw: statusJson };
    if (['completed', 'succeeded', 'success', 'done'].includes(state)) {
      throw new Error('视频任务标记完成但未返回视频文件、Base64 或 URL');
    }
  }
}

export async function runLocalCliMediaJob(opts: {
  workRoot: string;
  subdir: string;
  command: string;
  args: string[];
  outputFilename: string;
  payload?: Record<string, unknown>;
  placeholders?: Record<string, string>;
  extraEnv?: Record<string, string>;
  buildRequest?: (ctx: { jobDir: string; outputPath: string; stagedPaths: Record<string, string> }) => {
    payload: Record<string, unknown>;
    placeholders?: Record<string, string>;
    extraEnv?: Record<string, string>;
  };
  timeoutMs: number;
  maxOutputBytes: number;
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  stagedFiles?: Array<{ key?: string; name: string; bytes: Buffer }>;
}): Promise<{ bytes: Buffer; filename: string; raw?: Record<string, unknown> }> {
  const resolved = resolveCliExecutable(opts.command, opts.env);
  if (!resolved) throw new Error(`本机 CLI 命令不可用或未找到: ${opts.command || '(空)'}`);
  const jobId = randomUUID();
  const jobDir = path.join(opts.workRoot, opts.subdir, jobId);
  mkdirSync(jobDir, { recursive: true });
  try {
    const stagedPaths: Record<string, string> = {};
    for (const file of opts.stagedFiles ?? []) {
      const target = path.join(jobDir, file.name);
      writeFileSync(target, file.bytes);
      stagedPaths[file.key ?? file.name] = target;
    }
    const outputPath = path.join(jobDir, opts.outputFilename);
    const requestPath = path.join(jobDir, 'request.json');
    const built = opts.buildRequest?.({ jobDir, outputPath, stagedPaths });
    const fullPayload = { ...(built?.payload ?? opts.payload ?? {}), outputPath, requestPath, jobDir };
    const requestJson = JSON.stringify(fullPayload, null, 2);
    writeFileSync(requestPath, requestJson, 'utf8');

    const map: Record<string, string> = {
      ...(opts.placeholders ?? {}),
      ...(built?.placeholders ?? {}),
      output: outputPath,
      request_json: requestPath,
      job_dir: jobDir,
    };
    const expandedArgs = opts.args.map(arg =>
      arg.replace(/\{\{([a-z0-9_]+)\}\}/gi, (_m, key: string) => map[key.toLowerCase()] ?? ''),
    );

    const env: NodeJS.ProcessEnv = {
      ...(opts.env ?? process.env),
      DMW_MEDIA_OUTPUT_PATH: outputPath,
      DMW_MEDIA_REQUEST_PATH: requestPath,
      ...(opts.extraEnv ?? {}),
      ...(built?.extraEnv ?? {}),
    };

    const result = await runProcess(resolved, expandedArgs, {
      cwd: jobDir,
      env,
      stdinText: requestJson,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      tailBytes: Math.min(opts.maxOutputBytes, 16 * 1024 * 1024),
    });

    if (result.cancelled) throw new Error('本机 CLI 媒体调用已取消');
    if (result.timedOut) throw new Error('本机 CLI 媒体调用超时');
    if (result.spawnError) throw new Error(`本机 CLI 启动失败: ${result.spawnError}`);
    if (result.exitCode !== 0) {
      const detail = (result.stderrTail || result.stdoutTail).trim().slice(-400);
      throw new Error(`本机 CLI 执行失败 (exit ${result.exitCode})${detail ? `: ${detail}` : ''}`);
    }

    if (existsSync(outputPath) && statSync(outputPath).size > 0) {
      return { bytes: readSafeLocalFile(outputPath, opts.maxOutputBytes), filename: opts.outputFilename };
    }

    const parsed = tryParseJsonFromText(result.stdoutTail);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const extracted = await extractVideoBytesFromRecord(rec, {
        maxBytes: opts.maxOutputBytes,
        timeoutMs: Math.min(opts.timeoutMs, 30_000),
        signal: opts.signal,
        allowLocalPath: true,
      });
      if (extracted) return { ...extracted, raw: rec };
    }
    throw new Error('本机 CLI 未写入输出文件且 stdout 未返回合法媒体结果');
  } finally {
    rmSync(jobDir, { recursive: true, force: true });
  }
}
