// The usual ways a green run lies: tests that disappeared, tests that are skipped now, checks that check less,
// check scripts that were rewritten. This compares the change with the code it started from, file by file, with
// patterns simple enough to read. It names what a person should look at; it does not judge why it happened.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { blobs, git, list } from './git.mjs';
import { swallows } from './command.mjs';

const LANGUAGES = [
  {
    file: /\.[cm]?[jt]sx?$/,
    comments: /^[ \t]*(?:\/\/.*|\/\*[\s\S]*?\*\/)/gm,
    test: /(?<![\w.$])(?:test|it)(?:\.\w+)*\s*(?:\([^()]*\)\s*|`[^`]*`\s*)?\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g,
    title: match => match[2],
    skip: /(?<![\w.$])(?:describe|suite|context|test|it)(?:\.\w+)*\.(?:skip|only|todo|fixme|skipIf|runIf|failing|fails)\b|(?<![\w.$])[xf](?:it|describe|test|context)\s*\(\s*["'`]|\b(?:t|ctx|context|this)\.(?:skip|todo)\s*\(|(?<=\b(?:describe|suite|test|it)(?:\.\w+)*\s*\([^\n]*[{,]\s*)(?:skip|only|todo)\s*:(?!\s*false)/g,
    assertion: /(?<![\w$])(?:expect|assert(?:\.\w+)*|t\.(?:is|not|like|deepEqual|true|false|truthy|falsy|throws|regex|assert(?:\.\w+)*))\s*\(|\.should\b/g,
  },
  {
    file: /\.py$/,
    comments: /^[ \t]*#.*/gm,
    test: /^[ \t]*(?:async\s+)?def\s+(test\w*)/gm,
    title: match => match[1],
    skip: /@(?:pytest\.mark\.|unittest\.)?(?:skip\w*|xfail|expectedFailure)\b|\bpytest\.(?:skip|xfail)\s*\(|\bself\.skipTest\s*\(/g,
    assertion: /^[ \t]*assert\b|\bself\.assert\w+\s*\(|\bpytest\.raises\s*\(/gm,
  },
  {
    file: /\.go$/,
    comments: /^[ \t]*(?:\/\/.*|\/\*[\s\S]*?\*\/)/gm,
    test: /^func\s+((?:Test|Fuzz|Example)\w*)\s*\(/gm,
    title: match => match[1],
    skip: /\b[tbf]\.Skip(?:f|Now)?\s*\(/g,
    assertion: /\bt\.(?:Error|Fatal)f?\s*\(|\bt\.Fail(?:Now)?\s*\(|\b(?:assert|require)\.\w+\s*\(/g,
  },
  {
    file: /\.rs$/,
    comments: /^[ \t]*(?:\/\/.*|\/\*[\s\S]*?\*\/)/gm,
    test: /#\[(?:\w+::)*test(?:\([^)]*\))?\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g,
    title: match => match[1],
    skip: /#\[ignore\b/g,
    assertion: /\b(?:debug_)?assert(?:_\w+)?!\s*[({[]|\bpanic!\s*\(/g,
  },
];

const TEST_FILE = /(^|\/)(__tests__|tests?|specs?|e2e)\/|\.(test|spec|e2e|cy)\.[cm]?[jt]sx?$|(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$|_test\.go$/;
const RECORDED = /\.snap$|(^|\/)__(snapshots|image_snapshots)__\//;
const RULES = /(^|\/)((vitest|jest|playwright|cypress|karma|ava|eslint|biome)\.(config|workspace)\.\w+|\.(mocharc|eslintrc|nycrc)(\.\w+)?|biome\.jsonc?|pytest\.ini|tox\.ini|setup\.cfg|tsconfig[\w.-]*\.json)$/;

/** Skipped only where a system or a tool is missing: common and honest, so it is named and does not hold up the stamp. */
const DEPENDS = /\b(?:skip|only|todo)\s*:\s*(?!\s|true\b|["'`\d])|\b(?:skipIf|runIf|skipUnless)\s*\((?!\s*true\b)/i;
const IF = /^(?:\}?\s*else\s+)?if\b/;

/** What one file contributes: the names of its tests, the lines that skip, the number of assertions. */
export function read(file, source) {
  const language = LANGUAGES.find(item => item.file.test(file));
  const none = { tests: [], skips: [], assertions: 0 };
  if (!language || !source) return none;
  const blank = part => part.replace(/[^\n]/g, ' ');
  // Rust keeps unit tests at the end of the source file: look only there.
  const start = TEST_FILE.test(file) ? 0 : file.endsWith('.rs') ? source.indexOf('#[cfg(test)]') : -1;
  if (start < 0) return none;
  // Comments are blanked, not removed, so that line numbers stay right and a test commented out counts as gone.
  const text = (blank(source.slice(0, start)) + source.slice(start)).replace(/\r\n/g, '\n').replace(language.comments, blank);
  const lines = text.split('\n');
  const lineOf = index => text.slice(0, index).split('\n').length;
  return {
    tests: [...text.matchAll(language.test)].map(language.title),
    skips: [...text.matchAll(language.skip)].map(match => {
      const line = lineOf(match.index);
      const [before, here] = [lines[line - 2] ?? '', lines[line - 1]].map(item => item.trim());
      return { line, text: here.slice(0, 160), when: DEPENDS.test(here) || IF.test(here) || IF.test(before) && /[{:]$/.test(before) };
    }),
    assertions: [...text.matchAll(language.assertion)].length,
  };
}

/** Items of `a` that `b` does not have, duplicates counted. */
function without(a, b, key = item => item) {
  const rest = b.map(key);
  return a.filter(item => { const at = rest.indexOf(key(item)); if (at < 0) return true; rest.splice(at, 1); return false; });
}

const OPTIONS = String.raw`((?:\s+(?:--prefix|--dir|--cwd|-C|--workspace|-w|--filter|-F)(?:\s+|=)\S+|\s+-\S+)*)`;
const COMMAND = new RegExp(String.raw`(?:\bcd\s+([^\s&;|]+)\s*&&\s*)?\b(?:npm|pnpm|yarn|bun)${OPTIONS}\s+(?:run(?:-script)?${OPTIONS}\s+)?([\w:.][\w:.-]*)`, 'g');

/**
 * The package scripts behind a command line: "npm test" leads to the script "test", which may lead to others,
 * also in another folder. `load(folder)` returns the scripts of the package.json there.
 */
export function reach(line, folder, load, found = new Map()) {
  for (const [, cd, before, after = '', word] of line.matchAll(COMMAND)) {
    const where = cd ?? /(?:--prefix|--dir|--cwd|-C)(?:\s+|=)(\S+)/.exec(before + after)?.[1];
    const at = where ? path.posix.join(folder, where.replaceAll('\\', '/')) : folder;
    const name = word === 't' ? 'test' : word;
    const known = load(at);
    for (const item of [name, `pre${name}`, `post${name}`]) {
      if (typeof known[item] !== 'string' || found.has(`${at}\0${item}`)) continue;
      found.set(`${at}\0${item}`, { folder: at, name: item, text: known[item] });
      reach(known[item], at, load, found);
    }
  }
  return [...found.values()];
}

const scriptsOf = text => { try { return JSON.parse(text).scripts ?? {}; } catch { return {}; } };

/** The scripts of any package.json in the frozen code, each one read once. */
export function loader(copy) {
  const seen = new Map();
  return folder => {
    if (!seen.has(folder)) {
      const file = path.join(copy, folder, 'package.json');
      seen.set(folder, existsSync(file) ? scriptsOf(readFileSync(file, 'utf8')) : {});
    }
    return seen.get(folder);
  };
}

/**
 * Look through a change. Returns marks: `doubt` keeps the paper from being stamped PASSED until a person has looked,
 * `note` is only named. `now(folder)` gives the package scripts of the frozen code.
 */
export function weaker({ changed, folder, commands, now, at }) {
  const marks = [];
  const doubt = (kind, more) => marks.push({ level: 'doubt', kind, ...more });
  const note = (kind, more) => marks.push({ level: 'note', kind, ...more });

  const wanted = changed.filter(item => LANGUAGES.some(language => language.file.test(item.path)) && (TEST_FILE.test(item.path) || TEST_FILE.test(item.oldPath) || item.path.endsWith('.rs')));
  const manifests = changed.filter(item => path.posix.basename(item.path) === 'package.json');
  const contents = blobs([...wanted.flatMap(item => [item.before, item.after]), ...manifests.map(item => item.before)].filter(id => !/^0+$/.test(id)), at);
  const text = id => contents.has(id) ? String(contents.get(id)) : '';
  const files = wanted.map(item => ({ ...item, was: read(item.oldPath, text(item.before)), is: read(item.path, text(item.after)) }));

  // Tests that only moved to another file or got a new name are not missed: names are compared over the whole change.
  const allNow = files.flatMap(file => file.is.tests);
  const allBefore = files.flatMap(file => file.was.tests);
  const gone = without(allBefore, allNow);
  for (const file of files) {
    const missing = without(file.was.tests, file.is.tests).filter(name => gone.includes(name));
    if (missing.length) (allNow.length < allBefore.length ? doubt : note)('tests-gone', { path: file.path, count: missing.length, names: missing.slice(0, 3), deleted: file.status === 'D' });
  }
  for (const file of files) {
    for (const item of without(file.is.skips, file.was.skips, skip => skip.text)) (item.when ? note : doubt)('newly-skipped', { path: file.path, line: item.line, text: item.text, ...(item.when ? { when: true } : {}) });
    const lost = file.was.assertions - file.is.assertions;
    if (lost > 0 && file.status !== 'D' && file.is.tests.length >= file.was.tests.length) doubt('fewer-assertions', { path: file.path, before: file.was.assertions, after: file.is.assertions });
  }
  const touched = changed.filter(item => TEST_FILE.test(item.path) && !RECORDED.test(item.path) && item.status !== 'A' && item.status !== 'D' && item.before !== item.after);
  if (touched.length) note('tests-edited', { paths: touched.map(item => item.path) });
  const recorded = changed.filter(item => RECORDED.test(item.path) && item.status !== 'A');
  if (recorded.length) note('snapshots-edited', { paths: recorded.map(item => item.path) });
  const rules = changed.filter(item => RULES.test(item.path) && item.status !== 'A');
  if (rules.length) note('rules-edited', { paths: rules.map(item => item.path) });

  // The scripts behind the checks: the ones that ran, and the ones that would have run before the change.
  const earlier = new Map(manifests.map(item => [item.path, scriptsOf(text(item.before))]));
  const before = place => earlier.get(path.posix.join(place, 'package.json')) ?? now(place);
  const seen = new Set();
  for (const script of commands.flatMap(command => [...reach(command, folder, now), ...reach(command, folder, before)])) {
    const key = `${script.folder}\0${script.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const was = before(script.folder)[script.name];
    const is = now(script.folder)[script.name];
    if (was !== undefined && was !== is) doubt('script-edited', { path: path.posix.join(script.folder, 'package.json'), name: script.name, before: was, after: is ?? null });
    if (is && swallows(is)) doubt('exit-masked', { name: script.name, text: is });
  }
  for (const command of commands) if (swallows(command)) doubt('exit-masked', { text: command });
  return marks;
}

/** The files of a change, renames followed, with the number of lines added and removed. */
export function difference(from, to, at) {
  if (from === to) return [];
  const fields = list(git(['diff-tree', '-r', '-z', '-M', '--raw', '--numstat', '--no-abbrev', from, to], at));
  const found = new Map();
  for (let i = 0; i < fields.length;) {
    const field = fields[i++];
    if (field.startsWith(':')) {
      const [, mode, before, after, status] = field.split(' ');
      const oldPath = fields[i++];
      const name = /^[RC]/.test(status) ? fields[i++] : oldPath;
      found.set(name, { status: status[0], path: name, oldPath, mode, before, after, added: 0, removed: 0 });
    } else {
      const [, added, removed, name] = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(field);
      const item = found.get(name || fields[(i += 2) - 1]);
      if (added !== '-') Object.assign(item, { added: Number(added), removed: Number(removed) });
    }
  }
  return [...found.values()];
}
