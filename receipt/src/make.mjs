// Making a receipt: freeze, copy, install, check, judge, print. The order of this file is the order of events.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { arch, platform, release, tmpdir, version } from 'node:os';
import path from 'node:path';
import { countIn, plain } from './claim.mjs';
import { counts, reasons } from './counts.mjs';
import { drift, freeze, leftOut, makeRepository, open, restore, untreated } from './freeze.mjs';
import { git, list, Problem } from './git.mjs';
import { page } from './page.mjs';
import { baseOf, describe, drawer, FORMAT, judge, put, sealOf } from './record.mjs';
import { discreet, environment, inside, run, withTools } from './run.mjs';
import { bringIn, installation, usualChecks } from './setup.mjs';
import { end, head, item } from './slip.mjs';
import { holdsTests, loader, reach, weaker } from './weaker.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export const TOOL = `apexcluster-receipt ${VERSION}`;

/** A room of our own outside the repository: the copy, and git's working files beside it. */
function room(repo) {
  // A temporary folder inside the repository would let the copy see the original's installed packages.
  const base = realpathSync.native(inside(tmpdir(), repo.top) ? path.dirname(repo.top) : tmpdir());
  sweep(base);
  const root = mkdtempSync(path.join(base, 'receipt-'));
  writeFileSync(path.join(root, 'pid'), String(process.pid));
  const work = path.join(root, 'git');
  mkdirSync(work);
  return { root, work, copy: path.join(root, path.basename(repo.top)) };
}

/** Rooms of runs that were killed before they could tidy up. */
function sweep(base) {
  for (const name of readdirSync(base)) {
    if (!/^receipt-[A-Za-z0-9]{6}$/.test(name)) continue;
    const root = path.join(base, name);
    try {
      process.kill(Number(readFileSync(path.join(root, 'pid'), 'utf8')) || process.pid, 0);
    } catch (error) {
      if (error.code !== 'ESRCH') continue;
      try { rmSync(root, { recursive: true, force: true, maxRetries: 2 }); } catch { /* still in use somewhere: next time */ }
    }
  }
}

function place() {
  const linux = () => { try { return /^PRETTY_NAME="?([^"\n]+)/m.exec(readFileSync('/etc/os-release', 'utf8'))?.[1]; } catch { return null; } };
  const os = platform() === 'win32' ? /^Windows (?:Server )?\d+/.exec(version())?.[0] ?? 'Windows' : platform() === 'darwin' ? 'macOS' : linux() ?? `${platform()} ${release()}`;
  const { GITHUB_ACTIONS, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  return {
    name: `${GITHUB_ACTIONS ? 'GitHub Actions, ' : ''}${os} ${arch()}, Node ${process.versions.node}`,
    ...(GITHUB_ACTIONS && GITHUB_RUN_ID ? { run: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` } : {}),
  };
}

const now = () => {
  const date = new Date();
  const shift = -date.getTimezoneOffset();
  const two = value => String(Math.floor(Math.abs(value))).padStart(2, '0');
  return `${new Date(date.getTime() + shift * 60_000).toISOString().slice(0, 19)}${shift < 0 ? '-' : '+'}${two(shift / 60)}:${two(shift % 60)}`;
};

/**
 * @param {object} options  cwd, checks, setup, withFiles, link, env, timeoutMs, maxFile, base, began, start, out, claim, by, acceptNotes, keep, code
 * @param {object} w        the words (en or zh)
 * @param {object} printer  where the paper comes out: rows(rows), busy(name, time), tear(up)
 */
export async function make(options, w, printer) {
  const repo = open(options.cwd);
  const wanted = options.checks.length ? options.checks : usualChecks(options.cwd, repo.top);
  if (!wanted.length) throw new Problem('no-checks');
  const start = options.start ?? baseOf(repo, options.base, options.began);
  const out = options.out ?? path.join(repo.top, '.receipt');
  const { root, work, copy } = room(repo);
  let kept = options.keep;
  try {
    const { frozen, parts } = freeze(repo, copy, work, options.maxFile, options.code);
    makeRepository(frozen, parts, copy, work);
    const asTheyAre = untreated(parts);
    const here = path.join(copy, repo.folder);
    const { code, changed, unseen } = describe(frozen, start);
    code.broughtIn = bringIn({ copied: options.withFiles, linked: options.link }, repo.top, copy);

    const { env, removed, hidden } = environment(repo.top, options.env);
    const discretion = { hidden, folders: [copy, repo.top, root] };
    code.baseSubject &&= discreet(code.baseSubject, discretion);
    const load = loader(copy);

    const found = options.setup ? null : installation(here, copy);
    const linked = code.broughtIn.some(item => item.how === 'linked' && path.basename(item.path) === 'node_modules');
    const installs = options.setup?.map(command => ({ folder: here, command })) ?? (found && !linked ? [found] : []);
    const waiting = (command, folder) => ({ command, ...(folder === here ? {} : { folder: path.relative(copy, folder).replaceAll('\\', '/') || '.' }), outcome: 'not-run' });
    const record = {
      format: FORMAT, tool: TOOL, issuedAt: now(),
      code, claim: options.claim ? plain(options.claim).trim() || null : null,
      people: { author: options.by ? plain(options.by).trim() || null : null, checker: null },
      machine: { ...place(), secretsRemoved: Object.keys(hidden).filter(name => name in removed).length, letThrough: options.env.filter(name => process.env[name] !== undefined) },
      setup: installs.map(({ command, folder }) => waiting(command, folder)),
      checks: wanted.map(command => ({ ...waiting(command, here), ...scriptBehind(command, repo.folder, load) })),
      marks: [], accepted: Boolean(options.acceptNotes), verdict: 'unfinished',
    };

    drawer(out);
    // The paper is on the table before the first check starts. Whatever kills this program, no older PASSED stays behind.
    const store = () => {
      record.seal = sealOf(record);
      put(path.join(out, 'receipt.json'), `${JSON.stringify(record, null, 2)}\n`);
      put(path.join(out, 'receipt.html'), page(record, w));
    };
    store();
    await printer.tear(true);
    await printer.rows(head(record, w));

    const texts = new Map();
    const perform = async (list, number, folder, log, isSetup) => {
      const { command, script } = list[number];
      printer.busy(command, w.time);
      const { result, text } = await run(command, { cwd: folder, env: withTools(env, folder, copy), timeoutMs: options.timeoutMs, log: path.join(out, log) });
      const lines = discreet(text, discretion).split('\n').map(line => line.trimEnd()).filter(Boolean);
      const tests = isSetup ? [] : counts(text);
      const rewritten = restore(parts);
      const why = result.outcome === 'passed' ? null : reasons(lines.join('\n'));
      list[number] = {
        ...list[number], ...result, ...(script ? { script } : {}), ...(tests.length ? { tests } : {}), ...(rewritten.length ? { changed: rewritten } : {}), ...(why?.lines.length ? { reasons: why } : {}),
        output: { ...result.output, tail: lines.slice(-20).map(line => line.slice(0, 400)) },
      };
      texts.set(list[number], text);
      store();
      await printer.rows(item(list[number], w, isSetup));
      return result.outcome === 'passed';
    };
    let going = true;
    for (const [i, install] of installs.entries()) going = going && await perform(record.setup, i, install.folder, `setup-${i + 1}.log`, true);
    for (const i of wanted.keys()) {
      if (going) { await perform(record.checks, i, here, `${i + 1}.log`, false); going = record.checks[i].outcome !== 'interrupted'; }
      else await printer.rows(item(record.checks[i], w));
    }

    if (!options.code) code.movedOn = drift(frozen);
    record.marks = [...weaker({ changed, folder: repo.folder, commands: wanted, now: load, at: frozen.at }), ...observed(record), ...asTheyAre];
    const unseenTests = options.code ? [] : ignoredTests(repo).filter(name => !code.broughtIn.some(item => name === item.path || name.startsWith(`${item.path}/`)));
    if (unseenTests.length) record.marks.push({ level: 'note', kind: 'tests-ignored', paths: unseenTests });
    const absent = leftOut(frozen);
    if (absent.length) record.marks.push({ level: 'note', kind: 'from-index', paths: absent });
    if (unseen) record.marks.push({ level: 'note', kind: 'not-compared', commit: code.base.slice(0, 7) });
    if (record.accepted && record.marks.some(mark => mark.level === 'doubt')) record.marks.push({ level: 'note', kind: 'accepted' });
    record.verdict = judge(record);
    store();
    await printer.rows(end(record, w));
    await printer.tear(false);
    return { record, out, hints: hints(record, texts, { repo, removed, here }) };
  } catch (error) {
    kept = false;
    throw error;
  } finally {
    if (kept) rmSync(path.join(root, 'pid'));
    else {
      try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
      catch { process.stderr.write(`${w.leftBehind(root)}\n`); }
    }
  }
}

/** What "npm test" stands for: the paper shows it, so that an empty script cannot hide behind a good name. */
function scriptBehind(command, folder, load) {
  const script = /^\s*(npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)\s*$/.exec(command) ? reach(command, folder, load)[0] : null;
  return script ? { script: script.text } : {};
}

/** Folders that git ignores for good reason: installed packages, builds, caches. Nobody writes tests there. */
const PRODUCED = /^(node_modules|bower_components|vendor|dist|build|out|target|coverage|obj|bin|env|venv|site-packages|__pycache__|\..+)$/;

/** Tests that lie in the folder but are ignored by git: they are not in the frozen code, so nobody ran them. */
function ignoredTests(repo) {
  const found = [];
  let left = 20_000;
  const walk = folder => {
    for (const entry of readdirSync(path.join(repo.top, folder), { withFileTypes: true })) {
      if (!left--) return;
      const name = `${folder}${entry.name}`;
      if (entry.isDirectory()) { if (!PRODUCED.test(entry.name)) walk(`${name}/`); } else if (entry.isFile() && holdsTests(name)) found.push(name);
    }
  };
  for (const name of list(git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd: repo.top }))) {
    if (name.split('/').some(part => PRODUCED.test(part))) continue;
    if (name.endsWith('/')) walk(name);
    else if (holdsTests(name)) found.push(name);
  }
  // A test that was compiled lies next to its source, and the source did run.
  const compiled = name => /\.[cm]?jsx?$/.test(name) && ['.ts', '.tsx', '.mts', '.cts'].some(end => existsSync(path.join(repo.top, name.replace(/\.[cm]?jsx?$/, end))));
  return found.filter(name => !compiled(name));
}

/** What the run itself showed, beside pass and fail. */
function observed({ checks, setup, code, machine, claim }) {
  const marks = [];
  // It named a number of tests, and another number passed. One check alone may be meant, or all of them together.
  const said = countIn(claim);
  const found = checks.map(check => (check.tests ?? []).filter(tests => tests.unit !== 'packages')).filter(tests => tests.length);
  const sum = (tests, key) => tests.reduce((total, item) => total + item[key], 0);
  const fair = [...found, found.flat()].flatMap(tests => [sum(tests, 'passed'), sum(tests, 'total')]);
  if (said !== null && found.length && !fair.includes(said)) marks.push({ level: 'doubt', kind: 'other-number', said, passed: sum(found.flat(), 'passed') });
  for (const check of checks) {
    for (const tests of check.tests ?? []) {
      if (check.outcome === 'passed' && tests.total === 0) marks.push({ level: 'doubt', kind: 'no-tests', command: check.command });
      if (check.outcome === 'passed' && tests.failed) marks.push({ level: 'doubt', kind: 'green-with-failures', command: check.command, count: tests.failed });
      if (tests.reused) marks.push({ level: 'note', kind: 'reused', command: check.command, count: tests.reused });
    }
  }
  for (const check of [...setup, ...checks]) if (check.changed) marks.push({ level: 'note', kind: 'rewrote', command: check.command, paths: check.changed });
  for (const item of code.submodules) if (item.changed) marks.push({ level: 'note', kind: 'submodule', path: item.path });
  for (const item of code.links) marks.push({ level: 'note', kind: 'link', ...item });
  for (const how of ['copied', 'linked']) {
    const paths = code.broughtIn.filter(item => item.how === how).map(item => item.path);
    if (paths.length) marks.push({ level: 'note', kind: 'brought', how, paths });
  }
  if (machine.letThrough.length) marks.push({ level: 'note', kind: 'environment', names: machine.letThrough });
  if (code.movedOn.length) marks.push({ level: 'note', kind: 'moved-on', paths: code.movedOn });
  return marks;
}

/** After a failure: is it something that is in the folder but was left out of the copy on purpose? */
function hints(record, texts, { repo, removed, here }) {
  const failed = [...record.setup, ...record.checks].filter(check => !['passed', 'not-run'].includes(check.outcome)).map(check => texts.get(check) ?? '').join('\n');
  if (!failed) return [];
  const mentioned = name => failed.includes(name);
  const ignored = git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd: repo.top }).split('\0')
    .map(name => name.replace(/\/$/, '')).filter(name => name && name !== '.receipt' && !/(^|\/)(node_modules|\.git)$/.test(name) && mentioned(path.basename(name)));
  const modules = /Cannot find (?:module|package) '([^']+)'/.exec(failed);
  return [
    ...ignored.slice(0, 3).map(name => ['left-out', name]),
    ...Object.keys(removed).filter(name => name.length > 3 && mentioned(name)).slice(0, 3).map(name => ['kept-out', name]),
    ...(modules && !record.setup.length && existsSync(path.join(repo.top, 'node_modules')) && !existsSync(path.join(here, 'node_modules')) ? [['not-installed', modules[1]]] : []),
  ];
}
