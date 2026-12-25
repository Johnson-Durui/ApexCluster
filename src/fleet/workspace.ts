/**
 * The files of one mission. The person's own checkout is read and, by promote(), moved forward; everything else happens
 * in worktrees of our own under <root>/<mission>, on branches under flt/<mission>/:
 *
 *   trunk            the state that verified work has reached; only lane.ts moves it
 *   a12              folder and branch of the writer a12
 *   read-1, read-2   what readers see; one is brought up to date while the other is still being read
 *   lane/<project>   where a merged tree is written out before the checks
 *
 * Without git, or before the first commit, there is nothing to compare and nothing to go back to: agents read the
 * folder itself, and nobody writes.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { usualChecks } from '../../receipt/src/setup.mjs';
import { openRepository } from '../adapters/git.js';
import { writeFileAtomicSync } from '../core/files.js';
import type { FleetWorkspace, Landing } from './contracts.js';
import { FleetGit, sharedFolder } from './git.js';
import { Gate } from './heavy.js';
import { Lane, localName, receiptPage, type FleetReceipts } from './lane.js';
import { say } from './say.js';
import { enter, installedPackages, Rooms } from './slots.js';
import type { Language, WorkspaceInfo } from './types.js';

export type { FleetReceipts } from './lane.js';

export interface FleetWorkspaceDeps {
  missionId: string;
  /** Holds the folders of all missions. Keep it short: Windows stops at 260 characters. */
  root: string;
  source: { id: string; label: string; path: string };
  receipts: FleetReceipts;
  checks: string[];
  language: Language;
  heavy: Gate;
}

/** Where a mission begins. base null: the folder is no repository, or nothing in it has been committed. */
interface Start { top: string; inside: string; branch: string | null; base: string | null }
interface Ready { rooms: Rooms; lane: Lane; top: string; inside: string }
/** Kept beside the rooms: after a restart nothing else tells where the mission began. */
interface Origin { base: string; branch: string | null }
interface ReadingRoom { name: string; commit: string | null; readers: number }

const PATCH_BYTES = 256 * 1024;
const MISSION_ID = /^[A-Za-z0-9][\w-]{0,63}$/;
const AGENT_ID = /^[a-z]\d{1,6}$/;
/** merge-tree with --merge-base */
const GIT_NEEDED = [2, 40] as const;

export const createFleetWorkspace = (deps: FleetWorkspaceDeps): FleetWorkspace => new Workspace(deps);

/** What a mission would find in this folder. */
export async function describeSource(folder: string): Promise<{ git: boolean; branch: string | null; base: string | null; uncommitted: number; checks: string[] }> {
  const start = await startOf(folder);
  if (!start) return { git: false, branch: null, base: null, uncommitted: 0, checks: [] };
  const git = await FleetGit.open(start.top);
  const uncommitted = (await git.names(['status', '--porcelain', '--no-renames', '-z', '--', start.inside || '.'])).length;
  return { git: true, branch: start.branch, base: start.base, uncommitted, checks: usualChecks(path.join(start.top, start.inside), start.top) };
}

async function startOf(folder: string): Promise<Start | null> {
  const repository = await openRepository(folder);
  if (!repository) return null;
  const top = realpathSync.native(repository.top);
  const inside = repository.prefix.replace(/\/$/, '');
  const git = await FleetGit.open(top);
  const branch = await git.value(['symbolic-ref', '--quiet', '--short', 'HEAD'], { ok: [0, 1] }) || null;
  // A folder that the commit does not know, for example an ignored one, would be missing in every worktree.
  const known = await git.run(['rev-parse', '--verify', '--quiet', `HEAD:${inside}`], { ok: [0, 1, 128] });
  return { top, inside, branch, base: known.code ? null : await git.commitOf('HEAD') };
}

/** Its last part stands on every receipt as the name of the project. */
const laneRoom = (top: string): string => `lane/${path.basename(top)}`;

class Workspace implements FleetWorkspace {
  info: WorkspaceInfo;
  private ready: Ready | null = null;
  /** The lane takes nothing more. The rooms may still be there, so that agents can hand in and leave. */
  private closed = false;
  private readonly slots = new Map<string, Promise<string>>();
  private readonly reads: ReadingRoom[] = ['read-1', 'read-2'].map(name => ({ name, commit: null, readers: 0 }));
  private newest: ReadingRoom | null = null;
  /** One at a time opens or closes the rooms, or chooses and refreshes one for readers. After that they all read together. */
  private readonly door = new Gate(1);

  constructor(private readonly deps: FleetWorkspaceDeps) {
    if (!MISSION_ID.test(deps.missionId)) throw new Error(`Not usable in the name of a branch: ${deps.missionId}`);
    const { id, label, path: folder } = deps.source;
    this.info = { id, label, path: folder, base: null, branch: null, trunk: null, tip: null };
  }

  prepare(): Promise<WorkspaceInfo> {
    return this.door.run(async () => this.ready && !this.closed ? this.info : this.open());
  }

  private async open(): Promise<WorkspaceInfo> {
    const start = await startOf(this.deps.source.path);
    const earlier = this.origin();
    if (!start?.base) {
      if (earlier) throw new Error(this.say(`找不到 ${this.info.path} 的 Git 仓库了。`, `The git repository of ${this.info.path} is not there any more.`));
      return this.info;
    }
    const git = await FleetGit.open(start.top);
    await this.assertVersion(git);
    const { base, branch } = earlier ?? { base: start.base, branch: start.branch };
    const trunk = this.branch('trunk');
    const tip = await this.openTrunk(git, { base, branch }, earlier !== null);
    this.info = { ...this.info, base, branch, trunk, tip };

    const rooms = new Rooms(this.home, start.top, await installedPackages(git, base));
    const lane = new Lane({
      missionId: this.deps.missionId, rooms, room: laneRoom(start.top), trunk: `refs/heads/${trunk}`, base, inside: start.inside,
      checks: this.deps.checks, language: this.deps.language, receipts: this.deps.receipts, heavy: this.deps.heavy,
      landed: commit => { this.info = { ...this.info, tip: commit }; },
    });
    this.ready = { rooms, lane, top: start.top, inside: start.inside };
    this.closed = false;
    return this.info;
  }

  async reading(): Promise<{ folder: string; commit: string; release(): void }> {
    if (this.info.base === null) return { folder: this.info.path, commit: '', release: () => undefined };
    const { folder, room } = await this.door.run(async () => {
      const { rooms, inside } = this.writable();
      const fresh = await this.freshRoom(rooms);
      return { folder: path.join(rooms.folder(fresh.name), inside), room: fresh };
    });
    let reading = true;
    return {
      folder, commit: room.commit!,
      release: () => { if (reading) room.readers--; reading = false; },
    };
  }

  async slot(agentId: string): Promise<{ folder: string; branch: string }> {
    const { rooms, inside } = this.writable();
    if (!AGENT_ID.test(agentId)) throw new Error(`Not usable as the name of a folder: ${agentId}`);
    const branch = this.branch(agentId);
    let room = this.slots.get(agentId);
    if (!room) {
      room = rooms.open(agentId, this.info.tip!, branch);
      this.slots.set(agentId, room);
      room.catch(() => this.slots.delete(agentId));
    }
    return { folder: path.join(await room, inside), branch };
  }

  async checkpoint(agentId: string, title: string): Promise<{ commit: string; files: string[]; patch: string } | null> {
    const { rooms, inside } = this.writable();
    const room = await this.room(agentId);
    const commit = await rooms.commit(room, this.branch(agentId), title);
    const git = await FleetGit.open(room);
    const { base, files } = await git.ownChange(this.trunkRef, commit);
    if (!files.length) return null;
    const patch = await git.run(['diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '-M', base, commit], { maxBytes: PATCH_BYTES, allowCut: true });
    const text = patch.stdout.toString('utf8');
    return { commit, files: files.map(file => localName(inside, file)), patch: patch.cut ? `${text}\n${this.say('（补丁太长，后面的部分没有显示。）', '(The patch is too long; the rest is not shown.)')}\n` : text };
  }

  async refresh(agentId: string): Promise<{ state: 'same' | 'clean' | 'conflict'; files: string[] }> {
    const { rooms, inside } = this.writable();
    const { state, files } = await rooms.bringIn(await this.room(agentId), this.branch(agentId), this.trunkRef);
    return { state, files: files.map(file => localName(inside, file)) };
  }

  /** What was left in the folder is committed first. The branch stays while it holds work that has not landed. */
  async drop(agentId: string): Promise<void> {
    if (!this.ready) return;
    const { rooms, top } = this.ready;
    if (rooms.names(AGENT_ID).includes(agentId)) {
      try { await rooms.commit(await this.room(agentId), this.branch(agentId), 'What was left when the agent ended'); } catch { /* a broken folder has nothing to save */ }
      this.slots.delete(agentId);
      await rooms.close(agentId);
    }
    await this.forgetBranch(await FleetGit.open(top), `refs/heads/${this.branch(agentId)}`);
  }

  async land(candidate: Parameters<FleetWorkspace['land']>[0], onTesting: () => void): Promise<Landing> {
    return this.ready ? this.ready.lane.land(candidate, onTesting) : this.noTrunk();
  }

  async takeBack(candidateId: string, commit: string): Promise<Landing> {
    return this.ready ? this.ready.lane.takeBack(candidateId, commit) : this.noTrunk();
  }

  async accept(candidateId: string): Promise<Landing> {
    return this.ready ? this.ready.lane.accept(candidateId) : this.noTrunk();
  }

  async landedSince(commit: string): Promise<{ candidateId: string; takenBack: boolean; landing: Landing }[]> {
    return this.ready ? this.ready.lane.landedSince(commit) : [];
  }

  async promote(): Promise<{ commit: string }> {
    const { top } = this.writable();
    const { branch, trunk } = this.info;
    const git = await FleetGit.open(top);
    const by = this.say(`需要时可以自己合并：git merge ${trunk}`, `You can also merge it yourself: git merge ${trunk}`);
    const tip = await git.commitOf(this.trunkRef);
    if (!tip) throw new Error(this.say(`分支 ${trunk} 不见了。`, `The branch ${trunk} is gone.`));

    const now = await git.value(['symbolic-ref', '--quiet', '--short', 'HEAD'], { ok: [0, 1] }) || null;
    if (!branch) throw new Error(this.say(`任务开始时，你的文件夹不在任何分支上，所以没有可以前进的分支。${by}`, `Your folder was on no branch when the mission began, so there is none to move forward. ${by}`));
    if (now !== branch) {
      const at = now ?? this.say('没有分支（游离状态）', 'no branch (detached)');
      throw new Error(this.say(`任务是从分支 ${branch} 开始的，你的文件夹现在在：${at}。请先切换回去。${by}`, `The mission began on the branch ${branch}, and your folder is now on: ${at}. Switch back first. ${by}`));
    }
    const edited = await git.names(['diff', '--name-only', '-z', 'HEAD']);
    if (edited.length) {
      const names = `${edited.slice(0, 5).join(', ')}${edited.length > 5 ? ' …' : ''}`;
      throw new Error(this.say(`你的文件夹里有 ${edited.length} 个没有提交的文件：${names}。请先提交或收起它们。`, `Your folder has ${edited.length} uncommitted files: ${names}. Commit or stash them first.`));
    }
    if (await git.holds(['merge-base', '--is-ancestor', tip, 'HEAD'])) return { commit: tip };
    if (!await git.holds(['merge-base', '--is-ancestor', 'HEAD', tip])) {
      throw new Error(this.say(`任务期间，分支 ${branch} 上有了新的提交，不能直接前进。${by}`, `The branch ${branch} got commits of its own during the mission, so it cannot simply move forward. ${by}`));
    }
    const merge = await git.run(['merge', '--ff-only', '--no-verify', '--no-autostash', '--quiet', tip], { ok: [0, 1, 2, 128] });
    if (merge.code) throw new Error(this.say(`git 没有执行，你的文件没有变化：${merge.stderr.trim()}`, `Git did not do it, and your files are as they were: ${merge.stderr.trim()}`));
    await git.fillLargeFiles();
    return { commit: tip };
  }

  receipt(receiptId: string): { html: Buffer; name: string } | null {
    return receiptPage(this.deps.receipts, this.deps.missionId, receiptId);
  }

  dispose(remove: boolean): Promise<void> {
    return this.door.run(async () => {
      if (!this.ready) return;
      this.closed = true;
      await this.ready.lane.close();
      if (remove) await this.clearAway(this.ready);
    });
  }

  private async clearAway({ rooms, top }: Ready): Promise<void> {
    const few = new Gate(8);
    // A program that was killed may have removed a folder and not its branch any more.
    const git = await FleetGit.open(top);
    const branches = (await git.text(['for-each-ref', '--format=%(refname:lstrip=4)', `refs/heads/${this.branch('')}`])).split('\n').filter(name => AGENT_ID.test(name));
    await Promise.all([...new Set([...rooms.names(AGENT_ID), ...branches])].map(agentId => few.run(() => this.drop(agentId))));
    for (const name of [...this.reads.map(room => room.name), laneRoom(top)]) await rooms.close(name);
    await rooms.sweep();
    for (const room of this.reads) room.commit = null;
    this.slots.clear();
    this.ready = null;
  }

  /** The room of this commit, or else one that nobody is in. When both are being read, the newer one has to do. */
  private async freshRoom(rooms: Rooms): Promise<ReadingRoom> {
    const tip = this.info.tip!;
    const idle = this.reads.find(room => !room.readers);
    let room = this.reads.find(({ commit }) => commit === tip);
    if (!room && idle) {
      idle.commit = null;
      await rooms.layOut(await enter(await rooms.open(idle.name, tip)), tip);
      idle.commit = tip;
      room = idle;
    }
    room ??= this.newest!;
    this.newest = room;
    room.readers++;
    return room;
  }

  /** The trunk of this mission, made at the first start and found again at every later one. */
  private async openTrunk(git: FleetGit, origin: Origin, again: boolean): Promise<string> {
    // The branch is ours alone, so a lock on it can only be left from a program that was killed.
    await rm(path.join(sharedFolder(git.folder), `${this.trunkRef}.lock`), { force: true });
    const tip = await git.commitOf(this.trunkRef);
    if (tip && again) return tip;
    if (tip) throw new Error(this.say(`分支 ${this.trunkRef} 已经在了，但它从哪里开始的记录不见了。`, `The branch ${this.trunkRef} exists, but the record of where it began is gone.`));
    for (const taken of ['flt', `flt/${this.deps.missionId}`]) {
      if (await git.commitOf(`refs/heads/${taken}`)) throw new Error(this.say(`你的仓库里有一个分支就叫 ${taken}，git 因此不能再建 ${taken}/ 下面的分支。请先给它改名。`, `Your repository has a branch called ${taken}, so git cannot make branches below ${taken}/. Rename it first.`));
    }
    writeFileAtomicSync(this.originFile, JSON.stringify(origin));
    if (!await git.moveRef(this.trunkRef, origin.base, null, 'fleet: open')) throw new Error(`Somebody else made ${this.trunkRef}`);
    return origin.base;
  }

  private async assertVersion(git: FleetGit): Promise<void> {
    const text = await git.value(['version']);
    const [, major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(text) ?? []).map(Number);
    if (major > GIT_NEEDED[0] || (major === GIT_NEEDED[0] && minor >= GIT_NEEDED[1])) return;
    throw new Error(this.say(`集群需要 Git ${GIT_NEEDED.join('.')} 或更新的版本，这里是：${text}。请更新 Git。`, `The fleet needs Git ${GIT_NEEDED.join('.')} or newer; this is ${text}. Please update Git.`));
  }

  /** Landed work is in the trunk, and a branch without changes holds nothing. Anything else the person may still want. */
  private async forgetBranch(git: FleetGit, ref: string): Promise<void> {
    const commit = await git.commitOf(ref);
    if (!commit) return;
    const landed = await git.value(['log', '-1', '--format=%H', '--fixed-strings', `--grep=Fleet-Candidate: ${commit}`, `${this.info.base}..${this.trunkRef}`]);
    if (!landed && (await git.ownChange(this.trunkRef, commit)).files.length) return;
    const gone = await git.run(['update-ref', '-d', ref, commit], { ok: [0, 1, 128] });
    // The end of the mission and the end of the agent may both be at it.
    if (gone.code && await git.commitOf(ref)) throw new Error(gone.stderr.trim());
  }

  private writable(): Ready {
    if (this.ready) return this.ready;
    throw new Error(this.whyNot());
  }

  private whyNot(): string {
    return this.info.base === null
      ? this.say('这个文件夹不是 Git 仓库，或者还没有任何提交：成员可以读，不能改。', 'This folder is not a git repository, or nothing in it has been committed: agents can read it, but not change it.')
      : this.say('这个任务的文件夹已经关闭。', 'The folders of this mission are closed.');
  }

  private noTrunk(): Landing {
    return { state: 'dropped', why: 'error', files: [], commit: null, receiptId: null, verdict: null, detail: this.whyNot() };
  }

  /** The top folder of the writer's worktree; made, or taken over from before a restart, when it is asked for. */
  private async room(agentId: string): Promise<string> {
    await this.slot(agentId);
    return this.slots.get(agentId)!;
  }

  private origin(): Origin | null { return existsSync(this.originFile) ? JSON.parse(readFileSync(this.originFile, 'utf8')) as Origin : null; }
  private get originFile(): string { return path.join(this.home, 'origin.json'); }
  private get home(): string { return path.join(this.deps.root, this.deps.missionId); }
  private branch(name: string): string { return `flt/${this.deps.missionId}/${name}`; }
  private get trunkRef(): string { return `refs/heads/${this.branch('trunk')}`; }
  private say(chinese: string, english: string): string { return say(this.deps.language, chinese, english); }
}
