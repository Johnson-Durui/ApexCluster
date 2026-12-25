// Calls of the fleet page. The records come from src/fleet/types.ts, so the server and the page cannot drift apart.
// contracts.ts leads the type check into server files, and one of them needs this declaration.
/// <reference path="../../../src/types/cross-spawn.d.ts" />
import { api, ApiError } from './api';
import type { RunnerInfo } from '../../../src/fleet/contracts';
import type { Digest } from '../../../src/fleet/digest';
import type { SelfTest } from '../../../src/fleet/selftest';
import type { AgentRow, Language, Limits, MessageRow, MissionState, MissionSummary, Profile, RefusalRow, StepStatus } from '../../../src/fleet/types';

export type * from '../../../src/fleet/types';
export type { Digest, RunnerInfo, SelfTest };

export interface MissionSnapshot { state: MissionState; seq: number }
/** For the side bar: missions that run, tickets that wait, alerts of level act that are open. */
export interface FleetSummary { running: number; tickets: number; alerts: number }
export interface FleetSetup {
  runners: RunnerInfo[];
  profile: Profile | null;
  workspaces: { id: string; label: string; path: string }[];
  checks: string[];
  /** null: no project was asked about. */
  git: boolean | null;
  /** false: the folder has no commit that agents could begin with, so they can only read. null: no project was asked about. */
  committed: boolean | null;
  /** Files that differ from the last commit. The agents do not see these changes. */
  uncommitted: number;
  limits: Limits;
  hard: Limits;
}
export interface MissionOrder {
  title: string;
  request: string;
  language: Language;
  workspaceId: string | null;
  checks: string[];
  review: MissionState['review'];
  web: boolean;
  /** The model of the checkers also reads what the agents write to each other. */
  reader: boolean;
  profile: Profile;
  limits: Partial<Limits>;
  confirmCost: true;
  /** The same id gives the same mission, so a second click does not start a second one. */
  clientRequestId: string;
}
export interface AgentStep { n: number; status: StepStatus; said: string | null; tokens: number; usd: number | null; ms: number; at: string; failure: { kind: string; message: string } | null }
export interface AgentDetail {
  row: AgentRow;
  brief: string;
  notes: string | null;
  result: string | null;
  steps: AgentStep[];
  messages: (MessageRow & { body: string | null })[];
  /** How many messages came before these. They are only in the log. */
  older: number;
  refusals: RefusalRow[];
}
export type ControlAction = 'pause' | 'resume' | 'finish' | 'stop';

/** Window event: tickets or alerts changed, the side bar counts them again. */
export const FLEET_UPDATED = 'workbench:fleet-updated';

const root = '/api/fleet';
const at = (missionId: string, ...rest: string[]) => [root, 'missions', ...[missionId, ...rest].map(encodeURIComponent)].join('/');

async function text(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  const body = await response.text();
  if (response.ok) return body;
  let message = body;
  try { message = (JSON.parse(body) as { error?: string }).error ?? body; } catch { /* the plain text says it */ }
  throw new ApiError(message, response.status);
}

export const fleetApi = {
  missions: (signal?: AbortSignal) => api.get<{ missions: MissionSummary[] }>(root, signal),
  summary: (signal?: AbortSignal) => api.get<FleetSummary>(`${root}/summary`, signal),
  setup: (workspaceId: string | null, signal?: AbortSignal) => api.get<FleetSetup>(`${root}/setup${workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : ''}`, signal),
  selftest: (signal?: AbortSignal) => api.get<SelfTest>(`${root}/selftest`, signal),
  create: (order: MissionOrder) => api.post<MissionSnapshot>(`${root}/missions`, order),
  /** Answers with the missions that it caught. */
  halt: () => api.post<{ missions: MissionSummary[] }>(`${root}/halt`),

  mission: (id: string, signal?: AbortSignal) => api.get<MissionSnapshot>(at(id), signal),
  agent: (id: string, agentId: string, signal?: AbortSignal) => api.get<AgentDetail>(at(id, 'agents', agentId), signal),
  digest: (id: string, signal?: AbortSignal) => api.get<Digest>(at(id, 'digest'), signal),
  blob: (id: string, ref: string, signal?: AbortSignal) => text(at(id, 'blobs', ref), signal),
  // Addresses that the browser opens itself.
  streamUrl: (id: string, since: number) => `${root}/stream?mission=${encodeURIComponent(id)}&since=${since}`,
  reportUrl: (id: string) => at(id, 'report'),
  receiptUrl: (id: string, receiptId: string) => at(id, 'receipts', receiptId),

  // What these change comes back through the stream; the answers themselves are not needed.
  control: (id: string, action: ControlAction, agentId?: string) => api.post<unknown>(at(id, 'control'), agentId ? { action, agentId } : { action }),
  answer: (id: string, ticketId: string, answer: string) => api.post<unknown>(at(id, 'tickets', ticketId), { answer }),
  say: (id: string, to: string, words: string) => api.post<unknown>(at(id, 'messages'), { to, text: words }),
  addRule: (id: string, words: string, scope: string | null) => api.post<unknown>(at(id, 'rules'), { text: words, scope }),
  revokeRule: (id: string, ruleId: string) => api.post<unknown>(at(id, 'rules', ruleId, 'revoke')),
  setLimits: (id: string, limits: Partial<Limits>) => api.post<unknown>(at(id, 'limits'), { limits }),
  /** The key of a pause in the state, see pauseKey. */
  resumeRunner: (id: string, key: string) => api.post<unknown>(at(id, 'runners', 'resume'), { key }),
  closeAlert: (id: string, alertId: string) => api.post<unknown>(at(id, 'alerts', alertId, 'close')),
  promote: (id: string) => api.post<unknown>(at(id, 'promote')),
  takeBack: (id: string, candidateId: string) => api.post<unknown>(at(id, 'candidates', candidateId, 'take-back')),
};
