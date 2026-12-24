// What the field, the list and the inspector read out of a mission: the mark of an agent, its place in the tree, whom it
// talks to. Pure functions over MissionState; nothing here changes it.
import type { AgentRow, AlertLevel, AlertRow, MissionState, TicketRow, WaitFor } from '../../lib/fleet-api';
import type { Pair } from './fleetWords';

/** What the mark of an agent says. Shape and colour follow from it (fleetPaint.ts). */
export type MarkKind = 'run' | 'you' | 'err' | 'hand' | 'ready' | 'wait' | 'ok' | 'stop';
/** In the order of attention; legend, filter and counts use it. */
export const MARK_KINDS: readonly MarkKind[] = ['run', 'you', 'err', 'hand', 'ready', 'wait', 'ok', 'stop'];

/** Up to this many agents are shown as a tree with names instead of marks. */
export const TREE_LIMIT = 40;

/** asking: agents with an open ticket. The page has to lead there, so it wins over everything else. */
export function markOf(row: AgentRow, asking: ReadonlySet<string>): MarkKind {
  if (asking.has(row.id)) return 'you';
  if (row.status === 'running') return 'run';
  if (row.status === 'done') return 'ok';
  if (row.status === 'failed') return 'err';
  if (row.status === 'stopped') return 'stop';
  if (row.status === 'ready') return 'ready';
  const reason = row.wait?.for;
  return reason === 'owner' ? 'you' : reason === 'check' || reason === 'landing' ? 'hand' : 'wait';
}

/** For the legend and the filter: one word pair for each mark. */
export const MARK_WORDS: Record<MarkKind, Pair> = {
  run: ['在做', 'Working'],
  you: ['等你处理', 'Waiting for you'],
  err: ['没做成', 'Failed'],
  hand: ['等检查和落地', 'Being checked'],
  ready: ['排队', 'In line'],
  wait: ['在等别人', 'Waiting for others'],
  ok: ['做完了', 'Done'],
  stop: ['已停止', 'Stopped'],
};

const WAIT_WORDS: Partial<Record<WaitFor, Pair>> = {
  siblings: ['等前面的人做完', 'Waits for work before it'],
  children: ['等下级做完', 'Waits for its own agents'],
  mail: ['等同事回话', 'Waits for an answer'],
  check: ['等别人检查', 'Waits for a check'],
  landing: ['等着落地', 'Waits to land'],
};
/** The state of one agent in words. Where the mark covers several reasons, this names the one. */
export function stateWord(row: AgentRow, asking: ReadonlySet<string>, t: (zh: string, en: string) => string): string {
  const kind = markOf(row, asking);
  const exact = kind === 'wait' || kind === 'hand' ? row.wait && WAIT_WORDS[row.wait.for] : undefined;
  return t(...(exact ?? MARK_WORDS[kind]));
}

export const askingOf = (tickets: Record<string, TicketRow>): ReadonlySet<string> =>
  new Set(Object.values(tickets).flatMap(ticket => ticket.answer === null && ticket.agentId ? [ticket.agentId] : []));

const LEVELS: readonly AlertLevel[] = ['note', 'look', 'act'];
/** The highest open alert of each agent. Notes are only for the list of alerts. */
export function flaggedOf(alerts: Record<string, AlertRow>): ReadonlyMap<string, AlertLevel> {
  const found = new Map<string, AlertLevel>();
  for (const alert of Object.values(alerts)) {
    if (alert.closed || alert.level === 'note') continue;
    for (const id of alert.agentIds) {
      const known = found.get(id);
      if (!known || LEVELS.indexOf(alert.level) > LEVELS.indexOf(known)) found.set(id, alert.level);
    }
  }
  return found;
}

/** Leads and managers head a crew, also before they have made one: then their place does not change when they do. */
export const headsCrew = (row: AgentRow): boolean => row.role === 'lead' || row.role === 'manager' || row.children.length > 0;
export const leadOf = (mission: MissionState): AgentRow | undefined => mission.agents[mission.order[0] ?? ''];

/** From the lead down to the agent, both included. */
export function chainOf(mission: MissionState, id: string): string[] {
  const chain: string[] = [];
  for (let row: AgentRow | undefined = mission.agents[id]; row; row = row.parentId ? mission.agents[row.parentId] : undefined) chain.unshift(row.id);
  return chain;
}
export const within = (mission: MissionState, rootId: string, id: string): boolean => chainOf(mission, id).includes(rootId);

export interface TreeRow { row: AgentRow; level: number }
/** The agent and everything below it, in the order of a table of contents. */
export function treeOf(mission: MissionState, rootId: string): TreeRow[] {
  const found: TreeRow[] = [];
  const visit = (id: string, level: number) => {
    const row = mission.agents[id];
    if (!row) return;
    found.push({ row, level });
    for (const child of row.children) visit(child, level + 1);
  };
  visit(rootId, 0);
  return found;
}
/** Whether the agent and everything below it fit into a tree with names. */
export function showsTree(mission: MissionState, rootId: string): boolean {
  let left = TREE_LIMIT;
  const fits = (id: string): boolean => {
    left -= 1;
    return left >= 0 && (mission.agents[id]?.children ?? []).every(fits);
  };
  return fits(rootId) || !mission.agents[rootId]?.children.some(id => mission.agents[id] && headsCrew(mission.agents[id]));
}

export interface CrewIn {
  /** The manager at its head. */
  id: string;
  /** Its members that do not head a crew of their own, in the order of creation. */
  members: string[];
  /** 0 is the branch itself, 1 a crew in it, 2 a crew inside that crew. */
  level: number;
}
export interface BranchIn { id: string; crews: CrewIn[] }
/**
 * The branches below an agent and the crews in them. Members of the agent itself come first, as a branch with its own id.
 * Places follow from the order of creation only, never from the state of an agent.
 */
export function branchesOf(mission: MissionState, rootId: string): BranchIn[] {
  const root = mission.agents[rootId];
  if (!root) return [];
  const rows = (ids: string[]) => ids.flatMap(id => mission.agents[id] ?? []);
  const leaves = (row: AgentRow) => rows(row.children).filter(child => !headsCrew(child)).map(child => child.id);
  const heads = (row: AgentRow) => rows(row.children).filter(headsCrew);
  const crews = (row: AgentRow, level: number): CrewIn[] => {
    const members = leaves(row);
    const below = heads(row).flatMap(child => crews(child, level + 1));
    return members.length || level > 0 ? [{ id: row.id, members, level }, ...below] : below;
  };
  const own = leaves(root);
  const branches = heads(root).map(row => ({ id: row.id, crews: crews(row, 0) }));
  return own.length ? [{ id: root.id, crews: [{ id: root.id, members: own, level: 0 }] }, ...branches] : branches;
}

const PARTNERS = 12;
export interface Relations {
  chain: string[];
  children: string[];
  /** The agents it wrote with last, newest first. */
  partners: string[];
}
export function relationsOf(mission: MissionState, id: string): Relations {
  const partners = new Set<string>();
  for (let index = mission.messages.length - 1; index >= 0 && partners.size < PARTNERS; index -= 1) {
    const message = mission.messages[index]!;
    const other = message.from === id ? message.to : message.to === id ? message.from : null;
    if (other && mission.agents[other]) partners.add(other);
  }
  return { chain: chainOf(mission, id), children: [...mission.agents[id]?.children ?? []], partners: [...partners] };
}

export function countMarks(mission: MissionState, rootId: string, asking: ReadonlySet<string>): Record<MarkKind, number> {
  const counts = Object.fromEntries(MARK_KINDS.map(kind => [kind, 0])) as Record<MarkKind, number>;
  for (const { row } of treeOf(mission, rootId)) counts[markOf(row, asking)] += 1;
  return counts;
}

export interface ListFilter { text: string; kind: MarkKind | null }
export function filterTree(rows: TreeRow[], filter: ListFilter, asking: ReadonlySet<string>): TreeRow[] {
  const words = filter.text.trim().toLowerCase();
  return rows.filter(({ row }) => (!filter.kind || markOf(row, asking) === filter.kind)
    && (!words || `${row.id} ${row.place} ${row.title} ${row.said}`.toLowerCase().includes(words)));
}

/** The rows of a long list that have to be in the page. */
export function visibleRange(scrollTop: number, height: number, rowHeight: number, count: number, over = 10): { from: number; to: number } {
  const from = Math.max(0, Math.floor(scrollTop / rowHeight) - over);
  return { from: Math.min(from, count), to: Math.min(count, Math.ceil((scrollTop + height) / rowHeight) + over) };
}
