// The receipt as data: how it is judged, sealed, stored and read back.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { difference } from './weaker.mjs';
import { refs, treeOf } from './freeze.mjs';
import { blobs, git, Problem } from './git.mjs';
import { plain } from './claim.mjs';
import { patiently } from './patience.mjs';
import { covered, readIn } from './seal.mjs';

export { FORMAT } from './seal.mjs';

export const sealOf = record => createHash('sha256').update(covered(record)).digest('hex');

export function judge(record) {
  const all = [...record.setup, ...record.reviews ?? [], ...record.checks];
  if (all.some(item => item.outcome === 'interrupted')) return 'unfinished';
  if (all.some(item => !['passed', 'accepted'].includes(item.outcome))) return 'failed';
  return record.marks.some(mark => mark.level === 'doubt') && !record.accepted ? 'doubt' : 'passed';
}

const ask = (repo, ...args) => git(args, { cwd: repo.top, ok: [0, 1, 128] }).trim();

/**
 * The commit a change started from: the one named, or where the branch left the main line, or `began`, the last commit
 * from before the conversation. `sure` is false when nobody said it and nothing tells: then it is only the last commit.
 */
export function baseOf(repo, wanted, began) {
  if (wanted) {
    const commit = ask(repo, 'rev-parse', '--verify', '--quiet', `${wanted}^{commit}`);
    if (!commit) throw new Problem('no-base', wanted);
    return { commit: repo.commit ? ask(repo, 'merge-base', 'HEAD', commit) || commit : commit, sure: true };
  }
  if (!repo.commit) return { commit: null, sure: true };
  const known = refs(repo);
  const upstream = known.find(ref => ref.name === `refs/heads/${repo.branch}`)?.upstream;
  const lines = ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', upstream, ...['main', 'master'].filter(name => name !== repo.branch).map(name => `refs/heads/${name}`)];
  const main = lines.map(name => known.find(ref => ref.name === name)).find(Boolean);
  const left = main ? ask(repo, 'merge-base', 'HEAD', main.id) : '';
  const earlier = [left, began].filter(commit => commit && commit !== repo.commit);
  if (!earlier.length) return { commit: repo.commit, sure: false };
  // Both are earlier states of this branch: take the one that leaves nothing out.
  return { commit: earlier.length > 1 ? ask(repo, 'merge-base', ...earlier) || left : earlier[0], sure: true };
}

/** Nothing has changed since the last commit, and nobody said where the work began: then that commit is the change. */
export function stepBack(repo, base, tree) {
  if (base.sure || treeOf(repo, base.commit) !== tree) return base.commit;
  return ask(repo, 'rev-parse', '--verify', '--quiet', `${base.commit}^`) || (existsSync(repo.shallow) ? base.commit : null);
}

const EMPTY = { sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' };

/** What is on the paper about the code: its fingerprint, and the change against the commit it started from. */
export function describe(frozen, start) {
  const { repo, tree, at } = frozen;
  const base = stepBack(repo, start, tree);
  const [subject = '', parents = ''] = base ? ask(repo, 'log', '-1', '--encoding=UTF-8', '--format=%s%x00%P', base).split('\0') : [];
  const changed = difference(base ? treeOf(repo, base) : EMPTY[repo.format], tree, at);
  const targets = blobs(frozen.links.map(link => link.id), at);
  const links = frozen.links.map(link => ({ path: link.path, target: String(targets.get(link.id)) }))
    .filter(link => /^(\/|[A-Za-z]:)/.test(link.target) || path.posix.join(path.posix.dirname(link.path), link.target).startsWith('..'));
  const sum = key => changed.reduce((total, item) => total + item[key], 0);
  return {
    changed: base ? changed : [],
    // "No change" is only true from that commit on, and so is a base that was only assumed. The paper has to say so.
    unseen: Boolean(base) && (!changed.length || !start.sure && (Boolean(parents) || existsSync(repo.shallow))),
    code: {
      repository: path.basename(repo.top), folder: repo.folder, branch: repo.branch, commit: repo.commit, base, baseSubject: base ? plain(subject).slice(0, 200) : null, tree,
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
  try { patiently(() => renameSync(draft, file)); }
  catch (error) { rmSync(draft, { force: true }); throw error; }
}

/** Read a receipt back: the JSON file, or the page. `text` is the page as it is, for whoever wants to compare what it shows. */
export function load(file) {
  let found;
  let text;
  try { found = readIn(text = readFileSync(file, 'utf8')); }
  catch (error) { throw new Problem(error.code === 'ENOENT' ? 'no-receipt' : 'not-a-receipt', file); }
  if (!found) throw new Problem('not-a-receipt', file);
  return { ...found, intact: found.raw.seal === sealOf(found.raw), text: /^\s*</.test(text) ? text : null };
}
