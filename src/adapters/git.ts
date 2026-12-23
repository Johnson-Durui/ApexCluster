/**
 * 工作台自己启动的 git。
 *
 * 用户打开的仓库不一定可信：它的 .git/config 能让 git 在“看一眼状态”时就运行任意程序（fsmonitor、过滤器、外部 diff、
 * textconv、钩子……），根目录里放一个 git.exe 也会被 Windows 抢先找到。规则只有一条：
 * 仓库决定文件长什么样，不决定运行什么程序。
 *
 * 保留，因为关掉会得到错误的结果：
 * - 换行与编码（core.autocrlf、core.eol、.gitattributes）：关掉后整份文件都会显示成已修改；
 * - 用户装在系统级或用户级配置里的过滤器，首先是 Git LFS：关掉后每个大文件都像被改过。
 * 关闭：
 * - 仓库自己的配置里写的一切程序；所有钩子（它们属于用户自己敲的 git 命令）；签名；后台整理；
 * - 一切联网：部分克隆的按需下载和 LFS 下载都会启动仓库指定的 ssh、凭据助手或传输程序。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { killTree, resolveCommand, scrubEnv, type ResolvedCommand } from './process.js';

export class GitError extends Error {
  constructor(message: string, readonly stderr = '') { super(message); }
}

export interface GitCommand extends ResolvedCommand {
  env: NodeJS.ProcessEnv;
  /** 仓库自带、工作台没有运行的过滤程序。用到它们的文件可能显示为已修改，界面应当说明。 */
  skippedFilters: string[];
}

/** 位于某个仓库工作树里的目录。 */
export interface GitRepository extends GitCommand {
  /** 仓库的最上层目录；工作台只获准访问其中一个子文件夹时，它在这个文件夹之上。 */
  top: string;
  /** 从 top 到这个目录的路径，以 / 结尾；就是最上层时为空。 */
  prefix: string;
}

export interface GitOptions {
  /** 代替当前环境的起点；调用方自己负责其中的 GIT_DIR 等变量。 */
  base?: NodeJS.ProcessEnv;
  env?: NodeJS.ProcessEnv;
  /** 只有从本机路径克隆需要 file；默认什么都不能连。 */
  protocol?: 'file';
}

export interface GitRun {
  cwd: string;
  input?: string | Buffer;
  ok?: readonly number[];
  timeoutMs?: number;
  maxBytes?: number;
  /** 输出超过上限时返回已读到的部分（cut 为真），而不是报错。 */
  allowCut?: boolean;
}

export interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
  cut: boolean;
}

/** 从 git 钩子里启动时会带着这些变量，它们把 git 引向另一个仓库、索引或设置。 */
const STEERING = /^GIT_(DIR|WORK_TREE|IMPLICIT_WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|NAMESPACE|GRAFT_FILE|SHALLOW_FILE|QUARANTINE_PATH|REPLACE_REF_BASE|CONFIG|CONFIG_PARAMETERS|ATTR_SOURCE|DIFF_OPTS|(LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS)$/i;

const FIXED: ReadonlyArray<readonly [string, string]> = [
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  // 仓库里的一个普通子目录可以长得像 .git；不认它，它的 config 就不会生效。
  ['safe.bareRepository', 'explicit'],
  ['commit.gpgSign', 'false'], ['tag.gpgSign', 'false'], ['log.showSignature', 'false'],
  ['submodule.recurse', 'false'],
  ['gc.auto', '0'], ['maintenance.auto', 'false'],
];
const LIST = ['config', '--list', '--show-scope', '-z'];
const TOO_OLD = 'Git 版本太旧：请更新到 2.31 或更新的版本，工作台才能安全地读取仓库。';
/** `git lfs install --local` 写进仓库配置的就是这几句；它们运行的是用户自己安装的 git-lfs。 */
const LFS = /^git-lfs (clean -- %f|smudge (--skip )?-- %f|filter-process( --skip)?)$/;
const OWN_SCOPES = new Set(['system', 'global', 'command']);
const MAX_OUTPUT = 64 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/** 命令名的位置：前面可以有成对的 -c 名=值。 */
function commandAt(args: readonly string[]): number {
  let at = 0;
  while (args[at] === '-c') at += 2;
  return at;
}

/** 这些命令会自己找程序显示差异，或进入子模块再启动一个 git；只有参数能关掉。 */
export function gitArguments(args: readonly string[]): string[] {
  const at = commandAt(args);
  const extra = args[at] === 'status' ? ['--ignore-submodules=dirty']
    : ['diff', 'show', 'log'].includes(args[at] ?? '') ? ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short']
      : [];
  return [...args.slice(0, at + 1), ...extra, ...args.slice(at + 1)];
}

/** 用环境变量而不是 -c 传递：-c 在第一个等号处切开，名字里带等号的过滤器或钩子就能躲过去。 */
function withSettings(env: NodeJS.ProcessEnv, settings: ReadonlyArray<readonly [string, string]>): NodeJS.ProcessEnv {
  const first = Number(env.GIT_CONFIG_COUNT ?? 0) || 0;
  const out: NodeJS.ProcessEnv = { ...env, GIT_CONFIG_COUNT: String(first + settings.length) };
  settings.forEach(([key, value], index) => {
    out[`GIT_CONFIG_KEY_${first + index}`] = key;
    out[`GIT_CONFIG_VALUE_${first + index}`] = value;
  });
  return out;
}

function prepare(cwd: string, options: GitOptions): GitCommand {
  // 子进程的工作目录就是用户的仓库，所以必须是绝对路径：只写 git，Windows 会先在仓库里找 git.exe。
  const command = resolveCommand('git');
  if (!command) throw new GitError('没有找到 git。请安装 Git 后重新启动工作台。');
  if (command.via === 'cmd-fallback') throw new GitError('Git 只能通过命令脚本启动，工作台不使用这种方式。');
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new GitError(`文件夹不存在：${cwd}`);
  const start = options.base ?? scrubEnv(process.env, []).env;
  const env = Object.fromEntries(Object.entries(start).filter(([name]) => options.base || !STEERING.test(name)));
  return {
    ...command,
    skippedFilters: [],
    env: withSettings({
      ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: options.protocol ?? 'none', GIT_LFS_SKIP_SMUDGE: '1',
      ...options.env,
    }, FIXED),
  };
}

/** 读过仓库的设置之后，把其中会运行程序的逐个换回用户自己的值。 */
export function overridesFor(list: string): { settings: Array<[string, string]>; skippedFilters: string[] } {
  const own = new Map<string, string>();
  const repository = new Map<string, string>();
  const fields = list.split('\0');
  let effective = false;
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i]!;
    const end = fields[i + 1]!.indexOf('\n');
    const key = end < 0 ? fields[i + 1]! : fields[i + 1]!.slice(0, end);
    const value = end < 0 ? '' : fields[i + 1]!.slice(end + 1);
    (OWN_SCOPES.has(scope) ? own : repository).set(key, value);
    if (scope === 'command' && key === 'core.hookspath' && value === '/dev/null') effective = true;
  }
  // 看不到我们自己写进去的设置，说明这个 git 不认识环境变量里的设置：那么下面的一切都不起作用。
  if (!effective) throw new GitError(TOO_OLD);

  const settings: Array<[string, string]> = [];
  // 换过设置的过滤器；值为真的，换完什么都不运行了。
  const filters = new Map<string, boolean>();
  for (const [key, value] of repository) {
    const [, name, part] = /^filter\.(.+)\.(clean|smudge|process)$/s.exec(key) ?? [];
    if (!name || !part || value === own.get(key) || LFS.test(value)) continue;
    // 只换仓库写过的这一项：process 只要有值，哪怕是空的，git 就不再看 clean 和 smudge，用户自己的过滤器也会跟着停掉。
    // 仓库写的正是 process、用户又没有时别无办法（设置只能覆盖，不能删除）：宁可不过滤，也不运行仓库的程序。
    settings.push([key, own.get(key) ?? '']);
    filters.set(name, filters.get(name) || !(own.get(key) || own.get(`filter.${name}.process`)));
  }
  // git-lfs 会运行仓库配置里的扩展程序，而扩展没有单独的开关。
  if ([...repository.keys()].some(key => key.startsWith('lfs.extension.'))) {
    for (const part of ['clean', 'smudge', 'process']) settings.push([`filter.lfs.${part}`, '']);
    filters.set('lfs', true);
  }
  // 停掉的过滤器不能再是必需的，否则 git 直接报错。
  for (const [name, off] of filters) settings.push([`filter.${name}.required`, (off ? undefined : own.get(`filter.${name}.required`)) ?? 'false']);
  const hooks = new Set([...own.keys(), ...repository.keys()].flatMap(key => /^hook\.(.+)\.(?:event|command)$/s.exec(key)?.[1] ?? []));
  for (const name of hooks) settings.push([`hook.${name}.enabled`, 'false']);
  return { settings, skippedFilters: [...filters].flatMap(([name, off]) => off ? [name] : []).sort() };
}

function settle(command: GitCommand, result: { code: number | null; stdout: string; stderr: string }): GitCommand {
  if (result.code === 129) throw new GitError(TOO_OLD, result.stderr);
  if (result.code !== 0) throw new GitError(`git 读不懂这个仓库的设置：${firstLine(result.stderr)}`, result.stderr);
  const { settings, skippedFilters } = overridesFor(result.stdout);
  return { ...command, env: withSettings(command.env, settings), skippedFilters };
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0]?.replace(/^(fatal|error): /, '').slice(0, 300) || '没有给出原因';
}

function launch(command: GitCommand, args: readonly string[], run: GitRun): Promise<GitResult> {
  const { cwd, input, timeoutMs = TIMEOUT_MS, maxBytes = MAX_OUTPUT } = run;
  return new Promise((resolve, reject) => {
    const child = spawn(command.file, [...command.prefixArgs, ...gitArguments(args)], {
      cwd, env: command.env, shell: false, windowsHide: true,
      // killTree 在 POSIX 上按进程组结束。
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let stderr = '';
    let timedOut = false;
    const stop = () => { if (child.pid) void killTree(child.pid).then(done => { if (!done) child.kill(); }); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      if (bytes > maxBytes) return;
      chunks.push(chunk.subarray(0, maxBytes - bytes));
      bytes += chunk.length;
      if (bytes > maxBytes) stop();
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr = (stderr + text).slice(-16_000); });
    // git 可以不读完输入就结束；原因在退出码里。
    child.stdin.on('error', () => undefined);
    child.once('error', error => { clearTimeout(timer); reject(new GitError(`无法启动 git：${error.message}`)); });
    child.once('close', code => {
      clearTimeout(timer);
      if (timedOut) reject(new GitError(`git ${args[commandAt(args)]} 在 ${Math.round(timeoutMs / 1000)} 秒内没有完成，已停止。`));
      else resolve({ code: code ?? -1, stdout: Buffer.concat(chunks), stderr, cut: bytes > maxBytes });
    });
    child.stdin.end(input);
  });
}

/** 为一个目录准备 git：读一次它的设置，得到之后所有命令共用的程序和环境。 */
export async function openGit(cwd: string, options: GitOptions = {}): Promise<GitCommand> {
  const command = prepare(cwd, options);
  const result = await launch(command, LIST, { cwd });
  return settle(command, { ...result, stdout: result.stdout.toString('utf8') });
}

/** 同 openGit，给仍然同步运行的旧流程使用；请求处理中不要用，它会让整个服务等待。 */
export function openGitSync(cwd: string, options: GitOptions = {}): GitCommand {
  const command = prepare(cwd, options);
  const result = spawnSync(command.file, [...command.prefixArgs, ...LIST], {
    cwd, env: command.env, encoding: 'utf8', windowsHide: true, shell: false, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT,
  });
  if (result.error) throw new GitError(`无法启动 git：${result.error.message}`);
  return settle(command, { code: result.status, stdout: result.stdout, stderr: result.stderr });
}

export async function runGit(command: GitCommand, args: readonly string[], run: GitRun): Promise<GitResult> {
  const result = await launch(command, args, run);
  if (result.cut) {
    if (!run.allowCut) throw new GitError(`git ${args[commandAt(args)]} 的输出超过 ${Math.round((run.maxBytes ?? MAX_OUTPUT) / 1024 / 1024)} MB，已停止。`);
    return result;
  }
  if (!(run.ok ?? [0]).includes(result.code)) throw new GitError(`git ${args[commandAt(args)]} 失败：${firstLine(result.stderr)}`, result.stderr);
  return result;
}

export async function gitText(command: GitCommand, args: readonly string[], run: GitRun): Promise<string> {
  return (await runGit(command, args, run)).stdout.toString('utf8');
}

/**
 * 把工作区的全部改动放进索引，但不进入嵌套的仓库。
 * `git add` 会在每个已登记的嵌套仓库里再启动一次 git 去找改动，那时生效的是那个仓库自己的设置和过滤程序。
 * 所以把它们排除在外，只登记各自的提交号，和 git 一向的记法相同；里面的文件不进入这棵树。
 */
export async function stageAll(folder: string, run: (args: string[], input?: string) => Promise<string>): Promise<void> {
  const links = [...new Set((await run(['ls-files', '-z', '--stage'])).split('\0').flatMap(line => line.startsWith('160000 ') ? [line.slice(line.indexOf('\t') + 1)] : []))];
  // 里面的 .git 已经删掉，就是普通文件夹了：不再当作仓库，让它的文件照常进入。
  const plain = new Set(links.filter(name => !existsSync(path.join(folder, name, '.git')) && hasEntries(path.join(folder, name))));
  if (plain.size) await run(['update-index', '--force-remove', '-z', '--stdin'], [...plain].map(name => `${name}\0`).join(''));
  const nested = links.filter(name => !plain.has(name));
  if (!nested.length) { await run(['add', '-A']); return; }
  await run(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], ['.', ...nested.map(name => `:(exclude,literal)${name}`)].join('\0'));
  await run(['update-index', '--remove', '-z', '--stdin'], nested.map(name => `${name}\0`).join(''));
}

function hasEntries(folder: string): boolean {
  try { return readdirSync(folder).length > 0; } catch { return false; }
}

/** 目录不在任何仓库的工作树里时返回 null；读不了的原因则如实抛出，不能冒充“没有改动”。 */
export async function openRepository(cwd: string): Promise<GitRepository | null> {
  const command = await openGit(cwd);
  const found = await launch(command, ['rev-parse', '--is-inside-work-tree', '--show-toplevel', '--show-prefix'], { cwd });
  if (found.code !== 0) {
    if (/not a git repository|must be run in a work tree|cannot use bare repository/i.test(found.stderr)) return null;
    if (/dubious ownership/i.test(found.stderr)) {
      throw new GitError(`这个仓库属于另一个系统用户，git 因此拒绝读取。如果你信任它，请在自己的终端运行：git config --global --add safe.directory "${cwd.replaceAll('\\', '/')}"`, found.stderr);
    }
    throw new GitError(`git 无法打开这个仓库：${firstLine(found.stderr)}`, found.stderr);
  }
  const [, top = '', prefix = ''] = found.stdout.toString('utf8').split('\n');
  return { ...command, top, prefix };
}
