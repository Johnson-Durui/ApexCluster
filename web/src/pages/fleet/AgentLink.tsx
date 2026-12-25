import type { ReactNode } from 'react';
import type { MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { agentName, quotedName } from './fleetWords';

/**
 * The name of an agent, which opens it. You and the program have a name, but nothing to open.
 * brief: only its place, where the name stands beside it already. quoted: only the title, in the middle of a sentence.
 * children: another word for it.
 */
export function AgentLink({ mission, id, onPick, brief = false, quoted = false, children }: { mission: MissionState; id: string; onPick(id: string): void; brief?: boolean; quoted?: boolean; children?: ReactNode }) {
  const { locale } = useI18n();
  const name = (quoted ? quotedName : agentName)(mission, id, locale);
  const row = mission.agents[id];
  if (!row) return <span className="fleet-name">{name}</span>;
  return <button type="button" className="btn-reset fleet-name" aria-label={brief ? name : undefined} title={brief ? name : undefined} onClick={() => onPick(id)}>{children ?? (brief && row.parentId !== null ? row.place : name)}</button>;
}
