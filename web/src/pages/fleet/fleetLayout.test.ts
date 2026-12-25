import { describe, expect, it } from 'vitest';
import type { BranchIn } from './fleetModel';
import { HEAD, layoutField, nameRooms, roomFor, spotAt, spotsOf, type Box } from './fleetLayout';
import { seeded } from './fixturePlan';

/** Branches with crews of very different size, every third one inside the crew before it. */
function field(agents: number, branches: number, crews: number): BranchIn[] {
  const random = seeded(agents + branches);
  const weights = Array.from({ length: branches * crews }, () => 0.2 + random() ** 2 * 3);
  const sum = weights.reduce((all, weight) => all + weight, 0);
  let next = 0;
  return Array.from({ length: branches }, (_, branch) => ({
    id: `b${branch}`,
    crews: weights.slice(branch * crews, (branch + 1) * crews).map((weight, crew) => ({
      id: `b${branch}c${crew}`, level: crew % 3 === 2 ? 2 : 1,
      members: Array.from({ length: Math.round(weight / sum * agents) }, () => `m${next++}`),
    })),
  }));
}
const touch = (a: Box, b: Box) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
const clashes = (boxes: Box[]) => boxes.flatMap((a, index) => boxes.slice(index + 1).filter(b => touch(a, b)));

const SIZES = [{ w: 1298, h: 906 }, { w: 1658, h: 906 }, { w: 1210, h: 546 }, { w: 375, h: 600 }];
const FLEETS: [number, number, number][] = [[1, 1, 1], [60, 4, 2], [500, 8, 5], [1_200, 9, 11], [2_000, 10, 18], [900, 1, 1]];

describe.each(SIZES)('a field of $w by $h', size => {
  it.each(FLEETS)('holds %i agents in %i branches with %i crews each', (agents, branches, crews) => {
    const input = field(agents, branches, crews);
    const layout = layoutField(size, input);
    expect(clashes(layout.branches)).toEqual([]);
    expect(clashes(layout.crews)).toEqual([]);
    const rooms = nameRooms(layout);
    const names = layout.crews.map(crew => ({ x: crew.x, y: crew.y, w: rooms.get(crew.id)!, h: HEAD.crew }));
    expect(clashes(names)).toEqual([]);
    expect(names.every((name, index) => name.w >= layout.crews[index]!.w - 0.5 && name.x + name.w <= size.w + 0.5)).toBe(true);
    const spots = spotsOf(layout);
    expect(spots.size).toBe(input.reduce((sum, branch) => sum + 1 + branch.crews.reduce((all, crew) => all + 1 + crew.members.length, 0), 0));
    for (const [id, spot] of spots) {
      expect(spot.x).toBeGreaterThanOrEqual(-0.5);
      expect(spot.x + spot.w).toBeLessThanOrEqual(size.w + 0.5);
      expect(spot.y + spot.h).toBeLessThanOrEqual(Math.max(size.h, layout.height) + 0.5);
      expect(spotAt(spots, spot.cx, spot.cy)).toBe(id);
    }
  });
});

describe('the field', () => {
  it('has marks that can still be told apart with two thousand agents on a small screen', () => {
    expect(layoutField({ w: 1210, h: 546 }, field(2_000, 10, 18)).cell.w).toBeGreaterThanOrEqual(9);
    const usual = layoutField({ w: 1298, h: 906 }, field(1_200, 9, 11));
    expect(usual.cell.w).toBeGreaterThan(12);
    expect(usual.height).toBeLessThanOrEqual(906);
  });

  it('shows every name, then the names of the crews, then only the marks', () => {
    expect(layoutField({ w: 1298, h: 906 }, field(60, 4, 2)).cell.reads).toBe('names');
    expect(layoutField({ w: 1298, h: 906 }, field(200, 6, 4)).cell.reads).toBe('crews');
    expect(layoutField({ w: 1298, h: 906 }, field(1_200, 9, 11)).cell.reads).toBe('marks');
  });

  it('gives the name of a crew room for its last word, where there is room beside it', () => {
    const { crews, ...layout } = layoutField({ w: 880, h: 560 }, field(86, 6, 2));
    const rooms = nameRooms({ crews, ...layout });
    expect(Math.min(...crews.map(crew => rooms.get(crew.id)!))).toBeGreaterThanOrEqual(130);
    expect(layout.height).toBeLessThanOrEqual(560);
  });

  it('moves nothing when a crew grows into the room that was kept for it', () => {
    const before = field(500, 8, 5);
    const crew = before[3]!.crews.find(item => roomFor(item.members.length + 1) === roomFor(item.members.length))!;
    const after = before.map(branch => ({ ...branch, crews: branch.crews.map(item => item === crew ? { ...item, members: [...item.members, 'new'] } : item) }));
    const old = spotsOf(layoutField({ w: 1298, h: 906 }, before));
    const now = spotsOf(layoutField({ w: 1298, h: 906 }, after));
    expect(now.has('new')).toBe(true);
    for (const [id, spot] of old) expect(now.get(id)).toEqual(spot);
  });

  it('keeps the names of a shelf on one line, and shows a crew inside a crew by a second line below the one over both', () => {
    const { crews, rules } = layoutField({ w: 1298, h: 906 }, [{ id: 'b', crews: [
      { id: 'outer', level: 1, members: ['a'] }, { id: 'inner', level: 2, members: ['b', 'c'] }, { id: 'next', level: 1, members: [] },
    ] }]);
    const [outer, inner, next] = crews;
    expect([inner!.y, next!.y]).toEqual([outer!.y, outer!.y]);
    const line = (id: string) => rules.find(rule => rule.id === id)!;
    expect(line('outer').x + line('outer').w).toBe(inner!.x + inner!.w);
    expect(line('inner').drop).toBeGreaterThan(0);
    expect(line('inner').y).toBe(line('outer').y + line('inner').drop);
    expect(inner!.y).toBe(line('inner').y);
    expect(line('next').x).toBe(next!.x);
  });

  it('keeps the place of a branch that has nobody yet, and copes with nothing at all', () => {
    expect(layoutField({ w: 800, h: 600 }, [{ id: 'b', crews: [] }]).branches).toEqual([{ id: 'b', x: 0, y: 0, w: 800, h: HEAD.branch }]);
    expect(layoutField({ w: 0, h: 0 }, field(60, 4, 2)).crews).toEqual([]);
    expect(layoutField({ w: 800, h: 600 }, []).height).toBe(0);
  });
});
