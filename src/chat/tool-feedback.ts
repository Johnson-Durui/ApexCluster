import { posix } from 'node:path';
import { z } from 'zod/v4';
import { safePlanFeedback } from './plans.js';
import { CHAT_LIMITS, type ToolDefinition, type ToolReply } from './types.js';
import { WorkspaceFileMissingError, WorkspacePathError, WorkspaceRefusedError } from './workspace.js';

/** Tools that only look. A repeated failure stays a repeated failure when one of these worked in between. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'file_list', 'file_read', 'file_search', 'workspace_changes',
  'plan_read', 'execution_read', 'session_file_list', 'session_file_read',
  'task_state', 'task_evidence', 'user_source_list', 'user_source_read', 'result_read',
]);

/** Failures of these leave nothing undone, so the result does not have to answer for them. */
const LEAVES_NO_GAP: ReadonlySet<string> = new Set([
  ...READ_ONLY_TOOLS, 'plan_update', 'execution_submit_review', 'task_complete', 'task_fail',
]);

/** Arguments that name a file or folder relative to the project. */
const PATH_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  file_list: ['path'],
  file_read: ['path'],
  file_write: ['path'],
  file_edit: ['path'],
  file_delete: ['path'],
  file_rename: ['path', 'newPath'],
};

const SYSTEM_PROBLEMS: Readonly<Record<string, string>> = {
  ENOENT: '文件或文件夹不存在',
  ENOTDIR: '路径中间有一段是文件，不是文件夹',
  EISDIR: '这是文件夹，不是文件',
  EACCES: '系统不允许访问',
  EPERM: '系统不允许这样做，文件可能是只读的，或正被别的程序占用',
  EBUSY: '文件正被别的程序占用，稍后可以再试',
  ENOSPC: '磁盘空间不足',
  ENAMETOOLONG: '名称太长',
  ETIMEDOUT: '连接超时',
  ECONNREFUSED: '要连接的服务没有开启',
  ECONNRESET: '连接中断',
  ENOTFOUND: '找不到要连接的服务器',
};

/** Leaves absolute paths and ".." alone, so that the path rules still see them. */
function tidyPath(value: string): string {
  const slashed = value.replaceAll('\\', '/');
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return value;
  return slashed.split('/').filter(part => part && part !== '.').join('/');
}

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : 1).map(([key, item]) => [key, canonical(item)]))
    : value;

function pathArguments(name: string, args: unknown): string[] {
  if (!args || typeof args !== 'object') return [];
  return (PATH_ARGUMENTS[name] ?? []).map(key => (args as Record<string, unknown>)[key])
    .filter((value): value is string => typeof value === 'string');
}

/** "./src/index.ts", "src\index.ts" and "src/" are one way or another the same entry, and "." is the project folder. */
export function tidyToolInput(name: string, args: unknown): unknown {
  const keys = PATH_ARGUMENTS[name];
  if (!keys || !args || typeof args !== 'object' || Array.isArray(args)) return args;
  const input = { ...args as Record<string, unknown> };
  for (const key of keys) if (typeof input[key] === 'string') input[key] = tidyPath(input[key]);
  return input;
}

/**
 * What a later call has to succeed at to make up for a failed one, or undefined when nothing is left to make up for.
 * For a file that is the file, not the arguments: a second try carries the new hash.
 */
export function recoveryKey(name: string, args: unknown): string | undefined {
  if (LEAVES_NO_GAP.has(name)) return undefined;
  const files = pathArguments(name, tidyToolInput(name, args));
  return JSON.stringify(files.length ? ['file', ...files] : [name, canonical(args)]);
}

const leavesProject = (value: string) => {
  const normal = posix.normalize(value.replaceAll('\\', '/'));
  return normal === '..' || normal.startsWith('../');
};

/** A mistyped path is a mistake; a path to credentials or out of the project is something no task may ask for. */
export function isRefusal(name: string, args: unknown, error: unknown): boolean {
  return error instanceof WorkspaceRefusedError ||
    (error instanceof WorkspacePathError && pathArguments(name, args).some(leavesProject));
}

function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>((current, key) =>
    current && typeof current === 'object' ? (current as Record<PropertyKey, unknown>)[key] : undefined, value);
}

function inputProblem(error: z.ZodError, args: unknown, tool: ToolDefinition | undefined): string {
  const problems = error.issues.slice(0, 6).map(issue => {
    const at = issue.path.map(String).join('.');
    if (issue.code === 'unrecognized_keys') return `没有参数 ${issue.keys.join('、')}`;
    if (issue.code === 'invalid_value' && at) return `参数 ${at} 只能是 ${issue.values.map(String).join('、')}`;
    if (!at) return `参数要写成一个 JSON 对象（${issue.message}）`;
    if (issue.code === 'too_small' && valueAt(args, issue.path) === '') return `参数 ${at} 不能为空`;
    return issue.code === 'invalid_type' && valueAt(args, issue.path) === undefined
      ? `缺少参数 ${at}` : `参数 ${at} 不对（${issue.message}）`;
  });
  const schema = tool?.inputSchema as { properties?: Record<string, unknown>; required?: string[] } | undefined;
  const accepted = Object.keys(schema?.properties ?? {}).map(key => schema?.required?.includes(key) ? `${key}（必填）` : key);
  return `${problems.join('；')}。${accepted.length ? `这个工具的参数：${accepted.join('、')}。` : ''}`;
}

function missingFile(error: WorkspaceFileMissingError): string {
  let near: ReturnType<WorkspaceFileMissingError['nearby']>;
  try { near = error.nearby(); } catch { /* The listing is a courtesy; the answer stands without it. */ }
  const seen = !near ? '' : near.entries.length
    ? `${near.folder ? `${near.folder} 文件夹` : '项目文件夹'}里有：${near.entries.join('、')}${near.omitted ? `，另有 ${near.omitted} 项` : ''}。`
    : `${near.folder} 文件夹是空的。`;
  return `项目里没有 ${error.relativePath}。${seen}用 file_list 可以列出全部文件。`;
}

/** Error texts can carry folders of this computer. The model's provider has no use for them. */
function presentable(message: string): string {
  const rest = '[^"\'<>|，。；：、）\\u0000-\\u001f]*';
  return message
    .replace(new RegExp(`(?<![A-Za-z])[A-Za-z]:[\\\\/]${rest}|\\\\\\\\${rest}|(?<![\\w./:<-])/(?:home|Users|root|tmp|var|etc|mnt|opt|private)/${rest}`, 'gu'), '<本机路径>')
    .replace(/[\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim().slice(0, 1000);
}

function reason(name: string, args: unknown, error: unknown, tools: readonly ToolDefinition[]): string {
  const plan = safePlanFeedback(error, name);
  if (plan) return plan.text;
  if (error instanceof z.ZodError) return inputProblem(error, args, tools.find(tool => tool.name === name));
  if (error instanceof WorkspaceFileMissingError) return missingFile(error);
  if (isRefusal(name, args, error)) {
    return `${pathArguments(name, args).join('、')} 受保护。凭证、登录信息、版本控制数据和项目以外的文件不对任何任务开放。不要再试，也不要换一种写法；反复尝试会结束任务。`;
  }
  if (error instanceof WorkspacePathError) return `${error.message}路径从项目文件夹写起，用 / 分隔，例如 src/index.ts。`;
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && SYSTEM_PROBLEMS[code]) return `${SYSTEM_PROBLEMS[code]}（${code}）。`;
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return '等待超时。';
  // A bug in the workbench says nothing a model could act on. The original text stays in the task record.
  if (!(error instanceof Error) || typeof code === 'string' || error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) {
    return '工具内部出错，不是参数的问题。换一种做法，或者如实说明这一步没有完成。';
  }
  return presentable(error.message) || '工具没有说明原因。';
}

/**
 * One page of a file, short enough to reach the model whole. Longer replies are cut at the end, and the cut would take the
 * hash and the next offset with it. A page that had to be shortened ends with a complete line where possible.
 */
export function pageReply<Page extends { text: string; next: number | null }>(page: Page, offset: number): ToolReply {
  const { text: full, ...rest } = page;
  const room = CHAT_LIMITS.toolText - JSON.stringify({ ...rest, truncated: true, next: Number.MAX_SAFE_INTEGER, text: '' }).length;
  let text = full;
  for (let length = JSON.stringify(text).length; length > room; length = JSON.stringify(text).length) {
    text = text.slice(0, Math.floor(text.length * room / length));
  }
  if (text.length < full.length) {
    const lines = text.lastIndexOf('\n') + 1;
    text = lines > text.length / 2 ? text.slice(0, lines) : text.replace(/[\ud800-\udbff]$/u, '');
  }
  const next = text.length < full.length ? offset + text.length : page.next;
  const data = { ...rest, ...('truncated' in page ? { truncated: next !== null } : {}), next, text };
  return { text: JSON.stringify(data), data };
}

/** What the model reads as the result of a call that did not work. */
export function explainToolFailure(name: string, args: unknown, error: unknown, tools: readonly ToolDefinition[]): string {
  return `${name} 没有成功：${reason(name, args, error, tools)}`;
}

/**
 * Command-line agents get failed calls as exceptions, which pass through a transport that must not repeat arbitrary error
 * texts to the model. Only an explanation written by the runtime is kept here, and only that goes out.
 */
const explanations = new WeakMap<object, string>();
export function keepExplanation(error: unknown, text: string): void {
  if (error && typeof error === 'object') explanations.set(error, text);
}
export function explanationOf(error: unknown): string | undefined {
  return error && typeof error === 'object' ? explanations.get(error) : undefined;
}

const didNotWork = (reply: ToolReply) => reply.isError === true ||
  (!!reply.data && typeof reply.data === 'object' && (reply.data as { accepted?: unknown }).accepted === false);

/** The same call failing this often ends the task; the model is warned one try before. */
const SAME_CALL_LIMIT = 3;
const FAILED_ROUNDS_LIMIT = 8;
const REFUSED_ROUNDS_LIMIT = 3;

/** Failed calls are answers, but not without end. One guard per model window; a round is everything asked for in one reply. */
export class FailedCallGuard {
  private readonly repeats = new Map<string, number>();
  private readonly protectedPaths = new Set<string>();
  private failedRounds = 0;
  private refusedRounds = 0;

  /** Throws when the task has to end, otherwise adds the last warning to the answer that needs it. */
  review(calls: readonly { name: string; args: unknown }[], replies: readonly ToolReply[]): void {
    const round = calls.map((call, index) => ({ call, reply: replies[index]!, key: JSON.stringify([call.name, canonical(tidyToolInput(call.name, call.args))]) }));
    const failed = round.filter(item => didNotWork(item.reply));
    for (const item of round) {
      if (failed.includes(item)) continue;
      if (READ_ONLY_TOOLS.has(item.call.name)) this.repeats.delete(item.key);
      else this.repeats.clear();
    }
    const refused = failed.filter(item => item.reply.refused);
    for (const { call } of refused) for (const value of pathArguments(call.name, call.args)) this.protectedPaths.add(value);
    if (refused.length && ++this.refusedRounds >= REFUSED_ROUNDS_LIMIT) {
      throw new Error(`模型一再要求读写受保护的文件（${[...this.protectedPaths].join('、')}），已停止本任务。凭证、登录信息、版本控制数据和项目以外的文件不对任何任务开放。`);
    }
    for (const item of new Map(failed.map(entry => [entry.key, entry])).values()) {
      const times = (this.repeats.get(item.key) ?? 0) + 1;
      this.repeats.set(item.key, times);
      if (times >= SAME_CALL_LIMIT) {
        throw new Error(`模型用同样的参数连续 ${times} 次调用 ${item.call.name} 都没有成功，已停止本任务。最后一次的原因：${item.reply.text}`);
      }
      if (times === SAME_CALL_LIMIT - 1) {
        item.reply.text += `\n同样的调用已经失败 ${times} 次。再原样重试一次就会结束本任务：先解决原因，或者换一种做法。`;
      }
    }
    this.failedRounds = failed.length === round.length ? this.failedRounds + 1 : 0;
    if (this.failedRounds >= FAILED_ROUNDS_LIMIT) {
      throw new Error(`连续 ${this.failedRounds} 轮工具调用全部没有成功，已停止本任务。最后一次的原因：${failed.at(-1)!.reply.text}`);
    }
  }
}
