// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatTeamConfiguration, SelectableAgentOption } from '../../../lib/chat-api';
import { buildObservatory } from '../observatoryModel';
import type { SmartRouteTarget } from './SmartRouteControls';
import { DEFAULT_TEAM_DRAFT, validateTeamDraft, type TeamDraft } from './teamConfig';
import { wayOf, WhoPanel, WhoWorks } from './WhoWorks';

const option = (id: string, provider: string, available = true): SelectableAgentOption => ({ id, label: id, provider, family: provider, driverMode: 'api', authLabel: 'API Key', defaultEffort: 'high', efforts: ['high'], available, ...(available ? {} : { reason: '缺少密钥' }) });
const teamConfiguration: ChatTeamConfiguration = {
  driverMode: 'api', supported: true, options: [option('model-c', 'xai', false), option('model-a', 'anthropic'), option('model-b', 'openai')],
  defaultRoster: { rootSeat: 'claude', leadModel: 'model-a', delegation: 'proactive' },
} as ChatTeamConfiguration;
const configuration = { mode: 'api' as const, keyReadiness: [], modelChecks: [], presets: [{ id: 'flagship', rootSeat: 'claude', seats: [], available: true }] };

let state: { target: SmartRouteTarget; mode: 'normal' | 'pipeline'; team: TeamDraft };
let root: Root, host: HTMLElement;
function Bench({ fresh = true, panel = true }: { fresh?: boolean; panel?: boolean }) {
  const [target, onTarget] = useState<SmartRouteTarget>('auto');
  const [mode, onMode] = useState<'normal' | 'pipeline'>('normal');
  const [teamDraft, onTeamDraft] = useState<TeamDraft>({ ...DEFAULT_TEAM_DRAFT, members: [] });
  state = { target, mode, team: teamDraft };
  const Part = panel ? WhoPanel : WhoWorks;
  return <Part fresh={fresh} fixedDemo={false} chat={null} capabilities={[]} model={buildObservatory(null, [], [], [], false)} target={target} onTarget={onTarget} mode={mode} onMode={onMode}
    preset="flagship" onPreset={() => undefined} auto={false} onAuto={() => undefined} configuration={configuration} workspaceGranted teamConfiguration={teamConfiguration}
    teamDraft={teamDraft} onTeamDraft={onTeamDraft} teamValidation={validateTeamDraft(teamDraft, teamConfiguration)} disabled={false} />;
}
const show = (props = {}) => act(() => root.render(<Bench {...props} />));
const pick = (title: string) => act(() => { [...host.querySelectorAll('label')].find(label => label.querySelector('b')?.textContent === title)!.querySelector('input')!.click(); });
const ticked = () => [...host.querySelectorAll('.who-way')].filter(label => label.querySelector('input')!.checked).map(label => label.querySelector('b')!.textContent);

beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; host = document.body.appendChild(document.createElement('div')); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('who works on it', () => {
  it('starts with "choose for me" and nothing else to decide', () => {
    show();
    expect(ticked()).toEqual(['自动选']);
    expect(host.querySelector('select')).toBeNull();
    expect(host.textContent).not.toMatch(/Fabel|Lab|席位|编排|路由/);
  });

  it('one model works alone: the first that can, any other, or a bot', () => {
    show(); pick('指定一个');
    expect(state.team).toMatchObject({ mode: 'custom', leadModel: 'model-a', delegation: 'none', members: [], allowLeadWrite: true });
    expect(validateTeamDraft(state.team, teamConfiguration).valid).toBe(true);
    const select = host.querySelector('select')!;
    expect([...select.options].map(item => [item.value, item.disabled])).toEqual([['model-a', false], ['model-b', false], ['model-c', true], ['grokbot', false], ['muse', false]]);
    act(() => { select.value = 'muse'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(state).toMatchObject({ target: 'muse', team: { mode: 'default' } });
    expect(ticked()).toEqual(['指定一个']);
    pick('自动选');
    expect(state).toMatchObject({ target: 'auto', mode: 'normal', team: { mode: 'default' } });
  });

  it('several together: a plan first, step by step, or your own choice; each one switches the others off', () => {
    show(); pick('几个一起');
    expect(state.target).toBe('fabel');
    expect(ticked()).toEqual(['几个一起', '先排分工']);
    pick('一步一步来');
    expect(state).toMatchObject({ target: 'auto', mode: 'pipeline' });
    expect(host.textContent).toContain('不用停下来等我同意');
    pick('自己挑人');
    expect(state).toMatchObject({ target: 'auto', mode: 'normal', team: { mode: 'custom', leadModel: 'model-a', delegation: 'proactive' } });
    expect(ticked()).toEqual(['几个一起', '自己挑人']);
    pick('自动选');
    expect(wayOf(state.target, state.mode, state.team)).toBe('auto');
  });

  it('in a chat it only asks who answers the next message', () => {
    show({ fresh: false }); pick('指定一个');
    expect([...host.querySelector('select')!.options].map(item => item.value)).toEqual(['grokbot', 'muse']);
    pick('几个一起');
    expect(state.target).toBe('fabel');
    expect(host.textContent).not.toContain('一步一步来');
  });

  it('the button says who it is', () => {
    show({ panel: false });
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe('谁来做自动选');
    act(() => button.click()); pick('一步一步来' in host ? '' : '几个一起');
    expect(button.textContent).toBe('谁来做先排分工');
  });
});
