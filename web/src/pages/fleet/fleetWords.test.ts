import { describe, expect, it } from 'vitest';
import { applyEvent, emptyMission } from '../../../../src/fleet/state';
import type { AlertRow, MissionState, TicketRow } from '../../../../src/fleet/types';
import { makeMission } from './fixture';
import { ago, agentName, openTickets, quotedName, short, span, spent, usd, whyWords } from './fleetWords';
import { countAgents, isOver, pulseOf } from './pulse';

function mission(progress = 0.5): MissionState {
  const state = emptyMission('m1');
  makeMission({ agents: 40, seed: 3, progress }).forEach(event => applyEvent(state, event));
  return state;
}
const ticket = (id: string, at: string, blocking = true): TicketRow => ({ id, at, kind: 'question', agentId: null, question: '?', options: [], ifNoAnswer: null, until: null, blocking, about: null, answer: null, answeredBy: null });

describe('numbers', () => {
  it('writes large numbers short', () => {
    expect(short(1240, 'zh')).toBe('1,240');
    expect(short(124_000, 'zh')).toBe('12.4万');
    expect(short(1_240_000, 'en')).toBe('1.24M');
    expect(usd(0.042)).toBe('$0.042');
    expect(usd(12)).toBe('$12.00');
  });

  it('never shows steps without a price as free', () => {
    expect(spent({ usd: 3, usdKnown: true, tokens: 5 }, 'zh')).toEqual({ value: '$3.00', unit: '' });
    expect(spent({ usd: 3, usdKnown: false, tokens: 5 }, 'zh')).toEqual({ value: '≥ $3.00', unit: '' });
    expect(spent({ usd: 0, usdKnown: false, tokens: 52_000 }, 'en')).toEqual({ value: '52K', unit: 'tokens' });
    expect(spent({ usd: 0, usdKnown: true, tokens: 52_000 }, 'en')).toEqual({ value: '52K', unit: 'tokens' });
  });

  it('writes time as people say it', () => {
    const minute = 60_000;
    expect([0, 5, 60, 95, 1500].map(value => span(value * minute, 'zh'))).toEqual(['不到 1 分钟', '5 分钟', '1 小时', '1 小时 35 分', '1 天 1 小时']);
    expect([0, 95, 2880].map(value => span(value * minute, 'en'))).toEqual(['under 1 min', '1 h 35 min', '2 d']);
  });
});

describe('names and reasons', () => {
  it('knows the reason of a lead, of the program and of an agent', () => {
    expect(whyWords('lead: timeout')).toEqual(['超时', 'It took too long']);
    expect(whyWords('program: no disk')[0]).toBe('程序出错：no disk');
    expect(whyWords('something new')).toEqual(['something new', 'something new']);
  });

  it('names an agent by its place and its title', () => {
    const state = mission();
    const child = state.agents[state.order[1]!]!;
    expect(agentName(state, state.order[0]!, 'zh')).toBe('总负责人');
    expect(agentName(state, child.id, 'zh')).toBe(`${child.place} ${child.title}`);
    expect(agentName(state, 'owner', 'en')).toBe('You');
    expect(quotedName(state, child.id, 'zh')).toBe(`「${child.title}」`);
    expect(quotedName(state, state.order[0]!, 'zh')).toBe('总负责人');
    expect(quotedName(state, 'owner', 'en')).toBe('You');
  });

  it('puts what holds work up first, then the oldest', () => {
    const tickets = { a: ticket('a', '2026-01-01', false), b: ticket('b', '2026-01-03'), c: ticket('c', '2026-01-02'), d: { ...ticket('d', '2025-01-01'), answer: 'x' } };
    expect(openTickets({ ...emptyMission('m'), tickets }).map(item => item.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('how long ago', () => {
  it.each([[20, '刚刚', 'just now'], [59 * 60, '59 分钟前', '59 min ago'], [8.9 * 3_600, '8 小时前', '8 h ago'], [50 * 3_600, '2 天前', '2 d ago']])('%d seconds are one number and one unit', (seconds, zh, en) => {
    const now = Date.parse('2026-12-25T08:00:00Z');
    const at = new Date(now - seconds * 1_000).toISOString();
    expect([ago(at, now, 'zh'), ago(at, now, 'en')]).toEqual([zh, en]);
  });
});

describe('pulse', () => {
  const calm = { ...mission(), alerts: {}, tickets: {}, pauses: {}, candidates: {} };
  const none = { ready: 0, running: 0, waiting: 4, done: 4, failed: 0, stopped: 0 };

  it('counts every agent once', () => {
    expect(Object.values(countAgents(calm)).reduce((sum, count) => sum + count, 0)).toBe(calm.order.length);
  });

  it('says the worst thing first', () => {
    const act: AlertRow = { id: 'w', at: '', kind: 'invented-rule', level: 'act', agentIds: [], args: {}, cause: [], again: 0, closed: false, key: '', by: 'program', quote: null };
    expect(pulseOf(calm, { ...none, running: 2 })).toEqual({ kind: 'run', words: ['正常进行', 'Going well'] });
    expect(pulseOf({ ...calm, alerts: { w: act } }, { ...none, running: 2 }).words[0]).toBe('有异常，要你看一眼');
    expect(pulseOf({ ...calm, alerts: { w: { ...act, closed: true } } }, { ...none, running: 2 }).kind).toBe('run');
    expect(pulseOf(calm, { ...none, running: 2, failed: 3 }).words[0]).toBe('失败的偏多');
    expect(pulseOf({ ...calm, tickets: { t: ticket('t', '') } }, none).kind).toBe('you');
  });

  it('does not call it a standstill while the program runs the checks of a change', () => {
    const change = Object.values(mission(1).candidates)[0]!;
    const asked = { ...calm, tickets: { t: ticket('t', '') } };
    expect(pulseOf({ ...asked, candidates: { c: { ...change, state: 'testing' } } }, none)).toEqual({ kind: 'run', words: ['正在跑检查', 'Running the checks'] });
    expect(pulseOf({ ...asked, candidates: { c: { ...change, state: 'landed' } } }, none).kind).toBe('you');
  });

  it('names what is paused, and stays calm while others can go on', () => {
    const pause = { runner: 'api' as const, model: null, until: null, reason: 'quota' };
    const pauses = { 'api|openai': { ...pause, family: 'openai' }, 'api|google': { ...pause, family: 'google' } };
    expect(pulseOf({ ...calm, pauses }, none)).toEqual({ kind: 'block', words: ['停着，GPT、Gemini 用不了', 'Stands still without GPT, Gemini'] });
    expect(pulseOf({ ...calm, pauses }, { ...none, running: 2 })).toEqual({ kind: 'stop', words: ['GPT、Gemini 停着，别的照常', 'Goes on without GPT, Gemini'] });
  });

  it('says why it goes on when the lead is done', () => {
    const lead = calm.agents[calm.order[0]!]!;
    const reading = { ...calm.reading, open: { id: 'r1', to: 9, lines: 9, left: 0 } };
    const agents = { ...calm.agents, [lead.id]: { ...lead, status: 'done' as const } };
    expect(pulseOf({ ...calm, agents, reading }, none).words[0]).toBe('快好了，在读最后的消息');
    expect(pulseOf({ ...calm, reading }, none).words[0]).toBe('在排队');
  });

  it('knows when a mission is over', () => {
    const done = mission(1);
    expect(isOver(done)).toBe(true);
    expect(pulseOf(done).words[0]).toBe('做完了');
    expect(isOver(calm)).toBe(false);
  });
});
