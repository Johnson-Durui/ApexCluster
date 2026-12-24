// A message that is sent while one looks on leaves a fine line for a moment: from the sender to the reader, then gone.
import { useEffect, useState } from 'react';
import { reducedMotion } from '../../components/motion';
import type { Spot } from './fleetLayout';
import { mailCurve, MARGIN } from './fleetRoutes';
import type { FleetStore } from './fleetStore';

/** More at the same time would be a tangle, and nobody could follow one of them. */
const MOST = 16;
interface Trace { id: string; way: string }

export function MailTraces({ store, spots, width, height }: { store: FleetStore; spots: ReadonlyMap<string, Spot>; width: number; height: number }) {
  const [traces, setTraces] = useState<Trace[]>([]);
  useEffect(() => {
    setTraces([]);
    return store.subscribe(({ events }) => {
      if (reducedMotion() || document.hidden) return;
      const sent = events.flatMap((event): Trace[] => {
        if (event.type !== 'message.sent') return [];
        const [from, to] = [spots.get(event.data.from), spots.get(event.data.to)];
        return from && to ? [{ id: event.data.id, way: mailCurve(from, to) }] : [];
      });
      if (sent.length) setTraces(old => [...old, ...sent].slice(-MOST));
    });
  }, [store, spots]);
  if (!traces.length) return null;
  return <svg className="ff-links" width={width} height={height} viewBox={`${-MARGIN} ${-MARGIN} ${width} ${height}`} aria-hidden="true">
    {traces.map(({ id, way }) => <path key={id} className="ff-trace" d={way} pathLength={1} onAnimationEnd={() => setTraces(old => old.filter(trace => trace.id !== id))} />)}
  </svg>;
}
