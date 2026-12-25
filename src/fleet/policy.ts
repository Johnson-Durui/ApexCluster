/**
 * What the program allows, whatever a prompt or a model says: who may hand work down and with which rights, who may
 * write to whom, and how far the limits can be moved. A child gets a part of what its parent has left, never more.
 * Every refusal names a way that would work, because the agent reads it in its next step.
 *
 * Paths are compared as names here. A link or another spelling of the same file only shows on the disk, so tools.ts
 * and the landing check the real path again when a file is touched.
 */
import { sensitivePath, unsafeWindowsSegment } from '../chat/private-paths.js';
import { GOAL_CHARS } from './opening.js';
import type { DelegateItem } from './output.js';
import { inline } from './prompt-text.js';
import { say } from './say.js';
import { ended, left, livingChildren } from './state.js';
import { HARD_LIMITS, type AgentRow, type FleetEventData, type Limits, type MissionState, type RefusalClass } from './types.js';

export interface Refused { op: string; target: string; class: RefusalClass; text: string }
export interface ChildPlan { key: string; item: DelegateItem; data: Omit<FleetEventData<'agent.created'>, 'briefRef' | 'goal'> }

/** The part of its budget that an agent keeps for itself when it hands work down. */
const KEPT = 0.2;
/** Enough for one real step and the last words. With less an agent would only be told to stop. A manager also has to pay somebody. */
const LEAST = { manager: 100_000, worker: 40_000, checker: 40_000 } as const;
/** Kept back for the look at the change of every author, when the mission wants another family to look. */
export const CHECK_TOKENS = LEAST.checker;
export const WORKER_TOKENS = LEAST.worker;
/** How many workers these tokens pay for, when the one who hands out keeps its part. */
export const workersPaidBy = (tokens: number): number => Math.max(0, Math.floor(tokens * (1 - KEPT) / WORKER_TOKENS));
const LOWEST: Limits = { agents: 1, depth: 0, children: 1, running: 1, steps: 1, tokens: 1, usd: 0, minutes: 1, messages: 0, returns: 0 };
/** Windows also opens "LongFolderName" as "LONGFO~1". */
const SHORT_NAME = /^[^.~]{1,6}~\d{1,6}(?:\.[^.]{0,3})?$/u;

/** The parts of a relative path the way Windows compares them, or null for one that could lead out of the project. */
function segments(name: string): string[] | null {
  const plain = name.replaceAll('\\', '/');
  if (!plain || plain.startsWith('/') || /^[a-z]:/iu.test(plain)) return null;
  const parts = plain.split('/').filter(part => part !== '' && part !== '.');
  // Windows drops dots and spaces at the end, so ".. " is the folder above too.
  if (parts.some(part => /^[. ]+$/u.test(part))) return null;
  return parts.map(part => part.normalize('NFC').toLowerCase());
}

/** Whether the file or folder lies in the claimed one. '.' is the whole project. */
export function covers(claim: string, file: string): boolean {
  const outer = segments(claim);
  const inner = segments(file);
  return outer !== null && inner !== null && outer.every((part, index) => part === inner[index]);
}

export const overlaps = (a: string[], b: string[]): boolean => a.some(x => b.some(y => covers(x, y) || covers(y, x)));

/** What a person asked for, within what the program can carry. What is missing or no number stays as it was. */
export function clampLimits(input: Partial<Limits>, base: Limits): Limits {
  const given = <K extends keyof Limits>(key: K): Limits[K] => input[key] === undefined || Number.isNaN(input[key]) ? base[key] : input[key];
  const within = (key: Exclude<keyof Limits, 'usd'>): number => Math.round(Math.min(HARD_LIMITS[key], Math.max(LOWEST[key], given(key))));
  const usd = given('usd');
  return {
    agents: within('agents'), depth: within('depth'), children: within('children'), running: within('running'), steps: within('steps'),
    tokens: within('tokens'), usd: usd === null ? null : Math.min(HARD_LIMITS.usd!, Math.max(0, usd)), minutes: within('minutes'),
    messages: within('messages'), returns: within('returns'),
  };
}

/** One way to write a path: "./src\\app/" becomes "src/app". Only for paths that segments() accepts. */
const tidy = (name: string): string => name.replaceAll('\\', '/').split('/').filter(part => part !== '' && part !== '.').join('/') || '.';
/** A name that an agent wrote, inside a sentence of the program: on one line, and it cannot close the marks around it. */
const cut = (text: string, length = 60): string => {
  const line = text.replace(/\s+/g, ' ').replace(/["“”「」]/g, "'");
  return line.length > length ? `${line.slice(0, length)}…` : line;
};
const named = (agent: Pick<AgentRow, 'id' | 'title'>): string => `${agent.id} ${inline(agent.title, 120)}`;

/** One item of the list, with the names in `after` looked up. */
interface Wish { item: DelegateItem; first: Wish[]; siblings: string[]; unknown: string[] }
/** An accepted item. `ahead`: every agent that has ended before this one starts. */
interface Draft { wish: Wish; id: string; paths: string[]; ahead: Set<string> }
type Problem = Pick<Refused, 'class' | 'text'> & { target?: string };

export function planDelegation(state: MissionState, parentId: string, items: DelegateItem[]): { accepted: ChildPlan[]; refused: Refused[] } {
  const parent = state.agents[parentId]!;
  const refused: Refused[] = [];
  const refuse = ({ item }: Wish, problem: Problem): void => {
    refused.push({ op: 'delegate', target: problem.target ?? (item.key || cut(item.title)), class: problem.class, text: problem.text });
  };
  const wishes = lookUp(parent, items);
  const never = whyNobody(state, parent);
  if (never) {
    for (const wish of wishes) refuse(wish, never);
    return { accepted: [], refused };
  }
  const batch = new Batch(state, parent);
  const { sorted, circle } = inOrder(wishes);
  for (const wish of sorted) {
    const problem = batch.add(wish);
    if (problem) refuse(wish, problem);
  }
  for (const wish of circle) {
    const keys = circle.map(({ item }) => item.key).join(', ');
    refuse(wish, { class: 'address', text: say(state.language, `这几项在互相等待，谁也开始不了：${keys}。请去掉其中一个 after。`, `These wait for each other, so none could ever start: ${keys}. Take one of them out of \`after\`.`) });
  }
  return { accepted: batch.plans(), refused };
}

function lookUp(parent: AgentRow, items: DelegateItem[]): Wish[] {
  const wishes = items.map((item): Wish => ({ item, first: [], siblings: [], unknown: [] }));
  for (const wish of wishes) {
    for (const name of new Set(wish.item.after)) {
      const same = wishes.filter(other => other !== wish && other.item.key === name);
      if (same.length) wish.first.push(...same);
      else if (parent.children.includes(name)) wish.siblings.push(name);
      else wish.unknown.push(name);
    }
  }
  return wishes;
}

/** Those that others wait for come first. What is left over waits in a circle, or for one that does. */
function inOrder(wishes: Wish[]): { sorted: Wish[]; circle: Wish[] } {
  const sorted: Wish[] = [];
  let circle = wishes;
  for (;;) {
    const free = circle.filter(wish => wish.first.every(first => sorted.includes(first)));
    if (!free.length) return { sorted, circle };
    sorted.push(...free);
    circle = circle.filter(wish => !free.includes(wish));
  }
}

/** Levels that an agent may still open. A limit that was lowered in the meantime holds for everybody at once. */
const levelsBelow = (state: MissionState, agent: AgentRow): number => Math.min(agent.grant.depth, state.limits.depth - agent.depth);

/** A reason that has nothing to do with the single item. */
function whyNobody(state: MissionState, parent: AgentRow): Problem | null {
  const { language, status } = state;
  if (parent.role === 'worker' || parent.role === 'checker') {
    return { class: 'role', text: say(language, '你的分工是自己做完这一件事，不能再往下分。太大的话，先做能做的部分，把其余的写进报告的 open，或写信给上级（parent）请它来拆分。', 'Your part is to do this one piece yourself, so you cannot hand it on. If it is too big, do what you can, put the rest under `open` in your report, or write to "parent" and ask for it to be split.') };
  }
  if (ended(parent) || (status !== 'running' && status !== 'paused')) {
    return { class: 'limit', text: say(language, '任务正在收尾，不再增加智能体。请用已有的结果写报告，没做的写进 open。', 'The mission is being brought to its end, so no new agents are added. Write your report from what there is, and put what was not done under `open`.') };
  }
  if (levelsBelow(state, parent) < 1) {
    return { class: 'limit', text: say(language, '你已经在允许的最低一层，下面不能再有下级。请自己完成，或写信给上级（parent）请它直接安排。', 'This is the lowest level that is allowed, so nobody can be placed below you. Do it yourself, or write to "parent" and ask for it to be arranged one level higher.') };
  }
  return null;
}

/** Takes the items one by one. An accepted one counts for those after it. */
class Batch {
  private readonly drafts: Draft[] = [];
  private readonly ids = new Map<Wish, string>();
  private readonly crew: AgentRow[];
  private readonly above = new Set<string>();
  /** What the parent has left, and the part of it that it may hand down now. */
  private readonly room: ReturnType<typeof left>;
  private readonly pot: number;
  private readonly agents: number;

  constructor(private readonly state: MissionState, private readonly parent: AgentRow) {
    this.crew = livingChildren(state, parent.id);
    this.room = left(state, parent.id);
    this.pot = Math.floor(this.room.tokens * (1 - KEPT));
    // The second number only matters after the limit was lowered.
    this.agents = Math.min(this.room.agents, state.limits.agents - state.order.length);
    for (let row: AgentRow | undefined = parent; row; row = row.parentId === null ? undefined : state.agents[row.parentId]) this.above.add(row.id);
  }

  add(wish: Wish): Problem | null {
    const { item } = wish;
    const names = item.write ? item.paths.map(name => name.trim()) : [];
    const paths = [...new Set(names.map(tidy))];
    const wrong = this.badOrder(wish) ?? this.badTask(item, paths) ?? (item.write ? this.badPaths(names) : null) ?? this.noRoom(item);
    if (wrong) return wrong;
    const ahead = this.aheadOf(wish);
    const conflict = this.taken(paths, ahead);
    if (conflict) return conflict;
    const id = `a${this.state.next.agent + this.drafts.length}`;
    this.ids.set(wish, id);
    this.drafts.push({ wish, id, paths, ahead });
    return null;
  }

  plans(): ChildPlan[] {
    const { state, parent, room, drafts } = this;
    const managers = drafts.filter(({ wish }) => wish.item.role === 'manager').length;
    const crowd = Math.floor((this.agents - drafts.length - this.looks(drafts.map(({ wish }) => wish.item))) * (1 - KEPT) / Math.max(1, managers));
    const tokens = this.divided();
    return drafts.map(({ wish, id, paths }, index): ChildPlan => {
      const { item } = wish;
      const number = parent.children.length + index + 1;
      const manager = item.role === 'manager';
      return {
        key: item.key, item, data: {
          id, parentId: parent.id, place: parent.parentId === null ? String(number) : `${parent.place}.${number}`, depth: parent.depth + 1,
          role: item.role, title: item.title, added: item.added, seat: state.profile[item.role], after: this.waitsFor(wish), checks: null,
          grant: {
            write: item.write, paths, web: parent.grant.web,
            depth: manager ? levelsBelow(state, parent) - 1 : 0, agents: manager ? Math.max(this.least(item).agents, crowd) : 0, tokens: tokens[index]!,
            usd: room.usd === null ? null : Math.floor(room.usd * tokens[index]! / room.tokens * 1e6) / 1e6,
          },
        },
      };
    });
  }

  /** Everybody gets the least that makes sense, and the rest goes by the shares asked for; those without one divide what is over. */
  private divided(): number[] {
    const sum = (numbers: number[]) => numbers.reduce((total, one) => total + one, 0);
    const items = this.drafts.map(({ wish }) => wish.item);
    const asked = items.map(item => Math.min(1, Math.max(0, item.share)) * this.room.tokens);
    const open = asked.filter(tokens => tokens === 0).length;
    const pot = this.pot - this.looks(items) * CHECK_TOKENS;
    const even = Math.max(0, pot - sum(asked)) / Math.max(1, open);
    const least = items.map(item => this.least(item).tokens);
    const more = asked.map((tokens, index) => Math.max(0, (tokens || even) - least[index]!));
    const factor = Math.min(1, (pot - sum(least)) / Math.max(1, sum(more)));
    return more.map((tokens, index) => Math.floor(least[index]! + tokens * factor));
  }

  /** With less it would be of no use. A manager needs somebody below it, and when that one writes also somebody for the look. */
  private least({ role, write }: DelegateItem): { tokens: number; agents: number } {
    const look = role === 'manager' && write && this.state.review !== 'none' ? 1 : 0;
    return { tokens: LEAST[role] + look * CHECK_TOKENS, agents: (role === 'manager' ? 1 : 0) + look };
  }

  /** Changes that a model of another family will look at: one for each author. Every look takes an agent and a part of the budget. */
  private looks(items: Pick<DelegateItem, 'role' | 'write'>[]): number {
    if (this.state.review === 'none') return 0;
    const authors = [...items, ...this.crew.map(({ role, grant }) => ({ role, write: grant.write }))];
    return authors.filter(({ role, write }) => role === 'worker' && write).length;
  }

  private waitsFor(wish: Wish): string[] {
    return [...wish.siblings, ...wish.first.map(first => this.ids.get(first)!)];
  }

  private aheadOf(wish: Wish): Set<string> {
    const ahead = new Set(this.waitsFor(wish));
    for (const id of ahead) {
      const before = this.drafts.find(draft => draft.id === id)?.ahead ?? this.state.agents[id]!.after;
      for (const other of before) ahead.add(other);
    }
    return ahead;
  }

  private badOrder(wish: Wish): Problem | null {
    const { language, agents } = this.state;
    const gone = wish.first.find(first => !this.ids.has(first));
    if (gone) {
      return { class: 'address', text: say(language, `它要等「${cut(gone.item.key)}」，而那一项没有建成。先改好那一项，再一起交上来。`, `It should wait for "${cut(gone.item.key)}", which was refused. Correct that one and hand in both again.`) };
    }
    if (wish.unknown.length) {
      const names = wish.unknown.map(name => cut(name)).join(', ');
      return { class: 'address', text: say(language, `after 里的 ${names} 找不到。只能写这次列表里的 key，或你自己下级的编号。`, `\`after\` names ${names}, which does not exist. Use keys from this list or ids of your own children.`) };
    }
    const failed = wish.siblings.map(id => agents[id]!).find(row => row.status === 'failed' || row.status === 'stopped');
    if (failed) {
      return { class: 'address', text: say(language, `它要等 ${named(failed)}，而那一项已经失败或被停止，不会再有结果。请去掉这个 after，或把那件事重新安排一次。`, `It should wait for ${named(failed)}, which failed or was stopped and will bring no result. Leave it out of \`after\`, or have that work done again first.`) };
    }
    return null;
  }

  private badTask(item: DelegateItem, paths: string[]): Problem | null {
    const { state: { language, workspace }, parent } = this;
    if (!item.goal.trim()) {
      return { class: 'address', text: say(language, '这一项没有写要做什么。请在 goal 里写清整件事，下级看不到你的其他内容。', 'This item does not say what to do. Write the whole task into `goal`; the child sees nothing else of yours.') };
    }
    const twin = this.crew.find(row => sameTask(row, item, paths));
    if (twin) {
      return { class: 'claimed', text: say(language, `${named(twin)} 正在做完全相同的事。请等它的报告，或写清这一项有什么不同。`, `${named(twin)} is doing exactly this already. Wait for its report, or say what is different here.`) };
    }
    if (item.role === 'manager' && levelsBelow(this.state, parent) < 2) {
      return { class: 'limit', text: say(language, '再下一层就是最低一层，manager 在那里不能再有下级。请把 role 改成 worker，或拆成几个 worker。', 'The next level is the lowest one, where a manager would have nobody to hand work to. Make it a worker, or split it into several workers.') };
    }
    if (!item.write) return null;
    if (item.role === 'checker') {
      return { class: 'role', text: say(language, 'checker 不改文件。请把修改交给一个 worker，再用 after 让 checker 排在它后面。', 'A checker does not change files. Give the change to a worker and put the checker behind it with `after`.') };
    }
    if (!workspace?.base) {
      return { class: 'grant', text: say(language, '这个任务没有可以修改的 git 项目，所有智能体都只能阅读。请把 write 设为 false，让它把结果写进报告。', 'This mission has no git project that could be changed, so everybody only reads. Set `write` to false and let the result come as a report.') };
    }
    if (!parent.grant.write) {
      return { class: 'grant', text: say(language, '你只有阅读权限，不能给下级修改权限。请把 write 设为 false；确实要改文件时，写信给上级（parent）。', 'Your crew may only read, so it cannot hand down the right to write. Set `write` to false; if files really have to change, write to "parent".') };
    }
    return null;
  }

  private noRoom(item: DelegateItem): Problem | null {
    const { state, drafts, crew, room, agents, pot } = this;
    const { language, limits } = state;
    const items = [...drafts.map(({ wish }) => wish.item), item];
    const looks = this.looks(items);
    if (crew.length + items.length > limits.children) {
      return { class: 'limit', text: say(language, `一个智能体同时最多有 ${limits.children} 个下级，你已有 ${crew.length} 个。请等其中一个结束，或把几项合并交给一个 manager。`, `One agent may have ${limits.children} children at a time, and you have ${crew.length}. Wait until one has ended, or put several pieces under one manager.`) };
    }
    if (items.reduce((sum, one) => sum + 1 + this.least(one).agents, looks) > agents) {
      const more = state.review === 'none' ? '' : say(language, '，会改文件的每项再加一个，用来检查', ', and everyone who writes for one more, who checks it');
      return { class: 'limit', text: say(language, `你还能增加 ${Math.max(0, agents)} 个智能体（一个 manager 至少算两个${more}）。请减少项数，或自己完成其余部分。`, `You can add ${Math.max(0, agents)} more agents (a manager counts for at least two${more}). Ask for fewer, or do the rest yourself.`) };
    }
    if (items.reduce((sum, one) => sum + this.least(one).tokens, looks * CHECK_TOKENS) > pot || room.usd === 0) {
      const more = state.review === 'none' ? '' : say(language, `，会改文件的每项再加 ${CHECK_TOKENS}，用来检查`, `, and everyone who writes ${CHECK_TOKENS} more for the check`);
      const money = room.usd === null ? '' : say(language, `和 ${room.usd} 美元`, ` and ${room.usd} dollars`);
      return { class: 'budget', text: say(language, `你还剩 ${room.tokens} token${money}，其中五分之一留给你自己；一个 worker 至少要 ${LEAST.worker}，一个 manager 至少要 ${LEAST.manager}${more}。请减少项数，或自己完成。`, `You have ${room.tokens} tokens${money} left and keep a fifth for yourself; a worker needs at least ${LEAST.worker}, a manager ${LEAST.manager}${more}. Ask for fewer, or do it yourself.`) };
    }
    return null;
  }

  private badPaths(names: string[]): Problem | null {
    const { state: { language }, parent: { grant } } = this;
    const own = cut(grant.paths.join(', '), 200);
    if (!names.length) {
      return { class: 'grant', text: say(language, `要改文件，就要在 paths 里写明改哪些。你可以给出的范围：${own}。`, `To change files it has to name them in \`paths\`. You can hand out: ${own}.`) };
    }
    for (const target of names) {
      const parts = segments(target);
      if (parts && sensitivePath(parts)) {
        return { target, class: 'protected', text: say(language, `${cut(target)} 可能含有密钥或版本数据，任何智能体都不能改。请从 paths 里去掉；需要新的设置时，用 askOwner 告诉用户。`, `${cut(target)} may hold keys or version data, so nobody changes it. Take it out of \`paths\`; if a setting is needed, tell the owner through \`askOwner\`.`) };
      }
      if (!parts || parts.some(part => unsafeWindowsSegment(part) || SHORT_NAME.test(part))) {
        return { target, class: 'grant', text: say(language, `「${cut(target)}」不是项目里的普通路径。请写从项目根目录开始的完整名字，用 / 分隔，不要 ..、盘符、通配符或 ~1 这样的短名，例如 src/app。整个文件夹写文件夹名即可。`, `"${cut(target)}" is not a plain path in the project. Write the full name from the top of the project with "/", without "..", a drive letter, wildcards or short names like ~1, for example src/app. A folder stands for everything in it.`) };
      }
      if (!grant.paths.some(claim => covers(claim, target))) {
        return { target, class: 'grant', text: say(language, `${cut(target)} 不在你的范围内。你可以给出的范围：${own}。要改别处，请写信给上级（parent）。`, `${cut(target)} lies outside your part of the project. You can hand out: ${own}. For anything else write to "parent".`) };
      }
    }
    return null;
  }

  /** Two that write the same files at the same time would undo each other. */
  private taken(paths: string[], ahead: ReadonlySet<string>): Problem | null {
    const { language, agents } = this.state;
    const early = this.drafts.find(draft => overlaps(draft.paths, paths) && !ahead.has(draft.id));
    if (early) {
      const key = cut(early.wish.item.key);
      const target = shared(paths, early.paths);
      return { target, class: 'claimed', text: say(language, `它和同一批的「${key}」会改到相同的文件：${target}。请分开 paths，或在 after 里写 "${key}"，让它排在后面。`, `It would change the same files as "${key}" in this list: ${target}. Divide the paths, or put "${key}" into \`after\` so that it comes later.`) };
    }
    for (const row of Object.values(agents)) {
      if (!row.grant.write || ended(row) || this.above.has(row.id) || !overlaps(row.grant.paths, paths) || this.comesLater(row)) continue;
      const sibling = this.childAbove(row);
      if (sibling && ahead.has(sibling)) continue;
      const target = shared(paths, row.grant.paths);
      const way = sibling
        ? say(language, `请换 paths，或在 after 里写 "${sibling}"，等它完成`, `Choose other paths, or put "${sibling}" into \`after\` so that this one waits`)
        : say(language, '请先做别的部分，或写信给上级（parent）商量先后', 'Do another part first, or write to "parent" to settle the order');
      return { target, class: 'claimed', text: say(language, `${named(row)} 正在改 ${target}。${way}。`, `${named(row)} is working on ${target}. ${way}.`) };
    }
    return null;
  }

  /** It has not begun and waits, itself or through others, for the parent or for one above it. So everything handed down here has ended before it starts. */
  private comesLater({ wait, after }: AgentRow): boolean {
    if (wait?.for !== 'siblings') return false;
    const before = new Set(after);
    for (const id of before) for (const other of this.state.agents[id]?.after ?? []) before.add(other);
    return [...before].some(id => this.above.has(id));
  }

  /** The child of the parent that an agent belongs to, or undefined for one of another crew. */
  private childAbove(row: AgentRow): string | undefined {
    let current: AgentRow | undefined = row;
    while (current && current.parentId !== this.parent.id) current = current.parentId === null ? undefined : this.state.agents[current.parentId];
    return current?.id;
  }
}

const shared = (paths: string[], others: string[]): string => cut(paths.filter(name => overlaps([name], others)).join(', '), 200);

/** A row only holds the beginning of a long goal, and tasks of one kind often begin alike. Then the title has to be the same too. */
function sameTask(row: AgentRow, item: DelegateItem, paths: string[]): boolean {
  const places = (names: string[]) => names.map(name => name.toLowerCase()).sort().join('\n');
  if (places(row.grant.paths) !== places(paths)) return false;
  const goal = item.goal.trim();
  if (goal.length <= GOAL_CHARS) return row.goal === goal;
  return row.goal.length === GOAL_CHARS && goal.startsWith(row.goal.slice(0, -1)) && row.title === item.title.trim();
}

/** Up, down and to the side; whoever wrote first may be answered; leads talk to leads. The owner can always be reached. */
export function mayMessage(state: MissionState, from: string, to: string): { ok: true; to: string } | { ok: false; refused: Refused } {
  const { language, agents } = state;
  const sender = agents[from]!;
  const name = to.trim().toLowerCase();
  const id = name === 'parent' ? sender.parentId ?? 'owner' : name;
  if (id === 'owner') return { ok: true, to: id };
  const refuse = (text: string) => ({ ok: false as const, refused: { op: 'message', target: cut(name), class: 'address' as const, text } });
  const reader = Object.hasOwn(agents, id) ? agents[id]! : undefined;
  if (!reader || reader === sender) {
    const near = [...(sender.parentId ? state.agents[sender.parentId]!.children : []), ...sender.children].filter(other => other !== from && !ended(agents[other]!));
    const known = ['parent', ...near.slice(0, 12), 'owner'].join(', ');
    return refuse(say(language, `找不到收件人「${cut(name)}」。你可以写给：${known}。`, `There is no "${cut(name)}" to write to. You can write to: ${known}.`));
  }
  if (ended(reader)) {
    return refuse(say(language, `${named(reader)} 已经结束，不会再读消息。它的结果在报告里；要继续这件事，请写给上级（parent）。`, `${named(reader)} has ended and reads no more mail. Its result is in its report; to take the matter further, write to "parent".`));
  }
  const leads = (row: AgentRow) => row.role === 'lead' || row.role === 'manager';
  const close = reader.parentId === from || sender.parentId === id || (sender.parentId !== null && reader.parentId === sender.parentId);
  if (close || (leads(sender) && leads(reader)) || state.messages.some(row => row.from === id && row.to === from)) return { ok: true, to: id };
  const way = leads(sender)
    ? say(language, `请写给它的上级 ${reader.parentId}`, `Write to the one who leads it, ${reader.parentId}`)
    : say(language, '请写给上级（parent），由它转给对方的上级', 'Write to "parent", who can take it to the lead of that crew');
  return refuse(say(language, `${named(reader)} 在另一组，不能直接写给它。${way}。`, `${named(reader)} belongs to another crew, so you cannot write to it directly. ${way}.`));
}
