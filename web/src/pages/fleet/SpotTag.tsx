import type { CSSProperties } from 'react';
import { useI18n } from '../../lib/i18n';
import type { Box, Spot } from './fleetLayout';
import { stateWord } from './fleetModel';
import { MARGIN } from './fleetRoutes';
import { useFleet, type FleetStore } from './fleetStore';

const TITLE = 14;
const STATE = 12.5;
const GAP = 8;
/** Frame and inner space on one side: beside a mark, and on top of a name that is written there already. */
const EDGE = { beside: 10, over: 5 } as const;
/** Close enough to choose a side with; measuring would need a second pass. Chinese characters are square. */
export const roughWidth = (text: string, size: number): number =>
  [...text].reduce((sum, char) => sum + (char.codePointAt(0)! > 0x2e7f ? 1 : 0.56), 0) * size;

interface Props {
  store: FleetStore; id: string; spot: Spot;
  /** Of the whole field. */
  width: number;
  picked: boolean;
  /** Where the field says its name already, and the room it has there. */
  name: Pick<Box, 'x' | 'w'> | null;
}
/**
 * Who a mark is: for the one under the pointer and the one that is picked. It stands beside the mark, or on the name that
 * is written there already. The picked one stays, so there it keeps to its own place and covers nobody.
 */
export function SpotTag({ store, id, spot, width, picked, name }: Props) {
  const { t } = useI18n();
  const { mission, asking } = useFleet(store);
  const row = mission?.agents[id];
  if (!row) return null;
  const x = spot.cx + MARGIN;
  const state = stateWord(row, asking, mission.status, t);
  const whole = roughWidth(row.title, TITLE) + GAP + roughWidth(state, STATE) + 2 * EDGE[name ? 'over' : 'beside'];
  const place = (style: CSSProperties, says = true) => <span className={`ff-tag${picked ? ' is-picked' : ''}${name ? ' is-over' : ''}`} style={{ top: spot.cy + MARGIN, ...style }}><b>{row.title}</b>{says ? <span>{state}</span> : null}</span>;
  const beside = x + spot.r + 6;
  const over = name ? name.x + MARGIN - EDGE.over : 0;
  const ring = 2 * (spot.r + 5);
  return <>
    <i className={`ff-ring${picked ? ' is-picked' : ''}`} style={{ left: x - ring / 2, top: spot.cy + MARGIN - ring / 2, width: ring, height: ring }} />
    {name && picked ? place({ left: over, maxWidth: name.w + EDGE.over }, whole <= name.w + EDGE.over)
      : name ? place({ left: Math.max(4, Math.min(over, width - whole - 4)) })
        : place(beside + whole > width ? { right: width - x + spot.r + 6 } : { left: beside })}
  </>;
}
