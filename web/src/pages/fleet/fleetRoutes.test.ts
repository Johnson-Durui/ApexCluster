import { describe, expect, it } from 'vitest';
import { layoutField, spotsOf, type Spot } from './fleetLayout';
import { mailCurve, MARGIN, rounded, waysUp } from './fleetRoutes';

const crew = (id: string, level: number, count: number) => ({ id, level, members: Array.from({ length: count }, (_, index) => `${id}-${index}`) });
const branches = Array.from({ length: 5 }, (_, index) => ({
  id: `b${index}`,
  crews: [crew(`b${index}`, 0, 3), crew(`b${index}c`, 1, 9), crew(`b${index}d`, 2, 30), crew(`b${index}e`, 2, 14), crew(`b${index}f`, 1, 22)],
}));
const layout = layoutField({ w: 1200, h: 800 }, branches);
const spots = spotsOf(layout);
const wayUp = waysUp(layout, spots);

/** The corners and ends of a line; its rounded corners are followed close enough by their ends. */
const points = (path: string) => [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
type Point = ReturnType<typeof points>[number];
function crosses(way: Point[], { cx, cy, r }: Spot): boolean {
  return way.slice(1).some((to, index) => {
    const from = way[index]!;
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const nearest = Math.min(1, Math.max(0, ((cx - from.x) * dx + (cy - from.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(from.x + dx * nearest - cx, from.y + dy * nearest - cy) < r * 0.8;
  });
}

describe('the way up', () => {
  it('starts at the agent and ends at the one above it', () => {
    const [start, end] = [points(wayUp('b1d-4')!)[0]!, points(wayUp('b1d-4')!).at(-1)!];
    expect(Math.hypot(start.x - spots.get('b1d-4')!.cx, start.y - spots.get('b1d-4')!.cy)).toBeLessThan(12);
    expect(Math.hypot(end.x - spots.get('b1d')!.cx, end.y - spots.get('b1d')!.cy)).toBeLessThan(12);
  });

  it('leads from a crew inside a crew to that crew, from a crew to its branch, and from a branch out of the field', () => {
    const end = (id: string) => points(wayUp(id)!).at(-1)!;
    const near = (id: string, head: string) => Math.hypot(end(id).x - spots.get(head)!.cx, end(id).y - spots.get(head)!.cy) < 12;
    expect(near('b2d', 'b2c')).toBe(true);
    expect(near('b2e', 'b2c')).toBe(true);
    expect(near('b2f', 'b2')).toBe(true);
    expect(near('b2-0', 'b2')).toBe(true);
    expect(end('b2').y).toBe(-MARGIN);
  });

  it('covers no mark on its way', () => {
    const covered = [...spots.keys()].flatMap(id => {
      const way = points(wayUp(id)!);
      return [...spots].filter(([other, spot]) => other !== id && crosses(way, spot)).map(([other]) => `${id} over ${other}`);
    });
    expect(covered).toEqual([]);
  });

  it('knows nobody outside the field', () => {
    expect(wayUp('nobody')).toBeNull();
  });
});

it('rounds corners and leaves out points that are given twice', () => {
  expect(rounded([[0, 0], [0, 0], [20, 0], [20, 30]])).toBe('M0 0L15 0Q20 0 20 5L20 30');
});

it('draws mail from edge to edge, bent, and copes with an agent that writes to itself', () => {
  const [from, control, to] = points(mailCurve({ cx: 0, cy: 0, r: 5 }, { cx: 100, cy: 0, r: 5 }));
  expect(Math.hypot(from!.x, from!.y)).toBeCloseTo(8, 0);
  expect(Math.hypot(to!.x - 100, to!.y)).toBeCloseTo(8, 0);
  expect(control!.y).toBe(-20);
  expect(mailCurve({ cx: 3, cy: 3, r: 5 }, { cx: 3, cy: 3, r: 5 })).not.toContain('NaN');
});
