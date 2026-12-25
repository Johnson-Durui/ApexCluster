// Several hundred agents and more. The marks are on a canvas that listens to the store itself, so a busy mission costs no
// rendering; names are real text above it, and the lines of the picked agent are an SVG between the two.
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import { FieldLinks } from './FieldLinks';
import { MailTraces } from './MailTraces';
import { layoutField, nameRooms, spotAt, spotsOf, type Box, type FieldLayout, type Size, type Spot } from './fleetLayout';
import { branchesOf, markOf, relationsOf, treeOf } from './fleetModel';
import { createPainter, readInks, type Painter } from './fleetPaint';
import { MARGIN, waysUp } from './fleetRoutes';
import type { FleetStore } from './fleetStore';
import { SpotTag } from './SpotTag';

/** Where names start in their places, so far from the marks that the circle of an alert fits between them. */
const NAME_AT = 24;
const CREW_NAME_AT = 21;
const BRANCH_NAME_AT = 26;

interface Props {
  store: FleetStore; mission: MissionState; rootId: string; size: Size;
  selected: string | null; onPick(id: string | null): void; onFocus(id: string | null): void;
}

export function MarkField({ store, mission, rootId, size, selected, onPick, onFocus }: Props) {
  const { theme } = useTheme();
  const [hovered, setHovered] = useState<string | null>(null);
  const people = mission.order.length;
  // Only a new agent changes the places. States, messages and money never do.
  const layout = useMemo(() => layoutField({ w: size.w - 2 * MARGIN, h: size.h - 2 * MARGIN }, branchesOf(mission, rootId)), [mission.id, people, rootId, size]);
  const spots = useMemo(() => spotsOf(layout), [layout]);
  const rooms = useMemo(() => nameRooms(layout), [layout]);
  const height = Math.max(layout.height + 2 * MARGIN, size.h);
  useEffect(() => setHovered(null), [spots]);
  const canvas = useMarks(store, layout, spots, { w: size.w - 2 * MARGIN, h: height - 2 * MARGIN }, theme);

  const wayUp = useMemo(() => waysUp(layout, spots), [layout, spots]);
  const relations = useMemo(() => selected && (spots.has(selected) || selected === rootId) ? relationsOf(mission, selected) : null, [selected, spots, mission.messages]);
  const at = (event: PointerEvent | React.MouseEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    return spotAt(spots, event.clientX - box.left - MARGIN, event.clientY - box.top - MARGIN);
  };
  /** Where the name of an agent is written in the field, and the room it has there. */
  const nameOf = (id: string): Pick<Box, 'x' | 'w'> | null => {
    const { cell, branches, crews } = layout;
    const branch = branches.find(box => box.id === id);
    if (branch) return { x: branch.x + BRANCH_NAME_AT, w: branch.w - BRANCH_NAME_AT };
    const crew = cell.reads === 'marks' ? undefined : crews.find(box => box.id === id);
    if (crew) return { x: crew.x + CREW_NAME_AT, w: rooms.get(id)! - CREW_NAME_AT };
    const spot = spots.get(id)!;
    return cell.reads === 'names' ? { x: spot.x + NAME_AT, w: spot.w - NAME_AT } : null;
  };
  const shown = [selected, hovered === selected ? null : hovered].filter((id): id is string => id !== null && spots.has(id));

  return <div className={`ff-plane${hovered ? ' is-hot' : ''}${relations ? ' is-picked' : ''}`} style={{ height }}
    onPointerMove={event => setHovered(at(event))} onPointerLeave={() => setHovered(null)} onClick={event => onPick(at(event))}>
    <canvas ref={canvas} aria-hidden="true" />
    {relations ? <FieldLinks store={store} relations={relations} spots={spots} wayUp={wayUp} width={size.w} height={height} />
      : <MailTraces store={store} spots={spots} width={size.w} height={height} />}
    <FieldNames layout={layout} spots={spots} mission={mission} people={people} rootId={rootId} onFocus={onFocus} />
    {shown.map(id => <SpotTag key={id} store={store} id={id} spot={spots.get(id)!} width={size.w} picked={id === selected} name={nameOf(id)} />)}
  </div>;
}

/** Keeps the canvas in step with the store. */
function useMarks(store: FleetStore, layout: FieldLayout, spots: ReadonlyMap<string, Spot>, size: Size, theme: string) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef<Painter | null>(null);
  useEffect(() => {
    painter.current = createPainter(canvas.current!);
    const leave = store.subscribe(change => painter.current?.touch(change.agents ?? store.get().mission?.order ?? []));
    return () => {
      leave();
      painter.current?.stop();
      painter.current = null;
    };
  }, [store]);
  useEffect(() => {
    if (!painter.current) return;
    canvas.current!.style.width = `${size.w + 2 * MARGIN}px`;
    canvas.current!.style.height = `${size.h + 2 * MARGIN}px`;
    painter.current.show({
      size, layout, spots, inks: readInks(canvas.current!.parentElement!),
      look(id) {
        const { mission, asking, flagged } = store.get();
        const row = mission?.agents[id];
        return { kind: mission && row ? markOf(row, asking, mission.status) : 'stop', alert: flagged.get(id) };
      },
      done(id) {
        const { mission } = store.get();
        const below = mission ? treeOf(mission, id).slice(1) : [];
        return below.length ? below.filter(({ row }) => row.status === 'done').length / below.length : 0;
      },
    });
  }, [store, layout, spots, size.w, size.h, theme]);
  return canvas;
}

interface NamesProps { layout: FieldLayout; spots: ReadonlyMap<string, Spot>; mission: MissionState; people: number; rootId: string; onFocus(id: string | null): void }
/** The names stand where the layout says. They render again only when somebody new has come. */
const FieldNames = memo(function FieldNames({ layout, spots, mission, rootId, onFocus }: NamesProps) {
  const { t } = useI18n();
  const title = (id: string) => mission.agents[id]?.title ?? id;
  const open = (id: string) => (event: React.MouseEvent) => {
    event.stopPropagation();
    onFocus(id);
  };
  const rooms = nameRooms(layout);
  return <div className="ff-names" style={{ left: MARGIN, top: MARGIN }}>
    {layout.branches.map(branch => <div key={branch.id} className="ff-branch" style={{ left: branch.x, top: branch.y, width: branch.w }}>
      {branch.id === rootId ? <span>{t('直接在负责人手下', 'Directly below the lead')}</span>
        : <button type="button" className="btn-reset" onClick={open(branch.id)}>{title(branch.id)}</button>}
      <b>{treeOf(mission, branch.id).length}</b>
    </div>)}
    {layout.crews.map(crew => crew.level > 0 && layout.cell.reads !== 'marks'
      ? <button key={crew.id} type="button" tabIndex={-1} className="btn-reset ff-crew" style={{ left: crew.x + CREW_NAME_AT, top: crew.y, maxWidth: rooms.get(crew.id)! - CREW_NAME_AT }} title={title(crew.id)} onClick={open(crew.id)}>{title(crew.id)}</button>
      : null)}
    {layout.cell.reads === 'names' ? layout.crews.flatMap(crew => crew.members.map(id => {
      const spot = spots.get(id)!;
      return <span key={id} className="ff-name" style={{ left: spot.x + NAME_AT, top: spot.cy - 10, maxWidth: spot.w - NAME_AT - 6 }}>{title(id)}</span>;
    })) : null}
  </div>;
}, (before, now) => before.layout === now.layout && before.rootId === now.rootId && before.people === now.people && before.mission.id === now.mission.id);
