/**
 * The folders of one mission: git worktrees of the person's repository, kept in a folder of our own. A writer has one
 * for itself on a branch of its own; the readers and the lane use others that stand on no branch.
 *
 * Every step can be repeated. After a crash a folder is either complete and is used as it is, or it is made again.
 */
import { existsSync, readdirSync } from 'node:fs';
import { copyFile, cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stageAll } from '../adapters/git.js';
import { unsafeWindowsSegment } from '../chat/private-paths.js';
import { FilesInTheWay } from './contracts.js';
import { FleetGit, gitFolder, impossibleNames, sharedFolder } from './git.js';

const MODULES = 'node_modules';
/** A person may have only a part of the project in their own folder. In ours everything has to be there, or work outside that part would be left out without a word. */
const WHOLE = [['core.sparseCheckout', 'false']] as const;
/** Folders that hold no packages but what tools remember about them. Shared, one check would answer for the next one, so everybody begins without. */
const MEMORY: readonly string[] = ['.cache', '.tmp', '.vite', '.vite-temp', '.vitest'];
/** Where package managers keep packages that they link to. Any other folder with a dot, except for the commands in .bin, was written by a generator. */
const STORES: readonly string[] = ['.pnpm', '.store', '.ignored'];
/** Virus scanners, indexers and programs that are just ending hold files for a moment on Windows. */
const REMOVE = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;

export class Rooms {
  /** `packages`: installed node_modules folders of the repository that every room borrows, relative to its top. */
  constructor(readonly home: string, readonly top: string, readonly packages: readonly string[]) {}

  folder(name: string): string { return path.join(this.home, name); }

  /** The room of this name. One that is there already keeps its files; with a branch, an earlier branch is continued. */
  async open(name: string, commit: string, branch?: string): Promise<string> {
    const room = this.folder(name);
    if (!await this.complete(name)) {
      try {
        await this.make(room, commit, branch);
      } catch {
        // Something of an earlier attempt is in the way, in the folder or in the list of git. A real reason comes up again.
        await this.close(name);
        await this.make(room, commit, branch);
      }
    }
    for (const [index, link] of this.packages.entries()) await this.lend(link, room, `${room}.packages-${index}`, branch !== undefined);
    return room;
  }

  /** HEAD at the commit, index and files at the tree. Only what git ignores is left from before. */
  async layOut(git: FleetGit, commit: string, tree = commit): Promise<void> {
    await git.run(['update-ref', '--no-deref', 'HEAD', commit]);
    await git.run(['read-tree', '-u', '--reset', tree]);
    await git.run(['clean', '-ffdq', ...this.packages.flatMap(link => ['-e', `/${link}`])]);
    await git.fillLargeFiles();
  }

  /** Whether everything is there. Git writes the index last, and close() takes it away first. */
  async complete(name: string): Promise<boolean> {
    const record = await this.record(this.folder(name));
    return record !== null && existsSync(path.join(record, 'index'));
  }

  /**
   * The program commits for the agent. Whatever the agent did with git itself: the files as they lie there become the
   * newest commit of its own branch, and no other branch is touched.
   */
  async commit(room: string, branch: string, message: string): Promise<string> {
    return this.save(await this.visit(room), branch, message);
  }

  private async save(git: FleetGit, branch: string, message: string): Promise<string> {
    const room = git.folder;
    const own = `refs/heads/${branch}`;
    await this.respell(git);
    if (await git.value(['symbolic-ref', '--quiet', 'HEAD'], { ok: [0, 1] }) !== own) {
      if (!await git.commitOf(own)) await git.run(['update-ref', own, 'HEAD']);
      await git.run(['symbolic-ref', 'HEAD', own]);
    }
    // A file that the agent forced into the packages would be written through our links, into those of the person.
    if (this.packages.length) await git.run(['rm', '-r', '--cached', '--force', '--quiet', '--ignore-unmatch', '--', ...this.packages.map(link => `:(literal)${link}`)]);
    const except = (await this.exposed(git)).map(link => `:(exclude,literal)${link}`);
    await stageAll(room, (args, input) => args[0] === 'add'
      ? git.text(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: [input ?? '.', ...except].join('\0') })
      : git.text(args, input === undefined ? {} : { input }));
    const isChanged = async () => !await git.holds(['diff', '--cached', '--quiet']);
    const changed = await isChanged() && (!await this.keepStored(git) || await isChanged());
    if (changed || existsSync(path.join(gitFolder(room), 'MERGE_HEAD'))) {
      await git.run(['commit', '--quiet', '--no-verify', '--allow-empty-message', '-F', '-'], { input: message });
    }
    return git.value(['rev-parse', 'HEAD']);
  }

  /**
   * Windows and macOS find a file under every spelling of its name, so git does not see that only the case has changed.
   * The old spelling leaves the index here, and the new one comes in with everything else.
   */
  private async respell(git: FleetGit): Promise<void> {
    if (process.platform !== 'win32' && process.platform !== 'darwin') return;
    const names = await git.names(['ls-files', '-z']);
    const [known, folders] = [new Set(names), new Set(names.map(name => path.posix.dirname(name)))];
    const lists = new Map<string, Promise<string[]>>();
    const spelled = async (name: string): Promise<string> => {
      const folder = path.posix.dirname(name);
      if (!lists.has(folder)) lists.set(folder, readdir(path.join(git.folder, folder)).catch(() => []));
      const [here, base] = [(await lists.get(folder))!, path.posix.basename(name)];
      const now = here.includes(base) ? base : here.find(entry => entry !== base && entry.toLowerCase() === base.toLowerCase()) ?? base;
      return folder === '.' ? now : path.posix.join(await spelledFolder(folder), now);
    };
    const done = new Map<string, Promise<string>>();
    const spelledFolder = (folder: string): Promise<string> => done.get(folder) ?? done.set(folder, spelled(folder)).get(folder)!;
    const old: string[] = [];
    for (const name of names) {
      const now = await spelled(name);
      // Some projects hold Docs/a and docs/b side by side. Here both lie in one folder, and nobody has renamed anything.
      const isOld = now !== name && !known.has(now) && (path.posix.dirname(now) === path.posix.dirname(name) || !folders.has(path.posix.dirname(now)));
      if (isOld) old.push(name);
    }
    if (old.length) await git.run(['update-index', '--force-remove', '-z', '--stdin'], { input: old.map(name => `${name}\0`).join('') });
  }

  /**
   * Nobody has changed a file that holds the very bytes of the last commit. Git may still want to store it anew, because
   * .gitattributes asks for other line ends than it was committed with. That is no work of the agent, so it leaves the
   * index again. false: there was no such file.
   */
  private async keepStored(git: FleetGit): Promise<boolean> {
    const fields = await git.names(['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--diff-filter=M', '-z', 'HEAD', '--']);
    const files: { name: string; mode: string; blob: string }[] = [];
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const [mode = '', now, blob = ''] = fields[at]!.slice(1).split(' ');
      const name = fields[at + 1]!;
      // Git takes one name in a line here, and takes a quotation mark for the start of a quotation.
      if (mode === now && mode.startsWith('100') && !/^"|\n/.test(name) && await isFile(path.join(git.folder, name))) files.push({ name, mode, blob });
    }
    if (!files.length) return false;
    const found = (await git.text(['hash-object', '--no-filters', '--stdin-paths'], { input: files.map(({ name }) => `${name}\n`).join('') })).split('\n');
    const same = files.filter(({ blob }, index) => found[index] === blob);
    if (!same.length) return false;
    await git.run(['update-index', '-z', '--index-info'], { input: same.map(({ name, mode, blob }) => `${mode} ${blob}\t${name}\0`).join('') });
    return true;
  }

  /** Merges the trunk (a full ref) into the branch of the room. On a conflict the marks are in the files, and the next commit ends the merge. */
  async bringIn(room: string, branch: string, trunk: string): Promise<{ state: 'same' | 'clean' | 'conflict'; files: string[] }> {
    const git = await this.visit(room, trunk);
    const before = await this.save(git, branch, 'Before the newest state of the trunk came in');
    const newest = await git.value(['rev-parse', trunk]);
    if (await git.holds(['merge-base', '--is-ancestor', newest, before])) return { state: 'same', files: [] };
    const { tree } = await git.mergeTree(before, newest);
    if (tree) {
      const names = (await git.entries(tree)).map(({ name }) => name);
      // Guide.md of the trunk would be written over guide.md of the author. The lane has told the author; the other name comes first.
      if (impossibleNames(names, await git.changedFiles(newest, tree)).length) return { state: 'same', files: [] };
    }
    // Everything is saved. What git still calls modified differs in line ends only, and it would refuse to write over that.
    const doubted: string[] = [];
    for (const name of await git.names(['ls-files', '--modified', '-z'])) if (await isFile(path.join(room, name))) doubted.push(name);
    await Promise.all(doubted.map(name => rm(path.join(room, name), REMOVE)));
    const merge = await git.run(['merge', '--quiet', '--ff', '--no-verify', '-m', 'Bring in the newest state of the trunk', trunk], { ok: [0, 1] });
    if (doubted.length) await git.run(['checkout-index', '--all', '--quiet'], { ok: [0, 1] });
    await git.fillLargeFiles();
    const held = await this.stillThere(git, before);
    if (held.length) {
      // The next commit would take them for the work of the author. Git can only go back over what it knows.
      await git.run(['add', '--force', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: held.map(name => `:(literal)${name}`).join('\0') });
      await git.run(['reset', '--quiet', '--hard', before]);
      throw new Error(`Another program holds files that have to go: ${held.slice(0, 5).join(', ')}`);
    }
    if (merge.code === 0) return { state: 'clean', files: await git.changedFiles(before, 'HEAD') };
    const files = await git.names(['diff', '--name-only', '--diff-filter=U', '-z']);
    if (!files.length) throw new Error(merge.stderr.trim() || 'git merge ended without a result');
    return { state: 'conflict', files };
  }

  /** The folder becomes what is on the trunk. What lay in it was committed first and is a parent of the new commit, so it can be found again. */
  async startOver(room: string, branch: string, trunk: string): Promise<void> {
    const git = await this.visit(room, trunk);
    const before = await this.save(git, branch, 'Before the folder began anew');
    const newest = await git.value(['rev-parse', trunk]);
    const commit = await git.value(['commit-tree', `${newest}^{tree}`, '-p', before, '-p', newest, '-m', 'Begin anew from the trunk']);
    await git.run(['update-ref', `refs/heads/${branch}`, commit, before]);
    await git.run(['read-tree', '-u', '--reset', commit]);
    await git.fillLargeFiles();
    const held = await this.stillThere(git, before);
    if (held.length) throw new Error(`Another program holds files that have to go: ${held.slice(0, 5).join(', ')}`);
  }

  /** Files that the index has lost since this commit and that git could not delete, because another program holds them. It says nothing of them. */
  private async stillThere(git: FleetGit, before: string): Promise<string[]> {
    const gone = await git.names(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=D', '-z', before]);
    if (!gone.length) return [];
    const names = new Set((await git.names(['ls-files', '-z'])).map(plain));
    return clearAway(git.folder, gone.filter(name => !names.has(plain(name))));
  }

  /** false: a program still holds the folder. Its worktree is gone from git, and open() or a later close() clears the rest. */
  async close(name: string): Promise<boolean> {
    const room = this.folder(name);
    // Somebody has put a link in its place. Only that goes, and nothing below looks through it.
    if (!await isFolder(room)) await rm(room, REMOVE);
    const record = await this.record(room);
    // From here on the room is not complete. If the program ends now, what is left is not taken for the work of the agent.
    if (record) await rm(path.join(record, 'index'), { force: true });
    // Node takes a link away and leaves alone what lies behind it. Not every git does that, so git gets an empty folder.
    const entries = (await readdir(room).catch(() => [])).filter(entry => entry !== '.git');
    await Promise.all(entries.map(entry => rm(path.join(room, entry), REMOVE).catch(() => undefined)));
    const git = await FleetGit.open(this.top);
    await git.run(['worktree', 'remove', '--force', '--force', room], { ok: [0, 128, 255] });
    try { await rm(room, REMOVE); } catch { return false; }
    return true;
  }

  /** Names of the rooms on the disk that match, also those from before a restart. */
  names(pattern: RegExp): string[] {
    return existsSync(this.home) ? readdirSync(this.home).filter(name => pattern.test(name)) : [];
  }

  /** Removes the folders that are left: drafts, and what a program held when its room was closed. The records stay. */
  async sweep(keep: ReadonlySet<string>): Promise<void> {
    for (const entry of await readdir(this.home, { withFileTypes: true })) {
      if (entry.isDirectory() && !keep.has(entry.name)) await rm(this.folder(entry.name), REMOVE).catch(() => undefined);
    }
  }

  /** Borrowed packages that git would commit now, because somebody has rewritten .gitignore. */
  async exposed(git: FleetGit): Promise<string[]> {
    const ignored = await git.ignored(this.packages);
    return this.packages.filter(link => !ignored.includes(link));
  }

  /**
   * Git in the room of an agent, which may have changed everything in there. So the program looks first where git would
   * go. `coming`: a commit whose files will be written into the room.
   */
  private async visit(room: string, coming?: string): Promise<FleetGit> {
    const record = await this.record(room);
    if (!record) throw new Error(`Git does not know this folder any more: ${room}`);
    await pointTo(room, record);
    const git = await enter(room);
    const { links, names } = await this.met(git, await oddities(room, this.packages), coming);
    const full = await withoutEmpty(room, names);
    if (links.length || full.length) throw new FilesInTheWay(links, full);
    return git;
  }

  /** Those that git would come upon. It stays out of what it ignores, but not where the project has a file. */
  private async met(git: FleetGit, { links, names }: Oddities, coming?: string): Promise<Oddities> {
    if (!links.length && !names.length) return { links, names };
    const ignored = new Set(await git.ignored([...links, ...names]));
    const files = [...await git.names(['ls-files', '-z']), ...coming ? await git.names(['ls-tree', '-r', '-z', '--name-only', coming]) : []];
    const project = new Set(files.flatMap(withFolders));
    const meets = (name: string) => !ignored.has(name) || project.has(plain(name));
    return { links: links.filter(meets), names: names.filter(meets) };
  }

  /**
   * The folder in which git keeps HEAD and index of a room. Git has noted there which room it belongs to, out of reach of
   * the agent; the file .git in the room is only a hint where to look first.
   */
  private async record(room: string): Promise<string | null> {
    if (!await isFolder(room)) return null;
    const all = path.join(sharedFolder(this.top), 'worktrees');
    const real = await realpath(room);
    const belongs = async (name: string): Promise<boolean> => {
      const note = await readFile(path.join(all, name, 'gitdir'), 'utf8').catch(() => null);
      return note !== null && await realpath(path.dirname(path.resolve(all, name, note.trim()))).catch(() => null) === real;
    };
    const hint = hintOf(room);
    if (hint && await belongs(hint)) return path.join(all, hint);
    for (const name of await readdir(all).catch(() => [])) if (await belongs(name)) return path.join(all, name);
    return null;
  }

  private async make(room: string, commit: string, branch?: string): Promise<void> {
    const git = await FleetGit.open(this.top, {}, WHOLE);
    const start = !branch ? ['--detach', room, commit]
      : await git.commitOf(`refs/heads/${branch}`) ? [room, branch]
        : ['--no-track', '-b', branch, room, commit];
    await mkdir(path.dirname(room), { recursive: true });
    await forgetHalfMade(sharedFolder(this.top));
    await git.run(['worktree', 'add', '--quiet', ...start]);
    await (await FleetGit.open(room, {}, WHOLE)).fillLargeFiles();
  }

  /** Builds the folder of links beside the room and moves it in when it is complete. `isWorked`: somebody will run programs in this room. */
  private async lend(link: string, room: string, draft: string, isWorked: boolean): Promise<void> {
    const target = path.join(room, link);
    if (existsSync(target) || await crossesLink(room, link)) return;
    await rm(draft, REMOVE);
    await borrow(path.join(this.top, link), draft, this.top, room, isWorked ? undefined : false);
    await mkdir(path.dirname(target), { recursive: true });
    await patiently(() => rename(draft, target));
  }
}

/**
 * The node_modules folders that rooms can borrow: beside a committed package.json, installed, and ignored by git.
 * One that git does not ignore would end up in every commit.
 */
export async function installedPackages(git: FleetGit, commit: string): Promise<string[]> {
  const files = await git.names(['ls-tree', '-r', '-z', '--name-only', commit]);
  const found = files.filter(file => path.posix.basename(file) === 'package.json')
    .map(file => path.posix.join(path.posix.dirname(file), MODULES))
    .filter(folder => existsSync(path.join(git.folder, folder)));
  return git.ignored(found);
}

/**
 * A real folder full of links into the packages of the person. A program that empties it only removes links, and git
 * sees a folder on every system. Links that lead back into the repository (workspace packages) are turned to the room:
 * they are code that the agents change.
 *
 * A generator, such as the one of Prisma, writes code for this very project between the packages. Where there is such a
 * folder the packages are copied, or running it here would change the code that the person works with. The same rules
 * stand in receipt/src/setup.mjs. `copied` says it at once, without a look.
 */
async function borrow(source: string, target: string, top: string, room: string, copied?: boolean): Promise<void> {
  await mkdir(target, { recursive: true });
  const entries = (await readdir(source, { withFileTypes: true })).filter(({ name }) => !MEMORY.includes(name));
  const asCopy = copied ?? entries.some(entry => entry.name.startsWith('.') && !entry.isFile() && entry.name !== '.bin' && !STORES.includes(entry.name));
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.name.startsWith('@') && !entry.isSymbolicLink()) { await borrow(from, to, top, room, asCopy); continue; }
    const real = await realpath(from).catch(() => null);
    if (!real) continue; // a link into nowhere
    if (!(await stat(real)).isDirectory()) { await copyFile(real, to); continue; }
    const inside = path.relative(top, real);
    const ours = entry.isSymbolicLink() && !inside.startsWith('..') && !path.isAbsolute(inside) && !inside.split(path.sep).includes(MODULES);
    // One that is a link already leads into a store, and would not find what it needs outside of it.
    if (asCopy && !entry.isSymbolicLink() && !STORES.includes(entry.name)) { await cp(real, to, { recursive: true, verbatimSymlinks: true }); continue; }
    await symlink(ours ? path.join(room, inside) : real, to, 'junction');
  }
}

/**
 * A git that is killed while it makes a worktree can leave a record without its text, and then no git works in this
 * repository any more. A git that is at work writes the text at once.
 */
async function forgetHalfMade(shared: string): Promise<void> {
  const all = path.join(shared, 'worktrees');
  for (const name of await readdir(all).catch(() => [])) {
    const text = await lstat(path.join(all, name, 'commondir')).catch(() => null);
    if (text?.size === 0 && Date.now() - text.mtimeMs > 1_000) await rm(path.join(all, name), REMOVE);
  }
}

/** Deletes these files. Most programs let go of one after a moment. Gives back those that are still there. */
export async function clearAway(top: string, files: readonly string[]): Promise<string[]> {
  let left = [...files];
  for (let time = 0; ; time++) {
    const there = await Promise.all(left.map(name => isFile(path.join(top, name))));
    left = left.filter((_, index) => there[index]);
    if (!left.length || time === 8) return left;
    if (time) await delay(250);
    // Like git, which leaves no empty folder behind.
    for (const name of left) await rm(path.join(top, name), { force: true }).then(() => rmdir(path.join(top, path.dirname(name)))).catch(() => undefined);
  }
}

/** Whatever stands in the file .git of the room now, it leads to this record again. */
async function pointTo(room: string, record: string): Promise<void> {
  const file = path.join(room, '.git');
  const text = `gitdir: ${record.replaceAll('\\', '/')}\n`;
  if (await readFile(file, 'utf8').catch(() => null) === text) return;
  await rm(file, REMOVE);
  await writeFile(file, text);
}

/** The name of the record that the file .git in the room tells, if there is one. */
function hintOf(room: string): string | null {
  try { return path.basename(gitFolder(room)); } catch { return null; }
}

/** A folder that is there itself. A link to one is none. */
async function isFolder(name: string): Promise<boolean> {
  return (await lstat(name).catch(() => null))?.isDirectory() ?? false;
}

async function isFile(name: string): Promise<boolean> {
  return (await lstat(name).catch(() => null))?.isFile() ?? false;
}

/** Whether a folder on the way from the room to this path is a link. What lies behind it is not in the room. */
async function crossesLink(room: string, name: string): Promise<boolean> {
  for (let at = path.dirname(name); at !== '.'; at = path.dirname(at)) {
    if ((await lstat(path.join(room, at)).catch(() => null))?.isSymbolicLink()) return true;
  }
  return false;
}

interface Oddities { links: string[]; names: string[] }

/**
 * What git on Windows takes the wrong way. A junction is an ordinary folder for it: it commits what lies behind it, and a
 * merge writes there, with the rights of the person. And it gives up on names such as aux.ts, which other programs may
 * use today. On other systems there is nothing to find: git knows their links, stores them and never follows them.
 * The walk does not follow links either. The packages that we lent are left out; links are all they are.
 */
async function oddities(room: string, packages: readonly string[]): Promise<Oddities> {
  const links: string[] = [];
  const names: string[] = [];
  const look = async (folder: string, refused: boolean): Promise<void> => {
    // What we cannot open, git cannot open either.
    const entries = await readdir(path.join(room, folder), { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.map(async entry => {
      const name = path.posix.join(folder, entry.name);
      const odd = refused || unsafeWindowsSegment(entry.name) !== undefined;
      if (entry.isSymbolicLink()) { if (!await storedAsLink(path.join(room, name))) links.push(name); }
      else if (!entry.isDirectory()) { if (odd) names.push(name); }
      else if (!packages.includes(name)) await look(name, odd);
    }));
  };
  if (process.platform === 'win32') await look('', false);
  return { links: links.sort(), names: names.sort() };
}

/** Removes the empty files among these. "> nul" leaves one behind, and an author without a tool that deletes can only empty its file. */
async function withoutEmpty(room: string, names: readonly string[]): Promise<string[]> {
  const full: string[] = [];
  for (const name of names) {
    const file = path.join(room, name);
    if ((await lstat(file)).size) full.push(name);
    else await rm(file);
  }
  return full;
}

/** Windows has links that git knows as such. Node does not tell them from junctions, but only they can have a relative target. */
async function storedAsLink(link: string): Promise<boolean> {
  const target = await readlink(link).catch(() => null);
  return target !== null && !path.isAbsolute(target);
}

/** One name for all spellings that lead to the same file here. */
export const plain = (name: string): string => name.normalize('NFC').toLowerCase();

/** "a/b/c.ts" is found under "a", "a/b" and its own name. */
const withFolders = (file: string): string[] => plain(file).split('/').map((_, index, parts) => parts.slice(0, index + 1).join('/'));

/** Git in a room of ours. Nothing else works there now, so a lock can only be left from a git that was killed. */
export async function enter(room: string): Promise<FleetGit> {
  for (const lock of ['index.lock', 'HEAD.lock']) await rm(path.join(gitFolder(room), lock), { force: true });
  // Settings of a worktree can name another folder to work in.
  return FleetGit.open(room, { GIT_WORK_TREE: room }, WHOLE);
}

async function patiently<T>(work: () => Promise<T>): Promise<T> {
  for (let left = 20; ; left--) {
    try { return await work(); } catch (error) {
      if (!left || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(100);
    }
  }
}
