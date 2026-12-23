// Checking somebody's receipt: is the paper as it was printed, is this the same code, do the commands still end the same way?
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { open, snapshot, treeOf } from './freeze.mjs';
import { git, list, Problem } from './git.mjs';
import { make, TOOL } from './make.mjs';
import { page } from './page.mjs';
import { load } from './record.mjs';
import { oneLine } from './slip.mjs';
import { en, zh } from './words.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const silent = { rows: async () => {}, tear: async () => {}, busy() {} };

/**
 * Which files differ between the receipt and this folder? The receipt lists the change file by file against its base
 * commit, so its tree can be put together again even when the code itself is gone. If that does not lead to the tree
 * on the paper, the list and the fingerprint contradict each other.
 */
function rebuilt(repo, code, work) {
  const at = { cwd: repo.top, env: { GIT_DIR: repo.gitDir, GIT_INDEX_FILE: path.join(work, 'rebuilt'), GIT_OBJECT_DIRECTORY: path.join(work, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: repo.objects } };
  const base = code.base && treeOf(repo, code.base);
  if (code.base && !base) return null;
  git(base ? ['read-tree', base] : ['read-tree', '--empty'], at);
  const lines = code.changed.flatMap(item => [
    ...(item.status === 'D' ? [`0 ${'0'.repeat(40)}\t${item.path}`] : []),
    ...(item.status === 'R' ? [`0 ${'0'.repeat(40)}\t${item.oldPath}`] : []),
    ...(item.status === 'D' ? [] : [`${item.mode} ${item.blob}\t${item.path}`]),
  ]);
  git(['update-index', '-z', '--index-info'], { ...at, input: lines.map(line => `${line}\0`).join('') });
  return { tree: git(['write-tree', '--missing-ok'], at).trim(), at };
}

/** Notes that follow from the code and the results alone. Printed again, they have to come out again. */
const LASTING = new Set(['tests-gone', 'tests-moved', 'test-files-gone', 'newly-skipped', 'fewer-assertions', 'script-edited', 'check-edited', 'exit-masked', 'no-tests', 'green-with-failures', 'other-number', 'tests-edited', 'snapshots-edited', 'rules-edited']);
const same = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
const ordered = value => Array.isArray(value) ? value.map(ordered)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
/** The change as the paper tells it. */
const change = ({ changed, added, removed, base, baseSubject }) => ({ changed: changed.map(({ status, path: name, oldPath, mode, blob }) => ({ status, name, oldPath, mode, blob })), added, removed, base, baseSubject });
/** How many tests: on the same computer every number, on another one the failures and the sum, because some are skipped there. */
const tallies = (check, exactly) => (check.tests ?? []).map(({ total, passed, failed, skipped, unit }) => exactly ? { total, passed, failed, skipped, unit } : { total, failed, unit });

/** Does the page show what its data say? Only a page of this version can be drawn again and compared. */
function shows(text, raw, tool) {
  if (raw.tool !== tool) return null;
  const drawn = value => value.replace(/\r\n/g, '\n').trim();
  return [en, zh].some(words => drawn(page(raw, words)) === drawn(text));
}

export async function verify(file, options, w, printer, ask = question) {
  const { record, raw, intact, text } = load(file);
  if (record.run || record.sample || !record.machine) throw new Problem('not-printed-here', file);
  const repo = open(options.cwd);
  const { base } = record.code;
  if (base && !treeOf(repo, base)) throw new Problem('no-base', base);
  const t = w.verify;
  const work = mkdtempSync(path.join(tmpdir(), 'receipt-verify-'));
  const rows = [];
  let holds = true;
  const line = async (left, right, good) => {
    holds &&= good;
    const row = { type: 'item', name: oneLine(left), time: '', result: right, tone: good ? 'good' : 'bad' };
    rows.push(row);
    await printer.rows([row]);
  };
  try {
    await printer.tear(true);
    await printer.rows([{ type: 'title', text: t.title }, { type: 'center', text: oneLine(record.code.repository), strong: true }, { type: 'center', text: oneLine(record.issuedAt.replace('T', ' ')) }, { type: 'rule' }]);
    await line(t.paper, intact ? t.intact : t.altered, intact);
    const shown = text === null || !intact ? true : shows(text, raw, TOOL);
    if (!shown) await line(t.page, shown === null ? t.other : t.drawn, false);
    const finished = record.verdict !== 'unfinished';
    if (!finished) await line(t.finished, w.outcome.interrupted, false);

    const current = snapshot(repo, work, Infinity);
    const here = current.tree === record.code.tree;
    const again = rebuilt(repo, record.code, work);
    if (again && again.tree !== record.code.tree) await line(t.list, t.contradicts, false);
    const stored = git(['cat-file', '-t', record.code.tree], { cwd: repo.top, ok: [0, 1, 128] }).trim() === 'tree';
    await line(t.code, here ? t.same : stored ? t.stored : t.different, here || stored);
    if (again && again.tree === record.code.tree && !here) {
      const files = list(git(['diff-tree', '-r', '-z', '--name-only', again.tree, current.tree], { cwd: repo.top, env: { ...again.at.env, GIT_ALTERNATE_OBJECT_DIRECTORIES: repo.objects } }));
      await printer.rows(files.slice(0, 5).map(text => ({ type: 'quote', text: oneLine(text) })).concat(files.length > 5 ? [{ type: 'quote', text: w.more(files.length - 5) }] : []));
    }

    const commands = [...record.setup, ...record.checks].map(check => check.command);
    if (intact && finished && (here || stored) && !options.noRun) {
      if (!options.yes && !await ask(t.ask(commands))) throw new Problem('not-agreed');
      const fresh = await make({
        ...options, cwd: path.join(repo.top, record.code.folder), checks: record.checks.map(check => check.command), start: { commit: base ?? null, sure: true },
        setup: record.setup.map(check => check.command), withFiles: record.code.broughtIn.filter(item => item.how === 'copied').map(item => item.path),
        link: record.code.broughtIn.filter(item => item.how === 'linked').map(item => item.path), claim: record.claim, timeoutMs: record.checks[0].timeoutMs ?? options.timeoutMs,
        out: path.join(work, 'again'), code: here ? undefined : record.code.tree, acceptNotes: record.accepted,
      }, w, { ...silent, busy: printer.busy.bind(printer), rows: async () => printer.quiet() });
      const alike = record.machine?.name === fresh.record.machine.name;
      const numbers = check => check.tests?.length ? check.tests.map(w.tests).join(', ') : w.uncounted(1, 0);
      for (const [i, check] of record.checks.entries()) {
        const other = fresh.record.checks[i];
        const equal = check.outcome === other.outcome && check.exitCode === other.exitCode;
        const counted = same(tallies(check, alike), tallies(other, alike));
        await line(check.command, !equal ? t.then(w.outcome[check.outcome], w.outcome[other.outcome]) : counted ? t.still(w.outcome[other.outcome]) : t.then(numbers(check), numbers(other)), equal && counted);
        if (check.script !== other.script) await line(check.command, t.script, false);
      }
      if (!(again && again.tree !== record.code.tree) && !same(change(record.code), change(fresh.record.code))) await line(t.list, t.contradicts, false);
      const missing = fresh.record.marks.filter(mark => LASTING.has(mark.kind) && !record.marks.some(other => same(mark, other)));
      if (missing.length) {
        await line(t.notes, t.missing(missing.length), false);
        await printer.rows(missing.slice(0, 5).map(mark => ({ type: 'quote', text: oneLine(w.notes[mark.kind](mark)[0]) })));
      }
      const stamp = fresh.record.verdict === record.verdict;
      await line(t.verdict, stamp ? t.still(w.stamp[record.verdict]) : t.then(w.stamp[record.verdict], w.stamp[fresh.record.verdict]), stamp);
      await printer.rows([{ type: 'under', text: t.unproven }]);
    } else if (options.noRun) await printer.rows([{ type: 'under', text: t.notRun }]);
    await printer.rows([{ type: 'rule', double: true }, { type: 'stamp', text: holds ? t.holds : t.fails, tone: holds ? 'good' : 'bad' }]);
    await printer.tear(false);
    return holds;
  } finally { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

async function question(text) {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try { return /^(y|yes|是|好)$/i.test((await prompt.question(text)).trim()); } finally { prompt.close(); }
}
