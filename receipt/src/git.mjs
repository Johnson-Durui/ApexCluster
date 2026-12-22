// Every call to git goes through here, with an environment that points at nothing by accident.
import { spawnSync } from 'node:child_process';

/** Something the person has to know or decide. `code` picks the words in words.mjs; everything else is a bug. */
export class Problem extends Error {
  constructor(code, detail = '') {
    super(`${code}: ${detail}`);
    this.code = code;
    this.detail = detail;
  }
}

/** A git hook runs with these set. They would silently steer us, or a check, to another index or repository. */
const STEERING = /^GIT_(DIR|WORK_TREE|IMPLICIT_WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|NAMESPACE|GRAFT_FILE|SHALLOW_FILE|QUARANTINE_PATH)$/i;

export function withoutSteering(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !STEERING.test(name)));
}

/** Settings that could make git skip a file, trust a cache, run a hook or stop with a question. */
const STEADY = ['core.fsmonitor=false', 'core.untrackedCache=false', 'core.splitIndex=false', 'core.safecrlf=false', 'core.hooksPath=/dev/null',
  'add.ignoreErrors=false', 'advice.addEmbeddedRepo=false', 'gc.auto=0'].flatMap(setting => ['-c', setting]);

export function git(args, { cwd, env = {}, input, ok = [0], binary = false } = {}) {
  const result = spawnSync('git', [...STEADY, ...args], {
    cwd, input, windowsHide: true, maxBuffer: 1024 * 1024 * 1024,
    env: { ...withoutSteering(), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env },
  });
  if (result.error) throw new Problem(result.error.code === 'ENOENT' ? 'no-git' : 'git-failed', result.error.message);
  if (!ok.includes(result.status)) throw new Problem('git-failed', String(result.stderr).trim() || `git ${args[0]}: ${result.status}`);
  return binary ? result.stdout : String(result.stdout);
}

export const list = text => text.split('\0').filter(Boolean);
export const lines = text => text.split('\n').filter(Boolean);

/** Read many blobs in one go: Map of object id to Buffer. */
export function blobs(ids, options) {
  const found = new Map();
  if (!ids.length) return found;
  const out = git(['cat-file', '--batch'], { ...options, input: `${ids.join('\n')}\n`, binary: true });
  for (let at = 0; at < out.length;) {
    const end = out.indexOf(10, at);
    const [id, type, size] = out.toString('latin1', at, end).split(' ');
    if (type !== 'blob') { at = end + 1; continue; }
    found.set(id, out.subarray(end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return found;
}
