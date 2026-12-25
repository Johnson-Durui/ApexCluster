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
import { LimitsDialog } from './LimitFields';
import { HaltButton, MissionControls } from './MissionControls';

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
    expect(rows[0]!.textContent).toContain('▷ 预设的演示');
    expect(rows[0]!.querySelector('a')!.getAttribute('href')).toBe('#/fleet?mission=b');
    const broken = host.querySelector('.is-broken')!;
    expect(broken.textContent).toContain('记录读不出来');
    // It may be readable by now, so the way to it stays open.
    expect(broken.getAttribute('href')).toBe('#/fleet?mission=c');
  });

  it('gives a line to what is over, and more room to what is not, and adds up only where there is something to add', async () => {
    const line = { ...summarize(example().mission), tickets: 0, simulated: false };
    const finished = { ...line, status: 'finished' as const, agents: 1_200, done: 1_200, failed: 0, usd: 3.02 };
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

  it('says of a sum that holds an estimate that it is one, in each line and in the band', async () => {
    const line = { ...summarize(example().mission), costsNothing: false, tickets: 0, tokens: 52_000 };
    answers['GET /api/fleet'] = { missions: [
      { ...line, id: 'a', status: 'paused', usd: 1, usdKnown: true }, { ...line, id: 'b', status: 'paused', usd: 2, usdKnown: false }, { ...line, id: 'c', status: 'finished', usd: 0, usdKnown: false },
    ] };
    await show(<FleetPage route="/fleet" />);
    expect([...host.querySelectorAll('.fleet-mission-cost')].map(item => item.textContent).sort()).toEqual(['$1.005.2万 token', '约 $2.00约 5.2万 token']);
    expect(host.querySelector('.fleet-past-cost')!.textContent!.trim()).toBe('约 5.2万 token');
    expect(host.querySelector('.fleet-band')!.textContent).toContain('约 $3.00花费约 15.6万 token');
  });

  it('adds the made-up dollars of an example to no real ones', async () => {
    const line = { ...summarize(example().mission), tickets: 0, status: 'paused', tokens: 50_000, usd: 2 };
    expect(line.costsNothing).toBe(true);
    const band = async (...missions: object[]) => {
      answers['GET /api/fleet'] = { missions };
      if (host.querySelector('.fleet-band')) await act(async () => { window.dispatchEvent(new Event(FLEET_UPDATED)); });
      else await show(<FleetPage route="/fleet" />);
      await settle();
      return host.querySelector('.fleet-band')!.textContent;
    };
    expect(await band({ ...line, id: 'a' }, { ...line, id: 'b', costsNothing: false, usd: 1 })).toContain('$1.00花费5万 token');
    expect(await band({ ...line, id: 'a' }, { ...line, id: 'b' })).toContain('$4.00真跑的话约花这么多10万 token');
    expect(host.querySelector('.fleet-band .fleet-cell:last-child')!.className).toContain('is-quiet');
    expect(host.querySelector('.fleet-mission-cost')!.textContent).toBe('$2.00真跑的话约花这么多');
  });

  it('hides no failure behind a finished mission, and sets no tokens in the place of a price', async () => {
    const line = { ...summarize(example().mission), simulated: false, costsNothing: false, tickets: 0, running: 3, failed: 0, tokens: 494_000 };
    answers['GET /api/fleet'] = { missions: [
      { ...line, id: 'a', status: 'running', usd: 4.47 }, { ...line, id: 'b', status: 'running', usd: 0 },
      { ...line, id: 'c', status: 'finished', running: 0, agents: 60, done: 58, failed: 2 }, { ...line, id: 'd', status: 'finished', running: 0, outcome: 'partial' },
    ] };
    await show(<FleetPage route="/fleet" />);
    expect([...host.querySelectorAll('.fleet-mission-cost')].map(item => item.textContent)).toEqual(['$4.4749.4万 token', '没有标价49.4万 token']);
    // Where that column has no room the money stands behind those at work.
    expect([...host.querySelectorAll('.fleet-mission-agents small:last-child')].map(item => item.textContent)).toEqual(['3 个在做 · $4.47', '3 个在做 · 49.4万 token']);
    const [some, partly] = [...host.querySelectorAll('.fleet-past')];
    expect(some!.textContent).toContain('58 / 60 个成员 · 2 个没做成');
    expect(partly!.textContent).toContain('⊘只做完一部分');
    expect(host.querySelector('.fleet-band')!.textContent).toContain(`6个成员在做一共 ${60 + 3 * line.agents} 个`);
  });

  it('says of a mission that stands still what it waits for, with a question and without one', async () => {
    const line = { ...summarize(example().mission), simulated: false };
    answers['GET /api/fleet'] = { missions: [
      { ...line, id: 'a', status: 'paused', tickets: 0 }, { ...line, id: 'b', status: 'interrupted', tickets: 0 }, { ...line, id: 'c', status: 'interrupted', tickets: 2 }, { ...line, id: 'd', status: 'running', tickets: 0 },
    ] };
    await show(<FleetPage route="/fleet" />);
    expect([...host.querySelectorAll('.fleet-mission-you')].map(item => item.textContent).sort()).toEqual(['', '◆2 件等你继续', '继续', '继续']);
  });

  it('lets a mission go on from its row, without opening it', async () => {
    const line = { ...summarize(example().mission), simulated: false, tickets: 0 };
    answers['GET /api/fleet'] = { missions: [{ ...line, id: 'a', title: '停着的', status: 'paused' }] };
    answers['POST /api/fleet/missions/a/control'] = {};
    await show(<FleetPage route="/fleet" />);
    answers['GET /api/fleet'] = { missions: [{ ...line, id: 'a', title: '停着的', status: 'running' }] };
    await press('继续「停着的」');
    expect(posted()).toEqual([{ call: 'POST /api/fleet/missions/a/control', body: { action: 'resume' } }]);
    expect(host.querySelector('.fleet-mission')!.textContent).toContain('进行中');
    expect(button('继续「停着的」')).toBeUndefined();
    // A pause with a question open may be the limit: more of it is the way on, and the question has it.
    answers['GET /api/fleet'] = { missions: [{ ...line, id: 'a', title: '停着的', status: 'paused', tickets: 1 }] };
    await act(async () => { window.dispatchEvent(new Event(FLEET_UPDATED)); });
    await settle();
    expect(button('继续「停着的」')).toBeUndefined();
  });

  it('looks again although nothing runs, because another window can let a mission go on', async () => {
    const line = { ...summarize(example().mission), simulated: false, tickets: 0 };
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      answers['GET /api/fleet'] = { missions: [{ ...line, id: 'a', status: 'paused' }] };
      await show(<FleetPage route="/fleet" />);
      expect(host.querySelector('.fleet-mission')!.textContent).toContain('暂停');
      answers['GET /api/fleet'] = { missions: [{ ...line, id: 'a', status: 'running' }] };
      await act(async () => { vi.advanceTimersByTime(10_000); });
      await settle();
      expect(host.querySelector('.fleet-mission')!.textContent).toContain('进行中');
      answers['GET /api/fleet'] = { missions: [{ ...line, id: 'a', status: 'finished' }] };
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      await settle();
      expect(host.querySelector('.fleet-past')!.textContent).toContain('做完了');
    } finally { vi.useRealTimers(); }
  });

  it('says that stopping everything is for good', async () => {
    const line = summarize(example().mission);
    const missions = [{ ...line, id: 'a', title: '查重复的发票', status: 'running' as const }, { ...line, id: 'b', title: '改网站', status: 'paused' as const }, { ...line, id: 'c', title: '做完的', status: 'finished' as const }];
    answers['POST /api/fleet/halt'] = { missions: missions.slice(0, 2) };
    await act(async () => root.render(<><HaltButton missions={missions} onDone={() => {}} /><Toasts /></>));
    await press('全部停止…');
    expect(posted()).toEqual([]);
    const question = () => host.querySelector('.fleet-ask p')!.textContent;
    expect(question()).toBe('停止 2 个任务：「查重复的发票」、「改网站」。马上停，不能再继续。落地的改动和记录留着，没落地的留在各自的分支上。');
    await press('全部停止');
    expect(posted().map(item => item.call)).toEqual(['POST /api/fleet/halt']);
    // What the server says, because the list on the page is some seconds old.
    expect(host.textContent).toContain('停止了 2 个任务：「查重复的发票」、「改网站」');
    // It leaves an interrupted mission as it is, and says so only where there is one.
    await act(async () => root.render(<HaltButton missions={[...missions, { ...line, id: 'd', status: 'interrupted' }]} onDone={() => {}} />));
    await press('全部停止…');
    expect(question()).toContain('「改网站」。马上停，不能再继续。中断了的不算，以后还能继续。落地的');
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
    expect(host.querySelector('.fleet-band')!.textContent).toContain(`${running} 个停在半路，那一步要重做`);
    // Nobody is shown at work, and what has to be pressed stands there, in the band and in the panel.
    expect(host.textContent).not.toContain('在做');
    expect(host.textContent).not.toContain('在检查');
    expect(host.querySelector('.fleet-band .fleet-cell')!.textContent).toBe('◆等你按「继续」');
    expect(host.querySelector('.fleet-calm')!.textContent).toBe('任务停着，按最上面的「继续」才会接着做。');
    // Whose question is answered is in line, and nobody is called stuck where everything stands still.
    const waits: MissionState = { ...mission, status: 'interrupted', agents: { ...mission.agents, a2: { ...mission.agents.a2!, status: 'waiting', wait: { for: 'owner', until: null, since: '2020-01-01T00:00:00.000Z' } } } };
    await show(<Wire mission={waits} />);
    expect(host.textContent).not.toContain('在等你回答');
    await show(<Wire mission={{ ...waits, status: 'running' }} />);
    expect(host.textContent).toContain('在等你回答');
    await show(<MissionControls mission={{ ...mission, status: 'interrupted' }} />);
    await press('更多');
    expect(document.body.textContent).toContain('改上限');
    expect(document.body.textContent).not.toContain('收尾');
    expect(button('永久停止…')).toBeTruthy();
  });

  it('calls nobody at work in a pause, and offers to go on only where that helps', async () => {
    const { mission, events } = example();
    answers['GET /api/fleet/missions/m1'] = { state: { ...mission, status: 'paused', why: 'owner' }, seq: events.length };
    await show(<FleetPage route="/fleet?mission=m1" />);
    expect(host.textContent).not.toContain('在做');
    await show(<MissionControls mission={{ ...mission, status: 'paused', why: 'owner' }} />);
    expect(button('继续')).toBeTruthy();
    // It would stop at the same limit again. A higher limit lets it go on by itself.
    await show(<MissionControls mission={{ ...mission, status: 'paused', why: 'budget' }} />);
    expect(button('继续')).toBeFalsy();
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
    expect(host.textContent).toContain('你不回答，就按「全公司」办。答了不能改');
    // Among real choices a filled button would look like advice.
    expect(host.querySelectorAll('.fleet-options .btn')).toHaveLength(2);
    expect(host.querySelectorAll('.fleet-options .btn:not(.outline)')).toHaveLength(0);
    await press('参加的人');
    expect(posted()).toContainEqual({ call: 'POST /api/fleet/missions/m1/tickets/t1', body: { answer: '参加的人' } });
    expect(button('全公司')!.disabled).toBe(true);
  });

  it('sends the code word of the program, not the word on the button, and lets the person try again', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/tickets/t1'] = [409, '这个问题已经回答过了'];
    await show(<Wire mission={{ ...mission, tickets: { t1: ticket({ kind: 'budget', question: '用完了', options: ['raise', 'finish', 'stop'], about: 'tokens' }) } }} />);
    const raise = [...host.querySelectorAll('button')].find(item => item.textContent!.startsWith('再加 '))!.textContent!;
    await press(raise);
    expect(posted()).toContainEqual({ call: 'POST /api/fleet/missions/m1/tickets/t1', body: { answer: 'raise' } });
    expect(document.body.textContent).toContain('这个问题已经回答过了');
    expect(button(raise)!.disabled).toBe(false);
  });

  it('says that stopping and wrapping up are for good before it takes them as an answer', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/tickets/t1'] = { seq: 9 };
    const limit = ticket({ kind: 'budget', question: '用完了', options: ['raise', 'finish', 'stop'], about: 'tokens' });
    await show(<Wire mission={{ ...mission, status: 'paused', why: 'budget', tickets: { t1: limit } }} />);
    await press('收尾并结束…');
    expect(host.querySelector('.fleet-ask')!.textContent).toContain('任务到此结束，不能再继续');
    await press('不了');
    await press('停止…');
    expect(posted()).toEqual([]);
    expect(host.querySelector('.fleet-ask')!.textContent).toContain('所有成员马上停下，不能再继续');
    await press('永久停止');
    expect(posted()).toEqual([{ call: 'POST /api/fleet/missions/m1/tickets/t1', body: { answer: 'stop' } }]);
  });

  it('asks before the branch of the person moves, also on the card, but not again after a failure', async () => {
    const { mission } = example(1);
    answers['POST /api/fleet/missions/m1/tickets/t1'] = { seq: 9 };
    const final = ticket({ kind: 'final', question: '14 处改动通过了检查。合进 main 吗？', options: ['promote', 'leave'], blocking: false });
    await show(<Wire mission={{ ...mission, tickets: { t1: final } }} />);
    // The one way on may be filled.
    expect([...host.querySelectorAll('.fleet-options .btn')].map(item => [item.textContent, item.classList.contains('outline')])).toEqual([['合进 main…', false], ['先放着', true]]);
    await press('合进 main…');
    expect(posted()).toEqual([]);
    await press('合进去');
    expect(posted()).toEqual([{ call: 'POST /api/fleet/missions/m1/tickets/t1', body: { answer: 'promote' } }]);

    const failed = 'main 上有新提交，和任务的改动合在一起时没有成功：\nnpm test 失败了：\n    expected 1, received 2\n请在 main 上改好、提交，再按「再试一次」。也可以在那里自己合并：\ngit merge flt/m1/trunk';
    await show(<Wire mission={{ ...mission, tickets: { t2: { ...final, id: 't2', about: 'own', question: failed } } }} />);
    // What git wrote keeps its lines and indents, and the command stands alone.
    expect([...host.querySelectorAll('.fleet-ticket-question pre')].map(item => item.textContent)).toEqual(['npm test 失败了：\n    expected 1, received 2', 'git merge flt/m1/trunk']);
    answers['POST /api/fleet/missions/m1/tickets/t2'] = { seq: 10 };
    await press('再试一次');
    expect(posted()).toHaveLength(2);
  });

  it('says that not landing stops agents before it takes it as an answer', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/tickets/t1'] = { seq: 9 };
    await show(<Wire mission={{ ...mission, tickets: { t1: ticket({ kind: 'doubt', about: 'review', options: ['land', 'set aside'], blocking: false }) } }} />);
    await press('不落地…');
    expect(host.querySelector('.fleet-ask p')!.textContent).toContain('做这些改动的成员停下，不能再继续');
    expect(posted()).toEqual([]);
    await press('不落地');
    expect(posted()).toEqual([{ call: 'POST /api/fleet/missions/m1/tickets/t1', body: { answer: 'set aside' } }]);
  });

  it('names who asks by what it does, not by its number', async () => {
    const { mission } = example();
    const asker = mission.agents[mission.order[3]!]!;
    const who = async (agentId: string) => {
      await show(<Wire mission={{ ...mission, tickets: { t1: ticket({ agentId }) } }} />);
      return host.querySelector('.fleet-ticket header .st')!.textContent;
    };
    expect(await who(asker.id)).toBe(`◆「${asker.title}」问你`);
    expect(await who(mission.order[0]!)).toBe('◆总负责人问你');
  });

  it('asks before it wraps up from the menu, too', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/control'] = {};
    await show(<MissionControls mission={{ ...mission, status: 'running' }} />);
    await press('更多');
    await press('收尾并结束…');
    expect(posted()).toEqual([]);
    await press('收尾并结束');
    expect(posted()).toEqual([{ call: 'POST /api/fleet/missions/m1/control', body: { action: 'finish' } }]);
    expect(document.querySelector('.fleet-menu')).toBeNull();
  });

  it('leaves an answer of an agent that is called stop alone', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/tickets/t1'] = { seq: 9 };
    await show(<Wire mission={{ ...mission, tickets: { t1: ticket({ options: ['stop', 'go'] }) } }} />);
    await press('stop');
    expect(posted()).toHaveLength(1);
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
      r4: { ...rule, id: 'r4', text: '旧接口不许动', origin: { kind: 'agent', agentId: mission.order[1]!, reason: '', quote: '外面还有人在用旧接口' } },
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
    // What the person said stands beside what the manager made of it, and only where there is something.
    expect(managers!.textContent!.split('依据你说的')).toHaveLength(2);
    expect(managers!.textContent).toContain('依据你说的：「外面还有人在用旧接口」');
    expect(host.textContent).not.toContain('旧的');
    await act(async () => yours!.querySelector<HTMLButtonElement>('.fleet-act')!.click());
    await settle();
    await press('算我定的');
    expect(posted().map(item => item.call)).toEqual(['POST /api/fleet/missions/m1/rules/r1/revoke', 'POST /api/fleet/missions/m1/rules', 'POST /api/fleet/missions/m1/rules/r2/revoke']);
    expect(posted()[1]!.body).toEqual({ text: '周五以后不许改接口', scope: null });
  });

  it('says on the phone how the mission stands while an agent has the page to itself', async () => {
    const { mission, events } = example();
    const id = mission.order[3]!;
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    answers[`GET /api/fleet/missions/m1/agents/${id}`] = agentDetail(mission, events, id);
    const line = async (simulated: boolean, agent: string) => {
      answers['GET /api/fleet/missions/m1'] = { state: { ...mission, simulated, status: 'interrupted' }, seq: events.length };
      await show(<FleetPage key={agent + simulated} route={`/fleet?mission=m1${agent}`} />);
      return host.querySelector('.fleet-example')?.textContent;
    };
    expect(await line(true, `&agent=${id}`)).toMatch(/^⊘中断了▷/);
    expect(await line(false, `&agent=${id}`)).toBe('⊘中断了');
    // Without an agent the band says it.
    expect(await line(false, '')).toBeUndefined();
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
    // Nobody reads along, so nothing about the wording is shown, and the page says so.
    expect(host.querySelector('.fleet-sees')!.textContent).toContain('没有开抽查');
  });

  it('counts a mere suspicion about the wording not as something that the program has caught', async () => {
    const { mission } = example();
    const planted = [{ name: 'a', kind: 'wait-circle', caught: true, hint: false }, { name: 'b', kind: 'jargon', caught: false, hint: false }, ...['c', 'd', 'e'].map(name => ({ name, kind: 'invented-rule', caught: name === 'c', hint: true }))];
    answers['GET /api/fleet/selftest'] = { planted, falseAlarms: 0, checkedEvents: 9 };
    await show(<Wire tab="alerts" mission={mission} />);
    expect(host.querySelector('.fleet-sees')!.textContent).toContain('自检里埋了 5 处问题：数得清的 2 处，程序抓到 1 处；藏在话里的 3 处，它只起疑 1 处，抽查的模型也认为有问题才告诉你。');
  });

  it('offers a change that was taken back, too, once something is in the branch of the person', async () => {
    const { mission } = example(1);
    const workspace = { ...mission.workspace!, branch: 'main', trunk: 'flt/x/trunk', base: 'c0', tip: 'c2' };
    const branch = async (patch: Partial<MissionState>, landed: number) => {
      await show(<Wire tab="landed" mission={{ ...mission, workspace, totals: { ...mission.totals, landed }, ...patch }} />);
      return [host.querySelector('.fleet-branch p > small')!.textContent, !!button('合进 main…')];
    };
    const band = async (patch: Partial<MissionState>) => {
      await show(<FleetBand mission={{ ...mission, workspace, ...patch }} now={NOW} onOpen={() => {}} />);
      return host.querySelectorAll('.fleet-cell')[2]!.textContent;
    };
    const promoted = { at: AT, commit: 'c1' };
    expect(await branch({ promoted: null }, 2)).toEqual(['main 还没有动过', true]);
    expect(await branch({ promoted }, 0)).toEqual(['撤回的改动还留在 main 里', true]);
    expect(host.querySelector('.fleet-branch p')!.textContent).toMatch(/^任务的分支 flt\/x\/trunk/);
    // The band says the same: landed is not yet in the branch of the person.
    expect(await band({ promoted: null })).toContain('处改动做好了还没进 main');
    expect(await band({ promoted })).toContain('main 还没跟上');
    expect(await band({ promoted: { ...promoted, commit: 'c2' } })).toContain('已经进 main');
    expect(await band({ promoted: null, workspace: { ...workspace, branch: null } })).toContain('还没进你的分支');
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
    await press('合进 main…');
    expect(host.querySelector('.fleet-branch .fleet-ask p')!.textContent).toBe('上次以后落地的和撤回的都会合进 main，你文件夹里的文件也跟着变。以后在这里只能一处一处撤回。');
    expect(posted()).toEqual([]);
    await press('合进去');
    expect(posted().map(item => item.call)).toEqual(['POST /api/fleet/missions/m1/promote']);
    await press('撤回…');
    expect(posted()).toHaveLength(1);
    const ask = host.querySelector('.fleet-ask')!;
    expect(ask.textContent).toContain(`「${landed.title}」会从任务的分支里去掉，不能反悔。先跑检查，没通过就不撤，会告诉你。main 里的要再合一次才会去掉。`);
    await act(async () => ask.querySelector<HTMLButtonElement>('.danger')!.click());
    await settle();
    expect(posted().at(-1)!.call).toBe(`POST /api/fleet/missions/m1/candidates/${landed.id}/take-back`);
    expect(document.body.textContent).toContain('先跑检查，通过了就撤回');
  });

  it('shows a change on its way back as such, does not order it back twice, and names the tests that were counted', async () => {
    const { mission } = example();
    const landed = Object.values(mission.candidates).find(item => item.state === 'landed')!;
    const tests = [{ command: 'npm test', passed: 58, total: 58 }];
    await show(<Wire tab="landed" mission={{ ...mission, candidates: { c1: { ...landed, receiptId: 'r1', tests } } }} />);
    expect(button('撤回…')).toBeDefined();
    expect(host.querySelector('.fleet-lines a.fleet-act')!.textContent).toBe('测试收据 58/58');
    await show(<Wire tab="landed" mission={{ ...mission, candidates: { c1: { ...landed, why: 'owner' } } }} />);
    expect(host.querySelector('.fleet-lines')!.textContent).toContain('正在撤回');
    expect(button('撤回…')).toBeUndefined();
  });

  it('has one question for many changes that wait, and leads there from each of them', async () => {
    const { mission } = example(1);
    const [one, two] = Object.values(mission.candidates).map(item => ({ ...item, state: 'held' as const, why: 'review' as const, checkedBy: null }));
    const tabs: WireTab[] = [];
    const page = (tickets: MissionState['tickets']) => show(<FleetWire tab="landed" now={NOW} onPick={() => {}} onTab={next => tabs.push(next)} mission={{ ...mission, tickets, candidates: { [one!.id]: one!, [two!.id]: two! } }} />);
    const states = () => [...host.querySelectorAll('.fleet-lines li .st')].map(item => item.textContent).sort();
    await page({ t1: ticket({ kind: 'doubt', about: 'review', options: ['land', 'set aside'] }) });
    expect(states()).toEqual(['⋯先停着', '⋯先停着']);
    await press('去回答');
    expect(tabs).toEqual(['you']);
    expect(document.activeElement!.id).toBe('fleet-tab-you');
    // With a question of its own a change is waited for by itself.
    await page({ t1: ticket({ kind: 'doubt', about: one!.id, options: ['accept', 'send back', 'drop'] }) });
    expect(states()).toEqual(['⋯先停着', '◆等你定']);
    expect([...host.querySelectorAll('button')].filter(item => item.textContent === '去回答')).toHaveLength(1);
  });

  it('does not speak of checks that this mission has not got, and names what no other vendor has looked at', async () => {
    const { mission } = example(1);
    const landed = Object.values(mission.candidates).find(item => item.state === 'landed')!;
    const workspace = { ...mission.workspace!, branch: 'main', trunk: 'flt/x/trunk', tip: 'c2' };
    const page = (patch: Partial<MissionState>, checkedBy: string | null = null) => show(<Wire tab="landed" mission={{ ...mission, workspace, candidates: { [landed.id]: { ...landed, checkedBy } }, ...patch }} />);
    await page({ checks: [], review: 'other-family' });
    expect(host.querySelector('.fleet-branch')!.textContent).toContain('落地的改动没有测试过');
    expect(host.querySelector('.fleet-lines')!.textContent).toContain('没有别家公司的模型看过');
    await press('撤回…');
    expect(host.querySelector('.fleet-ask')!.textContent).not.toContain('检查');
    await press('合进 main…');
    expect(host.querySelector('.fleet-branch .fleet-ask')!.textContent).toContain('它们没有测试过。');
    await page({ review: 'other-family' }, mission.order[1]!);
    expect(host.querySelector('.fleet-lines')!.textContent).toContain(`成员 ${mission.agents[mission.order[1]!]!.place} 检查过`);
    expect(host.textContent).not.toContain('没有测试过');
    expect(host.textContent).not.toContain('没有别家公司的模型看过');
    await page({ review: 'none' });
    expect(host.textContent).not.toContain('没有别家公司的模型看过');
  });

  it('shows the result at the end', async () => {
    const { mission } = example(1);
    await show(<Wire mission={mission} />);
    expect(host.querySelector('.fleet-result')!.textContent).toContain(mission.agents[mission.order[0]!]!.report!.plain);
    expect(host.querySelector('.fleet-result a')!.getAttribute('href')).toBe('/api/fleet/missions/m1/report');
    expect(host.textContent).not.toContain('没等到你回答');
  });

  it('names those that failed under the result, with the reason, and opens the others in place', async () => {
    const { mission } = example(1);
    const lost = mission.order.slice(3, 10);
    const agents = Object.fromEntries(Object.values(mission.agents).map(row => [row.id, { ...row, ...lost.includes(row.id) ? { status: 'failed' as const, why: 'timeout' } : { status: 'done' as const } }]));
    await show(<Wire mission={{ ...mission, agents }} />);
    const section = [...host.querySelectorAll('.fleet-section')].find(item => item.querySelector('h3')!.textContent === '没做成的')!;
    expect(section.querySelectorAll('li')).toHaveLength(5);
    expect(section.querySelector('li')!.textContent).toBe(`${mission.agents[lost[0]!]!.place} ${mission.agents[lost[0]!]!.title}超时`);
    await press('还有 2 个');
    expect(section.querySelectorAll('li')).toHaveLength(7);
    expect(button('还有 2 个')).toBeUndefined();
  });

  it('names the limit that is nearest, and says that an example cost nobody anything', async () => {
    const { mission } = example();
    const cell = async (patch: Partial<MissionState>) => {
      await show(<FleetBand mission={{ ...mission, ...patch }} now={NOW} onOpen={() => {}} />);
      return host.querySelectorAll('.fleet-cell')[3]!.textContent;
    };
    const limits = { ...mission.limits, tokens: 1e9, usd: 50, minutes: 600 };
    expect(await cell({ limits, totals: { ...mission.totals, usd: 6 }, activeMs: 6 * 60_000 })).toBe('$6.00真跑的话约花这么多$50 上限的 12%做了 6 分钟');
    expect(await cell({ limits, activeMs: 540 * 60_000, simulated: false })).toMatch(/花费时间上限的 90%做了 9 小时$/);
  });

  it('gives the reason above everything else when the program failed', async () => {
    const { mission } = example();
    await show(<Wire mission={{ ...mission, status: 'interrupted', why: 'program: ENOSPC: no space left' }} />);
    expect(host.querySelector('.fleet-wire-body .alert.bad')!.textContent).toBe('程序出错：ENOSPC: no space left');
    // It was only closed: the band says that, and there is nothing to add.
    await show(<Wire mission={{ ...mission, status: 'interrupted', why: null }} />);
    expect(host.querySelector('.fleet-wire-body .alert')).toBeNull();
  });

  it('does not say that something is checked where nobody checks', async () => {
    const { mission } = example(1);
    const change = { ...Object.values(mission.candidates)[0]!, state: 'queued' as const };
    const cell = async (patch: Partial<MissionState>) => {
      await show(<FleetBand mission={{ ...mission, candidates: { c1: change }, ...patch }} now={NOW} onOpen={() => {}} />);
      return host.querySelectorAll('.fleet-cell')[2]!.textContent;
    };
    expect(await cell({})).toContain('1 处在检查');
    expect(await cell({ checks: [] })).toContain('1 处在排队');
    expect(await cell({ checks: [], candidates: { c1: { ...change, state: 'checking' } } })).toContain('1 处在检查');
  });

  it('names the questions at the end that nobody answered', async () => {
    const { mission } = example(1);
    const asked = (id: string, patch: Partial<TicketRow> = {}) => ({ [id]: ticket({ id, question: `问题 ${id}？`, agentId: mission.order[1]!, answer: '任务已经结束', answeredBy: 'nobody', ...patch }) });
    await show(<Wire mission={{ ...mission, tickets: { ...asked('q1'), ...asked('q2', { answeredBy: 'owner', answer: '好' }), ...asked('q3', { kind: 'runner' }) } }} />);
    const section = [...host.querySelectorAll('.fleet-section')].find(item => item.textContent!.includes('没等到你回答，现在不用答了'))!;
    expect([...section.querySelectorAll('li p')].map(item => item.textContent)).toEqual(['问题 q1？']);
    expect(section.querySelector('li small')!.textContent).toBe(`「${mission.agents[mission.order[1]!]!.title}」问的`);
    await show(<Wire mission={{ ...mission, tickets: Object.assign({}, ...[1, 2, 3, 4, 5, 6, 7].map(n => asked(`q${n}`))) as MissionState['tickets'] }} />);
    await press('还有 2 个');
    expect(host.textContent).toContain('问题 q7？');
  });
});

describe('the limits', () => {
  it('sends only what the person changed, whatever another window has changed meanwhile', async () => {
    const { mission } = example();
    answers['POST /api/fleet/missions/m1/limits'] = {};
    const first = { ...mission, limits: { ...mission.limits, tokens: 600_000, usd: null, minutes: 60 } };
    await show(<LimitsDialog mission={first} onClose={() => {}} />);
    // Another window adds half and sets a price while this one is open.
    await show(<LimitsDialog mission={{ ...first, limits: { ...first.limits, tokens: 900_000, usd: 2 } }} onClose={() => {}} />);
    expect(button('保存')!.disabled).toBe(true);
    const minutes = [...document.querySelectorAll('.fleet-limits label')].find(label => label.textContent!.includes('最多做几分钟'))!.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(minutes, '90');
      minutes.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('保存');
    expect(posted().map(item => item.body)).toEqual([{ limits: { minutes: 90 } }]);
  });
});

describe('an order without an answer', () => {
  it('says after a while that none has come, and stops saying it when one comes', async () => {
    const { mission } = example();
    let answer: (value: Response) => void = () => {};
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => init?.method === 'POST' ? new Promise<Response>(resolve => { answer = resolve; }) : new Response(JSON.stringify({ token: 't', path })));
    await show(<MissionControls mission={{ ...mission, status: 'running' }} />);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => { button('暂停')!.click(); await vi.advanceTimersByTimeAsync(7_900); });
      expect(host.textContent).not.toContain('还没有应答');
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(host.textContent).toContain('程序还没有应答');
      expect(host.textContent).toContain('关掉几个任务页面');
      await act(async () => { answer(new Response('{}')); await vi.advanceTimersByTimeAsync(500); });
      expect(host.textContent).not.toContain('还没有应答');
    } finally { vi.useRealTimers(); }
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
    const report = { ...row.report!, facts, plain: '全部做好了。', gate: [{ kind: 'receipt-failed' as const, said: '测试都通过', fact: '收据：3 项没有通过' }], failures: ['手机上没有试'], earlier: ['旧的命令现在会被拒绝'] };
    await inspect({ ...mission, agents: { ...mission.agents, [row.id]: { ...row, report, added: ['顺便换了图标'] } } }, events, row.id);
    const slip = host.querySelector('[aria-label="事实"]')!;
    const own = host.querySelector('[aria-label="自述"]')!;
    expect(slip.textContent).toContain('检查没有通过');
    expect(slip.textContent).toContain('src/a.ts');
    expect(slip.textContent).not.toContain('全部做好了');
    expect(slip.querySelector('a')!.getAttribute('href')).toBe('/api/fleet/missions/m1/receipts/c1-1');
    expect(own.textContent).toContain('全部做好了。');
    expect(own.textContent).toContain('手机上没有试');
    // Its change came back, and its last report no longer says this.
    expect(own.textContent).toContain('先前交活时写过、这份没再提的（可能已经解决）旧的命令现在会被拒绝');
    expect([...host.querySelectorAll('.fleet-gate td')].map(cell => cell.textContent)).toEqual(['测试都通过', '收据：3 项没有通过']);
    expect(host.querySelector('.fleet-added')!.textContent).toContain('顺便换了图标');
    expect(host.textContent).toContain(mission.request.text);
  });

  it('does not call the newest messages all of them', async () => {
    const { mission, events } = example(1);
    const row = reporting(mission);
    const messages = Array.from({ length: 7 }, (_, index) => ({ id: `m${index}`, at: AT, from: row.id, to: row.parentId!, kind: 'inform' as const, plain: `第 ${index} 封`, body: null, bodyRef: null, replyTo: null, ifNoAnswer: null, hop: 0, read: true }));
    answers[`GET /api/fleet/missions/m1/agents/${row.id}`] = { ...agentDetail(mission, events, row.id), messages, older: 1_234 };
    await show(<FleetInspector mission={mission} asking={new Set()} id={row.id} now={NOW} onPick={() => {}} />);
    expect(button('全部 7 条')).toBeUndefined();
    await press('最近 7 条');
    expect(host.textContent).toContain('更早的 1,234 条在任务的记录里，这里没有显示');
  });

  it('says of what an agent has used that it is an estimate', async () => {
    const { mission, events } = example(1);
    const row = reporting(mission);
    const report = { ...row.report!, facts: { ...row.report!.facts, tokens: 52_000 } };
    const used = async (usdKnown: boolean) => {
      await inspect({ ...mission, agents: { ...mission.agents, [row.id]: { ...row, report, usdKnown, spent: { ...row.spent, usd: 1.5 } } } }, events, row.id);
      return host.querySelector('[aria-label="事实"]')!.textContent;
    };
    expect(await used(true)).toContain('token5.2万 · $1.50');
    expect(await used(false)).toContain('token约 5.2万 · 约 $1.50');
  });

  it('shows the alert for which the picture draws a ring, and what a manager may do with files', async () => {
    const { mission, events } = example();
    const manager = mission.agents[mission.order[1]!]!;
    const alert = { id: 'w1', at: AT, kind: 'no-progress' as const, level: 'look' as const, agentIds: [manager.id], args: { count: 4 }, cause: [1], again: 0, closed: false, key: 'k', by: 'program' as const, quote: null };
    await inspect({ ...mission, alerts: { w1: alert, w2: { ...alert, id: 'w2', agentIds: [mission.order[2]!], args: { count: 9 } } } }, events, manager.id);
    expect(host.textContent).toContain('做了 4 步，没有留下新东西');
    expect(host.textContent).not.toContain('做了 9 步');
    expect(host.querySelector('.fleet-insp-meta')!.textContent).toContain('可以分派 整个项目');
    const writer = mission.order.map(id => mission.agents[id]!).find(row => row.role === 'worker' && row.grant.write)!;
    await inspect({ ...mission, alerts: {} }, events, writer.id);
    expect(host.querySelector('.fleet-insp-meta')!.textContent).toContain(`可以改 ${writer.grant.paths[0]}`);
  });

  it('asks once before it stops an agent and everybody below it', async () => {
    const { mission, events } = example();
    const manager = mission.order.map(id => mission.agents[id]!).find(row => row.role === 'manager' && row.status === 'waiting')!;
    answers['POST /api/fleet/missions/m1/control'] = {};
    await inspect(mission, events, manager.id);
    await press('停掉这一组…');
    expect(posted()).toEqual([]);
    expect(host.querySelector('.fleet-ask p')!.textContent).toMatch(/^「.+」和下面没做完的 \d+ 个成员停下，不能再继续。.*没落地的留在各自的分支上。$/);
    expect(host.querySelector('.fleet-ask .danger')!.textContent).toMatch(/^停掉这 \d+ 个$/);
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
    // While the mission stands still nothing tries again, neither by itself nor with that button.
    await inspect({ ...mission, status: 'interrupted', pauses: { [pauseKey(pause)]: pause } }, events, row.id);
    expect(host.querySelector('.fleet-insp-head')!.textContent).toContain('GPT 用不了');
    expect(host.querySelector('.fleet-insp-head')!.textContent).not.toContain('自己再试');
    expect(button('现在就试')).toBeFalsy();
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
    expect(sizes()).toEqual([['小12约 $5', 'false'], ['中60约 $23', 'false'], ['大200约 $180', 'true'], ['特大1,000约 $225', 'false']]);
    await press('特大1,000约 $225');
    expect(document.querySelector('.fleet-new-sum')!.textContent).toContain('一共最多 1,000 个成员，同时 16 个');
    expect(sizes()[3]![1]).toBe('true');
  });

  it('lets a model read along unless the person says no or there is none', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['POST /api/fleet/missions'] = { state: example().mission, seq: 1 };
    await open();
    expect(readerSwitch().checked).toBe(true);
    await act(async () => readerSwitch().click());
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '一件大事');
    await press('下一步：核对');
    await press('开始，这会花钱');
    expect(posted()[0]!.body).toMatchObject({ reader: false });
  });

  it('starts nothing that costs money before the second look', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['POST /api/fleet/missions'] = { state: example().mission, seq: 1 };
    await open();
    expect(button('下一步：核对')!.disabled).toBe(true);
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '给预约工具加上手机页面');
    await press('下一步：核对');
    expect(posted()).toEqual([]);
    const look = document.querySelector('.fleet-confirm')!.textContent!;
    expect(look).toContain('给预约工具加上手机页面');
    expect(look).toContain('约 $180全用完，都按最贵的模型算');
    expect(look).toContain('API 密钥，按量付费');
    await press('开始，这会花钱');
    expect(posted()).toHaveLength(1);
    expect(posted()[0]!.body).toMatchObject({ request: '给预约工具加上手机页面', workspaceId: null, review: 'none', reader: true, confirmCost: true, limits });
    expect(window.location.hash).toBe('#/fleet?mission=m1');
  });

  it('gives an order that was changed another id, and the same order the same one', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['POST /api/fleet/missions'] = [409, '刚按了全部停止，这一步没有做'];
    const orders = () => posted().map(item => item.body as { request: string; clientRequestId: string });
    await open();
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '所有价格减半');
    await press('下一步：核对');
    await press('开始，这会花钱');
    await press('开始，这会花钱');
    expect(orders()).toHaveLength(2);
    expect(orders()[1]).toEqual(orders()[0]);
    await press('回去改');
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '只有茶打折');
    await press('下一步：核对');
    await press('开始，这会花钱');
    expect(orders()[2]!.request).toBe('只有茶打折');
    expect(orders()[2]!.clientRequestId).not.toBe(orders()[0]!.clientRequestId);
  });

  it('says that the mission may have started when no answer came', async () => {
    answers['GET /api/fleet/setup'] = setup();
    await open();
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '一件大事');
    await press('下一步：核对');
    const reach = globalThis.fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => { if (init?.method === 'POST') throw new TypeError('Failed to fetch'); return reach(path, init); });
    await press('开始，这会花钱');
    expect(document.querySelector('.fleet-new [role=alert]')!.textContent).toContain('任务可能已经开始了。原样再按一次，不会多开一个');
  });

  it('keeps the words and shows the reason when the server refuses', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['POST /api/fleet/missions'] = [409, '已经有太多任务在进行'];
    await open();
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '一件大事');
    await press('下一步：核对');
    await press('开始，这会花钱');
    expect(document.querySelector('.fleet-new [role=alert]')!.textContent).toBe('已经有太多任务在进行');
    await press('回去改');
    expect(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!.value).toBe('一件大事');
  });

  const look = async () => {
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '一件大事');
    await press('下一步：核对');
    return document.querySelector('.fleet-confirm')!.textContent!;
  };
  const ordered = async (readOnly = false) => {
    answers['POST /api/fleet/missions'] = { state: example().mission, seq: 1 };
    await press(readOnly ? '开始（只读），这会花钱' : '开始，这会花钱');
    return posted().at(-1)!.body;
  };
  const two = (): FleetSetup['runners'] => [...setup().runners, { ...setup().runners[0]!, kind: 'codex', models: [{ ...setup().runners[0]!.models[0]!, family: 'openai' }] }];

  it('says before the start that nothing will test the changes, in the form and in the last look', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['GET /api/fleet/setup?workspace=w1'] = setup({ git: true, committed: true, checks: ['npm test'] });
    await open();
    await choose('在哪个文件夹', 'w1');
    const checks = () => document.querySelector('.fleet-checks')!;
    expect(checks().querySelector('small')!.textContent).toBe('改动要先通过这些测试才能落地');
    await act(async () => checks().querySelector('input')!.click());
    expect(checks().querySelector('.alert.warn')!.textContent).toBe('没有选测试命令，改动不会被测试。');
    await look();
    // Above the numbers: below everything else it was not read.
    const note = document.querySelector('.fleet-confirm .alert.warn')!;
    expect(note.textContent).toBe('没有选测试命令，改动不会被测试。');
    expect(note.nextElementSibling!.className).toBe('fleet-confirm-numbers');
    await press('回去改');
    await act(async () => checks().querySelector('input')!.click());
    await press('下一步：核对');
    expect(document.querySelector('.fleet-confirm .alert')).toBeNull();
    expect(await ordered()).toMatchObject({ workspaceId: 'w1', checks: ['npm test'] });
  });

  it('says that a repository without a commit can only be read, and offers neither checks nor a review there', async () => {
    answers['GET /api/fleet/setup'] = setup({ runners: two() });
    answers['GET /api/fleet/setup?workspace=w1'] = setup({ runners: two(), git: true, committed: false, uncommitted: 3, checks: ['npm test'] });
    await open();
    await choose('在哪个文件夹', 'w1');
    const form = document.querySelector('.fleet-new')!;
    expect(form.textContent).toContain('在 git 里还没有提交过：成员只能读，不能改。先提交一次就能改。');
    expect(form.querySelector('.fleet-checks')).toBeNull();
    expect(form.textContent).not.toContain('每处改动先给另一家公司的模型看过');
    const words = await look();
    expect(document.querySelector('.fleet-confirm .alert.warn')!.textContent).toBe('只读「roomdesk」：不改文件，只交一份文字结果。要改文件，先提交一次。');
    expect(words).not.toContain('你点头才合进来');
    expect(words).not.toContain('测试');
    expect(await ordered(true)).toMatchObject({ checks: [], review: 'none' });
  });

  it('says how many files the agents will not see, and looks again when the person comes back from committing them', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['GET /api/fleet/setup?workspace=w1'] = setup({ git: true, committed: true, uncommitted: 2, checks: ['npm test', 'npm run lint'] });
    await open();
    await choose('在哪个文件夹', 'w1');
    expect(document.querySelector('.fleet-new')!.textContent).toContain('有 2 个文件没有提交，成员看不到这些改动。最好先提交。');
    await act(async () => document.querySelectorAll<HTMLInputElement>('.fleet-checks input[type=checkbox]')[1]!.click());
    expect(await look()).toContain('有 2 个文件没有提交');
    answers['GET /api/fleet/setup?workspace=w1'] = setup({ git: true, committed: true, checks: ['npm test', 'npm run lint'] });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await settle();
    expect(document.querySelector('.fleet-confirm')!.textContent).not.toContain('没有提交');
    // The choice of the person is not lost by it.
    expect(await ordered()).toMatchObject({ checks: ['npm test'] });
  });

  it('starts nothing on what it knew about another folder', async () => {
    answers['GET /api/fleet/setup'] = setup();
    await open();
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '一件大事');
    expect(button('下一步：核对')!.disabled).toBe(false);
    // The server has not said anything about this folder.
    await choose('在哪个文件夹', 'w1');
    expect(button('下一步：核对')!.disabled).toBe(true);
  });

  it('opens a folder with the picker of the chats and takes the one that was chosen', async () => {
    answers['GET /api/fleet/setup'] = setup({ workspaces: [] });
    answers['GET /api/workspaces/browse'] = { currentDir: 'D:/work', parentDir: null, roots: [], entries: [{ name: 'shop', path: 'D:/work/shop', isGit: true }] };
    answers['POST /api/workspaces/grant'] = { workspace: { id: 'w9', path: 'D:/work/shop', label: 'shop' } };
    answers['GET /api/fleet/setup?workspace=w9'] = setup({ workspaces: [{ id: 'w9', label: 'shop', path: 'D:/work/shop' }], git: true, committed: true, checks: ['npm test'] });
    await open();
    const list = () => document.querySelector<HTMLSelectElement>('select[aria-label="在哪个文件夹"]')!;
    expect([...list().options].map(item => item.textContent)).toEqual(['不用文件夹', '打开文件夹…']);
    await choose('在哪个文件夹', list().options[1]!.value);
    expect(document.querySelector('.fp-modal')).not.toBeNull();
    // A mission asks for a folder. The copies of the chats would only be a question more.
    expect(document.querySelector('.fp-modal [role=tab]')).toBeNull();
    // Closed without a choice, everything is as before.
    expect(list().value).toBe('');
    await press('用这个');
    expect(document.querySelector('.fp-modal')).toBeNull();
    expect(list().selectedOptions[0]!.textContent).toBe('shop');
    expect(document.querySelector('.fleet-checks')!.textContent).toContain('npm test');
    await look();
    expect(await ordered()).toMatchObject({ workspaceId: 'w9', checks: ['npm test'] });
  });

  it('does not take a double click on the button before for an answer to the last look', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['POST /api/fleet/missions'] = { state: example().mission, seq: 1 };
    await open();
    await look();
    const click = async (target: Element, detail: number) => {
      await act(async () => { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail, clientX: -9 })); });
      await settle();
    };
    await click(button('开始，这会花钱')!, 2);
    // The last look is not as high as the form, so the second click can also fall beside it.
    await click(document.querySelector('.fleet-new')!, 2);
    expect(posted()).toEqual([]);
    await click(button('开始，这会花钱')!, 1);
    expect(posted()).toHaveLength(1);
  });

  it('leaves the last look for the form, not for nothing, and shows both from the top', async () => {
    answers['GET /api/fleet/setup'] = setup();
    await open();
    const scrolled = vi.spyOn(document.querySelector('.fleet-new .modal-body')!, 'scrollTo');
    for (const leave of [() => press('关闭对话框'), () => act(async () => { document.querySelector('.fleet-new')!.dispatchEvent(new Event('cancel', { cancelable: true })); })]) {
      await look();
      expect(scrolled).toHaveBeenLastCalledWith(0, 0);
      scrolled.mockClear();
      await leave();
      expect(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!.value).toBe('一件大事');
      expect(scrolled).toHaveBeenLastCalledWith(0, 0);
    }
    await press('关闭对话框');
    expect(document.querySelector('.fleet-new')).toBeNull();
  });

  it('asks for a test command by an example, and for another one when there is one', async () => {
    answers['GET /api/fleet/setup'] = setup();
    answers['GET /api/fleet/setup?workspace=w1'] = setup({ git: true, committed: true });
    await open();
    await choose('在哪个文件夹', 'w1');
    const field = () => document.querySelector<HTMLInputElement>('.fleet-check-new input')!;
    expect(field().placeholder).toBe('加一条测试命令，例如 npm test');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'npm test');
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('加上');
    expect(field().placeholder).toBe('再加一条测试命令…');
    // A build and a look at its result do not work as two commands.
    expect(document.querySelector('.fleet-checks')!.textContent).toContain('写在同一行，用 && 连起来');
  });

  it('shows the tokens of a size when nobody can say its price, and starts with the quota then', async () => {
    const [runner] = setup().runners;
    answers['GET /api/fleet/setup'] = setup({ runners: [{ ...runner!, paidBy: 'subscription', models: [{ ...runner!.models[0]!, efforts: ['low', 'high', 'ultra'], inputPerMillion: null, outputPerMillion: null }] }] });
    await open();
    expect(document.querySelector('.fleet-sizes button')!.textContent).toBe('小1260万 token');
    // How much a model thinks stands there in words. A name that the page does not know stands as it is.
    expect([...document.querySelector('.fleet-effort')!.querySelectorAll('option')].map(item => item.textContent)).toEqual(['想得浅', '想得深', 'ultra']);
    await look();
    expect(button('开始，这会用掉额度')).toBeTruthy();
  });

  it('does not send a request that is longer than the server takes', async () => {
    answers['GET /api/fleet/setup'] = setup();
    await open();
    await write(document.querySelector<HTMLTextAreaElement>('.fleet-new-words textarea')!, '字'.repeat(60_010));
    expect(button('下一步：核对')!.disabled).toBe(true);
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
    expect(document.querySelector('.fleet-new')!.textContent).toContain('只接了一家公司的模型，没法互相检查');
  });
});
