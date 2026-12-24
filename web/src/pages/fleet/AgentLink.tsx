import type { MissionState } from '../../lib/fleet-api';
import { useI18n } from '../../lib/i18n';
import { agentName } from './fleetWords';

/**
 * The name of an agent, which opens it. You and the program have a name, but nothing to open.
 * brief: only its place, where the name stands beside it already.
 */
export function AgentLink({ mission, id, onPick, brief = false }: { mission: MissionState; id: string; onPick(id: string): void; brief?: boolean }) {
  const { locale } = useI18n();
  const name = agentName(mission, id, locale);
  const row = mission.agents[id];
  if (!row) return <span className="fleet-name">{name}</span>;
  return <button type="button" className="btn-reset fleet-name" aria-label={brief ? name : undefined} title={brief ? name : undefined} onClick={() => onPick(id)}>{brief && row.parentId !== null ? row.place : name}</button>;
}
