// The same agents as in the picture, line by line: for the keyboard, for screen readers, for small windows and to search.
// Only the lines in view are in the page. The order is that of the tree, so nobody moves when a state changes.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../../lib/i18n';
import { EmptyState } from '../../components/ui';
import type { FieldProps } from './FleetField';
import { FleetMark } from './FleetMark';
import { countMarks, filterTree, leadOf, MARK_KINDS, markOf, markWords, stateWord, treeOf, visibleRange, type MarkKind } from './fleetModel';
import { useFleet } from './fleetStore';
import { ROLE_WORDS } from './fleetWords';

const ROW = 34;
/** Where an agent that is picked takes the place of the list, the keys only walk along the lines and Enter opens. */
interface ListProps extends FieldProps { at?: string | null; onWalk?(id: string): void }

export function FleetList({ store, selected, onPick, focus, onFocus, at = null, onWalk }: ListProps) {
  const { t } = useI18n();
  const { mission, asking } = useFleet(store);
  const [text, setText] = useState('');
  const [kind, setKind] = useState<MarkKind | null>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 600 });
  const box = useRef<HTMLDivElement>(null);
  const name = useId();
  const root = mission && (mission.agents[focus ?? ''] ?? leadOf(mission));
  const rows = useMemo(() => mission && root ? filterTree(treeOf(mission, root.id), { text, kind }, asking, mission.status) : [], [mission, root, text, kind, asking]);
  const counts = useMemo(() => mission && root ? countMarks(mission, root.id, asking) : null, [mission, root, asking]);
  const here = onWalk ? at : selected;
  const go = onWalk ?? onPick;
  const place = rows.findIndex(({ row }) => row.id === here);

  useEffect(() => {
    const host = box.current!;
    const measure = () => setScroll({ top: host.scrollTop, height: host.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    measure();
    return () => observer.disconnect();
  }, []);
  // Picked elsewhere or with the keys: the line has to be in view.
  useEffect(() => {
    const host = box.current!;
    if (place < 0) return;
    const top = place * ROW;
    if (top < host.scrollTop) host.scrollTop = top;
    else if (top + ROW > host.scrollTop + host.clientHeight) host.scrollTop = top + ROW - host.clientHeight;
  }, [place, scroll.height]);

  const onKeyDown = (event: KeyboardEvent) => {
    const page = Math.max(1, Math.floor(scroll.height / ROW) - 1);
    const steps: Record<string, number> = { ArrowDown: place + 1, ArrowUp: place < 0 ? rows.length - 1 : place - 1, Home: 0, End: rows.length - 1, PageDown: place + page, PageUp: place - page };
    const row = rows[place]?.row;
    if (event.key in steps && rows.length) go(rows[Math.min(rows.length - 1, Math.max(0, steps[event.key]!))]!.row.id);
    else if (event.key === 'ArrowLeft' && row?.parentId && rows.some(other => other.row.id === row.parentId)) go(row.parentId);
    else if (event.key === 'Enter' && row && onWalk) onPick(row.id);
    else if (event.key === 'Enter' && row?.children.length) onFocus(row.parentId ? row.id : null);
    else if (event.key === 'Escape' && (selected || focus)) (selected ? onPick : onFocus)(null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const { from, to } = visibleRange(scroll.top, scroll.height, ROW, rows.length);
  return <section className="ff ff-list" aria-label={t('全体成员', 'All agents')}>
    <header className="ff-head">
      <input type="search" className="ff-search" value={text} onChange={event => setText(event.target.value)} aria-label={t('按名字、编号或内容查找', 'Find by name, number or words')} placeholder={t('查找成员', 'Find an agent')} />
      <div className="ff-legend" role="group" aria-label={t('按状态筛选', 'Filter by state')}>
        {MARK_KINDS.filter(item => counts?.[item] || item === kind).map(item => <button key={item} type="button" className="btn-reset" aria-pressed={item === kind} onClick={() => setKind(item === kind ? null : item)}>
          <FleetMark kind={item} /><span>{t(...markWords(item, mission!.status))}</span><b>{counts?.[item] ?? 0}</b>
        </button>)}
      </div>
    </header>
    <div className="ff-stage" ref={box} onScroll={event => setScroll({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })}
      role="tree" tabIndex={0} aria-label={t('成员，按上下级排列', 'Agents, each below the one above')} aria-activedescendant={place >= from && place < to ? `${name}${here}` : undefined} onKeyDown={onKeyDown}>
      <div style={{ height: rows.length * ROW }}>
        {rows.slice(from, to).map(({ row, level }, index) => <div key={row.id} id={`${name}${row.id}`} className="ff-row" role="treeitem" aria-level={level + 1} aria-selected={row.id === here} aria-posinset={from + index + 1} aria-setsize={rows.length}
          style={{ transform: `translateY(${(from + index) * ROW}px)`, paddingLeft: 20 + level * 22 }} onClick={() => onPick(row.id)} onDoubleClick={() => { if (row.children.length) onFocus(row.parentId ? row.id : null); }}>
          <FleetMark kind={markOf(row, asking, mission!.status)} /><b className={row.children.length ? 'is-head' : undefined}>{row.parentId ? row.title : t(...ROLE_WORDS.lead)}</b>
          <span className="ff-state">{stateWord(row, asking, mission!.status, t)}</span><span className="ff-said">{row.said}</span>{row.parentId ? <span className="mono">{row.place}</span> : null}
        </div>)}
      </div>
      {mission && !rows.length ? <EmptyState title={t('没有找到', 'Nothing found')} icon="search" /> : null}
    </div>
  </section>;
}
