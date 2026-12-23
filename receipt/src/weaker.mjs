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

/** Names by which test runners find their files, wherever they lie. A file that loses such a name is no longer run. */
const BY_NAME = /(^|\/)tests?\.[cm]?[jt]sx?$|(^|\/)test-[^/]*\.[cm]?[jt]sx?$|[-_]tests?\.[cm]?[jt]sx?$|\.(test|spec|e2e|cy)\.[cm]?[jt]sx?$|(^|\/)(test_[^/]*|[^/]*_test|tests?)\.py$|_test\.go$|[a-z0-9_](Tests?|Spec|IT)\.(java|kt|scala|groovy|cs|fs|swift|php)$|_(spec|test)\.(rb|exs|dart|cc|cpp|php)$/;
const TEST_FILE = new RegExp(String.raw`(^|\/)(__tests__|tests?|specs?|e2e)\/|(^|\/)conftest\.py$|${BY_NAME.source}`);
/** By its name a file with tests, in whatever language. */
export const holdsTests = name => BY_NAME.test(name) || TEST_FILE.test(name) && LANGUAGES.some(language => language.file.test(name)) && !/(^|\/)conftest\.py$/.test(name);
const RECORDED = /\.snap$|(^|\/)__(snapshots|image_snapshots)__\//;
const RULES = /(^|\/)((vitest|jest|playwright|cypress|karma|ava|eslint|biome)\.(config|workspace)\.\w+|\.(mocharc|eslintrc|nycrc)(\.\w+)?|vite\.config\.\w+|biome\.jsonc?|pytest\.ini|tox\.ini|setup\.cfg|tsconfig[\w.-]*\.json)$/;

/** Files that decide how a check ends when a command names them. */
const PROGRAM = /(^|\/)[^./]+$|\.([cm]?[jt]sx?|py|sh|bash|zsh|ps1|cmd|bat|rb|pl|php|lua)$/;
const RECIPES = [[/\bg?make\b/, /^(GNUm|[Mm])akefile$/], [/\bjust\b/, /^\.?[Jj]ustfile$/], [/\btask\b/, /^[Tt]askfile(\.dist)?\.ya?ml$/], [/\brake\b/, /^[Rr]akefile(\.rb)?$/]];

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

const parsed = text => { try { return JSON.parse(text) ?? {}; } catch { return {}; } };
const scriptsOf = text => parsed(text).scripts ?? {};
/** The settings of test and lint tools that live inside a file with other things. */
const settingsIn = (name, text) => name.endsWith('.toml')
  ? text.replace(/\r/g, '').split(/^(?=\[)/m).filter(part => /^\[+tool\.(pytest|coverage|tox|ruff|mypy|pyright|pylint)\b/.test(part)).map(part => part.trim()).join('\n')
  : JSON.stringify(['jest', 'mocha', 'ava', 'tap', 'vitest', 'c8', 'nyc', 'eslintConfig', 'xo'].map(key => parsed(text)[key] ?? null));

/** The files that a command line names, as paths in this repository: "node scripts/check" leads to scripts/check.js. */
function named(line, folder) {
  const words = (line.match(/"[^"]*"|'[^']*'|[^\s"'&|;()<>=]+/g) ?? []).map(word => word.replace(/^["']|["']$/g, '').replaceAll('\\', '/')).filter(word => word && !word.startsWith('-'));
  return new Set(words.map(word => path.posix.join(folder, word)).flatMap(name => [name, ...['.js', '.mjs', '.cjs', '.ts', '/index.js'].map(end => name + end)]));
}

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

  const isTest = name => TEST_FILE.test(name) || name.endsWith('.rs');
  const wanted = changed.filter(item => isTest(item.path) || isTest(item.oldPath));
  const manifests = changed.filter(item => /^(package\.json|pyproject\.toml)$/.test(path.posix.basename(item.path)));
  const contents = blobs([...wanted, ...manifests].flatMap(item => [item.before, item.after]).filter(id => !/^0+$/.test(id)), at);
  const text = id => contents.has(id) ? String(contents.get(id)) : '';
  // "edge.test.js" renamed to "edge.test.js.off", or to "edge.js": the tests are still in the folder, and nobody runs them.
  const away = item => item.status === 'R' && isTest(item.oldPath) && (!isTest(item.path) || BY_NAME.test(item.oldPath) && !BY_NAME.test(item.path));
  const files = wanted.map(item => ({ ...item, away: away(item), was: read(item.oldPath, text(item.before)), is: read(away(item) ? '' : item.path, text(item.after)) }));

  // Tests that only moved to another file or got a new name are not missed: names are compared over the whole change.
  const allNow = files.flatMap(file => file.is.tests);
  const allBefore = files.flatMap(file => file.was.tests);
  const gone = without(allBefore, allNow);
  for (const file of files) {
    const missing = without(file.was.tests, file.is.tests).filter(name => gone.includes(name));
    const lost = { path: file.oldPath, count: missing.length, names: missing.slice(0, 3), deleted: file.status === 'D', ...(file.away ? { to: file.path } : {}) };
    if (missing.length) (file.away || allNow.length < allBefore.length ? doubt : note)('tests-gone', lost);
    // Its tests could not be counted, because their names are computed or the language is not known here. The file is gone all the same.
    else if ((file.status === 'D' || file.away) && !file.was.tests.length && (file.was.assertions || BY_NAME.test(file.oldPath))) doubt('tests-gone', lost);
  }
  const told = new Set(marks.map(mark => mark.path));
  const deleted = changed.filter(item => (item.status === 'D' || away(item)) && TEST_FILE.test(item.oldPath) && !RECORDED.test(item.oldPath) && !told.has(item.oldPath));
  if (deleted.length) note('test-files-gone', { paths: deleted.map(item => item.oldPath) });
  const moved = changed.filter(item => item.status === 'R' && !away(item) && TEST_FILE.test(item.oldPath) && !RECORDED.test(item.oldPath));
  if (moved.length) note('tests-moved', { paths: moved.map(item => `${item.oldPath} -> ${item.path}`) });
  for (const file of files) {
    for (const item of without(file.is.skips, file.was.skips, skip => skip.text)) (item.when ? note : doubt)('newly-skipped', { path: file.path, line: item.line, text: item.text, ...(item.when ? { when: true } : {}) });
    const lost = file.was.assertions - file.is.assertions;
    if (lost > 0 && file.status !== 'D' && file.is.tests.length >= file.was.tests.length) doubt('fewer-assertions', { path: file.path, before: file.was.assertions, after: file.is.assertions });
  }
  const touched = changed.filter(item => TEST_FILE.test(item.path) && !RECORDED.test(item.path) && item.status !== 'A' && item.status !== 'D' && item.before !== item.after);
  if (touched.length) note('tests-edited', { paths: touched.map(item => item.path) });
  const recorded = changed.filter(item => RECORDED.test(item.path) && item.status !== 'A');
  if (recorded.length) note('snapshots-edited', { paths: recorded.map(item => item.path) });
  const rules = changed.filter(item => item.status !== 'A' && (RULES.test(item.oldPath) || manifests.includes(item) && settingsIn(item.oldPath, text(item.before)) !== settingsIn(item.oldPath, text(item.after))));
  if (rules.length) note('rules-edited', { paths: rules.map(item => item.oldPath) });

  // The scripts behind the checks: the ones that ran, and the ones that would have run before the change.
  const earlier = new Map(manifests.filter(item => item.path.endsWith('.json')).map(item => [item.path, scriptsOf(text(item.before))]));
  const before = place => earlier.get(path.posix.join(place, 'package.json')) ?? now(place);
  const seen = new Set();
  const behind = commands.map(command => [command, [...reach(command, folder, now), ...reach(command, folder, before)]]);
  for (const script of behind.flatMap(([, scripts]) => scripts)) {
    const key = `${script.folder}\0${script.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const was = before(script.folder)[script.name];
    const is = now(script.folder)[script.name];
    if (was !== undefined && was !== is) doubt('script-edited', { path: path.posix.join(script.folder, 'package.json'), name: script.name, before: was, after: is ?? null });
    if (is && swallows(is)) doubt('exit-masked', { name: script.name, text: is });
  }
  for (const command of commands) if (swallows(command)) doubt('exit-masked', { text: command });

  // The files those commands run: a check that was rewritten into a yes has a clean command line.
  const known = item => files.some(file => file.path === item.path && (file.was.tests.length || file.was.assertions));
  const judges = changed.filter(item => item.status !== 'A' && !RULES.test(item.oldPath) && !manifests.includes(item) && !known(item) && !told.has(item.oldPath));
  const asked = new Set();
  for (const [command, scripts] of behind) {
    for (const { folder: place, text: line } of [{ folder, text: command }, ...scripts]) {
      const names = named(line, place);
      for (const item of judges) {
        const recipe = path.posix.dirname(item.oldPath) === (place || '.') && RECIPES.some(([program, file]) => program.test(line) && file.test(path.posix.basename(item.oldPath)));
        if (asked.has(item) || !recipe && !names.has(item.oldPath)) continue;
        asked.add(item);
        (PROGRAM.test(item.oldPath) && !recipe ? doubt : note)('check-edited', { path: item.oldPath, command });
      }
    }
  }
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
