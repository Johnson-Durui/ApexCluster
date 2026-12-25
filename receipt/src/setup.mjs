// What a project needs before its checks can run, read from the files it already has.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { Problem } from './git.mjs';
import { inside } from './run.mjs';

const LOCKS = {
  'package-lock.json': () => 'npm ci',
  'npm-shrinkwrap.json': () => 'npm ci',
  'pnpm-lock.yaml': () => 'pnpm install --frozen-lockfile',
  'yarn.lock': folder => `yarn install ${existsSync(path.join(folder, '.yarnrc.yml')) ? '--immutable' : '--frozen-lockfile'}`,
  'bun.lock': () => 'bun install --frozen-lockfile',
  'bun.lockb': () => 'bun install --frozen-lockfile',
  'uv.lock': () => 'uv sync --frozen',
};

/** From this folder up to the top: the first one with a lock file, and the command that installs from it. */
export function installation(folder, top) {
  for (let at = folder; ; at = path.dirname(at)) {
    const lock = Object.keys(LOCKS).find(name => existsSync(path.join(at, name)));
    if (lock) return { folder: at, command: LOCKS[lock](at) };
    if (at === top || at === path.dirname(at)) return null;
  }
}

export function scripts(folder) {
  try { return JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')).scripts ?? {}; }
  catch { return {}; }
}

/** The checks a project would name itself, when the person named none. */
export function usualChecks(folder, top) {
  const has = name => existsSync(path.join(folder, name));
  const known = scripts(folder);
  const manager = /^(pnpm|yarn|bun)/.exec(installation(folder, top)?.command ?? '')?.[1] ?? 'npm';
  const found = [];
  if (known.test && !/no test specified/.test(known.test)) found.push(manager === 'bun' ? 'bun run test' : `${manager} test`);
  for (const name of ['build', 'typecheck', 'type-check', 'lint']) if (known[name]) found.push(`${manager} run ${name}`);
  if (has('pytest.ini') || has('conftest.py') || (has('pyproject.toml') && /\bpytest\b/.test(readFileSync(path.join(folder, 'pyproject.toml'), 'utf8')))) {
    found.push(has('uv.lock') ? 'uv run --frozen pytest' : 'python -m pytest');
  }
  if (has('go.mod')) found.push('go vet ./...', 'go test ./...');
  if (has('Cargo.toml')) found.push('cargo test');
  return found;
}

const link = (source, target) => symlinkSync(source, target, lstatSync(realpathSync(source)).isDirectory() ? 'junction' : 'file');

/**
 * A file or a folder with everything in it. On Windows the cpSync of Node ends the whole program at a path with letters
 * such as é or 文 in it. `inner`: links keep leading where they led, seen from their new place.
 */
function copyAll(from, to, inner = false) {
  const info = lstatSync(from);
  if (info.isSymbolicLink()) {
    const folder = statSync(from, { throwIfNoEntry: false })?.isDirectory() ?? false;
    const target = readlinkSync(from);
    const whole = path.resolve(path.dirname(inner ? to : from), target);
    symlinkSync(inner && !(folder && process.platform === 'win32') ? target : whole, to, folder ? 'junction' : 'file');
  } else if (info.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) copyAll(path.join(from, name), path.join(to, name), inner);
  } else if (info.isFile()) copyFileSync(from, to);
}

/** What tools remember between two runs. Shared, one run would answer for the next, so the copy begins without. */
const MEMORY = ['.cache', '.tmp', '.vite', '.vite-temp', '.vitest'];
/** Where package managers keep packages that they link to. A package of theirs finds what it needs only from there. */
const STORES = ['.pnpm', '.store', '.ignored'];
const stored = folder => folder.split(path.sep).some(part => STORES.includes(part));

/**
 * Borrow an installed node_modules: a real folder full of links, so that a check that empties it only removes links.
 * Links that lead back into the repository (workspace packages) are turned to the copy: they are the code being checked.
 *
 * Any other folder with a dot holds code that a generator, such as the one of Prisma, wrote for this very project. Where
 * there is one the packages are copied, or a check that runs the generator would change what the original works with.
 */
function borrow(source, target, original, copy, copied) {
  mkdirSync(target, { recursive: true });
  const names = readdirSync(source).filter(name => !MEMORY.includes(name));
  const asCopy = copied ?? names.some(name => name.startsWith('.') && name !== '.bin' && !STORES.includes(name) && statSync(path.join(source, name), { throwIfNoEntry: false })?.isDirectory());
  for (const name of names) {
    const from = path.join(source, name);
    const to = path.join(target, name);
    if (name.startsWith('@')) { borrow(from, to, original, copy, asCopy); continue; }
    let real;
    try { real = realpathSync.native(from); } catch { continue; }
    if (lstatSync(real).isFile()) { copyFileSync(real, to); continue; }
    const live = lstatSync(from).isSymbolicLink() && inside(real, original) && !path.relative(original, real).split(path.sep).includes('node_modules');
    if (asCopy && !live && !stored(real)) { copyAll(real, to, true); continue; }
    link(live ? path.join(copy, path.relative(original, real)) : real, to);
  }
}

/** Files git ignores but a check needs, named by the person: copied or linked in, and named on the paper. */
export function bringIn({ copied, linked }, original, copy) {
  const place = name => {
    const source = path.resolve(original, name);
    const inner = path.relative(original, source);
    if (!inner || inner.startsWith('..') || path.isAbsolute(inner)) throw new Problem('outside', name);
    if (!existsSync(source)) throw new Problem('not-there', name);
    mkdirSync(path.dirname(path.join(copy, inner)), { recursive: true });
    return { source, target: path.join(copy, inner), name: inner.replaceAll('\\', '/') };
  };
  const brought = [];
  for (const item of copied.map(place)) {
    copyAll(item.source, item.target);
    brought.push({ path: item.name, how: 'copied' });
  }
  for (const item of linked.map(place)) {
    if (path.basename(item.source) === 'node_modules') borrow(item.source, item.target, original, copy);
    else link(item.source, item.target);
    brought.push({ path: item.name, how: 'linked' });
  }
  return brought;
}
