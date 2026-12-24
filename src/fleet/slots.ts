/**
 * The folders of one mission: git worktrees of the person's repository, kept in a folder of our own. A writer has one
 * for itself on a branch of its own; the readers and the lane use others that stand on no branch.
 *
 * Every step can be repeated. After a crash a folder is either complete and is used as it is, or it is made again.
 */
import { existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, readdir, realpath, rename, rm, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stageAll } from '../adapters/git.js';
import { FleetGit, gitFolder, impossibleNames } from './git.js';

const MODULES = 'node_modules';
/** Virus scanners, indexers and programs that are just ending hold files for a moment on Windows. */
const REMOVE = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;

export class Rooms {
  /** `packages`: installed node_modules folders of the repository that every room borrows, relative to its top. */
  constructor(readonly home: string, private readonly top: string, readonly packages: readonly string[]) {}

  folder(name: string): string { return path.join(this.home, name); }

  /** The room of this name. One that is there already keeps its files; with a branch, an earlier branch is continued. */
  async open(name: string, commit: string, branch?: string): Promise<string> {
    const room = this.folder(name);
    if (!complete(room)) {
      try {
        await this.make(room, commit, branch);
      } catch {
        // Something of an earlier attempt is in the way, in the folder or in the list of git. A real reason comes up again.
        await this.close(name);
        await this.make(room, commit, branch);
      }
    }
    for (const [index, link] of this.packages.entries()) await this.lend(link, room, `${room}.packages-${index}`);
    return room;
  }

  /** HEAD at the commit, index and files at the tree. Only what git ignores is left from before. */
  async layOut(git: FleetGit, commit: string, tree = commit): Promise<void> {
    await git.run(['update-ref', '--no-deref', 'HEAD', commit]);
    await git.run(['read-tree', '-u', '--reset', tree]);
    await git.run(['clean', '-ffdq', ...this.packages.flatMap(link => ['-e', `/${link}`])]);
    await git.fillLargeFiles();
  }

  /**
   * The program commits for the agent. Whatever the agent did with git itself: the files as they lie there become the
   * newest commit of its own branch, and no other branch is touched.
   */
  async commit(room: string, branch: string, message: string): Promise<string> {
    const git = await enter(room);
    const own = `refs/heads/${branch}`;
    if (await git.value(['symbolic-ref', '--quiet', 'HEAD'], { ok: [0, 1] }) !== own) {
      if (!await git.commitOf(own)) await git.run(['update-ref', own, 'HEAD']);
      await git.run(['symbolic-ref', 'HEAD', own]);
    }
    const except = (await this.exposed(git)).map(link => `:(exclude,literal)${link}`);
    await stageAll(room, (args, input) => args[0] === 'add'
      ? git.text(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: [input ?? '.', ...except].join('\0') })
      : git.text(args, input === undefined ? {} : { input }));
    const changed = !await git.holds(['diff', '--cached', '--quiet']);
    if (changed || existsSync(path.join(gitFolder(room), 'MERGE_HEAD'))) {
      await git.run(['commit', '--quiet', '--no-verify', '--allow-empty-message', '-F', '-'], { input: message });
    }
    return git.value(['rev-parse', 'HEAD']);
  }

  /** Merges the trunk (a full ref) into the branch of the room. On a conflict the marks are in the files, and the next commit ends the merge. */
  async bringIn(room: string, branch: string, trunk: string): Promise<{ state: 'same' | 'clean' | 'conflict'; files: string[] }> {
    const before = await this.commit(room, branch, 'Before the newest state of the trunk came in');
    const git = await enter(room);
    const newest = await git.value(['rev-parse', trunk]);
    if (await git.holds(['merge-base', '--is-ancestor', newest, before])) return { state: 'same', files: [] };
    const { tree } = await git.mergeTree(before, newest);
    if (tree) {
      const names = (await git.entries(tree)).map(({ name }) => name);
      // Guide.md of the trunk would be written over guide.md of the author. The lane has told the author; the other name comes first.
      if (impossibleNames(names, await git.changedFiles(newest, tree)).length) return { state: 'same', files: [] };
    }
    const merge = await git.run(['merge', '--quiet', '--ff', '--no-verify', '-m', 'Bring in the newest state of the trunk', trunk], { ok: [0, 1] });
    await git.fillLargeFiles();
    if (merge.code === 0) return { state: 'clean', files: await git.changedFiles(before, 'HEAD') };
    const files = await git.names(['diff', '--name-only', '--diff-filter=U', '-z']);
    if (!files.length) throw new Error(merge.stderr.trim() || 'git merge ended without a result');
    return { state: 'conflict', files };
  }

  /** false: a program still holds the folder. Its worktree is gone from git, and open() or a later close() clears the rest. */
  async close(name: string): Promise<boolean> {
    const room = this.folder(name);
    // The links go first, so that nothing that deletes the folder can walk through them into the person's packages.
    for (const link of this.packages) await rm(path.join(room, link), REMOVE).catch(() => undefined);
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
  async sweep(): Promise<void> {
    for (const entry of await readdir(this.home, { withFileTypes: true })) {
      if (entry.isDirectory()) await rm(this.folder(entry.name), REMOVE).catch(() => undefined);
    }
  }

  /** Borrowed packages that git would commit now, because somebody has rewritten .gitignore. */
  async exposed(git: FleetGit): Promise<string[]> {
    if (!this.packages.length) return [];
    const ignored = await git.names(['check-ignore', '-z', '--stdin'], { ok: [0, 1], input: this.packages.map(link => `${link}\0`).join('') });
    return this.packages.filter(link => !ignored.includes(link));
  }

  private async make(room: string, commit: string, branch?: string): Promise<void> {
    const git = await FleetGit.open(this.top);
    const start = !branch ? ['--detach', room, commit]
      : await git.commitOf(`refs/heads/${branch}`) ? [room, branch]
        : ['--no-track', '-b', branch, room, commit];
    await mkdir(path.dirname(room), { recursive: true });
    await git.run(['worktree', 'add', '--quiet', ...start]);
    await (await FleetGit.open(room)).fillLargeFiles();
  }

  /** Builds the folder of links beside the room and moves it in when it is complete. */
  private async lend(link: string, room: string, draft: string): Promise<void> {
    const target = path.join(room, link);
    if (existsSync(target)) return;
    await rm(draft, REMOVE);
    await borrow(path.join(this.top, link), draft, this.top, room);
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
  if (!found.length) return [];
  return git.names(['check-ignore', '-z', '--stdin'], { ok: [0, 1], input: found.map(folder => `${folder}\0`).join('') });
}

/**
 * A real folder full of links into the packages of the person. A program that empties it only removes links, and git
 * sees a folder on every system. Links that lead back into the repository (workspace packages) are turned to the room:
 * they are code that the agents change.
 */
async function borrow(source: string, target: string, top: string, room: string): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.name.startsWith('@') && !entry.isSymbolicLink()) { await borrow(from, to, top, room); continue; }
    const real = await realpath(from).catch(() => null);
    if (!real) continue; // a link into nowhere
    if (!(await stat(real)).isDirectory()) { await copyFile(real, to); continue; }
    const inside = path.relative(top, real);
    const ours = entry.isSymbolicLink() && !inside.startsWith('..') && !path.isAbsolute(inside) && !inside.split(path.sep).includes(MODULES);
    await symlink(ours ? path.join(room, inside) : real, to, 'junction');
  }
}

/** Git writes the index last. Without one, the program ended while the worktree was being made. */
function complete(room: string): boolean {
  try { return existsSync(path.join(gitFolder(room), 'index')); } catch { return false; }
}

/** Git in a room of ours. Nothing else works there now, so a lock can only be left from a git that was killed. */
export async function enter(room: string): Promise<FleetGit> {
  await rm(path.join(gitFolder(room), 'index.lock'), { force: true });
  return FleetGit.open(room);
}

async function patiently<T>(work: () => Promise<T>): Promise<T> {
  for (let left = 20; ; left--) {
    try { return await work(); } catch (error) {
      if (!left || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(100);
    }
  }
}
