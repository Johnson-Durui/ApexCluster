// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertLevel } from '../../lib/fleet-api';
import { layoutField, spotsOf, type Spot } from './fleetLayout';
import { MARK_KINDS, type MarkKind } from './fleetModel';
import { createPainter, MARK_INK, SHAPES, type Inks, type Painter } from './fleetPaint';

const INKS = Object.fromEntries([...Object.keys(MARK_INK), 'rule', 'crew', 'look', 'act'].map(name => [name, `ink-${name}`])) as Inks;
const SIZE = { w: 900, h: 600 };
const layout = layoutField(SIZE, [
  { id: 'b', crews: [{ id: 'crew', level: 1, members: ['one', 'two', 'three'] }] },
  { id: 'other', crews: [{ id: 'far', level: 1, members: ['four'] }] },
]);
const spots = spotsOf(layout);

type Call = [name: string, ...values: unknown[]];
/** A context that only writes down what it is asked to do. */
function recorder() {
  const calls: Call[] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get: (_, name: string) => state[name] ?? ((...values: unknown[]) => { calls.push([name, ...values, ...name === 'fill' || name === 'stroke' || name === 'fillRect' ? [state[name === 'stroke' ? 'strokeStyle' : 'fillStyle']] : []]); }),
  });
  return { ctx, calls, take: () => calls.splice(0) };
}

let frames: FrameRequestCallback[] = [];
const frame = () => frames.splice(0).forEach(run => run(0));
let looks: Record<string, { kind: MarkKind; alert?: AlertLevel }>;
let done: Record<string, number>;
let painter: Painter;
let record: ReturnType<typeof recorder>;

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
  vi.stubGlobal('Path2D', class { constructor(readonly d: string) {} });
  looks = {};
  done = {};
  record = recorder();
  const canvas = document.createElement('canvas');
  canvas.getContext = (() => record.ctx) as never;
  painter = createPainter(canvas)!;
  painter.show({ size: SIZE, layout, spots, inks: INKS, look: id => ({ alert: undefined, ...looks[id] ?? { kind: 'ready' } }), done: id => done[id] ?? 0 });
});
afterEach(() => {
  painter.stop();
  vi.unstubAllGlobals();
});

const cleared = (calls: Call[]) => calls.filter(([name]) => name === 'clearRect').map(([, ...box]) => box);
const holds = ([x, y, w, h]: unknown[], spot: Spot) => (x as number) <= spot.x && (y as number) <= spot.y && (x as number) + (w as number) >= spot.x + spot.w && (y as number) + (h as number) >= spot.y + spot.h;

describe('the painter', () => {
  it('paints everybody once, in one frame', () => {
    expect(frames).toHaveLength(1);
    frame();
    expect(record.take().filter(([name]) => name === 'translate')).toHaveLength(spots.size);
  });

  it('paints again only the mark that changed', () => {
    frame();
    record.take();
    looks['two'] = { kind: 'run' };
    painter.touch(['two']);
    painter.touch(['two', 'three']);
    expect(frames).toHaveLength(1);
    frame();
    const calls = record.take();
    expect(cleared(calls)).toHaveLength(1);
    expect(holds(cleared(calls)[0]!, spots.get('two')!)).toBe(true);
    expect(calls.filter(([name]) => name === 'fill' || name === 'stroke')).toEqual([['fill', expect.objectContaining({ d: SHAPES.run.d }), 'ink-run']]);
  });

  it('does nothing for an agent that is not in this picture', () => {
    frame();
    record.take();
    painter.touch(['somebody else']);
    frame();
    expect(cleared(record.take())).toEqual([]);
  });

  it('circles an agent with an alert, and takes the whole circle away again', () => {
    looks['b'] = { kind: 'wait', alert: 'act' };
    frame();
    const arc = record.take().find(([name]) => name === 'arc')!;
    const spot = spots.get('b')!;
    looks['b'] = { kind: 'wait' };
    painter.touch(['b']);
    frame();
    const calls = record.take();
    const [x, y, w, h] = cleared(calls).at(-1) as number[];
    const reach = (arc[3] as number) + 0.65;
    expect(x!).toBeLessThanOrEqual(spot.cx - reach);
    expect(x! + w!).toBeGreaterThanOrEqual(spot.cx + reach);
    expect(y!).toBeLessThanOrEqual(spot.cy - reach);
    expect(y! + h!).toBeGreaterThanOrEqual(spot.cy + reach);
    expect(calls.some(([name]) => name === 'arc')).toBe(false);
  });

  it('shows on the line of a branch how much of it is done', () => {
    frame();
    record.take();
    done['b'] = 0.5;
    painter.touch(['b']);
    frame();
    const rects = record.take().filter(([name]) => name === 'fillRect');
    const [branch] = layout.branches;
    expect(rects).toEqual([['fillRect', 0, 0, Math.round(branch!.w), 2, 'ink-rule'], ['fillRect', 0, 0, Math.round(branch!.w) * 0.5, 2, 'ink-ok']]);
  });

  it('stops for good', () => {
    painter.stop();
    expect(frames).toEqual([]);
  });

  it('is not there without a canvas to paint on', () => {
    const canvas = document.createElement('canvas');
    canvas.getContext = (() => null) as never;
    expect(createPainter(canvas)).toBeNull();
  });
});

it('gives every state a shape of its own', () => {
  expect(new Set(MARK_KINDS.map(kind => SHAPES[kind].d)).size).toBe(MARK_KINDS.length);
});
