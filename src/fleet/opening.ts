/** The first events of a mission: what the person ordered, and the lead that answers for it. */
import type { FleetEventInput, Language, Limits, MissionState, Profile, WorkspaceInfo } from './types.js';

export interface MissionOrder {
  title: string;
  request: string;
  language: Language;
  workspace: WorkspaceInfo | null;
  checks: string[];
  review: MissionState['review'];
  web: boolean;
  reader: MissionState['reader'];
  profile: Profile;
  limits: Limits;
  simulated: boolean;
}

export const LEAD = 'a1';
/** An agent row carries the beginning of its task; the whole of it is behind briefRef. */
export const GOAL_CHARS = 400;
/** An event has a largest size. Of a longer request the state holds this much, and all of it is behind its ref. */
const REQUEST_CHARS = 60_000;

export function openingEvents(order: MissionOrder, refs: { request: { ref: string | null; hash: string }; brief: string }): FleetEventInput[] {
  const { title, language, limits, profile, workspace, checks, review, web, reader, simulated } = order;
  const writable = Boolean(workspace?.base);
  return [
    { type: 'mission.created', by: 'owner', data: { title, language, request: { text: refs.request.ref ? order.request.slice(0, REQUEST_CHARS) : order.request, ...refs.request }, limits, profile, workspace, checks, review, web, reader, simulated } },
    {
      type: 'agent.created', by: 'program', data: {
        id: LEAD, parentId: null, place: '0', depth: 0, role: 'lead', title, goal: order.request.slice(0, GOAL_CHARS), briefRef: refs.brief,
        added: [], seat: profile.lead, after: [], checks: null,
        // The lead never writes itself. This is what it may hand down.
        grant: { write: writable, paths: writable ? ['.'] : [], web, depth: limits.depth, agents: limits.agents - 1, tokens: limits.tokens, usd: limits.usd },
      },
    },
    { type: 'mission.status', by: 'program', data: { status: 'running', why: null } },
  ];
}
