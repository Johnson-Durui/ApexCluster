// Every call to git goes through here, with an environment that points at nothing by accident.
//
// The folder may come from anybody. It decides what its files look like, never which program starts: git is looked up
// outside of it, and a program named in the repository's own settings is swapped for the person's own setting, or for
// nothing. Line endings, the person's own filters and Git LFS stay, because without them the frozen copy would be wrong.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

/** Something the person has to know or decide. `code` picks the words in words.mjs; everything else is a bug. */
export class Problem extends Error {
  constructor(code, detail = '') {
    super(`${code}: ${detail}`);
    this.code = code;
    this.detail = detail;
  }
}

/** A git hook runs with these set. They would silently steer us, or a check, to another index or repository. */
const STEERING = /^GIT_(DIR|WORK_TREE|IMPLICIT_WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|NAMESPACE|GRAFT_FILE|SHALLOW_FILE|QUARANTINE_PATH|REPLACE_REF_BASE|CONFIG|CONFIG_PARAMETERS|ATTR_SOURCE|DIFF_OPTS|(LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS)$/i;

export function withoutSteering(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !STEERING.test(name)));
}

const WINDOWS = process.platform === 'win32';
const runs = file => { try { if (!WINDOWS) accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } };
const real = folder => { try { return realpathSync.native(folder); } catch { return folder; } };
const within = (folder, top) => { const rest = path.relative(top, folder); return !/^\.\.([\\/]|$)/.test(rest) && !path.isAbsolute(rest); };

let own = null;
/**
 * The person's git, and the PATH on which it finds its helpers: without this repository, without relative entries, without
 * installed packages (npx puts those first). Started as a bare "git", Windows would take a git.exe from the current folder.
 */
function tools(cwd) {
  if (own) return own;
  let top = path.resolve(cwd);
  while (!existsSync(path.join(top, '.git')) && top !== path.dirname(top)) top = path.dirname(top);
  if (!existsSync(path.join(top, '.git'))) top = path.resolve(cwd);
  const name = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  const folders = (process.env[name] ?? '').split(path.delimiter).map(folder => folder.replace(/^"|"$/g, ''))
    .filter(folder => path.isAbsolute(folder) && !/[\\/]node_modules([\\/]|$)/i.test(folder) && !within(folder, top) && !within(real(folder), real(top)));
  const file = folders.map(folder => path.join(folder, WINDOWS ? 'git.exe' : 'git')).find(runs);
  if (!file) throw new Problem('no-git');
  return own = { file, env: { [name]: folders.join(path.delimiter) } };
}

/** Settings that could make git skip a file, trust a cache, run a program or stop with a question. */
const STEADY = [['core.sparseCheckout', 'false'], ['core.fsmonitor', 'false'], ['core.untrackedCache', 'false'], ['core.splitIndex', 'false'], ['core.safecrlf', 'false'], ['core.hooksPath', '/dev/null'],
  ['log.showSignature', 'false'], ['submodule.recurse', 'false'], ['add.ignoreErrors', 'false'], ['advice.addEmbeddedRepo', 'false'], ['gc.auto', '0']];

/** Through the environment, not with -c: that cuts at the first equals sign, and a name with one in it would escape. */
function start(args, { cwd, env = {}, input }, { settings = [], variables = {} } = {}) {
  const { file, env: search } = tools(cwd);
  const all = { ...withoutSteering(), ...search, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null', LC_ALL: 'C', ...variables, ...env };
  let count = Number(all.GIT_CONFIG_COUNT) || 0;
  for (const [key, value] of [...STEADY, ...settings]) {
    all[`GIT_CONFIG_KEY_${count}`] = key;
    all[`GIT_CONFIG_VALUE_${count++}`] = value;
  }
  const result = spawnSync(file, args, { cwd, input, windowsHide: true, maxBuffer: 1024 * 1024 * 1024, env: { ...all, GIT_CONFIG_COUNT: String(count) } });
  if (result.error) throw new Problem('git-failed', result.error.message);
  return result;
}

/** What `git lfs install --local` writes into the repository. It runs the person's own git-lfs. */
const LFS = /^git-lfs (clean -- %f|smudge (--skip )?-- %f|filter-process( --skip)?)$/;
/** Settings that choose a program, or open the door to one, when git fetches what a partial clone or Git LFS left out. */
const TRANSPORT = /^(core\.(sshcommand|gitproxy|askpass|alternaterefscommand)|credential\..*|protocol\..*|remote\..*\.(uploadpack|vcs)|lfs\.(.*\.)?(customtransfer\..*|standalonetransferagent))$/s;

/** Read the settings by origin (`config --list --show-scope -z`) and answer what the repository's own programs are swapped for. */
export function swaps(listing) {
  const persons = new Map();
  const repositorys = new Map();
  const fields = listing.split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [key, ...value] = fields[i + 1].split('\n');
    (['system', 'global', 'command'].includes(fields[i]) ? persons : repositorys).set(key, value.join('\n'));
  }
  // A git that does not see the settings we just gave it is older than 2.31, and nothing here would protect anybody.
  if (persons.get('core.hookspath') !== '/dev/null') throw new Problem('no-git');

  const settings = [];
  const filters = new Map();
  for (const [key, value] of repositorys) {
    const [, name, part] = /^filter\.(.+)\.(clean|smudge|process)$/s.exec(key) ?? [];
    if (!name || value === persons.get(key) || LFS.test(value)) continue;
    // Only what the repository wrote: once "process" has a value, even an empty one, git no longer looks at clean and smudge.
    settings.push([key, persons.get(key) ?? '']);
    filters.set(name, filters.get(name) || !(persons.get(key) || persons.get(`filter.${name}.process`)));
  }
  // git-lfs runs extensions named in the settings, and has no switch for them.
  if ([...repositorys.keys()].some(key => key.startsWith('lfs.extension.'))) {
    for (const part of ['clean', 'smudge', 'process']) settings.push([`filter.lfs.${part}`, '']);
    filters.set('lfs', true);
  }
  for (const [name, off] of filters) settings.push([`filter.${name}.required`, (off ? null : persons.get(`filter.${name}.required`)) ?? 'false']);
  for (const key of new Set([...persons.keys(), ...repositorys.keys()])) {
    const name = /^hook\.(.+)\.command$/s.exec(key)?.[1];
    if (name) settings.push([`hook.${name}.enabled`, 'false']);
  }
  const offline = [...repositorys.keys()].some(key => TRANSPORT.test(key));
  if (offline) settings.push(['lfs.fetchexclude', '*']);
  return { settings, variables: offline ? { GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1' } : {}, idle: [...filters].flatMap(([name, off]) => off ? [name] : []).sort() };
}

const known = new Map();
/** Read once for every repository: by its git folder when that is given, by the folder otherwise. */
function settled(at) {
  const key = at.env?.GIT_DIR ?? at.cwd;
  if (!known.has(key)) {
    const { status, stdout, stderr } = start(['config', '--list', '--show-scope', '-z'], at);
    if (status) throw new Problem(status === 129 ? 'no-git' : 'git-failed', String(stderr).trim());
    known.set(key, swaps(String(stdout)));
  }
  return known.get(key);
}

/** Filters that the repository's own settings ask for and that are not started here. */
export const idleFilters = at => settled(at).idle;

export function git(args, { ok = [0], binary = false, ...at } = {}) {
  const result = start(args, at, settled(at));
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
