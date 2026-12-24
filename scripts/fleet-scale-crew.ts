/**
 * Plays every agent of a very large mission, without a model. Each agent answers for a range of meeting rooms: it takes
 * the first one itself and hands on the rest, so a mission about 1,000 rooms ends with 1,000 agents. The range stands in
 * its title. What an agent does follows from its title and from the state of the mission and from nothing else, so a
 * mission that was cut off goes on where it was.
 */
import { quietStep, type DelegateItem, type StepOutput } from '../src/fleet/output.js';
import { ended, left, livingChildren } from '../src/fleet/state.js';
import type { AgentRow, Language, MissionState, StepUsage, ToolDigest } from '../src/fleet/types.js';
import { roomFile, roomText } from './fleet-scale-files.js';

/** Steps of a worker, the last one with its report. */
const WORKER_STEPS = 3;
/** What a step of a real agent roughly takes: a long prompt, most of it from the cache, and a short answer. */
export const USED: StepUsage = { input: 9_000, cachedInput: 6_000, cacheWrite: 0, output: 1_000, reasoning: 300 };

interface Range { from: number; to: number }

const WORDS = {
  zh: {
    room: (from: number, to: number) => from === to ? `会议室 ${from}` : `会议室 ${from}-${to}`,
    parts: ['开放时间', '容纳人数', '预订冲突', '取消规则', '投影设备', '楼层指引', '门牌名称', '清洁间隔', '周末安排', '访客登记'],
    files: ['src/booking.js', 'src/rooms.js', 'src/calendar.js', 'src/notice.js', 'test/booking.test.js', 'test/rooms.test.js', 'README.md', 'src/hours.js'],
    lines: [
      (room: string, part: string, n: number) => `${room}的${part}和表里写的一样，已经核对了 ${n} 处。`,
      (room: string, part: string, n: number) => `在 src/rooms.js 第 ${n} 行，${room}的${part}少写了一个条件，结束时间等于开始时间也会被接受。`,
      (room: string, part: string, n: number) => `${room}有 ${n} 条旧预订没有${part}，页面上显示为空白，数据本身没有错。`,
      (room: string, part: string, n: number) => `把${room}的${part}改成从同一个地方读取以后，重复的写法少了 ${n} 处。`,
      (room: string, part: string, n: number) => `${room}的${part}在夏令时那一周会差一个小时，测试里用 ${n} 个日期可以重现。`,
      (room: string, part: string, n: number) => `跑测试之前要先启动本地的预订服务，否则${room}关于${part}的 ${n} 个测试会超时。`,
    ],
    question: (room: string, part: string) => `${room}的${part}是按当地时间算的吗？`,
    otherwise: '按当地时间处理，并写进报告。',
    answer: (part: string) => `是的，${part}一律按大楼所在地的时间。`,
    forOwner: (rooms: string) => `${rooms}里有几间已经停用，要不要保留它们的旧预订？`,
    keep: '保留旧预订，页面上标成停用。',
    task: (rooms: string, parts: string) => `核对${rooms}的预订数据和页面显示，重点看${parts}。\n先读代码和测试，再把每一处不一致写清楚：在哪个文件、哪一行，怎么重现，应该是什么样。`,
    done: ['每一处不一致都有文件和行号', '没有核对的部分写明原因'],
    rule: (rooms: string) => `${rooms}的时间都写成 09:00 这样的格式`, why: '这样各组的结果可以直接合在一起比较',
    result: (rooms: string, n: number) => `${rooms}已经核对完，发现 ${n} 处不一致，都写明了位置。`,
  },
  en: {
    room: (from: number, to: number) => from === to ? `Room ${from}` : `Rooms ${from}-${to}`,
    parts: ['opening hours', 'seat numbers', 'double bookings', 'cancellation rules', 'projectors', 'floor plans', 'name plates', 'cleaning breaks', 'weekend hours', 'visitor lists'],
    files: ['src/booking.js', 'src/rooms.js', 'src/calendar.js', 'src/notice.js', 'test/booking.test.js', 'test/rooms.test.js', 'README.md', 'src/hours.js'],
    lines: [
      (room: string, part: string, n: number) => `${room}: the ${part} are as the table says, compared in ${n} places.`,
      (room: string, part: string, n: number) => `${room}: src/rooms.js line ${n} lacks a condition for the ${part}, so a booking may end at the moment it begins.`,
      (room: string, part: string, n: number) => `${room}: ${n} old bookings have no ${part}. The page shows a blank there, the data itself is right.`,
      (room: string, part: string, n: number) => `${room}: since the ${part} are read from one place, ${n} copies of the same lines are gone.`,
      (room: string, part: string, n: number) => `${room}: the ${part} are off by one hour in the week the clocks change; ${n} dates in the tests show it.`,
      (room: string, part: string, n: number) => `${room}: start the local booking service before running the tests, or ${n} tests about the ${part} run out of time.`,
    ],
    question: (room: string, part: string) => `Are the ${part} of ${room.toLowerCase()} in local time?`,
    otherwise: 'I will treat them as local time and say so in my report.',
    answer: (part: string) => `Yes, the ${part} are always in the time of the building.`,
    forOwner: (rooms: string) => `Some of ${rooms.toLowerCase()} are no longer used. Should their old bookings stay?`,
    keep: 'Keep the old bookings and mark the rooms as closed.',
    task: (rooms: string, parts: string) => `Compare the bookings of ${rooms.toLowerCase()} with what the page shows, above all ${parts}.\nRead the code and the tests first, then describe every difference: which file and line, how to see it, and what it should be.`,
    done: ['Every difference has a file and a line', 'What was not compared is named with a reason'],
    rule: (rooms: string) => `Times of ${rooms.toLowerCase()} are written like 09:00`, why: 'so that the results of all crews can be compared directly',
    result: (rooms: string, n: number) => `${rooms} are compared. ${n} differences were found, each with its place.`,
  },
} as const;

/** The title of the whole mission. */
export const titleFor = (agents: number, language: Language): string => WORDS[language].room(1, agents);

export function rangeOf({ title }: Pick<AgentRow, 'title'>): Range {
  const [from, to = from] = (/(\d+)(?:-(\d+))?$/.exec(title) ?? []).slice(1).map(text => text === undefined ? undefined : Number(text));
  if (from === undefined || to === undefined) throw new Error(`No rooms in the title "${title}"`);
  return { from, to };
}

const roomsOf = ({ from, to }: Range): number[] => Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** In a mission with a repository every worker changes the file of its room. */
const changesFiles = ({ workspace }: MissionState): boolean => workspace?.base != null;

/** What this agent writes in the step that it is in. */
export function changeFor(state: MissionState, id: string): { path: string; content: string } | null {
  const agent = state.agents[id]!;
  if (!changesFiles(state) || agent.role !== 'worker' || agent.steps !== WORKER_STEPS - 1) return null;
  const { from } = rangeOf(agent);
  return { path: roomFile(from), content: roomText(from, '09:00') };
}

/** Always the same for the same numbers, and spread evenly enough. */
const pick = (...numbers: number[]): number => numbers.reduce((sum, number) => Math.imul(sum ^ number, 0x01000193) >>> 0, 0x811c9dc5) >>> 3;
const oneOf = <T>(items: readonly T[], ...numbers: number[]): T => items[pick(...numbers) % items.length]!;

/** Some sentences about a room, different for every room and step. */
function talk({ language }: MissionState, room: number, step: number, sentences: number): string {
  const words = WORDS[language];
  return Array.from({ length: sentences }, (_, index) =>
    oneOf(words.lines, room, step, index)(words.room(room, room), oneOf(words.parts, room, index, step), pick(room, index) % 180 + 2)).join(language === 'zh' ? '' : ' ');
}

/** The rooms that this agent has not given to anybody yet. */
function openRooms(state: MissionState, agent: AgentRow): Range {
  const { from, to } = rangeOf(agent);
  const given = agent.children.map(id => state.agents[id]!).filter(child => !child.checks).map(child => rangeOf(child).to);
  return { from: Math.max(from, ...given) + 1, to };
}

/** As many crews as make the tree use all its levels. The program keeps a fifth of the agents back, so a second wave may be needed. */
function handOn(state: MissionState, agent: AgentRow): DelegateItem[] {
  const words = WORDS[state.language];
  const open = openRooms(state, agent);
  const rest = open.to - open.from + 1;
  const levels = Math.min(agent.grant.depth, state.limits.depth - agent.depth);
  const { agents } = left(state, agent.id);
  const most = Math.min(state.limits.children, agents);
  const alone = levels < 2 || rest <= state.limits.children;
  const crews = Math.min(most, Math.max(2, Math.ceil(rest ** (1 / levels))));
  const size = alone ? 1 : Math.min(Math.ceil(rest / crews), 1 + Math.floor((agents - crews) * 0.8 / crews));
  const items: DelegateItem[] = [];
  for (let from = open.from; from <= open.to && items.length < (alone ? most : crews); from += size) {
    const to = Math.min(open.to, from + size - 1);
    const rooms = words.room(from, to);
    const parts = [oneOf(words.parts, from, 1), oneOf(words.parts, from, 2)].join(state.language === 'zh' ? '、' : ' and ');
    items.push({
      key: `r${from}`, title: rooms, goal: words.task(rooms, parts), role: from === to ? 'worker' : 'manager', write: changesFiles(state), paths: changesFiles(state) ? roomsOf({ from, to }).map(roomFile) : [], doneWhen: [...words.done], added: [], after: [], share: 0,
    });
  }
  return items;
}

/** Whoever was asked in this prompt answers now. */
function answers(state: MissionState, agent: AgentRow): StepOutput['messages'] {
  const shown = new Set(agent.shown?.mail);
  return state.messages.filter(row => shown.has(row.id) && row.kind === 'question').map(row => {
    const plain = WORDS[state.language].answer(oneOf(WORDS[state.language].parts, rangeOf(agent).from));
    return { to: row.from, kind: 'answer', plain, body: plain, replyTo: row.id, ifNoAnswer: null };
  });
}

/** What this agent says at the end of the step that it is in. */
export function answerFor(state: MissionState, id: string): StepOutput {
  const agent = state.agents[id]!;
  const plays = agent.role === 'worker' ? work : lead;
  const { messages = [], ...output } = plays(state, agent);
  const { from } = rangeOf(agent);
  return quietStep({ summary: talk(state, from, agent.steps, 1), notes: talk(state, from, agent.steps, 4), ...output, messages: [...answers(state, agent), ...messages] });
}

function lead(state: MissionState, agent: AgentRow): Partial<StepOutput> {
  if (livingChildren(state, agent.id).length) return { next: 'wait' };
  const words = WORDS[state.language];
  const range = rangeOf(agent);
  const open = openRooms(state, agent);
  if (open.from > open.to) return finished(state, agent);
  const rooms = words.room(range.from, range.to);
  const first = agent.steps === 1;
  return {
    next: 'wait', delegate: handOn(state, agent),
    rules: first && agent.parentId !== null ? [{ text: words.rule(rooms), reason: words.why, quote: null }] : [],
    askOwner: first && range.from % 10 === 3 ? [{ question: words.forOwner(rooms), options: [], ifNoAnswer: words.keep, blocking: false }] : [],
  };
}

function work(state: MissionState, agent: AgentRow): Partial<StepOutput> {
  const words = WORDS[state.language];
  const { from: room } = rangeOf(agent);
  if (agent.steps >= WORKER_STEPS) return finished(state, agent);
  if (agent.steps > 1) {
    const plain = talk(state, room, agent.steps, 1);
    return {
      board: [{ plain, detail: talk(state, room, agent.steps, 3), evidence: [`${oneOf(words.files, room, 5)}:${pick(room) % 300 + 1}`] }],
      messages: [{ to: 'parent', kind: 'inform', plain, body: talk(state, room, agent.steps, 5), replyTo: null, ifNoAnswer: null }],
      terms: room % 12 === 0 ? [{ term: words.room(room, room), meaning: plain }] : [],
    };
  }
  const siblings = state.agents[agent.parentId!]!.children.map(id => state.agents[id]!).filter(row => row !== agent && !ended(row));
  const plain = words.question(words.room(room, room), oneOf(words.parts, room, 3));
  if (room % 3 || !siblings.length) return {};
  return { next: 'wait', messages: [{ to: oneOf(siblings, room).id, kind: 'question', plain, body: `${plain}\n${talk(state, room, 1, 2)}`, replyTo: null, ifNoAnswer: words.otherwise }] };
}

function finished(state: MissionState, agent: AgentRow): Partial<StepOutput> {
  const words = WORDS[state.language];
  const { from, to } = rangeOf(agent);
  const found = pick(from) % 7 + 1;
  const plain = words.result(words.room(from, to), found);
  const lines = Array.from({ length: 12 }, (_, index) => `- ${talk(state, from, index + 10, 1)}`);
  return {
    next: 'done',
    report: { outcome: 'completed', plain, result: `${plain}\n\n${lines.join('\n')}`, verdict: 'none', claims: [], failures: [], decisions: from % 5 ? [] : [words.otherwise], open: [] },
  };
}

/** The files that a command line program would have opened in this step. */
export function filesOf(state: MissionState, id: string): ToolDigest[] {
  const { from } = rangeOf(state.agents[id]!);
  const { files } = WORDS[state.language];
  return [...files.slice(0, 5), roomFile(from)].map(target => ({ op: 'read', target, ok: true, times: 1 }));
}
