// Who does what in an invented mission, before anything has happened: a tree of agents with titles and tasks.
import { BRANCHES, CHECK, CHECK_GOAL, MANAGE_GOAL, PARTS, REQUEST, TASKS, TITLE } from './fixtureWords';
import type { AgentRole } from '../../lib/fleet-api';
import type { Pair } from './fleetWords';

/** A number from 0 to 1. The same seed always gives the same row. */
export type Random = () => number;
export function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = state + 0x6d2b79f5 >>> 0;
    let mixed = Math.imul(state ^ state >>> 15, 1 | state);
    mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}
export const between = (random: Random, low: number, high: number): number => low + Math.floor(random() * (high - low + 1));
export const pick = <T>(random: Random, list: readonly T[]): T => list[Math.floor(random() * list.length)]!;

export interface Plan {
  parent: Plan | null;
  role: AgentRole;
  title: Pair;
  goal: Pair;
  /** What it is about, for the sentences it says. */
  subject: Pair;
  /** Files it may change; empty for a reader. */
  paths: string[];
  children: Plan[];
}

const fill = (text: Pair, subject: Pair): Pair => [text[0].replace('{n}', subject[0]), text[1].replace('{n}', subject[1])];
const slug = (subject: Pair): string => subject[1].toLowerCase().replace(/[^a-z]+/g, '-');

function manager(parent: Plan, subject: Pair): Plan {
  const plan: Plan = { parent, role: 'manager', title: subject, goal: fill(MANAGE_GOAL, subject), subject, paths: [], children: [] };
  parent.children.push(plan);
  return plan;
}
function members(parent: Plan, count: number, folder: string, offset: number): void {
  const { subject } = parent;
  for (let index = 0; index < count; index += 1) {
    const last = count > 3 && index === count - 1;
    const task = TASKS[(index + offset) % TASKS.length]!;
    const round = Math.floor(index / TASKS.length) + 1;
    const again = (title: Pair): Pair => round > 1 ? [`${title[0]} ${round}`, `${title[1]} ${round}`] : title;
    parent.children.push(last
      ? { parent, role: 'checker', title: fill(CHECK, subject), goal: fill(CHECK_GOAL, subject), subject, paths: [], children: [] }
      : { parent, role: 'worker', title: again(task.title(subject)), goal: task.goal(subject), subject, paths: task.write ? [`${folder}/${slug(subject)}/${round > 1 ? round : ''}${task.file}`] : [], children: [] });
  }
}
/** Shares that differ, as they do in real work, and add up to the whole. */
function shares(random: Random, total: number, parts: number): number[] {
  const weights = Array.from({ length: parts }, () => 0.4 + random());
  const sum = weights.reduce((all, weight) => all + weight, 0);
  const counts = weights.map(weight => Math.max(1, Math.floor(weight / sum * total)));
  let rest = total - counts.reduce((all, count) => all + count, 0);
  for (let index = 0; rest !== 0; index = (index + 1) % parts) {
    const step = Math.sign(rest);
    if (counts[index]! + step < 1) continue;
    counts[index]! += step;
    rest -= step;
  }
  return counts;
}

/** The lead and `agents - 1` below it. Large missions get branches, crews and crews inside crews. */
export function planMission(agents: number, random: Random): Plan {
  const lead: Plan = { parent: null, role: 'lead', title: TITLE, goal: REQUEST, subject: ['RoomDesk', 'RoomDesk'], paths: [], children: [] };
  const below = agents - 1;
  if (below <= 8) {
    lead.subject = BRANCHES[0]!.crews[0]!;
    members(lead, below, BRANCHES[0]!.folder, 1);
    return lead;
  }
  const branches = Math.min(BRANCHES.length, Math.max(2, Math.round(Math.sqrt(below / 2))));
  shares(random, below, branches).forEach((share, index) => {
    const words = BRANCHES[index]!;
    const branch = manager(lead, words.title);
    if (share <= 9) {
      members(branch, share - 1, words.folder, index);
      return;
    }
    const crews = Math.min(words.crews.length, Math.max(2, Math.round((share - 1) / between(random, 8, 12))));
    shares(random, share - 1, crews).forEach((size, place) => {
      const crew = manager(branch, words.crews[place]!);
      if (size <= between(random, 10, 17)) {
        members(crew, size - 1, words.folder, index + place);
        return;
      }
      const parts = Math.min(PARTS.length, Math.max(2, Math.round((size - 3) / 9)));
      const own = 2;
      members(crew, own, words.folder, index);
      shares(random, size - 1 - own, parts).forEach((count, number) => {
        const [subject, part] = [words.crews[place]!, PARTS[number]!];
        const inside = manager(crew, [`${subject[0]}的${part[0]}`, `${subject[1]} ${part[1].toLowerCase()}`]);
        inside.title = part;
        members(inside, count - 1, words.folder, number);
      });
    });
  });
  return lead;
}

export const planned = (plan: Plan): Plan[] => [plan, ...plan.children.flatMap(planned)];
