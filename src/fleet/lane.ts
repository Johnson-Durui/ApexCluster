/**
 * The one way into the trunk of a mission. No agent writes there, only this program, and it takes one change at a time:
 * merge without a checkout, look at the names, write the result out, run the checks on a clean copy of it, commit.
 *
 * The receipt is about exactly the tree that lands. Moving the ref from the commit that was tested to the new one is
 * the last step and the only one that changes anything, so whatever ends the program earlier leaves the trunk alone.
 * Landings are plain commits: git would take a merged branch for done, and work that was taken back could never return.
 * Only what the person has committed on their own branch comes in as a merge, or that branch could never move forward to
 * the trunk.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { installation } from '../../receipt/src/setup.mjs';
import { findings } from '../../receipt/src/slip.mjs';
import { en, zh } from '../../receipt/src/words.mjs';
import { writeFileAtomicSync } from '../core/files.js';
import type { ReceiptDesk, ReceiptOrder } from '../receipts/desk.js';
import type { ReceiptMark, ReceiptRecord } from '../receipts/types.js';
import type { FleetWorkspace, Landing } from './contracts.js';
import { FleetGit, impossibleNames, type Merge } from './git.js';
import { Gate } from './heavy.js';
import { holds } from './order.js';
import { covers } from './policy.js';
import { say } from './say.js';
import { enter, type Rooms } from './slots.js';
import type { Language } from './types.js';

/** What the fleet needs of the receipt desk. All missions share one desk; every change has a drawer of its own there. */
export type FleetReceipts = Pick<ReceiptDesk, 'start' | 'settled' | 'read' | 'page' | 'stop'>;
export type Candidate = Parameters<FleetWorkspace['land']>[0];

export interface LaneSetup {
  missionId: string;
  rooms: Rooms;
  /** The room in which merged trees are written out. The last part of its name stands on the receipts. */
  room: string;
  /** Full ref of the trunk, and the commit it started from. */
  trunk: string; base: string;
  /** The folder of the mission inside the repository, '' for all of it. */
  inside: string;
  checks: readonly string[];
  language: Language;
  receipts: FleetReceipts;
  heavy: Gate;
  landed(commit: string): void;
  /** Called at the door to the trunk, with the folder of the person that keeps it shut or null. See waitAtDoor. */
  blocked(folder: string | null): void;
}

/** One change on its way: the work of an agent, the way back of something that has landed, or commits of the person. */
interface Work {
  id: string; agentId: string;
  /** null: the person made it, who may change everything. */
  paths: string[] | null;
  /** Who it was, for somebody who reads the receipt. An id says nothing there. */
  author?: string;
  title(git: FleetGit): Promise<string>;
  /** The line of the commit message by which it is found again when the program ended right after the landing. */
  origin: string;
  merge(git: FleetGit, tip: string): Promise<Merge>;
  /** Lands as a merge with this commit. */
  joins?: string;
  /** Whether the person lets it through with these open questions on its receipt. */
  accepts(questions: string[]): boolean;
  /** Something may have come up while the checks ran. Asked at the last moment. */
  mayLand?(): boolean;
  /** Printed for it before. Good enough if it is about the same tree on the same trunk. */
  receiptId: string | null;
  priority: boolean;
}
interface Paper { receiptId: string | null; record: ReceiptRecord | null; problem: string | null }
/** receiptId: the receipt whose open questions the person is shown. null: it is held because no receipt could be made. */
interface Held { candidate: Candidate; receiptId: string | null }

const CHECK_MINUTES = 30;
/** Only a person who works on the trunk by hand can move it under the lane. */
const ATTEMPTS = 5;
/** So often the lane looks whether the person has left the trunk again. */
const LOOK_AGAIN_MS = 2_000;
const DETAIL_CHARS = 6_000;
/** The way back of a change has the id of the change with this behind it. */
const BACK = '-back';
const RECEIPT_ID = /^([\w-]{1,80})-(\d{8}T\d{6}-[0-9a-f]{6})$/;
const LOCK_FILE = /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/;

export class Lane {
  private readonly queue = new Gate(1);
  private running: { drawer: string; id: string } | null = null;
  private closing = false;
  private giveUp: () => void = () => undefined;
  private readonly givenUp = new Promise<void>(resolve => { this.giveUp = resolve; });

  constructor(private readonly setup: LaneSetup) {}

  land(candidate: Candidate, onTesting: () => void, mayLand = () => true): Promise<Landing> {
    return this.queue.run(() => this.bringCandidate(candidate, onTesting, { mayLand }), candidate.priority);
  }

  /**
   * The candidate as it was handed in. When the trunk has not moved since, its receipt still counts; otherwise the checks
   * run again. The person has said yes to the questions that were shown, so a new one holds it again.
   */
  accept(candidateId: string): Promise<Landing> {
    return this.queue.run(async () => {
      const held = this.held()[candidateId];
      if (!held) return this.result('dropped', 'error', { detail: this.say('这个改动没有在等待决定。', 'This change is not waiting for a decision.') });
      const shown = this.paper(held.receiptId)?.record;
      const known = shown ? questionsOf(shown) : [];
      // Without a receipt there were no questions that the person could have accepted. The next one may still bring some.
      return this.bringCandidate(held.candidate, () => undefined, { accepts: questions => known.length > 0 && questions.every(question => known.includes(question)), receiptId: held.receiptId });
    }, true);
  }

  takeBack(candidateId: string, commit: string): Promise<Landing> {
    return this.queue.run(() => this.bring({
      id: candidateId + BACK, agentId: 'owner', author: this.say('用户', 'the owner'), paths: ['.'],
      title: async git => `Take back: ${await git.value(['log', '-1', '--format=%s', commit])}`,
      origin: `Fleet-Reverts: ${commit}`,
      merge: async (git, tip) => {
        if (await git.holds(['merge-base', '--is-ancestor', commit, tip])) return git.mergeTree(tip, `${commit}^`, commit);
        throw new Error(this.say('这个改动不在主干上。', 'This change is not on the trunk.'));
      },
      // Without the work its tests are gone too. That always looks like weaker tests, and here it is what was asked for.
      accepts: () => true, receiptId: null, priority: true,
    }, () => undefined), true);
  }

  /** What the person has committed on the branch that the trunk shall go back to. */
  takeIn(commit: string): Promise<Landing> {
    return this.queue.run(() => this.bring({
      id: `own-${commit.slice(0, 12)}`, agentId: 'owner', author: this.say('用户', 'the owner'), paths: null,
      title: async () => 'Merge the newest commits of the owner', origin: `Fleet-Owner: ${commit}`,
      merge: (git, tip) => git.mergeTree(tip, commit), joins: commit,
      // The person sees open questions before anything reaches their branch, and is asked then.
      accepts: () => true, receiptId: null, priority: true,
    }, () => undefined), true);
  }

  /** It only reads, so it does not wait its turn: what is under way may stand at the door for hours. */
  async landedSince(commit: string): Promise<{ candidateId: string; takenBack: boolean; landing: Landing }[]> {
    const found = await this.landings(await FleetGit.open(this.setup.rooms.top), commit, `Fleet-Mission: ${this.setup.missionId}`);
    return found.map(({ id, landing }) => ({ candidateId: id.endsWith(BACK) ? id.slice(0, -BACK.length) : id, takenBack: id.endsWith(BACK), landing }));
  }

  /** Ends the checks that run. What still waits is not begun. */
  async close(): Promise<void> {
    this.closing = true;
    if (this.running) await this.setup.receipts.stop(this.running.drawer, this.running.id).catch(() => undefined); // it ended by itself
    this.giveUp();
    await this.queue.run(async () => undefined);
  }

  private async bringCandidate(candidate: Candidate, onTesting: () => void, decided: Partial<Work> = {}): Promise<Landing> {
    const landing = await this.bring({
      ...candidate, title: async () => candidate.title, origin: `Fleet-Candidate: ${candidate.commit}`,
      merge: (git, tip) => git.mergeTree(tip, candidate.commit),
      accepts: () => false, receiptId: null, priority: candidate.priority ?? false, ...decided,
    }, onTesting);
    if (landing.state !== 'held') return landing;
    try {
      this.hold({ candidate, receiptId: landing.why === 'doubt' ? landing.receiptId : null });
      return landing;
    } catch (error) { // a full disk
      return { ...landing, detail: `${landing.detail}\n${(error as Error).message}` };
    }
  }

  private async bring(work: Work, onTesting: () => void): Promise<Landing> {
    if (this.closing) return this.cut();
    try {
      const git = await enter(await this.setup.rooms.open(this.setup.room, this.setup.base));
      const before = await this.landedBefore(git, work);
      if (before) return before;
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const landing = await this.attempt(git, work, onTesting);
        if (landing) return landing;
      }
      throw new Error(this.say('主干在检查期间一直被别人移动。', 'Somebody kept moving the trunk while the checks ran.'));
    } catch (error) {
      if (this.closing) return this.cut();
      return this.result('held', 'error', { detail: (error as Error).message });
    }
  }

  /** null: the trunk moved while the checks ran. What they said is about another state, so everything starts over. */
  private async attempt(git: FleetGit, work: Work, onTesting: () => void): Promise<Landing | null> {
    await this.waitAtDoor(git);
    const tip = await git.commitOf(this.setup.trunk);
    if (!tip) throw new Error(this.say(`分支 ${this.setup.trunk} 不见了。`, `The branch ${this.setup.trunk} is gone.`));
    const { tree, conflicts } = await work.merge(git, tip);
    if (conflicts) return this.result('returned', 'conflict', { files: conflicts, detail: await this.explainConflict(git, tip, conflicts) });
    const files = await git.changedFiles(`${tip}^{tree}`, tree);
    if (!files.length) {
      // A merge without a difference still joins the two branches, and there is nothing in it that could be checked.
      return work.joins ? this.commit(git, work, tip, tree, files, null)
        : this.result('dropped', null, { detail: this.say('主干上已经是这个内容，没有需要合入的。', 'The trunk already holds all of this; there is nothing to land.') });
    }
    const fault = await this.faultOf(git, work, tree, files);
    if (fault) return fault;

    if (!this.setup.checks.length) return this.commit(git, work, tip, tree, files, null);
    let paper = this.paper(work.receiptId);
    if (paper?.record?.code.tree !== tree || paper.record.code.base !== tip) {
      await this.setup.rooms.layOut(git, tip, tree);
      const exposed = await this.setup.rooms.exposed(git);
      if (exposed.length) {
        return this.result('returned', 'error', { files: exposed, detail: this.say(
          `.gitignore 改过之后，git 会把安装好的依赖也算进项目：\n${this.list(exposed)}\n请把忽略它们的那一行放回去。`,
          `After the change to .gitignore, git takes the installed packages for a part of the project:\n${this.list(exposed)}\nPut the line back that ignores them.`) });
      }
      paper = await this.test(git, work, tip, tree, onTesting);
    }
    if (this.closing) return this.cut();
    return this.objection(work, paper, tip, tree, files) ?? this.commit(git, work, tip, tree, files, paper);
  }

  /**
   * Moving a branch under somebody who has it checked out would show them everything that lands as removed, and their
   * next commit would take it out again. So nothing lands until that folder has left the trunk. Rooms of our own do not
   * count: no agent may hold up the others like this.
   */
  private async waitAtDoor(git: FleetGit): Promise<void> {
    for (let told = false; !this.closing; told = true) {
      const folder = (await git.checkoutsOf(this.setup.trunk)).find(checkout => !holds(this.setup.rooms.home, checkout)) ?? null;
      if (!folder || !told) this.setup.blocked(folder);
      if (!folder) return;
      await Promise.race([pause(LOOK_AGAIN_MS), this.givenUp]);
    }
  }

  /** What can be seen without running anything. */
  private async faultOf(git: FleetGit, { paths }: Work, tree: string, files: string[]): Promise<Landing | null> {
    const outside = paths ? files.filter(file => !paths.some(claim => covers(claim, this.local(file)))) : [];
    if (paths && outside.length) {
      return this.result('returned', 'outside-claim', { files: outside, detail: this.say(
        `这些文件不在交给它的范围（${paths.join('、')}）里：\n${this.list(outside)}\n请把它们恢复原样，或者请上级把范围交给它。`,
        `These files are outside the paths it was given (${paths.join(', ')}):\n${this.list(outside)}\nPut them back as they were, or ask the one above for these paths.`) });
    }
    const unresolved = (await git.unresolved(tree)).filter(file => files.includes(file));
    if (unresolved.length) {
      return this.result('returned', 'conflict', { files: unresolved, detail: this.say(
        `这些文件里还留着冲突标记（<<<<<<< 到 >>>>>>>）：\n${this.list(unresolved)}`,
        `These files still hold the marks of a conflict (<<<<<<< to >>>>>>>):\n${this.list(unresolved)}`) });
    }
    const entries = await git.entries(tree);
    // An agent leaves such a folder behind by mistake. A person who names another commit of a submodule means it.
    const nested = paths ? entries.filter(({ mode, name }) => mode === '160000' && files.includes(name)).map(({ name }) => name) : [];
    if (nested.length) {
      return this.result('returned', 'names', { files: nested, detail: this.say(
        `这些文件夹里另有一个 git 仓库，里面的文件不会被带上：\n${this.list(nested)}\n请删掉其中的 .git。`,
        `These folders hold a git repository of their own, so the files inside would be left out:\n${this.list(nested)}\nRemove the .git in them.`) });
    }
    const impossible = impossibleNames(entries.map(({ name }) => name), files);
    if (!impossible.length) return null;
    return this.result('returned', 'names', { files: impossible, detail: this.say(
      `这台电脑放不下这些名字：名字本身不允许，或者只有大小写和另一个文件不同：\n${this.list(impossible)}\n请改名。`,
      `This computer cannot hold these names: they are not allowed, or differ from another file only in upper and lower case:\n${this.list(impossible)}\nGive them other names.`) });
  }

  private async test(git: FleetGit, work: Work, tip: string, tree: string, onTesting: () => void): Promise<Paper> {
    const { receipts, checks, language, heavy } = this.setup;
    const drawer = this.drawer(work.id);
    const order: ReceiptOrder = { checks: [...checks], base: tip, by: work.author ?? work.agentId, lang: language, timeoutMinutes: CHECK_MINUTES, ...await this.packages(git, tree) };
    const nothing: Paper = { receiptId: null, record: null, problem: null };
    const turn = heavy.run(async () => {
      if (this.closing) return nothing;
      onTesting();
      const { id } = receipts.start(drawer, order);
      this.running = { drawer: drawer.id, id };
      try { await receipts.settled(drawer.id); } finally { this.running = null; }
      return this.read(work.id, id);
    }, work.priority);
    // Other missions can keep the computer busy for a long time. Closing this one does not wait for them.
    return Promise.race([turn, this.givenUp.then(() => nothing)]);
  }

  /** The packages that the person has installed. Where the mission changed a lock file they do not fit any more, and the checks install their own. */
  private async packages(git: FleetGit, tree: string): Promise<Pick<ReceiptOrder, 'link' | 'setup'>> {
    const all = this.setup.rooms.packages;
    if (!all.length) return {};
    const changed = await git.changedFiles(`${this.setup.base}^{tree}`, tree);
    const renewed = new Set(changed.filter(file => LOCK_FILE.test(path.posix.basename(file))).map(file => path.posix.dirname(file)));
    const stale = all.filter(folder => renewed.has(path.posix.dirname(folder)));
    if (!stale.length) return { link: [...all] };
    const start = path.join(git.folder, this.setup.inside);
    const setup = stale.flatMap(folder => {
      const found = installation(path.join(git.folder, path.dirname(folder)), git.folder);
      if (!found) return [];
      const at = path.relative(start, found.folder);
      return [at ? `cd "${at}" && ${found.command}` : found.command];
    });
    return { link: all.filter(folder => !stale.includes(folder)), setup: [...new Set(setup)] };
  }

  /** Why this receipt does not let the change through, or null. */
  private objection(work: Work, { receiptId, record, problem }: Paper, tip: string, tree: string, files: string[]): Landing | null {
    if (!record || record.verdict === 'unfinished') {
      return this.result('held', 'error', { files, receiptId, detail: problem ?? this.say('检查没有跑完，没有得到收据。', 'The checks were ended before there was a receipt.') });
    }
    if (record.code.tree !== tree || record.code.base !== tip) {
      const more = record.code.changed.map(item => item.path).filter(file => !files.includes(file));
      const byRules = files.some(file => /^\.git(ignore|attributes)$/.test(path.posix.basename(file)));
      return this.result(byRules ? 'returned' : 'held', 'error', { files, receiptId, detail: this.say(
        `收据说的不是这份代码：写出来之后，git 看到的内容和提交里的不一样。${more.length ? `多出来的是：\n${this.list(more)}\n` : ''}通常是 .gitignore 或 .gitattributes（换行方式）和仓库里的文件对不上。`,
        `The receipt is about other code: once written out, git sees something else than what was committed. ${more.length ? `It sees in addition:\n${this.list(more)}\n` : ''}Usually .gitignore or .gitattributes (line endings) do not fit the files of the repository.`) });
    }
    const { verdict } = record;
    if (verdict === 'failed') return this.result('returned', 'checks', { files, receiptId, verdict, detail: explain(record, this.setup.language) });
    if (verdict === 'doubt' && !work.accepts(questionsOf(record))) return this.result('held', 'doubt', { files, receiptId, verdict, detail: openQuestions(record, this.setup.language) });
    return null;
  }

  private async commit(git: FleetGit, work: Work, tip: string, tree: string, files: string[], paper: Paper | null): Promise<Landing | null> {
    const title = (await work.title(git)).replace(/\s+/gu, ' ').trim().slice(0, 100) || work.id;
    const message = [title, '', `Fleet-Mission: ${this.setup.missionId}`, `Fleet-Task: ${work.id}`, `Fleet-Agent: ${work.agentId}`, work.origin,
      ...(paper ? [`Receipt: ${paper.receiptId}`, `Receipt-Seal: ${paper.record?.seal}`] : [])].join('\n');
    const commit = await git.value(['commit-tree', tree, ...[tip, ...(work.joins ? [work.joins] : [])].flatMap(parent => ['-p', parent]), '-F', '-'], { input: message });
    // The checks took their time.
    await this.waitAtDoor(git);
    if (this.closing) return this.cut();
    if (work.mayLand?.() === false) return this.result('returned', 'owner', { files, receiptId: paper?.receiptId ?? null, verdict: paper?.record?.verdict ?? null });
    if (!await git.moveRef(this.setup.trunk, commit, tip, `fleet: ${work.id}`)) return null;
    this.setup.landed(commit);
    const verdict = paper?.record?.verdict ?? null;
    return this.result('landed', null, { files, commit, receiptId: paper?.receiptId ?? null, verdict, detail: verdict === 'doubt' ? openQuestions(paper!.record!, this.setup.language) : '' });
  }

  /** The program may have ended between the landing and the line in its log. */
  private async landedBefore(git: FleetGit, work: Work): Promise<Landing | null> {
    const found = await this.landings(git, this.setup.base, work.origin);
    return found.find(({ id }) => id === work.id)?.landing ?? null;
  }

  /**
   * The commits after this one that hold the line, oldest first, as they tell about themselves. An agent chose the title,
   * so only what stands below it counts; and what came in with commits of the person has not landed here.
   */
  private async landings(git: FleetGit, after: string, line: string): Promise<{ id: string; landing: Landing }[]> {
    const found = await git.names(['log', '-z', '--reverse', '--first-parent', '--format=%H%n%b', '--fixed-strings', `--grep=${line}`, `${after}..${this.setup.trunk}`]);
    const landings: { id: string; landing: Landing }[] = [];
    for (const [commit, ...lines] of found.map(text => text.split('\n'))) {
      const id = lines.find(text => text.startsWith('Fleet-Task: '))?.slice(12);
      if (!commit || !id || !lines.includes(line)) continue;
      const receiptId = lines.find(line => line.startsWith('Receipt: '))?.slice(9) ?? null;
      const verdict = this.paper(receiptId)?.record?.verdict ?? null;
      landings.push({ id, landing: this.result('landed', null, { files: await git.changedFiles(`${commit}^`, commit), commit, receiptId, verdict }) });
    }
    return landings;
  }

  /** A receipt that was printed before, or null without one. */
  private paper(receiptId: string | null): Paper | null {
    const [, workId, id] = RECEIPT_ID.exec(receiptId ?? '') ?? [];
    return workId && id ? this.read(workId, id) : null;
  }

  private read(workId: string, id: string): Paper {
    const receiptId = `${workId}-${id}`;
    let found: ReturnType<FleetReceipts['read']>;
    // Somebody may have cleared it away. The trunk can still be read then.
    try { found = this.setup.receipts.read(this.drawer(workId), id); } catch (error) { return { receiptId, record: null, problem: (error as Error).message }; }
    const { entry, record, intact } = found;
    if (record && !intact) return { receiptId, record: null, problem: this.say('收据在打印之后被改动过。', 'The receipt was changed after it had been printed.') };
    return { receiptId, record, problem: entry.problem ?? null };
  }

  private drawer(workId: string): { id: string; path: string } {
    const { missionId, rooms, room, inside } = this.setup;
    return { id: drawerId(missionId, workId), path: path.join(rooms.folder(room), inside) };
  }

  private async explainConflict(git: FleetGit, tip: string, files: string[]): Promise<string> {
    const { base } = this.setup;
    const others = base === tip ? [] : await git.names(['log', '-z', '-5', '--format=%s', `${base}..${tip}`, '--', ...files.slice(0, 50)]);
    const landed = others.map(title => `- ${title}`).join('\n');
    return this.say(
      `别的改动先合入了主干，和这份改动碰到了同一处：\n${this.list(files)}${landed && `\n主干上最近改过这些文件的是：\n${landed}`}\n合并时把两边的意图都保留下来，不要整份覆盖。`,
      `Other work landed first and touched the same places:\n${this.list(files)}${landed && `\nLast to change these files on the trunk:\n${landed}`}\nKeep what both sides wanted when you merge; do not overwrite the whole file.`);
  }

  private get heldFile(): string { return this.setup.rooms.folder('held.json'); }
  private held(): Record<string, Held> { return existsSync(this.heldFile) ? JSON.parse(readFileSync(this.heldFile, 'utf8')) as Record<string, Held> : {}; }
  /** A person may take days to decide, and the program may be started again before. */
  private hold(held: Held): void { writeFileAtomicSync(this.heldFile, JSON.stringify({ ...this.held(), [held.candidate.id]: held })); }

  /** Held and not dropped, so that the work can still land when this is all that anybody ever hears of it. */
  private cut(): Landing { return this.result('held', 'error', { detail: this.say('程序在检查跑完之前关闭了，这个改动还没有合入。', 'The program was closed before the checks had ended; this change has not landed yet.') }); }
  private say(chinese: string, english: string): string { return say(this.setup.language, chinese, english); }
  /** Agents and grants know names from the folder of the mission, git from the top of the repository. */
  private local(file: string): string { return localName(this.setup.inside, file); }
  private list(files: string[]): string { return listed(files.map(file => this.local(file)), this.setup.language); }

  private result(state: Landing['state'], why: Landing['why'], more: Partial<Landing> = {}): Landing {
    const { files = [], detail = '', ...rest } = more;
    return { state, why, commit: null, receiptId: null, verdict: null, ...rest, files: files.map(file => this.local(file)), detail: detail.slice(0, DETAIL_CHARS) };
  }
}

const drawerId = (missionId: string, workId: string): string => `${missionId}-${workId}`;

/** The page of a receipt that a landing named. It needs no lane, so it works for missions that ended long ago. */
export function receiptPage(receipts: FleetReceipts, missionId: string, receiptId: string): { html: Buffer; name: string } | null {
  const [, workId, id] = RECEIPT_ID.exec(receiptId) ?? [];
  if (!workId || !id) return null;
  // The desk only looks into the folder of the code for receipts that a terminal printed.
  try { return receipts.page({ id: drawerId(missionId, workId), path: '' }, id); } catch { return null; }
}

export const localName = (inside: string, file: string): string => inside ? path.posix.relative(inside, file) : file;

export function listed(files: string[], language: Language, most = 30): string {
  const more = files.length - most;
  return [...files.slice(0, most).map(file => `- ${file}`), ...(more > 0 ? [say(language, `- 还有 ${more} 个`, `- and ${more} more`)] : [])].join('\n');
}

/** What the author needs to go back to work: how every check ended, and the last lines of those that failed. */
function explain(record: ReceiptRecord, language: Language): string {
  const failed = [...record.setup, ...record.checks].filter(check => !['passed', 'accepted', 'not-run'].includes(check.outcome));
  const share = Math.floor(3_600 / Math.max(1, failed.length));
  const tails = failed.filter(check => check.output?.tail?.length)
    .map(check => `\n${say(language, '输出的最后部分', 'The end of the output')} · ${check.command}\n${check.output!.tail!.join('\n').slice(-share)}`);
  return [inWords(record, language).join('\n').slice(0, 2_000), ...tails].join('\n');
}

const doubts = (record: ReceiptRecord): ReceiptMark[] => record.marks.filter(mark => mark.level === 'doubt');
/** To compare: the same matter with another number or another file is another question. */
const questionsOf = (record: ReceiptRecord): string[] => doubts(record).map(mark => JSON.stringify(mark));
const openQuestions = (record: ReceiptRecord, language: Language): string =>
  inWords({ ...record, setup: [], checks: [], marks: doubts(record) }, language).join('\n');

const inWords = (record: ReceiptRecord, language: Language): string[] =>
  findings(record, language === 'zh' ? zh : en).map(row => row.type === 'item' ? `${row.name}: ${row.result}` : `  ${row.text}`);
