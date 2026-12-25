// The lines of the picked agent: up to the lead, down to those below it, and to those it wrote with last. Everybody it
// is tied to is drawn again at full strength, because the rest of the field steps back.
import { memo } from 'react';
import { MarkShape } from './FleetMark';
import type { Spot } from './fleetLayout';
import { markOf, type Relations } from './fleetModel';
import { mailCurve, MARGIN } from './fleetRoutes';
import { useFleet, type FleetStore } from './fleetStore';

interface Props { store: FleetStore; relations: Relations; spots: ReadonlyMap<string, Spot>; wayUp(id: string): string | null; width: number; height: number }

export const FieldLinks = memo(function FieldLinks({ store, relations, spots, wayUp, width, height }: Props) {
  const { mission, asking } = useFleet(store);
  const { chain, children, partners } = relations;
  const picked = spots.get(chain.at(-1)!);
  const lines = (ids: string[], name: string) => ids.map(id => {
    const way = wayUp(id);
    return way && <path key={`${name}${id}`} className={name} d={way} />;
  });
  const near = [...new Set([...chain, ...children, ...partners])];
  return <svg className="ff-links" width={width} height={height} viewBox={`${-MARGIN} ${-MARGIN} ${width} ${height}`} aria-hidden="true">
    {lines(children, 'is-below')}
    {lines(chain, 'is-chain')}
    {picked ? partners.map(id => {
      const spot = spots.get(id);
      return spot && <path key={`mail${id}`} className="is-mail" d={mailCurve(picked, spot)} />;
    }) : null}
    {near.map(id => {
      const spot = spots.get(id);
      const row = mission?.agents[id];
      return spot && row && <MarkShape key={id} kind={markOf(row, asking, mission.status)} x={spot.cx} y={spot.cy} r={spot.r} />;
    })}
  </svg>;
});
