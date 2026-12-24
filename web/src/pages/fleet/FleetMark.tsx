import type { CSSProperties } from 'react';
import type { MarkKind } from './fleetModel';
import { MARK_INK, SHAPES } from './fleetPaint';

/** One mark at a place of its own, for pictures that are drawn as SVG. */
export function MarkShape({ kind, x, y, r }: { kind: MarkKind; x: number; y: number; r: number }) {
  const { d, line } = SHAPES[kind];
  const ink = `var(${MARK_INK[kind]})`;
  const style: CSSProperties = line ? { fill: 'none', stroke: ink, strokeWidth: line } : { fill: ink };
  return <path d={d} transform={`translate(${x} ${y}) scale(${r})`} style={style} />;
}

/** The mark of the field in a line of text. The word for the state has to stand beside it. */
export function FleetMark({ kind, size = 16 }: { kind: MarkKind; size?: number }) {
  return <svg className="fleet-mark" width={size} height={size} viewBox="-8 -8 16 16" aria-hidden="true" focusable="false"><MarkShape kind={kind} x={0} y={0} r={5.4} /></svg>;
}
