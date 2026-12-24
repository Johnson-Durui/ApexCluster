// Running one command: what started, how it ended, what it said. Nothing here decides what that means.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { plain } from './claim.mjs';
import { program } from './command.mjs';
import { withoutSteering } from './git.mjs';

const WINDOWS = process.platform === 'win32';
const KEEP = 20 * 1024 * 1024;
const LAST = 64 * 1024;

const SECRET_NAME = /api.?key|access.?key|private.?key|secret|token|passw|passphrase|credential|cookie|authorization|^ssh_auth_sock$|(^|_)(auth|pat|pwd|dsn)$/i;
const SECRET_VALUE = /:\/\/[^\s/:@]*:[^\s/@]+@|^(sk-|sk_|gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|AKIA|AIza|eyJ[\w-]+\.eyJ)/;
/** Left by whatever started us (npx, npm, a test runner, a shell). A check must start as if from a fresh terminal. */
const LEFTOVER = /^(npm_(lifecycle|package)_.*|npm_(command|execpath|node_execpath)|npm_config_(local_prefix|yes|call|package|user_agent|noproxy|node_gyp|init_module)|init_cwd|pwd|oldpwd|color|force_color|clicolor_force|node_test_context|node_v8_coverage|vitest.*|jest_worker_id|pytest_current_test|psmodulepath)$/i;

/**
 * What a check gets from the environment: the names by which a system, a language and its tools find their folders.
 * Everything else stays out, because a key can have any name.
 */
const ORDINARY = new RegExp(`^(${[
  'path|pathext|home|homedrive|homepath|userprofile|user|username|logname|shell|lang|language|lc_\\w+|tz|term|te?mp|tmpdir|display|wayland_display|xdg_\\w+|ld_library_path|dyld_\\w+',
  'systemroot|systemdrive|windir|comspec|os|(common)?program(files|data|w6432)(\\(x86\\)|\\(arm\\))?|(local)?appdata|public|allusersprofile|computername|number_of_processors|processor_\\w+|msystem|sessionname',
  'ci|github_actions|runner_\\w+|agent_toolsdirectory|(https?|all|no|ftp)_proxy|ssl_cert_(file|dir)|requests_ca_bundle|curl_ca_bundle|source_date_epoch',
  '(node|npm_config|nvm|fnm|volta|corepack|pnpm|yarn|bun|deno|python|pip|pipx|uv|poetry|pyenv|conda|cargo|rust|rustup|java|jdk|gradle|maven|m2|kotlin|android|dotnet|nuget|gem|rbenv|bundle|ruby|php|composer|asdf|mise|cmake|pkg_config|ccache|sccache|playwright|puppeteer|chrome|cypress|git_ssl)_\\w+',
  'go[a-z0-9]+|pythonpath|pythonhome|virtual_env|cc|cxx|c(xx|pp)?flags|ldflags|include|lib|libpath|makeflags|sdkroot|developer_dir|vs\\d+comntools|vc\\w*dir|windowssdk\\w*',
].join('|')})$`, 'i');

const same = (a, b) => WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b;
const flat = value => { const text = value.replaceAll('\\', '/'); return WINDOWS ? text.toLowerCase() : text; };
export const inside = (file, folder) => {
  const holds = item => { const rest = path.relative(folder, item); return rest === '' || (!rest.startsWith('..') && !path.isAbsolute(rest)); };
  if (holds(file)) return true;
  try { return holds(realpathSync.native(file)); } catch { return false; }
};

/**
 * The environment for the checks: the ordinary part of ours, without secrets, without anything that points back into the
 * original folder. Returns what was kept out, and the values of secrets, so that none can end up on the paper.
 */
export function environment(original, letThrough) {
  const env = {};
  const removed = {};
  const hidden = {};
  for (const [name, value] of Object.entries(withoutSteering())) {
    if (LEFTOVER.test(name)) continue;
    const secret = SECRET_NAME.test(name) || SECRET_VALUE.test(value);
    if (secret) hidden[name] = value;
    if ((secret || !ORDINARY.test(name)) && !letThrough.some(item => same(item, name))) { removed[name] = value; continue; }
    if (!flat(value).includes(flat(original))) { env[name] = value; continue; }
    // A search path keeps its other folders. Any other variable that names the original folder would lead a check back to it.
    const home = path.dirname(process.execPath);
    const rest = value.split(path.delimiter).filter(item => item && (!inside(item, original) || same(item, home)));
    if (/path$/i.test(name) && rest.length) env[name] = rest.join(path.delimiter);
  }
  const quick = { npm_config_audit: 'false', npm_config_fund: 'false', npm_config_prefer_offline: 'true' };
  return { env: { ...quick, ...env, CI: 'true', NO_COLOR: '1' }, removed, hidden };
}

/** Programs installed into the copy come first, the way package scripts see them. */
export function withTools(env, folder, top) {
  const key = Object.keys(env).find(name => same(name, 'PATH')) ?? 'PATH';
  const tools = [];
  for (let at = folder; ; at = path.dirname(at)) {
    tools.push(path.join(at, 'node_modules', '.bin'), path.join(at, '.venv', WINDOWS ? 'Scripts' : 'bin'));
    if (at === top || at === path.dirname(at)) break;
  }
  return { ...env, [key]: [...tools, env[key] ?? ''].join(path.delimiter) };
}

/** Bytes to text. Chinese Windows tools still speak GBK; anything else is UTF-8. */
export function decode(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { /* not UTF-8 */ }
  return String(buffer).split('\n').some(line => line.includes('\ufffd')) && WINDOWS && /^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale)
    ? lineByLine(buffer) : String(buffer);
}
function lineByLine(buffer) {
  const lines = [];
  for (let at = 0; at <= buffer.length;) {
    const end = buffer.indexOf(10, at) < 0 ? buffer.length : buffer.indexOf(10, at);
    const line = buffer.subarray(at, end);
    lines.push(String(line).includes('\ufffd') ? new TextDecoder('gbk').decode(line) : String(line));
    at = end + 1;
  }
  return lines.join('\n');
}

/** Take private things out of a line before it goes on paper: known secrets, the copy's path, the home folder. */
export function discreet(text, { hidden = {}, folders = [] }) {
  for (const [name, value] of Object.entries(hidden)) if (value.length > 5) text = text.replaceAll(value, `[${name}]`);
  for (const folder of [...folders, homedir()]) {
    for (const form of new Set([folder, folder.replaceAll('\\', '/'), folder.replaceAll('\\', '\\\\')])) text = text.replaceAll(form, folder === homedir() ? '~' : '.');
  }
  return text;
}

let running = null;
let stopped = false;
/** Ctrl-C: end what is running now, children included, and start nothing more. */
export const interrupt = () => { stopped = true; running?.('interrupted'); };

export function run(command, { cwd, env, timeoutMs, log }) {
  return new Promise(resolve => {
    const target = program(command, { cwd, env });
    const began = performance.now();
    const hash = createHash('sha256');
    const file = openSync(log, 'w');
    let bytes = 0;
    let last = Buffer.alloc(0);
    let outcome = null;
    let finished = false;
    let timer;
    let lapse;
    let kill = () => {};

    const hear = chunk => {
      if (finished) return;
      hash.update(chunk);
      if (bytes < KEEP) writeSync(file, chunk.subarray(0, KEEP - bytes));
      bytes += chunk.length;
      last = Buffer.concat([last, chunk]).subarray(-LAST);
    };
    const finish = (exitCode, signal) => {
      if (finished) return;
      finished = true;
      running = null;
      clearTimeout(timer);
      clearTimeout(lapse);
      // Whatever it left running belongs to this check and ends with it. Windows has no group to end: there a program that
      // the check cut loose goes on, and the README says so.
      if (!WINDOWS) kill('SIGKILL');
      const durationMs = Math.round(performance.now() - began);
      const cut = bytes > KEEP;
      if (cut) writeSync(file, `\n[${bytes - KEEP} more bytes were counted and hashed, but not kept]\n`);
      closeSync(file);
      const text = plain(decode(cut ? last : readFileSync(log)));
      resolve({
        result: {
          command, shell: target?.shell ?? false,
          outcome: outcome ?? (exitCode === 0 ? 'passed' : 'failed'), exitCode: outcome ? null : exitCode, signal, durationMs, timeoutMs,
          output: { file: path.basename(log), bytes, sha256: hash.digest('hex'), cut },
        },
        text,
      });
    };
    if (stopped || !target) { outcome = stopped ? 'interrupted' : 'not-started'; finish(null, null); return; }

    const child = spawn(target.file, target.args, { cwd, env, windowsHide: true, windowsVerbatimArguments: target.verbatim ?? false,
      detached: !WINDOWS, stdio: ['ignore', 'pipe', 'pipe'] });
    kill = signal => { try { process.kill(-child.pid, signal); } catch { /* the group is gone */ } };
    const end = how => {
      if (outcome || finished) return;
      outcome = how;
      if (WINDOWS) spawnSync(path.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else { kill('SIGTERM'); setTimeout(kill, 2000, 'SIGKILL').unref(); }
      lapse = setTimeout(finish, 5000, null, null);
    };
    running = end;
    timer = setTimeout(end, timeoutMs, 'timeout');
    child.stdout.on('data', hear);
    child.stderr.on('data', hear);
    child.once('error', () => { outcome ??= 'not-started'; finish(null, null); });
    child.once('close', finish);
    child.once('exit', (exitCode, signal) => {
      // Something it left in the background may hold the pipe open. The command is over; the paper does not wait for that.
      clearTimeout(timer);
      clearTimeout(lapse);
      lapse = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(exitCode, signal);
      }, 1500);
    });
  });
}
