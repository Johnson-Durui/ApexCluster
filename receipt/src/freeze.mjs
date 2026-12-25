// Freezing: which code is this receipt about? The answer is a git tree hash of the working folder as it is now,
// made with an index and an object store of our own. The repository is only read.
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, idleFilters, lines, list, Problem } from './git.mjs';
import { patiently } from './patience.mjs';

/** Open the repository around a folder: where it is, where it keeps its index and objects, what it stands on. */
export function open(folder) {
  // One question for everything. Before the first commit git answers all but the last part and exits with 128.
  const [top, gitDir, index, objects, shallow, format, prefix, first, head] = git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir',
    '--git-path', 'index', '--git-path', 'objects', '--git-path', 'shallow', '--show-object-format', '--show-prefix', 'HEAD', '--symbolic-full-name', 'HEAD'], { cwd: folder, ok: [0, 128] }).split('\n');
  if (!index) {
    // Ask again for the reason: no repository at all, or one that git refuses to open.
    try { git(['rev-parse', '--show-toplevel'], { cwd: folder }); }
    catch (error) { throw /not a git repository/i.test(error.detail) ? new Problem('not-a-repository', folder) : error; }
    throw new Problem('not-a-repository', folder);
  }
  const commit = /^[0-9a-f]{40,}$/.test(first ?? '') ? first : null;
  const ref = commit ? head : git(['symbolic-ref', 'HEAD'], { cwd: folder }).trim();
  return {
    top: realpathSync.native(top), folder: prefix.replace(/\/$/, ''), gitDir, index: path.normalize(index), objects: path.normalize(objects), shallow: path.normalize(shallow), format,
    commit, branch: ref.startsWith('refs/heads/') ? ref.slice(11) : null,
  };
}

/** Branches, tags and remote branches, asked for once. */
export const refs = repo => repo.refs ??= lines(git(['for-each-ref', '--format=%(objectname) %(refname) %(upstream)', 'refs/heads', 'refs/remotes', 'refs/tags'], { cwd: repo.top }))
  .map(line => { const [id, name, upstream] = line.split(' '); return { id, name, upstream }; });

export const treeOf = (repo, commit) => git(['rev-parse', '--verify', '--quiet', `${commit}^{tree}`], { cwd: repo.top, ok: [0, 1] }).trim() || null;

/**
 * Date an index file to 1970. Git trusts the size and time it remembers for a file only when the index is newer
 * than the file; with an index this old it reads every file again, so no edit can hide behind an equal timestamp.
 */
const distrust = index => { if (existsSync(index)) utimesSync(index, 1, 1); };

let count = 0;
/** Point git at one repository, one working folder and one index of our own; new objects go to our own store. */
function view(repo, work, folder = repo.top) {
  const objects = path.join(work, 'objects');
  const borrowed = path.join(objects, 'info', 'alternates');
  const source = `${repo.objects.replaceAll('\\', '/')}\n`;
  mkdirSync(path.dirname(borrowed), { recursive: true });
  if (!existsSync(borrowed) || !readFileSync(borrowed, 'utf8').includes(source)) appendFileSync(borrowed, source);
  const index = path.join(work, `index-${++count}`);
  return { index, cwd: folder, env: { GIT_DIR: repo.gitDir, GIT_WORK_TREE: folder, GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects } };
}

/** What has this name in the folder. Where a folder has become a file there is nothing below it, and only Windows calls that "not found". */
function standing(file) {
  try { return lstatSync(file); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}

/** Files in the folder that are not what our index says. Every file is read, whatever its date claims. */
function altered(at, options) {
  distrust(at.index);
  const names = [...new Set(list(git(['ls-files', '-z', '--modified', '--deleted', ...options], at)))];
  const same = names.length ? asStored(names, at) : names;
  return names.filter(name => !same.includes(name));
}

/**
 * Those that hold exactly the bytes git has stored. Git calls them modified all the same when .gitattributes asks for
 * other line ends than they were committed with, and nothing that anybody could write into them would change that.
 */
function asStored(names, at) {
  // Git takes one name in a line here, and takes a quotation mark for the start of a quotation.
  const files = names.filter(name => !/^"|\n/.test(name) && standing(path.join(at.cwd, name))?.isFile());
  if (!files.length) return [];
  const known = new Map(list(git(['ls-files', '-z', '--stage'], at)).map(line => /^\d+ (\w+) 0\t([\s\S]+)$/.exec(line)).filter(Boolean).map(([, id, name]) => [name, id]));
  const found = lines(git(['hash-object', '--no-filters', '--stdin-paths'], { ...at, input: files.map(name => `${name}\n`).join('') }));
  return files.filter((name, index) => known.get(name) === found[index]);
}

/** Links (120000) and submodules (160000) of a tree. */
const specialIn = (tree, at) => list(git(['ls-tree', '-r', '-z', tree], at)).map(line => /^(120000|160000) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(line)).filter(Boolean)
  .map(([, mode, id, file]) => ({ mode, id, path: file }));

/** The tree git would commit right now, submodules included with their own uncommitted work. */
export function snapshot(repo, work, maxFile) {
  const at = view(repo, work);
  // Start from a copy of the real index: it knows which files a sparse checkout leaves out, and which ignored files were added on purpose.
  if (existsSync(repo.index)) copyFileSync(repo.index, at.index);
  distrust(at.index);
  // Tags: ? untracked, C changed, a small letter ("assume unchanged") or S ("skip worktree") when someone told git not to look at a file.
  const entries = list(git(['ls-files', '-z', '-v', '--stage', '--cached', '--modified', '--others', '--exclude-standard'], at)).map(line => {
    const [, tag, mode, file] = line[0] === '?' ? [, '?', '', line.slice(2)] : /^(.) (\d+) \w+ \d\t([\s\S]+)$/.exec(line);
    return { tag, file, module: mode === '160000' };
  });
  const found = file => standing(path.join(repo.top, file));
  // Those marks go, in our index, so that what really lies in the folder is frozen. Only a file that a sparse checkout
  // left out keeps its mark: it is taken from the index, and the paper names it.
  const absent = entries.filter(({ tag, file }) => /s/i.test(tag) && !found(file)).map(({ file }) => file);
  const look = (flag, letters) => {
    const names = entries.filter(({ tag, file }) => letters.test(tag) && !absent.includes(file)).map(({ file }) => file);
    if (names.length) git(['update-index', '-z', flag, '--stdin'], { ...at, input: `${names.join('\0')}\0` });
  };
  look('--no-assume-unchanged', /[a-z]/);
  look('--no-skip-worktree', /s/i);
  const large = entries.filter(({ tag, file }) => /[?CSa-z]/.test(tag) && (found(file)?.size ?? 0) > maxFile);
  if (large.length) throw new Problem('large-file', [...new Set(large.map(({ file }) => file))].slice(0, 5).join(', '));

  distrust(at.index);
  // `git add` would look for edits inside every submodule, with the filters set up there. Here only its commit counts; its files are frozen below, on their own.
  const submodules = [...new Set(entries.filter(({ module }) => module).map(({ file }) => file))];
  if (submodules.length) {
    git(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { ...at, input: ['.', ...submodules.map(name => `:(exclude,literal)${name}`)].join('\0') });
    git(['update-index', '--remove', '-z', '--stdin'], { ...at, input: `${submodules.join('\0')}\0` });
  } else git(['add', '-A'], at);
  const tree = git(['write-tree'], at).trim();
  const special = specialIn(tree, at);
  const modules = special.filter(({ mode }) => mode === '160000').map(({ id: commit, path: file }) => {
    const folder = path.join(repo.top, file);
    if (!existsSync(path.join(folder, '.git'))) return { path: file, commit, tree: null, changed: false };
    const inner = snapshot(open(folder), work, maxFile);
    return { path: file, commit, tree: inner.tree, changed: inner.tree !== treeOf(inner.repo, commit) || inner.modules.some(item => item.changed), inner };
  });
  return { repo, tree, modules, absent: [...new Set(absent)], at, links: special.filter(({ mode }) => mode === '120000').map(({ id, path: file }) => ({ path: file, id })) };
}

/** Files that are not in the folder and were frozen as the index has them. */
export const leftOut = (frozen, prefix = '') => [...frozen.absent.map(name => prefix + name), ...frozen.modules.flatMap(item => item.inner ? leftOut(item.inner, `${prefix}${item.path}/`) : [])];

/** Everything that changed in the folder since it was frozen, by name. */
export function drift(frozen, prefix = '') {
  return [...altered(frozen.at, ['--others', '--exclude-standard']).map(name => prefix + name),
    ...frozen.modules.flatMap(item => item.inner ? drift(item.inner, `${prefix}${item.path}/`) : [])];
}

/** Write a snapshot out as a fresh folder and prove, file by file, that the folder holds the same code. */
function unpack(frozen, target, work, prefix = '') {
  const at = { ...view(frozen.repo, work, target), prefix };
  mkdirSync(target, { recursive: true });
  git(['read-tree', frozen.tree], at);
  git(['checkout-index', '--all', '--force', '--index'], at);
  const wrong = altered(at, ['--others']);
  if (wrong.length) throw new Problem('copy-differs', wrong.slice(0, 5).join(', '));
  return [at, ...frozen.modules.flatMap(item => item.inner ? unpack(item.inner, path.join(target, item.path), work, `${prefix}${item.path}/`) : [])];
}

/** Files that a program from the repository's own settings should have treated. It was not started: they are frozen and copied as they are. */
export function untreated(parts) {
  const filters = new Set();
  const paths = [];
  for (const part of parts) {
    const idle = idleFilters(part);
    if (!idle.length) continue;
    const fields = git(['check-attr', '-z', '--stdin', 'filter'], { ...part, input: git(['ls-files', '-z'], part) }).split('\0');
    for (let i = 0; i + 2 < fields.length; i += 3) if (idle.includes(fields[i + 2])) { filters.add(fields[i + 2]); paths.push(part.prefix + fields[i]); }
  }
  return paths.length ? [{ level: 'note', kind: 'filter-not-run', filters: [...filters].sort(), paths }] : [];
}

/**
 * Freeze the folder and unpack it. When the folder moves while we look at it, look again; then give up.
 * With `tree`, unpack that earlier state from the repository instead.
 */
export function freeze(repo, target, work, maxFile, tree) {
  if (tree) {
    const at = view(repo, work);
    const links = specialIn(tree, at).filter(({ mode }) => mode === '120000').map(({ id, path: file }) => ({ path: file, id }));
    const frozen = { repo, tree, modules: [], links, absent: [], at };
    return { frozen, parts: unpack(frozen, target, work) };
  }
  for (let attempt = 1; ; attempt++) {
    const frozen = snapshot(repo, work, maxFile);
    const moved = drift(frozen);
    if (!moved.length) return { frozen, parts: unpack(frozen, target, work) };
    if (attempt === 3) throw new Problem('restless', moved.slice(0, 5).join(', '));
  }
}

/** Which frozen files did a check rewrite in the copy? Name them and put them back for the next check. */
export function restore(parts) {
  return parts.flatMap(part => {
    const names = altered(part, []);
    if (names.length) git(['checkout-index', '--force', '--index', '-z', '--stdin'], { ...part, input: `${names.join('\0')}\0` });
    return names.map(name => part.prefix + name);
  });
}

/**
 * Give the copy a repository of its own, as a fresh clone would have: `git describe`, `git status` and
 * `git diff` work in a check, and nothing a check does to it can reach the original.
 */
export function makeRepository(frozen, parts, target, work) {
  const { repo, tree } = frozen;
  const write = (name, text) => {
    const file = path.join(target, '.git', name);
    mkdirSync(path.dirname(file), { recursive: true });
    patiently(() => writeFileSync(file, text));
  };
  const settings = lines(git(['config', '--get-regexp', '^core\\.(autocrlf|eol|symlinks|filemode|ignorecase|longpaths|precomposeunicode)$'], { cwd: repo.top, ok: [0, 1] }));
  const long = repo.format === 'sha256';
  write('config', `[core]\n\trepositoryformatversion = ${long ? 1 : 0}\n\tbare = false\n${settings.map(line => line.replace(/^core\.(\S+) ?/, '\t$1 = ')).join('\n')}\n${long ? '[extensions]\n\tobjectformat = sha256\n' : ''}`);
  write('objects/info/alternates', [path.join(work, 'objects'), repo.objects].map(item => `${item.replaceAll('\\', '/')}\n`).join(''));
  write('packed-refs', refs(repo).map(ref => `${ref.id} ${ref.name}\n`).join(''));
  if (existsSync(repo.shallow)) copyFileSync(repo.shallow, path.join(target, '.git', 'shallow'));
  patiently(() => copyFileSync(parts[0].index, path.join(target, '.git', 'index')));
  mkdirSync(path.join(target, '.git', 'refs'), { recursive: true });
  write('HEAD', 'ref: refs/heads/frozen\n');
  const who = { GIT_AUTHOR_NAME: 'receipt', GIT_AUTHOR_EMAIL: 'receipt@localhost', GIT_COMMITTER_NAME: 'receipt', GIT_COMMITTER_EMAIL: 'receipt@localhost' };
  const commit = repo.commit && treeOf(repo, repo.commit) === tree ? repo.commit
    : git(['commit-tree', tree, ...(repo.commit ? ['-p', repo.commit] : []), '-m', 'The working folder, as frozen for a receipt'], { cwd: target, env: who }).trim();
  if (repo.branch) write(`refs/heads/${repo.branch}`, `${commit}\n`);
  write('HEAD', repo.branch ? `ref: refs/heads/${repo.branch}\n` : `${commit}\n`);
}
