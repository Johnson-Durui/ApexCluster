// Up to about forty agents, by name: who leads whom, what each of them does and what it said last.
import { useMemo } from 'react';
import type { MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { MarkShape } from './FleetMark';
import { MailTraces } from './MailTraces';
import type { Size } from './fleetLayout';
import { headsCrew, markOf, relationsOf, stateWord, treeOf } from './fleetModel';
import { mailCurve, MARGIN } from './fleetRoutes';
import type { FleetStore, FleetView } from './fleetStore';
import { layoutTree, WORDS_AT } from './fleetTree';

interface Props {
  store: FleetStore; view: FleetView; mission: MissionState; rootId: string; size: Size;
  selected: string | null; onPick(id: string | null): void; onFocus(id: string | null): void;
}

export function NameTree({ store, view: { asking, flagged }, mission, rootId, size, selected, onPick, onFocus }: Props) {
  const { t } = useI18n();
  const layout = useMemo(() => layoutTree(treeOf(mission, rootId), { w: size.w - 2 * MARGIN, h: size.h - 2 * MARGIN }), [mission.id, mission.order.length, rootId, size]);
  const spots = useMemo(() => new Map(layout.nodes.map(node => [node.id, node])), [layout]);
  const relations = selected && spots.has(selected) ? relationsOf(mission, selected) : null;
  const near = new Set(relations ? [...relations.chain, ...relations.children, ...relations.partners] : []);
  // Between an agent and the one above it there is a line already, and a second one would run through its name.
  const strangers = relations?.partners.filter(id => !relations.chain.includes(id) && !relations.children.includes(id)) ?? [];
  const height = Math.max(layout.height + 2 * MARGIN, size.h);
  const lineHeight = { small: 22, large: 25, tall: 46 }[layout.type];
  const line = (id: string) => relations?.chain.includes(id) ? 'is-chain' : relations?.children.includes(id) ? 'is-below' : 'is-way';
  // The way to the lead lies on top of the lines that share it.
  const ways = [...layout.ways].sort(([a], [b]) => Number(line(a) === 'is-chain') - Number(line(b) === 'is-chain'));

  if (!layout.nodes.length) return <p className="ff-alone">{mission.agents[rootId]!.said || t('还没有分给别人。', 'Nothing has been handed down yet.')}</p>;
  return <div className={`ff-plane ff-tree is-${layout.type}${relations ? ' is-picked' : ''}`} style={{ height }} onClick={() => onPick(null)}>
    <svg className="ff-links" width={size.w} height={height} viewBox={`${-MARGIN} ${-MARGIN} ${size.w} ${height}`} aria-hidden="true">
      {ways.map(([id, way]) => <path key={id} className={line(id)} d={way} />)}
    </svg>
    {layout.nodes.map(node => {
      const row = mission.agents[node.id]!;
      return <button key={node.id} type="button" className={`btn-reset ff-node${node.leaf ? '' : ' is-head'}${headsCrew(row) ? ' leads' : ''}${relations && !near.has(node.id) ? ' is-far' : ''}`} aria-pressed={node.id === selected}
        style={{ left: node.x + WORDS_AT + MARGIN, top: node.cy - lineHeight / 2 + MARGIN, maxWidth: node.w - WORDS_AT - 12, height: lineHeight }}
        onClick={event => {
          event.stopPropagation();
          onPick(node.id);
        }} onDoubleClick={() => { if (!node.leaf) onFocus(node.id); }}>
        <b>{row.title}</b><span className="ff-state">{stateWord(row, asking, mission.status, t)}</span>{node.leaf && row.said ? <span className="ff-said">{row.said}</span> : null}
      </button>;
    })}
    <svg className="ff-links is-over" width={size.w} height={height} viewBox={`${-MARGIN} ${-MARGIN} ${size.w} ${height}`} aria-hidden="true">
      {layout.nodes.map(node => <g key={node.id} className={relations && !near.has(node.id) ? 'is-far' : undefined}>
        {flagged.has(node.id) ? <circle className={`ff-alert is-${flagged.get(node.id)}`} cx={node.cx} cy={node.cy} r={node.r + 4} /> : null}
        <MarkShape kind={markOf(mission.agents[node.id]!, asking, mission.status)} x={node.cx} y={node.cy} r={node.r} />
        {node.id === selected ? <circle className="ff-chosen" cx={node.cx} cy={node.cy} r={node.r + 5} /> : null}
      </g>)}
      {strangers.map(id => spots.has(id) ? <path key={id} className="is-mail" d={mailCurve(spots.get(selected!)!, spots.get(id)!)} /> : null)}
    </svg>
    {relations ? null : <MailTraces store={store} spots={spots} width={size.w} height={height} />}
  </div>;
}
