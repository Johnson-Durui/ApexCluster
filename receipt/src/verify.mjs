// Checking somebody's receipt: is the paper as it was printed, is this the same code, do the commands still end the same way?
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { open, snapshot, treeOf } from './freeze.mjs';
import { git, list, Problem } from './git.mjs';
import { make } from './make.mjs';
import { load } from './record.mjs';
import { oneLine } from './slip.mjs';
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

export async function verify(file, options, w, printer, ask = question) {
  const { record, intact } = load(file);
  const repo = open(options.cwd);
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
    const finished = record.verdict !== 'unfinished';
    if (!finished) await line(t.finished, w.outcome.interrupted, false);

    const current = snapshot(repo, work, Infinity);
    const same = current.tree === record.code.tree;
    const again = same ? null : rebuilt(repo, record.code, work);
    if (again && again.tree !== record.code.tree) await line(t.list, t.contradicts, false);
    const stored = git(['cat-file', '-t', record.code.tree], { cwd: repo.top, ok: [0, 1, 128] }).trim() === 'tree';
    await line(t.code, same ? t.same : stored ? t.stored : t.different, same || stored);
    if (again && again.tree === record.code.tree && !same) {
      const files = list(git(['diff-tree', '-r', '-z', '--name-only', again.tree, current.tree], { cwd: repo.top, env: { ...again.at.env, GIT_ALTERNATE_OBJECT_DIRECTORIES: repo.objects } }));
      await printer.rows(files.slice(0, 5).map(text => ({ type: 'quote', text: oneLine(text) })).concat(files.length > 5 ? [{ type: 'quote', text: w.more(files.length - 5) }] : []));
    }

    const commands = [...record.setup, ...record.checks].map(check => check.command);
    if (intact && finished && (same || stored) && !options.noRun) {
      if (!options.yes && !await ask(t.ask(commands))) throw new Problem('not-agreed');
      const fresh = await make({
        ...options, cwd: path.join(repo.top, record.code.folder), checks: record.checks.map(check => check.command), base: record.code.base ?? undefined,
        setup: record.setup.map(check => check.command), withFiles: record.code.broughtIn.filter(item => item.how === 'copied').map(item => item.path),
        link: record.code.broughtIn.filter(item => item.how === 'linked').map(item => item.path), timeoutMs: record.checks[0].timeoutMs ?? options.timeoutMs,
        out: path.join(work, 'again'), code: same ? undefined : record.code.tree, acceptNotes: record.accepted,
      }, w, { ...silent, busy: printer.busy.bind(printer), rows: async () => printer.quiet() });
      for (const [i, check] of record.checks.entries()) {
        const other = fresh.record.checks[i];
        const equal = check.outcome === other.outcome && check.exitCode === other.exitCode;
        await line(check.command, equal ? t.still(w.outcome[other.outcome]) : t.then(w.outcome[check.outcome], w.outcome[other.outcome]), equal);
      }
      if (fresh.record.verdict !== record.verdict) await line(t.verdict, t.then(w.stamp[record.verdict], w.stamp[fresh.record.verdict]), false);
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
