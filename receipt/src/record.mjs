// The receipt as data: how it is judged, sealed, stored and read back.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { difference } from './weaker.mjs';
import { refs, treeOf } from './freeze.mjs';
import { blobs, git, Problem } from './git.mjs';
import { plain } from './claim.mjs';

export const FORMAT = 'apexcluster-receipt/1';

const sorted = value => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;

/** A checksum over everything on the paper. It catches a changed number; it is not a signature. */
export const sealOf = record => createHash('sha256').update(JSON.stringify(sorted({ ...record, seal: undefined }))).digest('hex');

export function judge(record) {
  const all = [...record.setup, ...record.reviews ?? [], ...record.checks];
  if (all.some(item => item.outcome === 'interrupted')) return 'unfinished';
  if (all.some(item => !['passed', 'accepted'].includes(item.outcome))) return 'failed';
  return record.marks.some(mark => mark.level === 'doubt') && !record.accepted ? 'doubt' : 'passed';
}

/** The commit a change started from: the one named, or where the branch left the main line, or HEAD. */
export function baseOf(repo, wanted) {
  const ask = (...args) => git(args, { cwd: repo.top, ok: [0, 1, 128] }).trim();
  if (wanted) {
    const commit = ask('rev-parse', '--verify', '--quiet', `${wanted}^{commit}`);
    if (!commit) throw new Problem('no-base', wanted);
    return repo.commit ? ask('merge-base', 'HEAD', commit) || commit : commit;
  }
  if (!repo.commit) return null;
  const known = refs(repo);
  const upstream = known.find(ref => ref.name === `refs/heads/${repo.branch}`)?.upstream;
  const main = ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', upstream].map(name => known.find(ref => ref.name === name)).find(Boolean);
  return main && main.id !== repo.commit ? ask('merge-base', 'HEAD', main.id) || repo.commit : repo.commit;
}

const EMPTY = { sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' };

/** What is on the paper about the code: its fingerprint, and the change against the base. */
export function describe(frozen, base) {
  const { repo, tree, at } = frozen;
  const changed = difference(base ? treeOf(repo, base) : EMPTY[repo.format], tree, at);
  const targets = blobs(frozen.links.map(link => link.id), at);
  const links = frozen.links.map(link => ({ path: link.path, target: String(targets.get(link.id)) }))
    .filter(link => /^(\/|[A-Za-z]:)/.test(link.target) || path.posix.join(path.posix.dirname(link.path), link.target).startsWith('..'));
  const sum = key => changed.reduce((total, item) => total + item[key], 0);
  return {
    changed: base ? changed : [],
    code: {
      repository: path.basename(repo.top), folder: repo.folder, branch: repo.branch, commit: repo.commit, base, tree,
      changed: changed.map(({ status, path: file, oldPath, mode, after }) => ({ status, path: file, ...(oldPath === file ? {} : { oldPath }), mode, blob: after })),
      added: sum('added'), removed: sum('removed'),
      submodules: frozen.modules.map(({ inner, ...item }) => item),
      links, broughtIn: [], movedOn: [],
    },
  };
}

/** The folder for the receipt. The default one hides itself from git; a folder of the person's own is left as it is. */
export function drawer(folder) {
  const fresh = !existsSync(folder);
  mkdirSync(folder, { recursive: true });
  if (fresh || path.basename(folder) === '.receipt') writeFileSync(path.join(folder, '.gitignore'), '*\n');
  for (const name of readdirSync(folder)) if (/^(setup-)?\d+\.log$/.test(name)) rmSync(path.join(folder, name), { force: true });
}

/** Write a file in one step: a reader sees the old paper or the new one, never half of it. */
export function put(file, text) {
  const draft = `${file}.${process.pid}.tmp`;
  writeFileSync(draft, text);
  for (let attempt = 1; ; attempt++) {
    try { renameSync(draft, file); return; }
    catch (error) {
      if (attempt === 20) { rmSync(draft, { force: true }); throw error; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); // a virus scanner or a browser may hold it for a moment
    }
  }
}

const cleaned = value => typeof value === 'string' ? plain(value) : Array.isArray(value) ? value.map(cleaned)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleaned(item)])) : value;

/** Read a receipt back: the JSON file, or the page, which carries the same data inside. */
export function load(file) {
  let record;
  try {
    const text = readFileSync(file, 'utf8');
    record = JSON.parse(/<script type="application\/json" id="receipt-data">([\s\S]*?)<\/script>/.exec(text)?.[1] ?? text);
  }
  catch (error) { throw new Problem(error.code === 'ENOENT' ? 'no-receipt' : 'not-a-receipt', file); }
  if (record?.format !== FORMAT || !record.code || !Array.isArray(record.checks)) throw new Problem('not-a-receipt', file);
  return { record: cleaned(record), intact: record.seal === sealOf(record) };
}
