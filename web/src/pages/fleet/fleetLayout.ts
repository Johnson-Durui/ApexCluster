// Where everything stands in the field. Pure: the same branches and the same size always give the same picture, and the
// state of an agent is not an input. One mark size for the whole field, because a size would read as a value.
import type { BranchIn } from './fleetModel';

export interface Size { w: number; h: number }
export interface Box { x: number; y: number; w: number; h: number }
/**
 * The room of one member, and how much can be read: every name, the names of the crews, or only the marks. Without a
 * title line the mark of the manager stands first among its members.
 */
export interface Cell { w: number; h: number; reads: 'names' | 'crews' | 'marks' }
export interface CrewBox extends Box {
  id: string; level: number; members: string[]; cols: number;
  branchId: string;
  /** The crew around it, or its branch. */
  above: string;
  /** Top of the shelf it hangs from. All crews of a shelf start on one line, below the last of the lines above them. */
  shelf: number;
}
export interface BranchBox extends Box { id: string }
/** The line above a crew and all crews inside it, one for each shelf they stand on. drop: how far below the line of the crew around it. */
export interface Rule { id: string; x: number; y: number; w: number; drop: number }
export interface FieldLayout { cell: Cell; height: number; branches: BranchBox[]; crews: CrewBox[]; rules: Rule[] }

export const HEAD = { branch: 36, crew: 20, bare: 6 } as const;
/** How much lower the line above a crew inside a crew is drawn. */
export const DROP = 7;
const GAP = { column: 36, branch: 20, crew: 14, shelf: 12 } as const;
/** Below this the names of crews lose the word in which they differ, although there is room beside them. */
const NAME_MIN = 130;
const COLUMN_MIN = 280;
/** Columns that end early share out this much between their branches, not more: one branch should not float alone. */
const AIR = 64;

const squares = (from: number, to: number, reads: Cell['reads']): Cell[] =>
  Array.from({ length: (from - to) * 2 + 1 }, (_, step) => from - step / 2).map(side => ({ w: side, h: side, reads }));
/** From the best to the smallest that can still be told apart. */
const CELLS: readonly Cell[] = [
  ...[[232, 36], [208, 32], [184, 30], [164, 28], [148, 26], [132, 24], [118, 22]].map(([w, h]): Cell => ({ w: w!, h: h!, reads: 'names' })),
  ...squares(30, 14, 'crews'), ...squares(19, 10, 'marks'),
];
/** What has to scroll anyway does not have to be tiny. */
const SCROLLING: Cell = { w: 13, h: 13, reads: 'marks' };
const ROOM = [4, 8, 12, 16, 24, 32, 40, 48, 64, 80, 96, 128, 160, 192, 256, 320, 384, 512, 768, 1024, 1536, 2048];
/** Room is kept in steps, so that one more member rarely moves a line. */
export const roomFor = (members: number): number => ROOM.find(step => step >= members) ?? Math.ceil(members / 1024) * 1024;

/** A line of its own for the name of a crew. The members of the branch itself stand right below its title. */
const headOf = (level: number, cell: Cell): number => cell.reads === 'marks' || level === 0 ? HEAD.bare : HEAD.crew;

interface Shelves { height: number; crews: CrewBox[]; rules: Rule[] }
/** The crews of one branch from left to right, on as many shelves as they need. */
function shelve({ id: branchId, crews }: BranchIn, width: number, cell: Cell, rows: number): Shelves {
  const maxCols = Math.max(1, Math.floor(width / cell.w));
  const bare = cell.reads === 'marks';
  const minCols = Math.min(maxCols, bare ? 3 : Math.ceil(NAME_MIN / cell.w));
  const boxes: CrewBox[] = [];
  const rules: Rule[] = [];
  /** The open line of each level on this shelf. */
  let lines: Rule[] = [];
  /** The crews around this one, by level, and itself. */
  const around: string[] = [];
  let x = 0;
  let shelf = HEAD.branch;
  let row: CrewBox[] = [];
  /** Names that stand at different heights would look like a mistake, so the deepest crew decides for its whole shelf. */
  const settle = (): number => {
    const drop = Math.max(0, ...row.map(crew => crew.level - 1)) * DROP;
    for (const crew of row) crew.y = shelf + drop;
    return drop + Math.max(0, ...row.map(crew => crew.h));
  };
  for (const crew of crews) {
    const room = roomFor(crew.members.length + (bare ? 1 : 0));
    const cols = Math.min(maxCols, Math.max(Math.ceil(room / rows), minCols));
    const w = cols * cell.w;
    const h = headOf(crew.level, cell) + Math.ceil(room / cols) * cell.h;
    if (x > 0 && x + w > width) {
      shelf += settle() + GAP.shelf;
      x = 0;
      row = [];
      lines = [];
    }
    around[crew.level] = crew.id;
    const box: CrewBox = { ...crew, branchId, above: crew.level > 1 ? around[crew.level - 1]! : branchId, shelf, x, y: shelf, w, h, cols };
    boxes.push(box);
    row.push(box);
    lines = lines.slice(0, crew.level + 1);
    for (let level = 1; level <= crew.level; level += 1) {
      const line = lines[level];
      if (line?.id === around[level]) line!.w = x + w - line!.x;
      else rules.push(lines[level] = { id: around[level]!, x, y: shelf + (level - 1) * DROP, w, drop: level > 1 ? DROP : 0 });
    }
    x += w + GAP.crew;
  }
  return { height: crews.length ? shelf + settle() : HEAD.branch, crews: boxes, rules };
}

/** Flat and wide or narrow and high, whichever makes the branch lowest. */
function lowest(branch: BranchIn, width: number, cell: Cell): Shelves {
  let best = shelve(branch, width, cell, 1);
  for (const rows of [2, 3, 4, 5, 6, 8, 10, 12, 16, 24]) {
    const next = shelve(branch, width, cell, rows);
    if (next.height < best.height - 0.5) best = next;
  }
  return best;
}

/** The column of each branch when they fill `count` columns in order and the tallest column is as low as possible. */
function columnsOf(heights: number[], count: number): number[] {
  const fill = (limit: number): number[] => {
    let column = 0;
    let used = 0;
    return heights.map(height => {
      if (used && used + GAP.branch + height > limit) {
        column += 1;
        used = 0;
      }
      used += (used ? GAP.branch : 0) + height;
      return column;
    });
  };
  let low = Math.max(...heights);
  let high = heights.reduce((sum, height) => sum + height + GAP.branch, 0);
  while (high - low > 1) {
    const middle = (low + high) / 2;
    if (fill(middle).at(-1)! < count) high = middle;
    else low = middle;
  }
  return fill(high);
}

function arrange(size: Size, branches: BranchIn[], cell: Cell, count: number): FieldLayout {
  const width = (size.w - GAP.column * (count - 1)) / count;
  const parts = branches.map(branch => lowest(branch, width, cell));
  const columns = columnsOf(parts.map(part => part.height), count);
  const ends = Array.from({ length: count }, () => 0);
  columns.forEach((column, index) => { ends[column]! += parts[index]!.height + (ends[column] ? GAP.branch : 0); });
  const height = Math.max(...ends);
  const target = Math.max(height, size.h);
  const layout: FieldLayout = { cell, height, branches: [], crews: [], rules: [] };
  const next = Array.from({ length: count }, () => 0);
  parts.forEach((part, index) => {
    const column = columns[index]!;
    const inside = columns.filter(other => other === column).length;
    const air = inside > 1 ? Math.min(AIR, (target - ends[column]!) / (inside - 1)) : 0;
    const x = column * (width + GAP.column);
    const y = next[column]!;
    layout.branches.push({ id: branches[index]!.id, x, y, w: width, h: part.height });
    layout.crews.push(...part.crews.map(crew => ({ ...crew, x: crew.x + x, y: crew.y + y, shelf: crew.shelf + y })));
    layout.rules.push(...part.rules.map(rule => ({ ...rule, x: rule.x + x, y: rule.y + y })));
    next[column] = y + part.height + GAP.branch + air;
  });
  return layout;
}

/** The largest marks that fit the size. Where not even the smallest fit, the field is higher than the size and scrolls. */
export function layoutField(size: Size, branches: BranchIn[]): FieldLayout {
  if (!branches.length || size.w < 1) return { cell: CELLS[0]!, height: 0, branches: [], crews: [], rules: [] };
  const counts = Array.from({ length: Math.min(branches.length, Math.max(1, Math.floor(size.w / COLUMN_MIN))) }, (_, index) => index + 1);
  const attempt = (cell: Cell) => counts.map(count => arrange(size, branches, cell, count)).reduce((best, next) => next.height < best.height - 0.5 ? next : best);
  let first = 0;
  let last = CELLS.length - 1;
  let found: FieldLayout | undefined;
  while (first <= last) {
    const middle = (first + last) >> 1;
    const next = attempt(CELLS[middle]!);
    if (next.height <= size.h) {
      found = next;
      last = middle - 1;
    } else first = middle + 1;
  }
  return found ?? attempt(SCROLLING);
}

/** The place of one agent: the middle and size of its mark, and the box that belongs to it alone. */
/** How far the name of each crew may run: up to the next crew on its shelf, else to the end of its branch. */
export function nameRooms({ branches, crews }: FieldLayout): Map<string, number> {
  return new Map(crews.map(crew => {
    const next = crews.filter(other => other.branchId === crew.branchId && other.shelf === crew.shelf && other.x > crew.x).map(other => other.x - GAP.crew);
    const branch = branches.find(box => box.id === crew.branchId)!;
    return [crew.id, Math.min(branch.x + branch.w, ...next) - crew.x];
  }));
}

export interface Spot extends Box { cx: number; cy: number; r: number }
const markSize = (cell: Cell): number => cell.reads === 'names' ? 6 : Math.min(7, cell.h * 0.38);

/** Members stand in their crew, its manager in the title line above them, or first in line where there is no title. */
export function spotsOf(layout: FieldLayout): Map<string, Spot> {
  const spots = new Map<string, Spot>();
  const { cell } = layout;
  const r = markSize(cell);
  const bare = cell.reads === 'marks';
  for (const crew of layout.crews) {
    const place = (id: string, index: number) => {
      const x = crew.x + index % crew.cols * cell.w;
      const y = crew.y + headOf(crew.level, cell) + Math.floor(index / crew.cols) * cell.h;
      spots.set(id, { x, y, w: cell.w, h: cell.h, cx: cell.reads === 'names' ? x + 9 : x + cell.w / 2, cy: y + cell.h / 2, r });
    };
    if (crew.level > 0 && bare) place(crew.id, 0);
    else if (crew.level > 0) spots.set(crew.id, { x: crew.x, y: crew.y + 2, w: 16, h: HEAD.crew - 2, cx: crew.x + 7, cy: crew.y + HEAD.crew / 2 + 1, r: 4.6 });
    crew.members.forEach((id, index) => place(id, bare && crew.level > 0 ? index + 1 : index));
  }
  for (const branch of layout.branches) if (!spots.has(branch.id)) spots.set(branch.id, { x: branch.x, y: branch.y + 5, w: 22, h: HEAD.branch - 8, cx: branch.x + 9, cy: branch.y + HEAD.branch / 2 + 1, r: 7.5 });
  return spots;
}

export function spotAt(spots: ReadonlyMap<string, Spot>, x: number, y: number): string | null {
  for (const [id, spot] of spots) if (x >= spot.x && x < spot.x + spot.w && y >= spot.y && y < spot.y + spot.h) return id;
  return null;
}
