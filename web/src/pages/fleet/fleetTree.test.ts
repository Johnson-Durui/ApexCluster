import { describe, expect, it } from 'vitest';
import type { AgentRow } from '../../lib/fleet-api';
import type { TreeRow } from './fleetModel';
import { layoutTree } from './fleetTree';

const row = (id: string, parentId: string | null, level: number): TreeRow => ({ row: { id, parentId } as AgentRow, level });
const TREE = [row('lead', null, 0), row('a', 'lead', 1), row('a1', 'a', 2), row('a2', 'a', 2), row('b', 'lead', 1), row('c', 'lead', 1), row('c1', 'c', 2), row('c1x', 'c1', 3)];

describe('the tree with names', () => {
  const { nodes, ways, height, type } = layoutTree(TREE, { w: 1200, h: 300 });
  const at = (id: string) => nodes.find(node => node.id === id)!;

  it('puts a manager beside the first of its crew and everybody else on a line of their own', () => {
    expect(nodes.map(node => node.id)).toEqual(['a', 'a1', 'a2', 'b', 'c', 'c1', 'c1x']);
    expect(at('a').cy).toBe(at('a1').cy);
    expect(at('c').cy).toBe(at('c1x').cy);
    const lines = ['a1', 'a2', 'b', 'c1x'].map(id => at(id).cy);
    expect(lines).toEqual([...new Set(lines)].sort((one, two) => one - two));
    expect(at('a1').cx).toBeGreaterThan(at('a').cx);
  });

  it('gives those without a crew the rest of their line', () => {
    expect(at('b')).toMatchObject({ leaf: true, x: at('a').x });
    expect(at('b').x + at('b').w).toBe(1200);
    expect(at('a')).toMatchObject({ leaf: false });
    expect(at('a').x + at('a').w).toBe(at('a1').x);
  });

  it('draws a way for everybody, the first level from the head of the page', () => {
    expect([...ways.keys()]).toEqual(nodes.map(node => node.id));
    expect(ways.get('b')).toMatch(/^M9.5 -20/);
    expect(ways.get('a2')).not.toMatch(/^M9.5 -20/);
  });

  it('uses the height it has, and scrolls when that is not enough', () => {
    expect(height).toBeLessThanOrEqual(300);
    expect(type).toBe('tall');
    const low = layoutTree(TREE, { w: 1200, h: 60 });
    expect(low.type).toBe('small');
    expect(low.height).toBeGreaterThan(60);
  });
});

it('has nothing to show for somebody who works alone', () => {
  expect(layoutTree([row('lead', null, 0)], { w: 800, h: 600 })).toMatchObject({ height: 0, nodes: [] });
});
