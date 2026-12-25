/**
 * Git for the fleet. adapters/git.ts already keeps hooks and filters of a repository from running; the fleet also
 * merges, so the merge programs of a repository have to stay out as well.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gitText, openGit, runGit, type GitCommand, type GitResult, type GitRun } from '../adapters/git.js';
import { unsafeWindowsSegment } from '../chat/private-paths.js';
import { myTurn } from './my-turn.js';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'ApexCluster fleet', GIT_AUTHOR_EMAIL: 'fleet@localhost',
  GIT_COMMITTER_NAME: 'ApexCluster fleet', GIT_COMMITTER_EMAIL: 'fleet@localhost',
};
/** Writing out a large project takes minutes; reading a state never does, but the same limit does no harm. */
const TIMEOUT_MS = 10 * 60_000;
const NO_COMMIT = '0'.repeat(40);
const SETTINGS: readonly Setting[] = [
  ['core.longpaths', 'true'],
  ['core.quotePath', 'false'],
  // Models write mixed line endings. That is no reason to refuse their work.
  ['core.safecrlf', 'false'],
  ['merge.conflictStyle', 'diff3'],
  ['merge.verifySignatures', 'false'],
  ['rerere.enabled', 'false'],
];
/** What the other side is called in the marks of a conflict: the last word of refs/heads/flt/<mission>/trunk. */
const OTHER_SIDE = 'trunk';
/**
 * Git's own three-way merge, for every file whose attributes ask for a program from the settings. Switching the program
 * off is not enough: git would then keep our side and leave no marks in the file.
 */
const PLAIN_MERGE = `git merge-file --marker-size=%L -L HEAD -L base -L ${OTHER_SIDE} %A %O %B`;

type Options = Omit<GitRun, 'cwd'>;
type Setting = readonly [key: string, value: string];
export type Merge = { tree: string; conflicts: null } | { tree: null; conflicts: string[] };

const separate = (text: string): string[] => text.split('\0').filter(Boolean);

/**
 * Git in one folder. Open it anew for every piece of work and in the folder where the work happens: agents can change
 * the settings of the repository between two steps, and a worktree can have settings of its own.
 */
export class FleetGit {
  private constructor(private readonly command: GitCommand, readonly folder: string) {}

  /** `steer`: variables that tell git where to work, for a folder in which the settings could say something else. `more`: settings for this folder. */
  static async open(folder: string, steer: NodeJS.ProcessEnv = {}, more: readonly Setting[] = []): Promise<FleetGit> {
    await myTurn();
    const command = await openGit(folder, { env: { ...IDENTITY, ...steer } });
    await myTurn();
    const names = separate(await gitText(command, ['config', '--list', '--name-only', '-z'], { cwd: folder }));
    const programs = new Set(names.flatMap(name => /^merge\.(.+)\.[^.]+$/s.exec(name)?.[1] ?? []));
    const settings = [...SETTINGS, ...more, ...[...programs].map(name => [`merge.${name}.driver`, PLAIN_MERGE] as const)];
    const first = Number(command.env.GIT_CONFIG_COUNT);
    const env: NodeJS.ProcessEnv = { ...command.env, GIT_CONFIG_COUNT: String(first + settings.length) };
    settings.forEach(([key, value], index) => {
      env[`GIT_CONFIG_KEY_${first + index}`] = key;
      env[`GIT_CONFIG_VALUE_${first + index}`] = value;
    });
    return new FleetGit({ ...command, env }, folder);
  }

  async run(args: readonly string[], options: Options = {}): Promise<GitResult> {
    await myTurn();
    return runGit(this.command, args, { timeoutMs: TIMEOUT_MS, ...options, cwd: this.folder });
  }

  async text(args: readonly string[], options?: Options): Promise<string> {
    return (await this.run(args, options)).stdout.toString('utf8');
  }

  /** The output of a command that answers with one value. */
  async value(args: readonly string[], options?: Options): Promise<string> {
    return (await this.text(args, options)).trim();
  }

  /** The output of a command with -z. */
  async names(args: readonly string[], options?: Options): Promise<string[]> {
    return separate(await this.text(args, options));
  }

  /** For questions that git answers with its exit code. */
  async holds(args: readonly string[]): Promise<boolean> {
    return (await this.run(args, { ok: [0, 1] })).code === 0;
  }

  /** Those of the paths that git ignores. One with files of the project in it is never among them. */
  async ignored(paths: readonly string[]): Promise<string[]> {
    if (!paths.length) return [];
    return this.names(['check-ignore', '-z', '--stdin'], { ok: [0, 1], input: paths.map(name => `${name}\0`).join('') });
  }

  /** The branch that this folder is on, or null. Git itself writes heads/v2 as soon as there is also a tag v2. */
  async branch(): Promise<string | null> {
    return (await this.value(['symbolic-ref', '--quiet', 'HEAD'], { ok: [0, 1] })).replace(/^refs\/heads\//, '') || null;
  }

  async commitOf(ref: string): Promise<string | null> {
    const found = await this.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { ok: [0, 1, 128] });
    return found.code ? null : found.stdout.toString('utf8').trim();
  }

  /** Moves a ref from the commit we know to the next one. false: somebody else moved it. `from` null: it must not exist yet. */
  async moveRef(ref: string, to: string, from: string | null, why: string): Promise<boolean> {
    const moved = await this.run(['update-ref', '--create-reflog', '-m', why, ref, to, from ?? NO_COMMIT], { ok: [0, 1, 128] });
    if (moved.code === 0) return true;
    if (await this.commitOf(ref) !== from) return false;
    throw new Error(moved.stderr.trim());
  }

  /**
   * Merges without a checkout. With `base` only the difference from there to `theirs` is brought in, file by file: git
   * takes two files that look alike for one that was renamed, and would then change the file of somebody else. Before
   * version 2.50 git does so whatever the setting says, so what came out is looked at as well.
   */
  async mergeTree(ours: string, theirs: string, base?: string): Promise<Merge> {
    const run = await this.run([...(base ? ['-c', 'merge.renames=false'] : []), 'merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', ...(base ? [`--merge-base=${base}`] : []), ours, theirs], { ok: [0, 1] });
    const [tree = '', ...files] = separate(run.stdout.toString('utf8'));
    if (run.code === 1) return { tree: null, conflicts: files };
    if (!base) return { tree, conflicts: null };
    const [asked, done] = await Promise.all([this.changedFiles(base, theirs), this.changedFiles(ours, tree)]);
    return done.every(name => asked.includes(name)) ? { tree, conflicts: null } : { tree: null, conflicts: asked.filter(name => !done.includes(name)) };
  }

  /** Between two commits or two trees. */
  changedFiles(from: string, to: string): Promise<string[]> {
    return this.names(['diff-tree', '-r', '-z', '--name-only', '--no-renames', from, to]);
  }

  /** What a branch adds to the trunk, whatever has landed there since it began. */
  async ownChange(trunk: string, commit: string): Promise<{ base: string; files: string[] }> {
    const base = await this.value(['merge-base', trunk, commit]);
    return { base, files: await this.changedFiles(base, commit) };
  }

  /** Everything in a tree. The mode tells links (120000) and repositories inside the repository (160000) from files. */
  async entries(tree: string): Promise<{ mode: string; name: string }[]> {
    return (await this.names(['ls-tree', '-r', '-z', tree])).map(line => ({ mode: line.slice(0, 6), name: line.slice(line.indexOf('\t') + 1) }));
  }

  /** Files of a tree in which the marks of a merge with the trunk still stand. */
  async unresolved(tree: string): Promise<string[]> {
    const found = await this.names(['grep', '-l', '-z', '-I', '-E', `^>>>>>>> ([^ ]+/)?${OTHER_SIDE}`, tree], { ok: [0, 1] });
    return found.map(name => name.slice(tree.length + 1));
  }

  /** Folders in which this branch (a full ref) is checked out. Git also remembers those that somebody has deleted. */
  async checkoutsOf(ref: string): Promise<string[]> {
    const checkouts = (await this.text(['worktree', 'list', '--porcelain', '-z'])).split('\0\0').map(entry => entry.split('\0'));
    return checkouts.filter(lines => lines.includes(`branch ${ref}`)).map(([first = '']) => path.normalize(first.replace(/^worktree /, ''))).filter(folder => existsSync(folder));
  }

  /** Git leaves large files (LFS) as short notes. What this computer already has is filled in; nothing is downloaded. */
  async fillLargeFiles(): Promise<void> {
    if (this.command.skippedFilters.includes('lfs') || !existsSync(path.join(sharedFolder(this.folder), 'lfs', 'objects'))) return;
    await this.run(['lfs', 'checkout'], { ok: [0, 1, 2] });
  }
}

/** Where git keeps HEAD and index of this checkout: the folder .git, or for a worktree the one that the file .git names. */
export function gitFolder(checkout: string): string {
  const own = path.join(checkout, '.git');
  if (statSync(own).isDirectory()) return own;
  const [, at] = /^gitdir: (.+?)\s*$/s.exec(readFileSync(own, 'utf8')) ?? [];
  if (!at) throw new Error(`Not a checkout: ${checkout}`);
  return path.resolve(checkout, at);
}

/** Where the branches and objects are, which all worktrees of a repository share. */
export function sharedFolder(checkout: string): string {
  const own = gitFolder(checkout);
  const pointer = path.join(own, 'commondir');
  return existsSync(pointer) ? path.resolve(own, readFileSync(pointer, 'utf8').trim()) : own;
}

/** The changed names that this computer cannot hold, alone or beside the others of the tree. */
export function impossibleNames(all: readonly string[], changed: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32' && platform !== 'darwin') return [];
  const plain = (name: string) => name.normalize('NFC').toLowerCase();
  const count = new Map<string, number>();
  for (const name of all) count.set(plain(name), (count.get(plain(name)) ?? 0) + 1);
  return changed.filter(name => (count.get(plain(name)) ?? 0) > 1
    || (platform === 'win32' && count.has(plain(name)) && name.split('/').some(part => unsafeWindowsSegment(part))));
}
