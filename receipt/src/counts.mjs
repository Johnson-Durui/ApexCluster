// How many tests ran? Read from the output, and only from a complete summary whose numbers add up.
// Anything that merely looks like one is left alone: no number is better than a wrong number.

const number = text => Number(text ?? 0);
const add = (list, key) => list.reduce((sum, item) => sum + item[key], 0);

/** "2 failed | 10 passed" or "1 failed, 3 passed, 4 total" to { failed: 2, passed: 10 }. */
function parts(text, separator) {
  const found = {};
  for (const part of text.split(separator)) {
    const match = /^\s*(\d+) ([a-z]+)\s*$/.exec(part);
    if (!match) return null;
    found[match[2]] = number(match[1]);
  }
  return found;
}

const NOTHING = { total: 0, passed: 0, failed: 0, skipped: 0 };
const nothing = (text, pattern) => pattern.test(text) ? [{ ...NOTHING }] : [];
const sound = item => item.total === item.passed + item.failed + item.skipped ? [item] : [];

const readers = {
  // ℹ tests 3 … ℹ duration_ms 12 (or # in TAP): one unbroken block.
  'node:test': text => [...text.matchAll(/^(ℹ|#) tests (\d+)\n(?:\1 suites \d+\n)?\1 pass (\d+)\n\1 fail (\d+)\n\1 cancelled (\d+)\n\1 skipped (\d+)\n\1 todo (\d+)\n\1 duration_ms [\d.]+$/gm)]
    .flatMap(m => sound({ total: number(m[2]), passed: number(m[3]), failed: number(m[4]) + number(m[5]), skipped: number(m[6]) + number(m[7]) })),

  vitest: text => [...text.matchAll(/^ *Test Files {2}(?:no tests|[^\n]+\(\d+\))\n *Tests {2}(?:(no tests)|([^\n]+?) \((\d+)\))\n(?:[^\n]*\n){0,3}? *Start at {2}/gm)]
    .flatMap(m => {
      if (m[1]) return [{ ...NOTHING }];
      const found = parts(m[2], '|');
      return found ? sound({ total: number(m[3]), passed: number(found.passed), failed: number(found.failed), skipped: number(found.skipped) + number(found.todo) }) : [];
    }).concat(nothing(text, /^No test files found, exiting with code 0$/m)),

  jest: text => [...text.matchAll(/^Test Suites: [^\n]+ total\nTests: +([^\n]+)\nSnapshots: +[^\n]+ total\nTime: /gm)]
    .flatMap(m => {
      const found = parts(m[1], ',');
      return found ? sound({ total: number(found.total), passed: number(found.passed), failed: number(found.failed), skipped: number(found.skipped) + number(found.todo) }) : [];
    }).concat(nothing(text, /^No tests found, exiting with code 0$/m)),

  // ==== 1 failed, 2 passed, 1 skipped in 0.12s ==== (without the bars when it runs quietly)
  pytest: text => [...text.matchAll(/^(?:=+ )?(no tests ran|(?:\d+ (?:failed|passed|skipped|deselected|xfailed|xpassed|errors?|warnings?)(?:, )?)+) in \d+\.\d+s(?: \([\d:]+\))?(?: =+)?$/gm)]
    .flatMap(m => {
      if (m[1] === 'no tests ran') return [{ ...NOTHING }];
      const found = parts(m[1], ',');
      if (!found) return [];
      const item = { passed: number(found.passed) + number(found.xpassed), failed: number(found.failed) + number(found.error ?? found.errors), skipped: number(found.skipped) + number(found.xfailed) };
      return [{ total: item.passed + item.failed + item.skipped, ...item }];
    }),

  // One result per test program; "running 3 tests" and the result that follows have to agree.
  'cargo test': text => {
    const runs = [...text.matchAll(/^running (\d+) tests?\n[\s\S]*?^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; \d+ filtered out/gm)]
      .map(m => ({ total: number(m[1]), passed: number(m[2]) + number(m[5]), failed: number(m[3]), skipped: number(m[4]) }));
    return runs.length && runs.every(run => sound(run).length) ? [{ total: add(runs, 'total'), passed: add(runs, 'passed'), failed: add(runs, 'failed'), skipped: add(runs, 'skipped') }] : [];
  },

  // Go names single tests only with -v. Without it, count what it does report: packages.
  'go test': text => {
    const packages = [...text.matchAll(/^(ok|FAIL|\?) *\t(\S+)(?:[\t ]([^\n]*))?$/gm)];
    if (!packages.length) return [];
    const tests = [...text.matchAll(/^--- (PASS|FAIL|SKIP): \S+ \(\d+\.\d+s\)$/gm)].map(m => m[1]);
    const of = (list, name) => list.filter(item => item === name).length;
    const reused = packages.filter(m => /\(cached\)/.test(m[3] ?? '')).length;
    const kinds = packages.filter(m => m[1] !== '?').map(m => m[1]);
    const item = tests.includes('PASS')
      ? { total: tests.length, passed: of(tests, 'PASS'), failed: of(tests, 'FAIL'), skipped: of(tests, 'SKIP') }
      : { total: kinds.length, passed: of(kinds, 'ok'), failed: of(kinds, 'FAIL'), skipped: 0, unit: 'packages' };
    return [{ ...item, ...(reused ? { reused } : {}) }];
  },
};

/** All summaries in the output, in the order of the runners above. A monorepo may well have several. */
export function counts(text) {
  return Object.entries(readers).flatMap(([runner, read]) => read(text).map(item => ({ runner, ...item })));
}

const FAILURE = [
  /^\s*(?:✖|×|✗) (?!failing tests)(.+?)(?: \(?\d+(?:\.\d+)?\s?ms\)?)?$/gm, // node:test, vitest
  /^\s*not ok \d+ - (.+?)(?: # .*)?$/gm, // TAP
  /^\s*● (.+)$/gm, // jest
  /^FAILED (.+)$/gm, // pytest
  /^\s*--- FAIL: (\S+)/gm, // go
  /^test (.+) \.\.\. FAILED$/gm, // cargo
];

/** node:test marks a group with a failed test as failed, too. Its list at the end has the tests only. */
const withoutGroups = text => {
  const [before, ...lists] = text.split(/^✖ failing tests:$/m);
  return lists.length ? lists.map(list => list.split(/^(?:> |▶ |✔ |ℹ )/m)[0]).join('\n') : before;
};

/** The few lines a person would look for first: names of failed tests, else lines that say error, else the end. */
export function reasons(text, limit = 3) {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const named = [...new Set(FAILURE.flatMap((pattern, index) => [...(index ? text : withoutGroups(text)).matchAll(pattern)].map(match => match[1].trim())))];
  if (named.length) return { lines: named.slice(0, limit), more: Math.max(0, named.length - limit) };
  const errors = lines.filter(line => /\berror\b|\bcannot find\b|\bnot found\b|\bexpected\b/i.test(line) && !/^(npm (err!|error) (code|path|command|errno|syscall|a complete log)|\d+ errors?$)/i.test(line));
  return { lines: (errors.length ? errors : lines.slice(-limit)).slice(0, limit), more: 0 };
}
