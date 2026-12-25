/**
 * The last step, and the only one that touches the files of the person: the branch that they work on moves forward to
 * the trunk of the mission. It moves completely or not at all, and nothing that git has no copy of is written over.
 */
import { lstatSync } from 'node:fs';
import { rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import type { FleetGit } from './git.js';
import { say } from './say.js';
import { clearAway, plain } from './slots.js';
import type { Language } from './types.js';

/**
 * commit: the branch stands there now. left: files that had to go and are still in the folder, because another program
 * holds them; git knows nothing of them any more. ahead: it has commits up to this one that the trunk does not have; nothing
 * was touched.
 */
export type Promotion = { commit: string; left?: string[] } | { ahead: string };
export interface PromotionOrder {
  /** The branch the mission began on. null: there was none. */
  branch: string | null;
  /** The commit the mission began on. */
  base: string;
  trunk: string; tip: string;
  language: Language;
}

/** What one file is on both sides, as `git diff-tree` tells it. null: it is not there. */
interface Change { file: string; mode: string; from: string | null; to: string | null }

export async function moveForward(git: FleetGit, { branch, base, trunk, tip, language }: PromotionOrder): Promise<Promotion> {
  const t = (chinese: string, english: string) => say(language, chinese, english);
  const myself = t(`需要时可以自己合并：git merge ${trunk}`, `You can also merge it yourself: git merge ${trunk}`);
  if (!branch) throw new Error(t(`任务开始时，你的文件夹不在任何分支上，所以没有可以前进的分支。${myself}`, `Your folder was on no branch when the mission began, so there is none to move forward. ${myself}`));
  const standing = async () => await git.branch() ?? t('没有分支（游离状态）', 'no branch (detached)');
  const assertStanding = async () => {
    const now = await standing();
    if (now !== branch) throw new Error(t(`任务是从分支 ${branch} 开始的，你的文件夹现在在：${now}。请先切换回去。${myself}`, `The mission began on the branch ${branch}, and your folder is now on: ${now}. Switch back first. ${myself}`));
  };

  await assertStanding();
  const edited = (await git.names(['status', '--porcelain', '--untracked-files=no', '--no-renames', '-z'])).map(line => line.slice(3));
  if (edited.length) {
    throw new Error(t(`你的文件夹里有 ${edited.length} 个没有提交的文件：${few(edited)}。请先提交它们，再按一次。`,
      `Your folder has ${edited.length} uncommitted files: ${few(edited)}. Commit them first, then press again.`));
  }
  const head = (await git.commitOf('HEAD'))!;
  if (await git.holds(['merge-base', '--is-ancestor', tip, head])) return { commit: tip };
  // The trunk was built on them. Whoever has thrown them out would get them back with the work of the mission.
  const gone = await git.holds(['merge-base', '--is-ancestor', base, head]) ? []
    : await git.names(['log', '-z', '--format=%h %s', '--cherry-pick', '--right-only', '--no-merges', `${head}...${base}`]);
  if (gone.length) {
    throw new Error(t(`任务开始时，${branch} 上有这些提交，现在没有了：${few(gone)}。任务的分支是在它们之上做的，合进来会把它们一起带回来，所以没有合并。只要任务的改动，可以运行：git cherry-pick ${base.slice(0, 12)}..${trunk}`,
      `When the mission began, ${branch} had these commits, and now it does not: ${few(gone)}. The branch of the mission stands on them, so they would come back with it, and nothing was merged. If you want only the changes of the mission, run: git cherry-pick ${base.slice(0, 12)}..${trunk}`));
  }
  if (!await git.holds(['merge-base', '--is-ancestor', head, tip])) return { ahead: head };

  const changes = await changesBetween(git, head, tip);
  const fresh = notThere(git.folder, changes);
  // The questions above took a moment, and a branch is switched in less.
  await assertStanding();
  // Git counts what it ignores as worth nothing. For the person it can be the only copy of their settings or notes.
  const merge = await git.run(['-c', `branch.${branch}.mergeOptions=`, 'merge', '--ff-only', '--no-overwrite-ignore', '--no-verify', '--no-autostash', '--quiet', tip], { ok: [0, 1, 2, 128] });
  if (merge.code) {
    const left = await putBack(git, changes, fresh);
    const reason = merge.stderr.trim();
    throw new Error(left.length
      ? t(`git 做到一半停下了，分支没有动，但这些文件没能恢复原样：${few(left)}。原因：${reason}`, `Git stopped half way. The branch has not moved, but these files could not be put back as they were: ${few(left)}. The reason: ${reason}`)
      : t(`git 没有执行，你的文件没有变化：${reason}`, `Git did not do it, and your files are as they were: ${reason}`));
  }
  if (await git.commitOf(`refs/heads/${branch}`) !== tip) {
    const now = await standing();
    throw new Error(t(`分支 ${branch} 没有前进到 ${trunk}。你的文件夹现在在：${now}，可能刚好在这时切换了分支，前进的是那一个。请用 git status 看一下，切换回 ${branch}，再按一次。`,
      `The branch ${branch} has not moved to ${trunk}. Your folder is now on: ${now}. It was probably switched at this very moment, and that branch moved instead. Look at git status, switch back to ${branch}, then press again.`));
  }
  await git.fillLargeFiles();
  const left = await heldFiles(git, changes.filter(({ to }) => to === null), tip);
  return { commit: tip, ...(left.length ? { left } : {}) };
}

const few = (files: string[]): string => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ' …' : ''}`;

/** Git calls it done although a file that had to go could not be deleted. What is not the old text any more was written by somebody just now, and stays. */
async function heldFiles(git: FleetGit, gone: Change[], tip: string): Promise<string[]> {
  const there = gone.filter(({ file }) => kindOf(git.folder, file) === 'file');
  if (!there.length) return [];
  // Only the case of a name has changed: then it is the new file that is found under the old name.
  const names = new Set((await git.names(['ls-tree', '-r', '-z', '--name-only', tip])).map(plain));
  const old = await holding(git, there.filter(({ file }) => !names.has(plain(file))), 'from');
  return clearAway(git.folder, old.map(({ file }) => file));
}

/** Repositories inside the repository are left out: git does not write into them here. */
async function changesBetween(git: FleetGit, head: string, tip: string): Promise<Change[]> {
  const fields = await git.names(['diff-tree', '-r', '-z', '--raw', '--no-renames', head, tip]);
  const changes: Change[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [mode = '', newMode, from = '', to = ''] = fields[at]!.slice(1).split(' ');
    if (mode === '160000' || newMode === '160000') continue;
    const known = (id: string) => /^0+$/.test(id) ? null : id;
    changes.push({ file: fields[at + 1]!, mode, from: known(from), to: known(to) });
  }
  return changes;
}

/** New files of the trunk, and the folders they need, as far as they do not stand there yet. The deepest folder comes first. */
function notThere(top: string, changes: Change[]): { files: Set<string>; folders: string[] } {
  const added = changes.filter(change => change.from === null).map(change => change.file);
  const folders = new Set<string>();
  for (const file of added) for (let folder = path.posix.dirname(file); folder !== '.'; folder = path.posix.dirname(folder)) folders.add(folder);
  return {
    files: new Set(added.filter(file => kindOf(top, file) !== 'file')),
    folders: [...folders].filter(folder => kindOf(top, folder) !== 'folder').sort((a, b) => b.length - a.length),
  };
}

/** A link counts as a file. null: nothing stands there. */
function kindOf(top: string, name: string): 'file' | 'folder' | null {
  try { return lstatSync(path.join(top, name)).isDirectory() ? 'folder' : 'file'; } catch { return null; }
}

/**
 * Undoes what git wrote before it gave up, for example at a file that another program holds open. Everything was
 * committed a moment before, so a file that holds what the trunk has, or is gone, is the work of git. Anything else was
 * written by somebody else just now and stays. Gives back the names that are still not as they were.
 */
async function putBack(git: FleetGit, changes: Change[], fresh: ReturnType<typeof notThere>): Promise<string[]> {
  const { folder } = git;
  const staged = new Set(await git.names(['diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD', '--']));
  const moved = changes.filter(({ file }) => staged.has(file)).sort((a, b) => Number(a.from !== null) - Number(b.from !== null));
  if (moved.length) {
    const lines = moved.map(({ file, mode, from }) => `${from ? `${mode} ${from}` : `0 ${'0'.repeat(40)}`}\t${file}\0`);
    await git.run(['update-index', '--replace', '-z', '--index-info'], { input: lines.join('') });
  }

  const changed = async (): Promise<Change[]> => {
    const known = new Set(await git.names(['diff', '--name-only', '--no-renames', '-z']));
    return changes.filter(({ file, from }) => from ? known.has(file) : fresh.files.has(file) && kindOf(folder, file) === 'file');
  };
  const first = await changed();
  if (!first.length) return [];
  const written = await holding(git, first, 'to');
  for (const { file } of written.filter(change => !change.from)) await rm(path.join(folder, file), { force: true }).catch(() => undefined);
  for (const made of fresh.folders) await rmdir(path.join(folder, made)).catch(() => undefined); // somebody else has put something there
  // Git would delete a folder that stands in the way, with everything in it.
  const back = first.filter(change => change.from && (written.includes(change) || kindOf(folder, change.file) === null));
  await git.run(['checkout-index', '--force', '--index', '--quiet', '-z', '--stdin'], { input: back.map(({ file }) => `${file}\0`).join(''), ok: [0, 1, 128] });
  await git.fillLargeFiles();
  return (await changed()).map(({ file }) => file);
}

/** Those that now hold exactly what stood there before (`from`), or what the trunk has there (`to`). */
async function holding(git: FleetGit, changes: Change[], side: 'from' | 'to'): Promise<Change[]> {
  // Git takes one name in a line here. A name with a line break is left to the person.
  const files = changes.filter(change => change[side] && !change.file.includes('\n') && kindOf(git.folder, change.file) === 'file');
  const ids = (await git.text(['hash-object', '--stdin-paths'], { input: files.map(({ file }) => `${file}\n`).join(''), ok: [0, 128] })).split('\n');
  return files.filter((change, index) => ids[index] === change[side]);
}
