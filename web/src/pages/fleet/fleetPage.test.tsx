// @vitest-environment happy-dom
// The page as a person meets it: the list, one mission, one agent, a new mission. The server is a table of answers.
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEvent, emptyMission, summarize } from '../../../../src/fleet/state';
import { HARD_LIMITS, type AgentRow, type FleetEvent, type Limits, type MissionState, type TicketRow } from '../../../../src/fleet/types';
import { Toasts } from '../../components/Toast';
import type { FleetSetup } from '../../lib/fleet-api';
import { agentDetail, makeMission } from './fixture';
import FleetPage from './FleetPage';
import { FleetInspector } from './FleetInspector';
import { FleetWire, type WireTab } from './FleetWire';
import { MissionControls } from './MissionControls';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = '2026-12-25T09:00:00.000Z';
const NOW = Date.parse(AT) + 60_000;
let root: Root;
let host: HTMLElement;
let asked: { call: string; body?: unknown }[];
let answers: Record<string, unknown>;

function example(progress = 0.4): { mission: MissionState; events: FleetEvent[] } {
  const events = makeMission({ agents: 30, seed: 5, progress });
  const mission = emptyMission('m1');
  events.forEach(event => applyEvent(mission, event));
  return { mission: { ...mission, tickets: {}, alerts: {} }, events };
}
const ticket = (patch: Partial<TicketRow> = {}): TicketRow =>
  ({ id: 't1', at: AT, kind: 'question', agentId: null, question: '标题给谁看？', options: ['参加的人', '全公司'], ifNoAnswer: null, until: null, blocking: true, about: null, answer: null, answeredBy: null, ...patch });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
  asked = [];
  answers = { 'GET /api/session': { token: 't' } };
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const call = `${init.method ?? 'GET'} ${path}`;
    asked.push({ call, ...(init.body ? { body: JSON.parse(String(init.body)) as unknown } : {}) });
    const answer = answers[call] ?? [404, `unexpected ${call}`];
    return Array.isArray(answer) ? new Response(JSON.stringify({ error: answer[1] }), { status: answer[0] as number }) : new Response(JSON.stringify(answer));
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const show = async (page: ReactElement) => { await act(async () => root.render(<>{page}<Toasts /></>)); await settle(); };
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent)?.trim() === name || item.textContent?.trim() === name);
const press = async (name: string) => {
  const found = button(name);
  if (!found) throw new Error(`no button ${name}`);
  await act(async () => found.click());
  await settle();
};
const write = async (field: HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const posted = () => asked.filter(item => item.call.startsWith('POST'));

describe('the list', () => {
  it('says what the fleet is and offers the first mission when there is none', async () => {
    answers['GET /api/fleet'] = { missions: [] };
    await show(<FleetPage route="/fleet" />);
    expect(host.textContent).toContain('负责人分活，成员各做一块，程序核对结果，拿不准的来问你。');
    expect(button('开始第一个任务')).toBeDefined();
  });

  it('puts what waits for the person first and marks an example and a log that cannot be read', async () => {
    const line = summarize(example().mission);
    answers['GET /api/fleet'] = { missions: [
      { ...line, id: 'a', title: '做完的', status: 'finished', simulated: false }, { ...line, id: 'b', title: '等着的', tickets: 2 }, { ...line, id: 'c', title: '坏的', status: 'stopped', tickets: 0, problem: '记录读不出来' },
    ] };
    await show(<FleetPage route="/fleet" />);
    const rows = [...host.querySelectorAll('.fleet-missions li')];
    expect(rows[0]!.textContent).toContain('等着的');
    expect(rows[0]!.textContent).toContain('写好的例子');
    expect(rows[0]!.querySelector('a')!.getAttribute('href')).toBe('#/fleet?mission=b');
    expect(host.querySelector('.is-broken')!.textContent).toContain('记录读不出来');
  });

  it('shows the reason of the server when the fleet is off', async () => {
    answers['GET /api/fleet'] = [503, '集群打不开：磁盘已满。'];
    await show(<FleetPage route="/fleet" />);
    expect(host.querySelector('[role=alert]')!.textContent).toContain('集群打不开：磁盘已满。');
  });
});

describe('one mission', () => {
  it('tells a crew that was cut off from one at work, and does not offer to finish it', async () => {
    const { mission, events } = example();
    const running = Object.values(mission.agents).filter(agent => agent.status === 'running').length;
    answers['GET /api/fleet/missions/m1'] = { state: { ...mission, status: 'interrupted' }, seq: events.length };
    await show(<FleetPage route="/fleet?mission=m1" />);
    expect(host.querySelector('.fleet-band')!.textContent).toContain(`${running} 个停在半路`);
    await show(<MissionControls mission={{ ...mission, status: 'interrupted' }} />);
    await press('更多');
    expect(document.body.textContent).toContain('改上限');
    expect(document.body.textContent).not.toContain('收尾');
  });

  const Wire = ({ mission, tab = 'you' }: { mission: MissionState; tab?: WireTab }) => <FleetWire mission={mission} now={NOW} tab={tab} onTab={() => {}} onPick={() => {}} />;

  it('opens at the address, and writes the open agent into it', async () => {
    const { mission, events } = example();
    const asker = mission.order[3]!;
    const withTicket = { ...mission, tickets: { t1: ticket({ agentId: asker }) } };
    answers['GET /api/fleet/missions/m1'] = { state: withTicket, seq: events.length };
    answers[`GET /api/fleet/missions/m1/agents/${asker}`] = agentDetail(mission, events, asker);
    window.location.hash = '#/fleet?mission=m1';
    await show(<FleetPage route="/fleet?mission=m1" />);
    expect(host.querySelector('.fleet-band .fleet-num')!.textContent).toBe('1');
    await act(async () => host.querySelector<HTMLButtonElement>('.fleet-ticket .fleet-name')!.click());
    await settle();
    expect(window.location.hash).toBe(`#/fleet?mission=m1&agent=${asker}`);
    expect(host.querySelector('.fleet-insp h2')!.textContent).toContain(mission.agents[asker]!.title);
    // The button that had the focus is gone with the ticket, so the focus goes to the agent, and back again.
    expect(document.activeElement).toBe(host.querySelector('.fleet-insp h2'));
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(window.location.hash).toBe('#/fleet?mission=m1');
    expect(document.activeElement!.getAttribute('role')).toBe('tab');
    await act(async () => host.querySelector<HTMLButtonElement>('.fleet-ticket .fleet-name')!.click());
    await press('返回');
    expect(window.location.hash).toBe('#/fleet?mission=m1');
  });

  it('answers a question in place and says what happens without an answer', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/tickets/t1'] = { seq: 9 };
    await show(<Wire mission={{ ...mission, tickets: { t1: ticket({ ifNoAnswer: '全公司' }) } }} />);
    expect(host.textContent).toContain('你不回答，就按「全公司」办');
    await press('参加的人');
    expect(posted()).toContainEqual({ call: 'POST /api/fleet/missions/m1/tickets/t1', body: { answer: '参加的人' } });
    expect(button('全公司')!.disabled).toBe(true);
  });

  it('sends the code word of the program, not the word on the button, and lets the person try again', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/tickets/t1'] = [409, '这个问题已经回答过了'];
    await show(<Wire mission={{ ...mission, tickets: { t1: ticket({ kind: 'budget', question: '用完了', options: ['raise', 'finish', 'stop'], about: 'tokens' }) } }} />);
    await press('加一半额度');
    expect(posted()).toContainEqual({ call: 'POST /api/fleet/missions/m1/tickets/t1', body: { answer: 'raise' } });
    expect(document.body.textContent).toContain('这个问题已经回答过了');
    expect(button('加一半额度')!.disabled).toBe(false);
  });

  it('takes an answer in the person\'s own words', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/tickets/t1'] = { seq: 9 };
    await show(<Wire mission={{ ...mission, tickets: { t1: ticket({ options: [] }) } }} />);
    await write(host.querySelector<HTMLTextAreaElement>('.fleet-ticket textarea')!, '  只给主管 ');
    await press('回答');
    expect(posted()).toContainEqual({ call: 'POST /api/fleet/missions/m1/tickets/t1', body: { answer: '只给主管' } });
  });

  it('shows who set a rule, and that an invented one binds nobody', async () => {
    const { mission } = example();
    const rule = { scope: null, expiresAt: null, status: 'active' as const, at: AT };
    const rules: MissionState['rules'] = {
      r1: { ...rule, id: 'r1', text: '不碰数据库', origin: { kind: 'owner', quote: '别动数据库' } },
      r2: { ...rule, id: 'r2', text: '周五以后不许改接口', origin: { kind: 'agent', agentId: mission.order[1]!, reason: '怕来不及' } },
      r3: { ...rule, id: 'r3', text: '旧的', status: 'revoked', origin: { kind: 'owner', quote: '旧的' } },
    };
    answers['POST /api/fleet/missions/m1/rules/r1/revoke'] = {};
    answers['POST /api/fleet/missions/m1/rules/r2/revoke'] = {};
    answers['POST /api/fleet/missions/m1/rules'] = {};
    await show(<Wire mission={{ ...mission, rules }} tab="rules" />);
    const [yours, invented] = [...host.querySelectorAll('.fleet-section')];
    expect(yours!.textContent).toContain('你定的');
    expect(yours!.textContent).toContain('别动数据库');
    expect(invented!.textContent).toContain('没有效力');
    expect(invented!.textContent).toContain('怕来不及');
    expect(host.textContent).not.toContain('旧的');
    await act(async () => yours!.querySelector<HTMLButtonElement>('.fleet-act')!.click());
    await settle();
    await press('我同意，算数');
    expect(posted().map(item => item.call)).toEqual(['POST /api/fleet/missions/m1/rules/r1/revoke', 'POST /api/fleet/missions/m1/rules', 'POST /api/fleet/missions/m1/rules/r2/revoke']);
    expect(posted()[1]!.body).toEqual({ text: '周五以后不许改接口', scope: null });
  });

  it('closes an alert, and keeps small things folded', async () => {
    const { mission } = example();
    const alert = { at: AT, agentIds: [mission.order[2]!], cause: [1], again: 2, closed: false };
    answers['POST /api/fleet/missions/m1/alerts/w1/close'] = {};
    await show(<Wire tab="alerts" mission={{ ...mission, alerts: { w1: { ...alert, id: 'w1', kind: 'no-progress', level: 'look', args: { count: 4 } }, w2: { ...alert, id: 'w2', kind: 'jargon', level: 'note', args: { term: '空洞单' } } } }} />);
    expect(host.querySelector('.fleet-lines')!.textContent).toContain('做了 4 步，没有留下新东西');
    expect(host.querySelector('details')!.textContent).toContain('空洞单');
    expect(host.querySelector('[role=tab]:nth-child(2)')!.textContent).toBe('告警1');
    await press('知道了');
    expect(posted().map(item => item.call)).toEqual(['POST /api/fleet/missions/m1/alerts/w1/close']);
  });

  it('brings changes into the branch of the person only after a second click, and can take one back at any time', async () => {
    const { mission } = example(1);
    answers['POST /api/fleet/missions/m1/promote'] = {};
    const landed = Object.values(mission.candidates).find(item => item.state === 'landed')!;
    answers[`POST /api/fleet/missions/m1/candidates/${landed.id}/take-back`] = {};
    const workspace = { ...mission.workspace!, branch: 'main', trunk: 'flt/x/trunk', tip: 'c2' };
    await show(<Wire tab="landed" mission={{ ...mission, workspace, candidates: { [landed.id]: landed }, promoted: { at: AT, commit: 'c1' } }} />);
    expect(host.querySelector('.fleet-branch')!.textContent).toContain('还有新的改动没有合进 main');
    await press('合进 main');
    expect(posted()).toEqual([]);
    await press('合进去');
    await press('撤回');
    expect(posted().map(item => item.call)).toEqual(['POST /api/fleet/missions/m1/promote', `POST /api/fleet/missions/m1/candidates/${landed.id}/take-back`]);
    expect(document.body.textContent).toContain('先跑检查，通过了就撤回');
  });

  it('shows the result at the end', async () => {
    const { mission } = example(1);
    await show(<Wire mission={mission} />);
    expect(host.querySelector('.fleet-result')!.textContent).toContain(mission.agents[mission.order[0]!]!.report!.plain);
    expect(host.querySelector('.fleet-result a')!.getAttribute('href')).toBe('/api/fleet/missions/m1/report');
  });
});

describe('one agent', () => {
  const inspect = async (mission: MissionState, events: FleetEvent[], id: string) => {
    answers[`GET /api/fleet/missions/m1/agents/${id}`] = agentDetail(mission, events, id);
    await show(<FleetInspector mission={mission} asking={new Set()} id={id} now={NOW} onPick={() => {}} />);
  };
  const reporting = (mission: MissionState): AgentRow => mission.order.map(id => mission.agents[id]!).find(row => row.role === 'worker' && row.report && row.grant.write)!;

  it('keeps what the program measured apart from what the agent says', async () => {
    const { mission, events } = example(1);
    const row = reporting(mission);
    const facts = { ...row.report!.facts, files: ['src/a.ts', 'src/b.ts'], verdict: 'failed' as const, receiptId: 'c1-1' };
    const report = { ...row.report!, facts, plain: '全部做好了。', gate: [{ kind: 'receipt-failed' as const, said: '测试都通过', fact: '收据：3 项没有通过' }], failures: ['手机上没有试'] };
    await inspect({ ...mission, agents: { ...mission.agents, [row.id]: { ...row, report, added: ['顺便换了图标'] } } }, events, row.id);
    const slip = host.querySelector('[aria-label="事实"]')!;
    const own = host.querySelector('[aria-label="自述"]')!;
    expect(slip.textContent).toContain('检查没有通过');
    expect(slip.textContent).toContain('src/a.ts');
    expect(slip.textContent).not.toContain('全部做好了');
    expect(slip.querySelector('a')!.getAttribute('href')).toBe('/api/fleet/missions/m1/receipts/c1-1');
    expect(own.textContent).toContain('全部做好了。');
    expect(own.textContent).toContain('手机上没有试');
    expect([...host.querySelectorAll('.fleet-gate td')].map(cell => cell.textContent)).toEqual(['测试都通过', '收据：3 项没有通过']);
    expect(host.querySelector('.fleet-added')!.textContent).toContain('顺便换了图标');
    expect(host.textContent).toContain(mission.request.text);
  });

  it('asks once before it stops an agent and everybody below it', async () => {
    const { mission, events } = example();
    const manager = mission.order.map(id => mission.agents[id]!).find(row => row.role === 'manager' && row.status === 'waiting')!;
    answers['POST /api/fleet/missions/m1/control'] = {};
    await inspect(mission, events, manager.id);
    await press('停掉');
    expect(posted()).toEqual([]);
    expect(host.querySelector('.fleet-ask')!.textContent).toMatch(/还没做完的 \d+ 个成员一起停下/);
    await act(async () => host.querySelector<HTMLButtonElement>('.fleet-ask .danger')!.click());
    await settle();
    expect(posted()).toEqual([{ call: 'POST /api/fleet/missions/m1/control', body: { action: 'stop', agentId: manager.id } }]);
  });

  it('shows text of an agent as text', async () => {
    const { mission, events } = example(1);
    const row = reporting(mission);
    await inspect({ ...mission, agents: { ...mission.agents, [row.id]: { ...row, report: { ...row.report!, plain: '<img src=x onerror=alert(1)>' } } } }, events, row.id);
    expect(host.querySelector('.fleet-own img')).toBeNull();
    expect(host.querySelector('.fleet-own')!.textContent).toContain('<img src=x');
  });
});

describe('a new mission', () => {
  const limits: Limits = { agents: 200, depth: 3, children: 12, running: 8, steps: 24, tokens: 20_000_000, usd: null, minutes: 480, messages: 40, returns: 3 };
  const seat = { runner: 'api' as const, model: 'big', effort: 'high', family: 'anthropic' };
  const setup = (patch: Partial<FleetSetup> = {}): FleetSetup => ({
    runners: [{ kind: 'api', ok: true, paidBy: 'api-key', concurrency: 32, models: [{ id: 'big', family: 'anthropic', efforts: ['high'], defaultEffort: 'high', inputPerMillion: 5, outputPerMillion: 25 }] }],
    profile: { lead: seat, manager: seat, worker: seat, checker: seat }, workspaces: [{ id: 'w1', label: 'roomdesk', path: 'D:/roomdesk' }], checks: [], git: null, limits, hard: HARD_LIMITS, ...patch,
  });
  const open = async () => {
    answers['GET /api/fleet'] = { missions: [] };
    await show(<FleetPage route="/fleet" />);
    await press('开始第一个任务');
  };

  it('starts nothing that costs money before the second look', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['POST /api/fleet/missions'] = { state: example().mission, seq: 1 };
    await open();
    expect(button('下一步')!.disabled).toBe(true);
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '给预约工具加上手机页面');
    await press('下一步');
    expect(posted()).toEqual([]);
    const look = document.querySelector('.fleet-confirm')!.textContent!;
    expect(look).toContain('给预约工具加上手机页面');
    expect(look).toContain('≈ $5.40');
    expect(look).toContain('API 密钥，按量付费');
    await press('开始，这会用到你的额度');
    expect(posted()).toHaveLength(1);
    expect(posted()[0]!.body).toMatchObject({ request: '给预约工具加上手机页面', workspaceId: null, review: 'none', confirmCost: true, limits: { agents: 12, depth: 1, running: 4 } });
    expect(window.location.hash).toBe('#/fleet?mission=m1');
  });

  it('keeps the words and shows the reason when the server refuses', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['POST /api/fleet/missions'] = [409, '已经有太多任务在进行'];
    await open();
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '一件大事');
    await press('下一步');
    await press('开始，这会用到你的额度');
    expect(document.querySelector('.fleet-new [role=alert]')!.textContent).toBe('已经有太多任务在进行');
    await press('回去改');
    expect(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!.value).toBe('一件大事');
  });

  it('does not send a request that is longer than the server takes', async () => {
    answers['GET /api/fleet/setup'] = setup();
    await open();
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '字'.repeat(60_010));
    expect(button('下一步')!.disabled).toBe(true);
    expect(document.querySelector('.fleet-new-words')!.textContent).toContain('10');
  });

  it('says that Codex can read outside the folder', async () => {
    const codex = { kind: 'codex' as const, ok: true, paidBy: 'subscription' as const, concurrency: 3, models: [{ id: 'gpt', family: 'openai', efforts: ['high'], defaultEffort: 'high', inputPerMillion: null, outputPerMillion: null }] };
    const profile = { lead: seat, manager: seat, worker: { ...seat, runner: 'codex' as const, model: 'gpt', family: 'openai' }, checker: seat };
    answers['GET /api/fleet/setup'] = setup({ runners: [...setup().runners, codex], profile });
    await open();
    const seats = [...document.querySelectorAll('.fleet-seats small')].map(item => item.textContent);
    expect(seats).toEqual(['API 密钥，按量付费', 'API 密钥，按量付费', '订阅，用你的额度，能读到文件夹以外的文件', 'API 密钥，按量付费']);
  });

  it('says when no model can be used, and that one vendor alone cannot check itself', async () => {
    const [runner] = setup().runners;
    answers['GET /api/fleet/setup'] = setup({ runners: [{ ...runner!, ok: false, reason: '没有密钥' }] });
    answers['GET /api/fleet/setup?workspace=w1'] = setup({ git: true, checks: ['npm test'] });
    await open();
    expect(document.querySelector('.fleet-new')!.textContent).toContain('还没有能用的模型');
    const folder = document.querySelector<HTMLSelectElement>('select[aria-label="在哪个文件夹"]')!;
    await act(async () => {
      folder.value = 'w1';
      folder.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(document.querySelector('.fleet-checks')!.textContent).toContain('npm test');
    expect(document.querySelector('.fleet-new')!.textContent).toContain('只接了一家的模型，没法互相检查');
  });
});
