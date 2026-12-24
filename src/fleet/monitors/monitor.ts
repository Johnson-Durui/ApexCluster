/** What every monitor is made of: a few handlers for events, and perhaps one for the time that goes by. */
import type { AlertInput } from '../contracts.js';
import type { AgentRow, FleetEvent, FleetEventData, FleetEventType, MissionState } from '../types.js';

export type Raise = (alert: AlertInput) => void;
export interface Scene {
  event: FleetEvent;
  /** After the event. */
  state: MissionState;
  /** The long text beside the event, or '' when there is none. */
  body: string;
  raise: Raise;
}
export type Monitor = { [T in FleetEventType]?: (data: FleetEventData<T>, scene: Scene) => void } & {
  tick?(state: MissionState, now: number, raise: Raise): void;
};

/** What a message says: the sentence, and the body when it says more. */
export const speech = (plain: string, body: string): string => body.includes(plain.replace(/…$/, '')) ? body : `${plain}\n${body}`;

/** From the agent itself up to the lead. */
export function* upwards(state: MissionState, id: string | null): Generator<AgentRow> {
  for (let row = id === null ? undefined : state.agents[id]; row; row = row.parentId === null ? undefined : state.agents[row.parentId]) yield row;
}

export const isAbove = (state: MissionState, upper: string, lower: string): boolean => {
  for (const row of upwards(state, lower)) if (row.parentId === upper) return true;
  return false;
};

export const minutesBetween = (from: number, to: number): number => Math.round((to - from) / 60_000);
