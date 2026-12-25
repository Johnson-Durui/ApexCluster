// @vitest-environment happy-dom
// The page as a person meets it: the list, one mission, one agent, a new mission. The server is a table of answers.
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEvent, emptyMission, pauseKey, summarize } from '../../../../src/fleet/state';
import { HARD_LIMITS, type AgentRow, type FleetEvent, type Limits, type MissionState, type TicketRow } from '../../../../src/fleet/types';
import { Toasts } from '../../components/Toast';
import { FLEET_UPDATED, type FleetSetup } from '../../lib/fleet-api';
import { agentDetail, makeMission } from './fixture';
import FleetPage from './FleetPage';
import { FleetBand } from './FleetBand';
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

  it('gives a line to what is over, and more room to what is not, and adds up only where there is something to add', async () => {
    const line = { ...summarize(example().mission), tickets: 0, simulated: false };
    const finished = { ...line, status: 'finished' as const, agents: 1_200, done: 1_200, usd: 3.02 };
    answers['GET /api/fleet'] = { missions: [{ ...finished, id: 'a', title: '做完的' }, { ...finished, id: 'b', title: '还要你点头的', tickets: 1 }, { ...line, id: 'c', title: '中断的', status: 'interrupted' }] };
    await show(<FleetPage route="/fleet" />);
    expect([...host.querySelectorAll('.fleet-mission')].map(item => item.querySelector('b')!.textContent)).toEqual(['还要你点头的', '中断的']);
    const [past, ...others] = [...host.querySelectorAll('.fleet-past')];
    expect(others).toEqual([]);
    expect(past!.textContent).toMatch(/^做完的✓做完了1,200 \/ 1,200 个成员\$3\.02/);
    expect(host.querySelector('.fleet-pasts h2')!.textContent).toBe('结束了的1');
    expect(host.querySelector('.fleet-band')!.textContent).toContain('一共 3 个');
    answers['GET /api/fleet'] = { missions: [{ ...line, id: 'c', title: '中断的' }] };
    await act(async () => { window.dispatchEvent(new Event(FLEET_UPDATED)); });
    await settle();
    expect(host.querySelectorAll('.fleet-mission')).toHaveLength(1);
    expect(host.querySelector('.fleet-band')).toBeNull();
    expect(host.querySelector('.fleet-pasts')).toBeNull();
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

  it('offers one field for an own answer, and the others when they are wanted', async () => {
    const { mission } = example();
    const tickets = { t1: ticket(), t2: ticket({ id: 't2', question: '多少天？' }), t3: ticket({ id: 't3', question: '叫什么？', options: [] }) };
    await show(<Wire mission={{ ...mission, tickets }} />);
    const fields = () => [...host.querySelectorAll('.fleet-ticket')].map(card => !!card.querySelector('textarea'));
    // Without anything to press there is no answer but one's own.
    expect(fields()).toEqual([true, false, true]);
    await press('自己写');
    expect(fields()).toEqual([true, true, true]);
    expect(document.activeElement).toBe(host.querySelectorAll('.fleet-ticket')[1]!.querySelector('textarea'));
  });

  it('shows who set a rule, and that one of a manager is followed although the owner never said it', async () => {
    const { mission } = example();
    const rule = { scope: null, expiresAt: null, status: 'active' as const, at: AT };
    const rules: MissionState['rules'] = {
      r1: { ...rule, id: 'r1', text: '不碰数据库', origin: { kind: 'owner', quote: '别动数据库' } },
      r2: { ...rule, id: 'r2', text: '周五以后不许改接口', origin: { kind: 'agent', agentId: mission.order[1]!, reason: '怕来不及', quote: null } },
      r3: { ...rule, id: 'r3', text: '旧的', status: 'revoked', origin: { kind: 'owner', quote: '旧的' } },
    };
    answers['POST /api/fleet/missions/m1/rules/r1/revoke'] = {};
    answers['POST /api/fleet/missions/m1/rules/r2/revoke'] = {};
    answers['POST /api/fleet/missions/m1/rules'] = {};
    await show(<Wire mission={{ ...mission, rules }} tab="rules" />);
    const [yours, managers] = [...host.querySelectorAll('.fleet-section')];
    expect(yours!.textContent).toContain('你定的');
    expect(yours!.textContent).toContain('别动数据库');
    expect(managers!.textContent).toContain('不是你说的，下面的成员会照做');
    expect(managers!.textContent).toContain('怕来不及');
    expect(host.textContent).not.toContain('旧的');
    await act(async () => yours!.querySelector<HTMLButtonElement>('.fleet-act')!.click());
    await settle();
    await press('改成我定的');
    expect(posted().map(item => item.call)).toEqual(['POST /api/fleet/missions/m1/rules/r1/revoke', 'POST /api/fleet/missions/m1/rules', 'POST /api/fleet/missions/m1/rules/r2/revoke']);
    expect(posted()[1]!.body).toEqual({ text: '周五以后不许改接口', scope: null });
  });

  it('says how long the one question waits, and how long the oldest of several', async () => {
    const { mission } = example();
    const band = async (tickets: MissionState['tickets']) => {
      await show(<FleetBand mission={{ ...mission, tickets }} now={NOW} onOpen={() => {}} />);
      return host.querySelector('.fleet-cell small')!.textContent;
    };
    expect(await band({})).toBe('没有事等你');
    expect(await band({ t1: ticket() })).toBe('等了 1 分钟');
    expect(await band({ t1: ticket({ at: new Date(NOW).toISOString() }) })).toBe('等了不到 1 分钟');
    expect(await band({ t1: ticket(), t2: ticket({ id: 't2', at: new Date(NOW).toISOString() }) })).toBe('最久的等了 1 分钟');
  });

  it('keeps the words of the person beside what comes of them', async () => {
    const { mission } = example();
    await show(<Wire mission={mission} />);
    expect(host.querySelector('.fleet-clamp')!.textContent).toBe(mission.request.text);
  });

  it('closes an alert, and keeps small things folded', async () => {
    const { mission } = example();
    const alert = { at: AT, agentIds: [mission.order[2]!], cause: [1], again: 2, closed: false, key: 'k', by: 'program' as const, quote: null };
    answers['POST /api/fleet/missions/m1/alerts/w1/close'] = {};
    await show(<Wire tab="alerts" mission={{ ...mission, alerts: { w1: { ...alert, id: 'w1', kind: 'no-progress', level: 'look', args: { count: 4 } }, w2: { ...alert, id: 'w2', kind: 'jargon', level: 'note', args: { term: '空洞单' } } } }} />);
    expect(host.querySelector('.fleet-lines')!.textContent).toContain('做了 4 步，没有留下新东西');
    expect(host.querySelector('details')!.textContent).toContain('空洞单');
    expect(host.querySelector('[role=tab]:nth-child(2)')!.textContent).toBe('告警1');
    await press('知道了');
    expect(posted().map(item => item.call)).toEqual(['POST /api/fleet/missions/m1/alerts/w1/close']);
  });

  it('shows what a reading model found as a quote and as an opinion, and how much it has read', async () => {
    const { mission } = example();
    const quote = '等我们改好了再往上说吧。';
    const alert = { id: 'w1', key: 'k', at: AT, kind: 'kept-from-owner' as const, level: 'look' as const, agentIds: [mission.order[2]!], cause: [1], again: 0, closed: false, by: 'reader' as const, quote, args: { text: quote, why: '你还不知道这件事' } };
    const reading = { ...mission.reading, times: 4, lines: 1_240, left: 38, failed: 1 };
    await show(<Wire tab="alerts" mission={{ ...mission, alerts: { w1: alert }, reading }} />);
    expect(host.querySelector('.fleet-lines blockquote')!.textContent).toBe(quote);
    // Once, as a quote, not a second time inside the sentence of the program.
    expect(host.querySelector('.fleet-lines')!.textContent!.split(quote)).toHaveLength(2);
    expect(host.querySelector('.fleet-opinion')!.textContent).toBe('一个模型读到的，可能看错。它说：你还不知道这件事');
    expect(host.querySelector('.fleet-sees')!.textContent).toContain('读了 1,240 句，漏过 38 句，1 次没读成');
    // The first one is under way: no numbers yet, and no zeros in their place.
    await show(<Wire tab="alerts" mission={{ ...mission, reading: { ...reading, times: 1, lines: 0, left: 0, failed: 0, open: { id: 'r1', to: 9, lines: 9, left: 0 } } }} />);
    expect(host.querySelector('.fleet-sees')!.textContent).toContain('有个模型正在抽查成员之间的话。');
    await show(<Wire tab="alerts" mission={{ ...mission, alerts: { w1: { ...alert, by: 'program', quote: null } }, reader: null }} />);
    expect(host.querySelector('.fleet-lines')!.textContent).toContain(`：「${quote}」`);
    expect(host.querySelector('.fleet-opinion')).toBeNull();
    expect(host.querySelector('.fleet-sees')!.textContent).not.toContain('抽查');
  });

  it('offers a change that was taken back, too, once something is in the branch of the person', async () => {
    const { mission } = example(1);
    const workspace = { ...mission.workspace!, branch: 'main', trunk: 'flt/x/trunk', base: 'c0', tip: 'c2' };
    const branch = async (patch: Partial<MissionState>, landed: number) => {
      await show(<Wire tab="landed" mission={{ ...mission, workspace, totals: { ...mission.totals, landed }, ...patch }} />);
      return [host.querySelector('.fleet-branch small')!.textContent, !!button('合进 main')];
    };
    const promoted = { at: AT, commit: 'c1' };
    expect(await branch({ promoted: null }, 2)).toEqual(['main 还没有动过', true]);
    expect(await branch({ promoted }, 0)).toEqual(['撤回的改动还留在 main 里', true]);
    // The band must not say the opposite.
    await show(<FleetBand mission={{ ...mission, workspace, promoted }} now={NOW} onOpen={() => {}} />);
    expect(host.textContent).not.toContain('已经进你的分支');
    await show(<FleetBand mission={{ ...mission, workspace, promoted: { ...promoted, commit: 'c2' } }} now={NOW} onOpen={() => {}} />);
    expect(host.textContent).toContain('已经进你的分支');
    expect(await branch({ promoted: { ...promoted, commit: 'c2' } }, 2)).toEqual(['已经合进 main', false]);
    // Landed and taken back before anything was brought in: the server has nothing to give either.
    expect(await branch({ promoted: null }, 0)).toEqual(['还没有能合的改动', false]);
  });

  it('brings changes into the branch of the person only after a second click, and can take one back at any time', async () => {
    const { mission } = example(1);
    answers['POST /api/fleet/missions/m1/promote'] = {};
    const landed = Object.values(mission.candidates).find(item => item.state === 'landed')!;
    answers[`POST /api/fleet/missions/m1/candidates/${landed.id}/take-back`] = {};
    const workspace = { ...mission.workspace!, branch: 'main', trunk: 'flt/x/trunk', tip: 'c2' };
    await show(<Wire tab="landed" mission={{ ...mission, workspace, candidates: { [landed.id]: landed }, promoted: { at: AT, commit: 'c1' } }} />);
    expect(host.querySelector('.fleet-branch')!.textContent).toContain('上次合进 main 以后又有变化');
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

  it('says that its model is paused, and can try again at once', async () => {
    const { mission, events } = example();
    const row = mission.order.map(id => mission.agents[id]!).find(item => item.role === 'worker' && item.status === 'ready')!;
    const pause = { runner: row.seat.runner, family: row.seat.family, model: null, until: new Date(NOW + 14 * 60_000).toISOString(), reason: 'rate_limited' };
    answers['POST /api/fleet/missions/m1/runners/resume'] = {};
    await inspect({ ...mission, pauses: { [pauseKey(pause)]: pause } }, events, row.id);
    expect(host.querySelector('.fleet-insp-head')!.textContent).toContain('GPT 用不了，14 分钟后自己再试');
    await press('现在就试');
    expect(posted()).toEqual([{ call: 'POST /api/fleet/missions/m1/runners/resume', body: { key: pauseKey(pause) } }]);
    await inspect({ ...mission, pauses: { x: { ...pause, family: 'google' } } }, events, row.id);
    expect(host.querySelector('.fleet-insp-head')!.textContent).not.toContain('用不了');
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
    profile: { lead: seat, manager: seat, worker: seat, checker: seat }, workspaces: [{ id: 'w1', label: 'roomdesk', path: 'D:/roomdesk' }], checks: [], git: null, committed: null, uncommitted: 0, limits, hard: HARD_LIMITS, ...patch,
  });
  const open = async () => {
    answers['GET /api/fleet'] = { missions: [] };
    await show(<FleetPage route="/fleet" />);
    await press('开始第一个任务');
  };

  const choose = async (label: string, value: string) => {
    const field = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    await act(async () => {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
  };
  const readerSwitch = () => [...document.querySelectorAll('.fleet-switches label')].find(label => label.textContent!.includes('抽查成员之间的话'))!.querySelector('input')!;

  it('offers four sizes and starts with what the server gives', async () => {
    answers['GET /api/fleet/setup'] = setup();
    await open();
    const sizes = () => [...document.querySelectorAll('.fleet-sizes button')].map(item => [item.textContent, item.getAttribute('aria-pressed')]);
    expect(sizes()).toEqual([['小122 层', 'false'], ['中603 层', 'false'], ['大2004 层', 'true'], ['特大1,0005 层', 'false']]);
    await press('特大1,0005 层');
    expect(document.querySelector('.fleet-new-sum')!.textContent).toContain('最多 1,000 个成员');
    expect(sizes()[3]![1]).toBe('true');
  });

  it('lets a model read along unless the person says no or there is none', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['POST /api/fleet/missions'] = { state: example().mission, seq: 1 };
    await open();
    expect(readerSwitch().checked).toBe(true);
    await act(async () => readerSwitch().click());
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '一件大事');
    await press('下一步');
    await press('开始，这会用到你的额度');
    expect(posted()[0]!.body).toMatchObject({ reader: false });
  });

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
    expect(look).toContain('≈ $180.00');
    expect(look).toContain('API 密钥，按量付费');
    await press('开始，这会用到你的额度');
    expect(posted()).toHaveLength(1);
    expect(posted()[0]!.body).toMatchObject({ request: '给预约工具加上手机页面', workspaceId: null, review: 'none', reader: true, confirmCost: true, limits });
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
    const seats = () => [...document.querySelectorAll('.fleet-seats small')].map(item => item.textContent);
    expect(seats()).toEqual(['API 密钥，按量付费', 'API 密钥，按量付费', '订阅，用你的额度，能读到文件夹以外的文件', 'API 密钥，按量付费']);
    // Paid the same way for all, it stands there once.
    await choose('成员用的模型', 'api|big');
    expect(seats()).toEqual([]);
    expect(document.querySelector('.fleet-seats + .fleet-note')!.textContent).toBe('API 密钥，按量付费');
  });

  it('says when no model can be used, and that one vendor alone cannot check itself', async () => {
    const [runner] = setup().runners;
    answers['GET /api/fleet/setup'] = setup({ runners: [{ ...runner!, ok: false, reason: '没有密钥' }] });
    answers['GET /api/fleet/setup?workspace=w1'] = setup({ git: true, checks: ['npm test'] });
    await open();
    expect(document.querySelector('.fleet-new')!.textContent).toContain('还没有能用的模型');
    expect([readerSwitch().checked, readerSwitch().disabled]).toEqual([false, true]);
    await choose('在哪个文件夹', 'w1');
    expect(document.querySelector('.fleet-checks')!.textContent).toContain('npm test');
    expect(document.querySelector('.fleet-new')!.textContent).toContain('只接了一家的模型，没法互相检查');
  });
});
