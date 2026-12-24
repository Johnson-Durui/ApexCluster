// A small part of the mission as a tree with names, from left to right. The agent it belongs to stands in the head of the
// page, so the tree starts with those below it. Everybody without agents of their own has a line; a manager stands beside
// its first one, so that the whole takes no more lines than there is work.
import type { Size, Spot } from './fleetLayout';
import type { TreeRow } from './fleetModel';
import { MARGIN, rounded } from './fleetRoutes';

export interface TreeNode extends Spot { id: string; /** Nobody below it, so the rest of the line is free for what it says. */ leaf: boolean }
export interface TreeLayout {
  height: number;
  /** How much a line has room for: small words, larger words, or two lines of text. */
  type: 'small' | 'large' | 'tall';
  nodes: TreeNode[];
  /** The line from the one above, by agent. */
  ways: Map<string, string>;
}

const LINE = { min: 24, large: 26, tall: 48, max: 88 } as const;
/** Space after a crew, in lines. */
const PAUSE = 0.45;
const INDENT = 26;
const COLUMN = { min: 150, max: 330, share: 0.5 } as const;
/** Where the words of an agent start in its place, so far from the mark that the circle of an alert fits between them. */
export const WORDS_AT = 27;

/** rows: a tree as the model lists it, its root first. */
export function layoutTree([root, ...rows]: readonly TreeRow[], size: Size): TreeLayout {
  const deepest = rows.reduce((most, { level }) => Math.max(most, level), 1);
  const column = Math.min(COLUMN.max, Math.max(COLUMN.min, size.w * COLUMN.share / Math.max(1, deepest - 1)));
  const isLeaf = (index: number) => (rows[index + 1]?.level ?? 0) <= rows[index]!.level;

  let line = 0;
  const lines = rows.map(({ level }, index) => {
    if (index > 0 && isLeaf(index - 1)) line += 1 + (level < rows[index - 1]!.level ? PAUSE : 0);
    return line;
  });
  const high = Math.min(LINE.max, Math.max(LINE.min, size.h / (line + 1)));
  const type = high >= LINE.tall ? 'tall' : high >= LINE.large ? 'large' : 'small';

  const nodes = rows.map(({ row, level }, index): TreeNode => {
    // Whole pixels for the marks and half ones for the lines keep every line equally sharp, also where lines share a way.
    const x = Math.round(INDENT + (level - 1) * column);
    const leaf = isLeaf(index);
    const next = rows.findIndex((other, place) => place > index && other.level <= level);
    const end = next < 0 ? line + 1 : lines[next]!;
    return { id: row.id, leaf, x, y: lines[index]! * high, w: leaf ? size.w - x : column, h: leaf ? high : (end - lines[index]!) * high, cx: x + 9, cy: Math.round((lines[index]! + 0.5) * high) + 0.5, r: type === 'small' ? 5.6 : 7 };
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const ways = new Map(rows.map(({ row }) => {
    const node = byId.get(row.id)!;
    const above = row.parentId === root?.row.id ? undefined : byId.get(row.parentId!);
    const turn = node.x - 7.5;
    // It comes out from behind the words, otherwise a bit of it would show between them and the mark.
    const start = above ? [[above.x + WORDS_AT + 4, above.cy], [turn, above.cy]] as const : [[9.5, -MARGIN], [9.5, node.cy]] as const;
    return [row.id, rounded([...start, ...above ? [[turn, node.cy] as const] : [], [node.cx - node.r - 4, node.cy]])];
  }));
  return { height: rows.length ? (line + 1) * high : 0, type, nodes, ways };
}
