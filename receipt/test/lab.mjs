// A small laboratory: throw-away repositories, a way to run the tool as a user would, and a way to look at
// what it left behind. Every test works on real git repositories and real processes.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOL = fileURLToPath(new URL('../receipt.mjs', import.meta.url));
export const WINDOWS = process.platform === 'win32';
export const NODE = process.execPath;

/** Fold a quoted path for use inside a --check string on every platform. */
export const quoted = value => `"${value}"`;

const quiet = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));

export function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=Lab', '-c', 'user.email=lab@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, env: quiet, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

/**
 * Hash and date every file below a folder, so that "nothing changed" can be checked byte by byte. Of git's stored objects
 * only the content counts: git itself renews the date of an object whenever it meets the same content again.
 */
export function photograph(folder, skip = () => false) {
  const seen = {};
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (skip(name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, `${name}/`);
      else if (entry.isFile()) seen[name] = `${createHash('sha256').update(readFileSync(full)).digest('hex')} ${name.startsWith('.git/objects/') ? '' : statSync(full).mtimeMs}`;
    }
  };
  walk(folder, '');
  return seen;
}

export function lab(t, files = {}, { commit = true, config = {}, name = 'room desk' } = {}) {
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'receipt-lab-')));
  const dir = path.join(home, name);
  mkdirSync(dir);
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const api = {
    home,
    dir,
    git: (...args) => git(dir, ...args),
    write(all) {
      for (const [file, content] of Object.entries(all)) {
        const full = path.join(dir, file);
        if (content === null) { rmSync(full, { recursive: true, force: true }); continue; }
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
      }
    },
    commit(message = 'state') { api.git('add', '-A'); api.git('commit', '-qm', message, '--allow-empty'); return api.git('rev-parse', 'HEAD'); },
    /** Run the tool to the end. English and plain by default: the tests read the words. */
    run(args, { env = {}, input, cwd = dir, timeout = 120_000 } = {}) {
      const result = spawnSync(NODE, [TOOL, ...args], { cwd, input, timeout, encoding: 'utf8', windowsHide: true,
        env: { ...quiet, RECEIPT_LANG: 'en', NO_COLOR: '1', ...env } });
      return { status: result.status, signal: result.signal, out: result.stdout, err: result.stderr, all: result.stdout + result.stderr };
    },
    start(args, { env = {}, cwd = dir, stdio = ['ignore', 'pipe', 'pipe'] } = {}) {
      return spawn(NODE, [TOOL, ...args], { cwd, windowsHide: true, stdio, env: { ...quiet, RECEIPT_LANG: 'en', NO_COLOR: '1', ...env } });
    },
    file: name => path.join(dir, '.receipt', name),
    receipt: () => JSON.parse(readFileSync(path.join(dir, '.receipt', 'receipt.json'), 'utf8')),
    hasReceipt: () => existsSync(path.join(dir, '.receipt', 'receipt.json')),
  };
  git(dir, 'init', '-q', '-b', 'main');
  for (const [key, value] of Object.entries({ 'core.autocrlf': 'false', ...config })) git(dir, 'config', key, value);
  api.write(files);
  if (commit) api.commit('first');
  return api;
}

/** A check that runs one line of JavaScript without any shell quoting surprises: the script lives in the repository. */
export const js = file => `node ${file}`;
