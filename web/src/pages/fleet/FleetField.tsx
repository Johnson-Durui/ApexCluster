// The picture of a mission: the way down to what is shown, then either the field (many agents, by branch and crew) or a
// tree with names (up to about forty), and below it the marks with their meaning.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentRow } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { FleetMark } from './FleetMark';
import { chainOf, countMarks, leadOf, MARK_KINDS, markOf, markWords, showsTree, treeOf, within } from './fleetModel';
import { MarkField } from './MarkField';
import { useFleet, type FleetStore, type FleetView } from './fleetStore';
import { ROLE_WORDS } from './fleetWords';
import { NameTree } from './NameTree';
import type { Size } from './fleetLayout';
import './field.css';

export interface FieldProps {
  store: FleetStore;
  selected: string | null;
  onPick(id: string | null): void;
  /** The manager whose branch or crew is open; null: the whole mission. */
  focus: string | null;
  onFocus(id: string | null): void;
}

/** The size of what the element shows, scroll bars taken off. */
function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  useEffect(() => {
    const host = ref.current!;
    const measure = () => setSize(old => old.w === host.clientWidth && old.h === host.clientHeight ? old : { w: host.clientWidth, h: host.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    measure();
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}

export function FleetField({ store, selected, onPick, focus, onFocus }: FieldProps) {
  const { t } = useI18n();
  const view = useFleet(store);
  const { ref, size } = useSize();
  const { mission } = view;
  const lead = mission && leadOf(mission);
  const root = mission && lead ? mission.agents[focus ?? ''] ?? lead : null;

  // Somebody may be picked from a message or an alert while another crew is open.
  useEffect(() => {
    const now = store.get().mission;
    if (selected && focus && now?.agents[selected] && !within(now, focus, selected)) onFocus(null);
  }, [selected]);

  // The name that opened a crew is gone with the old picture; without this the keys would go nowhere.
  const section = useRef<HTMLElement>(null);
  const opened = useRef(focus);
  useEffect(() => {
    if (opened.current !== focus && document.activeElement === document.body) section.current!.focus({ preventScroll: true });
    opened.current = focus;
  }, [focus]);

  const up = () => {
    if (!mission || !root) return;
    const above = chainOf(mission, root.id).at(-2);
    onFocus(above && above !== lead?.id ? above : null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !(selected || focus)) return;
    event.stopPropagation();
    if (selected) onPick(null);
    else up();
  };

  return <section className="ff" ref={section} tabIndex={-1} onKeyDown={onKeyDown} aria-label={t('全体成员的图', 'Picture of all agents')}>
    {mission && root ? <FieldHead view={view} rootId={root.id} onPick={onPick} onFocus={onFocus} /> : null}
    <div className="ff-stage" ref={ref}>
      {!mission || !root || size.w < 1 ? null
        : showsTree(mission, root.id) ? <NameTree store={store} view={view} mission={mission} rootId={root.id} size={size} selected={selected} onPick={onPick} onFocus={onFocus} />
          : <MarkField store={store} mission={mission} rootId={root.id} size={size} selected={selected} onPick={onPick} onFocus={onFocus} />}
    </div>
    {mission && root ? <FieldKey view={view} rootId={root.id} /> : null}
  </section>;
}

function FieldHead({ view: { mission, asking }, rootId, onPick, onFocus }: { view: FleetView; rootId: string } & Pick<FieldProps, 'onPick' | 'onFocus'>) {
  const { t } = useI18n();
  const chain = chainOf(mission!, rootId).map(id => mission!.agents[id]!);
  const here = chain.pop()!;
  // The title of the mission is in the bar above the page already.
  const name = (row: AgentRow) => row.parentId ? row.title : t(...ROLE_WORDS.lead);
  return <header className="ff-head">
    <nav className="ff-path" aria-label={t('你在哪里', 'Where you are')}>
      {chain.map(row => <span key={row.id} className="ff-above"><button type="button" className="btn-reset" onClick={() => onFocus(row.parentId ? row.id : null)}>{name(row)}</button><i aria-hidden="true">/</i></span>)}
      <h2><FleetMark kind={markOf(here, asking, mission!.status)} size={20} /><button type="button" className="btn-reset" onClick={() => onPick(here.id)}>{name(here)}</button></h2>
    </nav>
  </header>;
}

/** At the foot, like the key of a map: between the lead and its branches it would cut the lines. */
function FieldKey({ view: { mission, asking, flagged }, rootId }: { view: FleetView; rootId: string }) {
  const { t } = useI18n();
  const counts = countMarks(mission!, rootId, asking);
  const levels = flagged.size ? treeOf(mission!, rootId).map(({ row }) => flagged.get(row.id)) : [];
  const worst = levels.includes('act') ? 'act' : levels.includes('look') ? 'look' : null;
  return <footer className="ff-key"><ul className="ff-legend" aria-label={t('记号和人数', 'Marks and numbers')}>
    {MARK_KINDS.filter(kind => counts[kind]).map(kind => <li key={kind}><FleetMark kind={kind} /><span>{t(...markWords(kind, mission!.status))}</span><b>{counts[kind]}</b></li>)}
    {/* Without a number: the others add up to all agents, and a ring is drawn around a mark that is counted already. */}
    {worst ? <li className="is-alert"><svg className="fleet-mark" width={16} height={16} viewBox="-8 -8 16 16" aria-hidden="true" focusable="false"><circle className={`ff-alert is-${worst}`} r={6.4} /></svg><span>{t('有告警', 'Has an alert')}</span></li> : null}
  </ul></footer>;
}
