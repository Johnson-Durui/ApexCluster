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
import { FilesInTheWay, type FleetWorkspace, type Landing } from './contracts.js';
import { FleetGit, sharedFolder } from './git.js';
import { Gate } from './heavy.js';
import { Lane, listed, localName, receiptPage, type FleetReceipts } from './lane.js';
import { moveForward, type Promotion } from './promote.js';
import { say } from './say.js';
import { enter, installedPackages, Rooms } from './slots.js';
import type { Language, WorkspaceInfo } from './types.js';

export type { FleetReceipts } from './lane.js';

export interface FleetWorkspaceDeps {
  missionId: string;
  /** Holds the folders of all missions. Keep it short: Windows stops at 260 characters. */
  root: string;
  /** `tip`: the last commit of the trunk that the log of the mission knows. */
  source: { id: string; label: string; path: string; tip?: string | null };
  receipts: FleetReceipts;
  checks: string[];
  language: Language;
  heavy: Gate;
}

/** Where a mission begins. base null: the folder is no repository, or nothing in it has been committed. */
interface Start { top: string; inside: string; branch: string | null; base: string | null }
interface Ready { rooms: Rooms; lane: Lane; top: string; inside: string }
/** Kept beside the rooms: after a restart nothing else tells where the mission began. `packages`: missing in old ones. */
interface Origin { base: string; branch: string | null; packages?: string[] }
interface ReadingRoom { name: string; commit: string | null; readers: number }
/** The rooms of the readers, and those in which one change can be seen. */
const ROOMS_TO_READ = /^(read|view)-\d+$/;

const PATCH_BYTES = 256 * 1024;
/** Two missions may bring their work into the same folder. The second one begins when the first is through. */
const atTheFolder = new Map<string, Gate>();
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
  const branch = await git.branch();
  // A folder that the commit does not know, for example an ignored one, would be missing in every worktree.
  const known = await git.run(['rev-parse', '--verify', '--quiet', `HEAD:${inside}`], { ok: [0, 1, 128] });
  return { top, inside, branch, base: known.code ? null : await git.commitOf('HEAD') };
}

/** Its last part stands on every receipt as the name of the project. */
const laneRoom = (top: string): string => `lane/${path.basename(top)}`;

class Workspace implements FleetWorkspace {
  info: WorkspaceInfo;
  onBlocked: FleetWorkspace['onBlocked'];
  private ready: Ready | null = null;
  /** The lane takes nothing more. The rooms may still be there, so that agents can hand in and leave. */
  private closed = false;
  private readonly slots = new Map<string, Promise<string>>();
  private readonly reads: ReadingRoom[] = ['read-1', 'read-2'].map(name => ({ name, commit: null, readers: 0 }));
  private readonly views: ReadingRoom[] = [];
  /** So that a room which is given up gets a successor with another name. */
  private made = 2;
  private newest: ReadingRoom | null = null;
  /** Slots that are being cleared away. The end of an agent and the end of the mission may both be at it. */
  private readonly leaving = new Map<string, Promise<void>>();
  /** One at a time opens or closes the rooms, or chooses and refreshes one for readers. After that they all read together. */
  private readonly door = new Gate(1);

  constructor(private readonly deps: FleetWorkspaceDeps) {
    if (!MISSION_ID.test(deps.missionId)) throw new Error(`Not usable in the name of a branch: ${deps.missionId}`);
    const { id, label, path: folder } = deps.source;
    this.info = { id, label, path: folder, base: null, branch: null, trunk: null, tip: null };
  }

  async prepare(): Promise<WorkspaceInfo> {
    const isOpen = () => this.ready !== null && !this.closed;
    // Whoever only wants to know does not wait until a folder for readers is written out.
    return isOpen() ? this.info : this.door.run(async () => isOpen() ? this.info : this.open());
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
    // The person may be on a branch now whose .gitignore says nothing of them. They are the same packages all the same.
    const packages = [...new Set([...earlier?.packages ?? [], ...await installedPackages(git, base)])].filter(folder => existsSync(path.join(start.top, folder)));
    const trunk = this.branch('trunk');
    const tip = await this.openTrunk(git, { base, branch, packages }, earlier !== null);
    this.info = { ...this.info, base, branch, trunk, tip };

    const rooms = new Rooms(this.home, start.top, packages);
    const lane = new Lane({
      missionId: this.deps.missionId, rooms, room: laneRoom(start.top), trunk: `refs/heads/${trunk}`, base, inside: start.inside,
      checks: this.deps.checks, language: this.deps.language, receipts: this.deps.receipts, heavy: this.deps.heavy,
      landed: commit => { this.info = { ...this.info, tip: commit }; },
      blocked: folder => { this.onBlocked?.(folder); },
    });
    this.ready = { rooms, lane, top: start.top, inside: start.inside };
    this.closed = false;
    return this.info;
  }

  async reading(): Promise<{ folder: string; commit: string; release(spoiled?: boolean): void }> {
    if (this.info.base === null) return { folder: this.info.path, commit: '', release: () => undefined };
    const { folder, room } = await this.door.run(async () => {
      const { rooms, inside } = this.writable();
      const fresh = await this.freshRoom(rooms);
      return { folder: path.join(rooms.folder(fresh.name), inside), room: fresh };
    });
    return { folder, commit: room.commit!, release: this.releaseOf(this.reads, room) };
  }

  async viewing(commit: string): Promise<{ folder: string; release(spoiled?: boolean): void }> {
    const { rooms, inside } = this.writable();
    let room = this.views.find(({ readers }) => !readers);
    if (!room) this.views.push(room = { name: `view-${++this.made}`, commit: null, readers: 0 });
    room.readers++;
    const release = this.releaseOf(this.views, room);
    try {
      if (room.commit !== commit) {
        room.commit = null;
        await rooms.layOut(await enter(await rooms.open(room.name, commit)), commit);
        room.commit = commit;
      }
      return { folder: path.join(rooms.folder(room.name), inside), release };
    } catch (error) {
      release();
      throw error;
    }
  }

  /** `spoiled`: a program may still be in there. Nobody gets this room any more. */
  private releaseOf(all: ReadingRoom[], room: ReadingRoom): (spoiled?: boolean) => void {
    let reading = true;
    return spoiled => {
      if (reading) room.readers--;
      reading = false;
      const place = all.indexOf(room);
      if (!spoiled || place < 0) return;
      if (all === this.reads) all[place] = { name: `read-${++this.made}`, commit: null, readers: 0 };
      else all.splice(place, 1);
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
    const { rooms } = this.writable();
    return this.changeOf(await rooms.commit(await this.room(agentId), this.branch(agentId), title).catch(error => { throw this.forAuthor(error); }));
  }

  async changeOf(commit: string): Promise<{ commit: string; files: string[]; patch: string } | null> {
    const { top, inside } = this.writable();
    const git = await FleetGit.open(top);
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

  async startOver(agentId: string): Promise<void> {
    const { rooms } = this.writable();
    await rooms.startOver(await this.room(agentId), this.branch(agentId), this.trunkRef);
  }

  drop(agentId: string): Promise<void> {
    let leaving = this.leaving.get(agentId);
    if (!leaving) {
      leaving = this.leave(agentId).finally(() => this.leaving.delete(agentId));
      this.leaving.set(agentId, leaving);
    }
    return leaving;
  }

  /**
   * What was left in the folder is committed first, and the branch stays while it holds work that has not landed. Files
   * that git could not take are nowhere else, so then the folder stays too.
   */
  private async leave(agentId: string): Promise<void> {
    if (!this.ready) return;
    const { rooms, top } = this.ready;
    if (rooms.names(AGENT_ID).includes(agentId)) {
      // A room that is not complete was half made or half gone. Nobody has worked there since.
      if (this.slots.has(agentId) || await rooms.complete(agentId)) {
        try { await rooms.commit(await this.room(agentId), this.branch(agentId), 'What was left when the agent ended'); } catch (error) { throw this.stillThere(agentId, error as Error); }
      }
      this.slots.delete(agentId);
      await rooms.close(agentId);
    }
    await this.forgetBranch(await FleetGit.open(top), `refs/heads/${this.branch(agentId)}`);
  }

  async land(candidate: Parameters<FleetWorkspace['land']>[0], onTesting: () => void, mayLand?: () => boolean): Promise<Landing> {
    return this.ready ? this.ready.lane.land(candidate, onTesting, mayLand) : this.noTrunk();
  }

  async test(candidate: Parameters<FleetWorkspace['test']>[0], mayLand?: () => boolean): Promise<Landing> {
    return this.ready ? this.ready.lane.test(candidate, mayLand) : this.noTrunk();
  }

  async cancel(candidateId: string): Promise<void> { await this.ready?.lane.cancel(candidateId); }

  async takeBack(candidateId: string, commit: string): Promise<Landing> {
    return this.ready ? this.ready.lane.takeBack(candidateId, commit) : this.noTrunk();
  }

  async accept(candidateId: string): Promise<Landing> {
    return this.ready ? this.ready.lane.accept(candidateId) : this.noTrunk();
  }

  async takeIn(commit: string): Promise<Landing> {
    return this.ready ? this.ready.lane.takeIn(commit) : this.noTrunk();
  }

  async landedSince(commit: string): Promise<{ candidateId: string; takenBack: boolean; landing: Landing }[]> {
    return this.ready ? this.ready.lane.landedSince(commit) : [];
  }

  async promote(): Promise<Promotion> {
    const { top } = this.writable();
    const { branch, trunk } = this.info;
    const git = await FleetGit.open(top);
    const gate = atTheFolder.get(top) ?? new Gate(1);
    atTheFolder.set(top, gate);
    return gate.run(async () => {
      const tip = await git.commitOf(this.trunkRef);
      if (!tip) throw new Error(this.say(`分支 ${trunk} 不见了。`, `The branch ${trunk} is gone.`));
      return moveForward(git, { branch, trunk: trunk!, base: this.info.base!, tip, language: this.deps.language });
    });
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
    const failed = new Map<string, string>();
    await Promise.all([...new Set([...rooms.names(AGENT_ID), ...branches])].map(agentId => few.run(async () => {
      try { await this.drop(agentId); } catch (error) { failed.set(agentId, (error as Error).message); }
    })));
    for (const name of [...rooms.names(ROOMS_TO_READ), laneRoom(top)]) await rooms.close(name);
    await rooms.sweep(new Set(failed.keys()));
    for (const room of [...this.reads, ...this.views]) room.commit = null;
    this.slots.clear();
    this.ready = null;
    if (failed.size) throw new Error([...failed.values()].join('\n'));
  }

  private forAuthor(error: unknown): unknown {
    if (!(error instanceof FilesInTheWay)) return error;
    const { links, names } = error;
    const advice = [
      ...links.length ? [this.say('请去掉这些链接本身，不要动它们指向的内容。需要的文件直接放进项目。', 'Remove the links themselves and leave alone what they lead to. Put files that you need into the project.')] : [],
      ...names.length ? [this.say('请给这些文件换个名字。没有办法删掉旧文件的话，把它清空就行。', 'Give these files other names. If you have no way to delete the old file, make it empty.')] : [],
    ];
    return new FilesInTheWay(links, names, [this.inTheWay(error), ...advice].join('\n'));
  }

  private stillThere(agentId: string, error: Error): Error {
    const folder = this.ready!.rooms.folder(agentId);
    const reason = error instanceof FilesInTheWay ? this.inTheWay(error) : error.message;
    return new Error(this.say(
      `${agentId} 最后写的文件没能存进 git，所以它的文件夹没有删：${folder}\n${reason}\n请从那里拿走你要的内容，然后自己删掉这个文件夹。`,
      `Git could not save the last files of ${agentId}, so its folder was not removed: ${folder}\n${reason}\nTake what you want from there, and delete the folder yourself when you are done.`));
  }

  private inTheWay({ links, names }: FilesInTheWay): string {
    // In quotation marks, because a space at the end is one of the things that git refuses.
    const list = (all: string[]) => listed(all.map(name => `"${localName(this.ready!.inside, name)}"`), this.deps.language);
    return [
      ...links.length ? [this.say(`这些链接通向别处，git 会穿过它们去读写别处的文件：\n${list(links)}`, `These links lead somewhere else, and git would read and write files there:\n${list(links)}`)] : [],
      ...names.length ? [this.say(`Windows 上的 git 存不了这些名字：\n${list(names)}`, `Git on Windows cannot store these names:\n${list(names)}`)] : [],
    ].join('\n');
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

  /**
   * The trunk of this mission, made at the first start and found again at every later one. When somebody has deleted it
   * since, it begins where it ended: at the last commit that the log knows, which git keeps for some weeks.
   */
  private async openTrunk(git: FleetGit, origin: Origin, again: boolean): Promise<string> {
    // The branch is ours alone, so a lock on it can only be left from a program that was killed.
    // Where a branch called flt stands there is no folder for one. That is told below, in words.
    await rm(path.join(sharedFolder(git.folder), `${this.trunkRef}.lock`), { force: true }).catch(error => { if (error.code !== 'ENOTDIR') throw error; });
    const tip = await git.commitOf(this.trunkRef);
    if (tip && again) return tip;
    if (tip) throw new Error(this.say(`分支 ${this.trunkRef} 已经在了，但它从哪里开始的记录不见了。`, `The branch ${this.trunkRef} exists, but the record of where it began is gone.`));
    for (const taken of ['flt', `flt/${this.deps.missionId}`]) {
      if (await git.commitOf(`refs/heads/${taken}`)) throw new Error(this.say(`你的仓库里有一个分支就叫 ${taken}，git 因此不能再建 ${taken}/ 下面的分支。请先给它改名。`, `Your repository has a branch called ${taken}, so git cannot make branches below ${taken}/. Rename it first.`));
    }
    const last = (again && this.deps.source.tip) || origin.base;
    if (!await git.commitOf(last)) {
      throw new Error(this.say(`分支 ${this.branch('trunk')} 被删掉了，它的最后一个提交 ${last.slice(0, 12)} 也已经不在 git 里，所以这个任务不能继续。`,
        `The branch ${this.branch('trunk')} was deleted, and its last commit ${last.slice(0, 12)} is not in git any more, so this mission cannot go on.`));
    }
    writeFileAtomicSync(this.originFile, JSON.stringify(origin));
    if (!await git.moveRef(this.trunkRef, last, null, 'fleet: open')) throw new Error(`Somebody else made ${this.trunkRef}`);
    return last;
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
