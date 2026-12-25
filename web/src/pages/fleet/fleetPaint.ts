// The marks of the field: their shapes, their inks, and the one owner of the canvas. Most of the time only the marks of
// agents that changed are painted again; everything is painted when the layout, the size, the theme or the screen changes.
import type { AlertLevel } from '../../lib/fleet-api';
import type { FieldLayout, Size, Spot } from './fleetLayout';
import type { MarkKind } from './fleetModel';
import { MARGIN } from './fleetRoutes';

/** Around the origin, for a radius of 1. line: width of the stroke; without it the shape is filled. */
interface Shape { d: string; line?: number }
const circle = (r: number): string => `M${r} 0A${r} ${r} 0 1 1 ${-r} 0A${r} ${r} 0 1 1 ${r} 0Z`;
/** Every state has a shape of its own, so that the colour only confirms it. */
export const SHAPES: Record<MarkKind, Shape> = {
  run: { d: circle(1) },
  you: { d: 'M0-1.4L1.4 0L0 1.4L-1.4 0Z' },
  err: { d: 'M-.82-.82L.82 .82M.82-.82L-.82 .82', line: 0.48 },
  cut: { d: 'M-.4-.9A.9 .9 0 0 1-.4 .9Z' },
  hand: { d: circle(0.6), line: 0.5 },
  ready: { d: circle(0.84), line: 0.24 },
  // Two lines beside each other would be the sign of a pause.
  wait: { d: 'M-.7 0H.7', line: 0.34 },
  ok: { d: circle(0.46) },
  stop: { d: 'M-.56-.56H.56V.56H-.56Z' },
};
/** Colours of tokens.css. */
export const MARK_INK: Record<MarkKind, string> = {
  run: '--run', you: '--gate', err: '--err', cut: '--queued', hand: '--ok', ready: '--queued', wait: '--faint', ok: '--ok', stop: '--idle',
};
const LINE_MIN = 1.1;
export const strokeOf = (line: number, r: number): number => Math.max(LINE_MIN / r, line);

export type Inks = Record<MarkKind | 'rule' | 'crew' | 'look' | 'act', string>;
/** The colours as the canvas can use them: in the dark theme some are mixed, and only the browser can work them out. */
export function readInks(host: HTMLElement): Inks {
  const probe = document.createElement('i');
  probe.hidden = true;
  host.append(probe);
  const read = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color;
  };
  const marks = Object.fromEntries(Object.entries(MARK_INK).map(([kind, token]) => [kind, read(token)])) as Record<MarkKind, string>;
  const inks = { ...marks, rule: read('--line-3'), crew: read('--line-2'), look: read('--wait-bar'), act: read('--err') };
  probe.remove();
  return inks;
}

/** What the mark of one agent has to show now. */
export interface Look { kind: MarkKind; alert: AlertLevel | undefined }
export interface Scene {
  size: Size;
  layout: FieldLayout;
  spots: ReadonlyMap<string, Spot>;
  inks: Inks;
  look(id: string): Look;
  /** The part of those below a manager that is done, 0 to 1. */
  done(id: string): number;
}

const paths = new Map<MarkKind, Path2D>();
function pathOf(kind: MarkKind): Path2D {
  const known = paths.get(kind) ?? new Path2D(SHAPES[kind].d);
  paths.set(kind, known);
  return known;
}

function paintMark(ctx: CanvasRenderingContext2D, spot: Spot, { kind, alert }: Look, inks: Inks): void {
  const { line } = SHAPES[kind];
  ctx.save();
  ctx.translate(spot.cx, spot.cy);
  if (alert) {
    // Circled, as one would do it with a pen.
    ctx.beginPath();
    ctx.arc(0, 0, Math.min(spot.r + 3.5, spot.h / 2 - 0.8), 0, Math.PI * 2);
    ctx.strokeStyle = alert === 'act' ? inks.act : inks.look;
    ctx.lineWidth = 1.3;
    ctx.stroke();
  }
  ctx.scale(spot.r, spot.r);
  if (line) {
    ctx.strokeStyle = inks[kind];
    ctx.lineWidth = strokeOf(line, spot.r);
    ctx.stroke(pathOf(kind));
  } else {
    ctx.fillStyle = inks[kind];
    ctx.fill(pathOf(kind));
  }
  ctx.restore();
}

/** A mark in a title line stands so far left that the circle of an alert reaches out of its box. */
function clearSpot(ctx: CanvasRenderingContext2D, spot: Spot): void {
  const left = Math.min(spot.x, spot.cx - spot.h / 2);
  ctx.clearRect(left, spot.y, spot.x + spot.w - left, spot.h);
}

const RULE = { branch: 2, crew: 1 } as const;
/** The line above a branch or crew also says how much of it is done. Whole pixels keep all lines equally sharp. */
function paintRule(ctx: CanvasRenderingContext2D, rule: { x: number; y: number; w: number }, thick: number, ink: string, done: number, inks: Inks): void {
  const [x, y, w] = [Math.round(rule.x), Math.round(rule.y), Math.round(rule.w)];
  ctx.clearRect(x, y, w, thick);
  ctx.fillStyle = ink;
  ctx.fillRect(x, y, w, thick);
  if (done <= 0) return;
  ctx.fillStyle = inks.ok;
  ctx.fillRect(x, y, Math.max(1, w * done), thick);
}
function paintRules(ctx: CanvasRenderingContext2D, { layout, inks, done }: Scene, only?: ReadonlySet<string>): void {
  for (const branch of layout.branches) {
    if (!only || only.has(branch.id)) paintRule(ctx, branch, RULE.branch, inks.rule, done(branch.id), inks);
  }
  for (const rule of layout.rules) {
    if (only && !only.has(rule.id)) continue;
    // Between marks without names, a hundred lines in two colours would only be noise.
    paintRule(ctx, rule, RULE.crew, inks.crew, layout.cell.reads === 'marks' ? 0 : done(rule.id), inks);
    if (!rule.drop || only) continue;
    ctx.fillStyle = inks.crew;
    ctx.fillRect(Math.round(rule.x), Math.round(rule.y) - rule.drop + RULE.crew, RULE.crew, rule.drop - RULE.crew);
  }
}

export interface Painter {
  /** A new picture: everything is painted again. */
  show(scene: Scene): void;
  /** These agents changed. */
  touch(ids: Iterable<string>): void;
  stop(): void;
}

/** null where there is no canvas to paint on, as in tests. */
export function createPainter(canvas: HTMLCanvasElement): Painter | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let scene: Scene | null = null;
  let whole = false;
  let frame = 0;
  let changed = new Set<string>();
  let screen: MediaQueryList | null = null;
  const painted = new Map<string, string>();
  const keyOf = ({ kind, alert }: Look) => `${kind} ${alert ?? ''}`;
  const schedule = () => { frame ||= requestAnimationFrame(paint); };
  const again = () => {
    whole = true;
    schedule();
  };

  function paint(): void {
    frame = 0;
    if (!scene) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (whole) resize(scene.size, ratio);
    ctx!.setTransform(ratio, 0, 0, ratio, MARGIN * ratio, MARGIN * ratio);
    const ids = whole ? scene.spots.keys() : changed;
    if (whole) painted.clear();
    paintRules(ctx!, scene, whole ? undefined : changed);
    for (const id of ids) {
      const spot = scene.spots.get(id);
      if (!spot) continue;
      const look = scene.look(id);
      const key = keyOf(look);
      if (painted.get(id) === key) continue;
      if (!whole) clearSpot(ctx!, spot);
      paintMark(ctx!, spot, look, scene.inks);
      painted.set(id, key);
    }
    whole = false;
    changed = new Set();
  }
  /** Setting the width also wipes the canvas. */
  function resize({ w, h }: Size, ratio: number): void {
    canvas.width = Math.round((w + 2 * MARGIN) * ratio);
    canvas.height = Math.round((h + 2 * MARGIN) * ratio);
    screen?.removeEventListener('change', again);
    screen = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    screen.addEventListener('change', again);
  }

  canvas.addEventListener('contextrestored', again);
  return {
    show(next) {
      scene = next;
      again();
    },
    touch(ids) {
      for (const id of ids) changed.add(id);
      if (changed.size) schedule();
    },
    stop() {
      cancelAnimationFrame(frame);
      canvas.removeEventListener('contextrestored', again);
      screen?.removeEventListener('change', again);
    },
  };
}
