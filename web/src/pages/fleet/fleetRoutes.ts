// Lines between agents. The way up to a manager runs in the free streets beside and between the marks, so it never
// covers one, and lines to several children share their way like a tree. Mail between agents is a curve of its own.
import type { BranchBox, CrewBox, FieldLayout, Spot } from './fleetLayout';

type Point = readonly [x: number, y: number];
/** Room around the field for the lines at its edge. */
export const MARGIN = 20;
const SIDE = 7;
const STREET = 6;
const ROUND = 5;

/** A line through the points with rounded corners. */
export function rounded(points: readonly Point[]): string {
  const way = points.filter((point, index) => index === 0 || point[0] !== points[index - 1]![0] || point[1] !== points[index - 1]![1]);
  const n = (value: number) => Math.round(value * 10) / 10;
  let path = `M${n(way[0]![0])} ${n(way[0]![1])}`;
  for (let index = 1; index < way.length; index += 1) {
    const [x, y] = way[index]!;
    const next = way[index + 1];
    if (!next) return `${path}L${n(x)} ${n(y)}`;
    const [fromX, fromY] = way[index - 1]!;
    const before = Math.hypot(x - fromX, y - fromY);
    const after = Math.hypot(next[0] - x, next[1] - y);
    const cut = Math.min(ROUND, before / 2, after / 2);
    path += `L${n(x - (x - fromX) / before * cut)} ${n(y - (y - fromY) / before * cut)}Q${n(x)} ${n(y)} ${n(x + (next[0] - x) / after * cut)} ${n(y + (next[1] - y) / after * cut)}`;
  }
  return path;
}

/** For every agent of the field the way to the one above it. The top of the field leads on to the agent the field belongs to. */
export function waysUp(layout: FieldLayout, spots: ReadonlyMap<string, Spot>): (id: string) => string | null {
  const branches = new Map<string, BranchBox>(layout.branches.map(branch => [branch.id, branch]));
  const crews = new Map<string, CrewBox>(layout.crews.filter(crew => crew.level > 0).map(crew => [crew.id, crew]));
  const homes = new Map<string, CrewBox>(layout.crews.flatMap(crew => crew.members.map(id => [id, crew] as const)));

  /** From the side of a crew to the head of what is around it. */
  const out = (crew: CrewBox): Point[] => {
    const side = crew.x - SIDE;
    const street = crew.shelf - STREET;
    const outer = crews.get(crew.above);
    const branch = branches.get(crew.branchId)!;
    const edge = branch.x - SIDE;
    if (!outer) {
      const head = spots.get(branch.id)!;
      return [[side, street], [edge, street], [edge, head.cy], [head.cx - head.r - 2, head.cy]];
    }
    const head = spots.get(outer.id)!;
    const door: Point[] = [[outer.x - SIDE, outer.shelf - STREET], [outer.x - SIDE, head.cy], [head.cx - head.r - 2, head.cy]];
    return outer.shelf === crew.shelf ? [[side, street], ...door] : [[side, street], [edge, street], [edge, outer.shelf - STREET], ...door];
  };

  return id => {
    const spot = spots.get(id);
    if (!spot) return null;
    const home = homes.get(id);
    if (home) {
      const side = home.x - SIDE;
      const start: Point[] = [[spot.cx, spot.cy - spot.r - 2], [spot.cx, spot.y], [side, spot.y]];
      const head = home.level > 0 ? spots.get(home.id)! : null;
      return rounded(head ? [...start, [side, head.cy], [head.cx - head.r - 2, head.cy]] : [...start, ...out(home)]);
    }
    const crew = crews.get(id);
    if (crew) return rounded([[spot.cx - spot.r - 2, spot.cy], [crew.x - SIDE, spot.cy], ...out(crew)]);
    const edge = spot.x - SIDE;
    return rounded([[spot.cx - spot.r - 2, spot.cy], [edge, spot.cy], [edge, -MARGIN / 2], [9, -MARGIN / 2], [9, -MARGIN]]);
  };
}

/** Between two agents that write to each other. */
export function mailCurve(from: Pick<Spot, 'cx' | 'cy' | 'r'>, to: Pick<Spot, 'cx' | 'cy' | 'r'>): string {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  const length = Math.hypot(dx, dy) || 1;
  const bend = Math.min(70, length * 0.2);
  const [midX, midY] = [(from.cx + to.cx) / 2 + dy / length * bend, (from.cy + to.cy) / 2 - dx / length * bend];
  /** Starts and ends at the edge of the marks. */
  const edge = (spot: Pick<Spot, 'cx' | 'cy' | 'r'>): string => {
    const away = Math.hypot(midX - spot.cx, midY - spot.cy) || 1;
    const share = Math.min(1, (spot.r + 3) / away);
    return `${(spot.cx + (midX - spot.cx) * share).toFixed(1)} ${(spot.cy + (midY - spot.cy) * share).toFixed(1)}`;
  };
  return `M${edge(from)}Q${midX.toFixed(1)} ${midY.toFixed(1)} ${edge(to)}`;
}
