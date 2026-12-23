// @vitest-environment happy-dom
// The first message of a chat, refused and sent again, against a small stand-in for the server.
import { act, useReducer } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatRecord, ChatTeamConfiguration } from '../../../lib/chat-api';
import { emptyChatState, reduceChat } from '../chatModel';
import { DEFAULT_TEAM_DRAFT } from '../composer/teamConfig';
import { setupOf, useChatSend } from './useChatSend';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const record = (more: Partial<ChatRecord> = {}): ChatRecord => ({
  version: 1, id: 'c1', title: 'c', createdAt: '', updatedAt: '', seq: 1, messageSeq: 0, turns: [], tasks: [], invocations: [], tickets: [], artifacts: [],
  checkpoints: [], constraintMessageIds: [], ...more,
});
const option = (id: string) => ({ id, label: id, provider: 'openai', family: 'openai', driverMode: 'api' as const, authLabel: '', defaultEffort: 'high', efforts: ['high'], available: true });
const teams: ChatTeamConfiguration = { driverMode: 'api', supported: true, options: [option('gpt-6.2-sol'), option('gpt-6.2-astra')],
  defaultRoster: { rootSeat: 'claude', leadModel: 'gpt-6.2-astra', delegation: 'explicit', seats: [] } };
const own = { ...DEFAULT_TEAM_DRAFT, mode: 'custom' as const, leadModel: 'gpt-6.2-sol', leadEffort: 'high', delegation: 'none' as const, allowLeadWrite: true };

let root: Root;
let host: HTMLElement;
let refuse: boolean;
let asked: { path: string; body: Record<string, unknown> }[];
let send: ReturnType<typeof useChatSend>;

function Page({ id }: { id: string | null }) {
  const [state, dispatch] = useReducer(reduceChat, undefined, emptyChatState);
  send = useChatSend({ chat: id ? state.chat : null, messages: state.messages, fresh: !id, ready: true, dispatch, workspace: 'w1', setWorkspace: () => {}, workspaceBusy: false,
    demoParam: false, teamConfiguration: teams, handoff: { current: '' }, startDemo: async () => {} });
  return null;
}
const show = (id: string | null) => act(async () => root.render(<Page id={id} />));
const press = () => act(async () => { await send.send(); });

beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); refuse = true; asked = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/session') return new Response('{"token":"t"}');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    asked.push({ path, body });
    if (!path.endsWith('/messages')) return new Response(JSON.stringify(record({ title: String(body.title) })));
    return refuse ? new Response('{"error":"缺少环境变量 ANTHROPIC_API_KEY"}', { status: 503 })
      : new Response(JSON.stringify({ chat: record({ seq: 2, turns: [{ id: 't', rootTaskId: 'r', status: 'queued', createdAt: '' }] }), message: { id: 'm', seq: 1, role: 'user', text: '你好', createdAt: '' } }), { status: 202 });
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('keeps what was chosen when the first message is refused, and lets it be chosen again in the same chat', async () => {
  await show(null);
  await act(async () => { send.confirmCost(true); send.setInput('你好'); send.setTeamDraft(own); });
  await press();
  expect(asked.map(item => item.path)).toEqual(['/api/chats', '/api/chats/c1/messages']);
  await show('c1');
  expect(send.error).toContain('ANTHROPIC_API_KEY');
  expect(send.input).toBe('你好');
  expect(send.teamDraft).toMatchObject({ mode: 'custom', leadModel: 'gpt-6.2-sol' });

  await act(async () => send.setTeamDraft(team => ({ ...team, leadModel: 'gpt-6.2-astra' })));
  refuse = false;
  await press();
  expect(asked.slice(2).map(item => item.path)).toEqual(['/api/chats/c1/setup', '/api/chats/c1/messages']);
  expect(asked[2]!.body).toMatchObject({ title: '你好', workspaceId: 'w1', team: { leadModel: 'gpt-6.2-astra' } });

  await act(async () => send.setInput('还有一件事'));
  await press();
  expect(asked.slice(4).map(item => item.path)).toEqual(['/api/chats/c1/messages']);
});

it('reads the choice from a refused chat that another tab made, but not the team that a scene picked', () => {
  const team: ChatRecord['team'] = { version: 1, driverMode: 'api', lead: { seatId: 'lead', model: 'gpt-6.2-sol', label: 'Sol', provider: 'openai', effort: 'high', canWriteMain: true, canExec: true },
    delegation: 'explicit', allowLeadWrite: true, requireAcceptanceReview: true,
    members: [{ seatId: 'checker', model: 'gpt-6.2-astra', label: 'Astra', provider: 'openai', effort: 'max', role: 'reviewer', canWriteMain: false, canWriteIsolated: false, canAccept: true, canExec: true }] };
  expect(setupOf(record({ workspaceId: 'w2', team }))).toEqual({ workspaceId: 'w2', mode: 'normal', preset: '', auto: false,
    team: { mode: 'custom', leadModel: 'gpt-6.2-sol', leadEffort: 'high', delegation: 'explicit', members: [{ model: 'gpt-6.2-astra', role: 'reviewer', effort: 'max' }], allowLeadWrite: true, requireAcceptanceReview: true } });
  expect(setupOf(record({ team, sceneProfile: { scene: 'design', profileId: 'claudedesign', displayName: 'Claude Design', recommendedSkills: [] } })).team.mode).toBe('default');
});
