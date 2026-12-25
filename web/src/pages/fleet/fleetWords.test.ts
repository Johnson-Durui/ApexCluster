import { describe, expect, it } from 'vitest';
import { applyEvent, costsNothing, emptyMission } from '../../../../src/fleet/state';
import type { AlertRow, CandidateRow, MissionState, MissionStatus, TicketRow } from '../../../../src/fleet/types';
import { makeMission } from './fixture';
import { ago, agentName, candidateWhy, candidateWords, countedTests, openTickets, quotedName, short, span, spent, tokensOf, usd, whyWords } from './fleetWords';
import { countAgents, headline, isOver, missionWords, nearestLimit, pulseOf } from './pulse';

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

  it('says of a sum that holds an estimate that it is one', () => {
    expect(spent({ usd: 3, usdKnown: true, tokens: 5 }, 'zh')).toEqual({ value: '$3.00', unit: '' });
    expect(spent({ usd: 3, usdKnown: false, tokens: 5 }, 'zh')).toEqual({ value: '约 $3.00', unit: '' });
    expect(spent({ usd: 0, usdKnown: false, tokens: 52_000 }, 'en')).toEqual({ value: 'about 52K', unit: 'tokens' });
    expect(tokensOf({ usdKnown: false, tokens: 52_000 }, 'zh')).toBe('约 5.2万');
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

  it('tells a change that a checker refused from one that nobody of another vendor has looked at', () => {
    const change = { ...Object.values(mission(1).candidates)[0]!, state: 'held' as const, why: 'review' as const, checkedBy: null };
    const unseen = '没有别家公司的模型看过';
    expect(candidateWhy(change, 'other-family')![0]).toBe(unseen);
    expect(candidateWhy({ ...change, state: 'dropped' }, 'other-family')![0]).toBe(unseen);
    expect(candidateWhy({ ...change, state: 'returned', checkedBy: 'a4' }, 'other-family')![0]).toBe('检查的人不同意');
    expect(candidateWhy({ ...change, state: 'landed', why: null }, 'other-family')![0]).toBe(unseen);
    expect(candidateWhy({ ...change, state: 'landed', why: null }, 'none')).toBeNull();
    // Words to its author send a change back as well, so "your decision" would be too much.
    expect(candidateWhy({ ...change, state: 'returned', why: 'owner' }, 'none')![0]).toBe('因为你的话');
    expect(candidateWhy({ ...change, state: 'taken-back', why: 'owner' }, 'none')![0]).toBe('你的决定');
    expect(candidateWhy({ ...change, state: 'landed', why: 'checks', checkedBy: 'a4' }, 'other-family')).toBeNull();
    expect(candidateWhy({ ...change, state: 'queued', why: null }, 'other-family')).toBeNull();
  });

  it('says why an agent stopped whose change nobody could look at', () => {
    expect(whyWords('unseen')[0]).toBe('没有别家公司的模型看过，按你说的不落地');
  });

  it('does not say that a check runs when the program has ended in the middle', () => {
    const at = (state: CandidateRow['state'], status: MissionStatus, why: CandidateRow['why'] = null) => candidateWords({ state, why }, status).words[0];
    expect(at('testing', 'running')).toBe('在跑检查');
    expect(at('testing', 'interrupted')).toBe('还没查完');
    expect(at('landed', 'interrupted')).toBe('已落地');
    // Ordered back by the person: it is in the branch until the checks have passed.
    expect([at('landed', 'running', 'owner'), at('landed', 'interrupted', 'owner')]).toEqual(['正在撤回', '还没撤回']);
    expect(at('returned', 'running', 'owner')).toBe('退回重做');
  });

  it('gives the number of tests only where the receipt has counted some', () => {
    expect(countedTests([{ command: 'npm test', passed: 58, total: 58 }, { command: 'npm run lint', passed: null, total: null }, { command: 'npm run more', passed: 2, total: 3 }])).toBe('60/61');
    expect(countedTests([{ command: 'npm run lint', passed: null, total: null }])).toBeNull();
    expect(countedTests(undefined)).toBeNull();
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
    // As many as the tab of the alerts counts, so that it is not taken for the agent that failed.
    const alerts = { w: act, x: { ...act, id: 'x', level: 'look' as const }, y: { ...act, id: 'y', level: 'note' as const } };
    expect(pulseOf({ ...calm, alerts }, { ...none, running: 2 })).toEqual({ kind: 'block', words: ['有 2 条告警要看', '2 alerts to look at'] });
    expect(pulseOf({ ...calm, alerts: { w: act } }, { ...none, running: 2 }).words[1]).toBe('1 alert to look at');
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
    expect(isOver(mission(1))).toBe(true);
    expect(isOver(calm)).toBe(false);
  });

  it('does not call it finished without more when a part of the work failed', () => {
    const done = mission(1);
    const lead = done.agents[done.order[0]!]!;
    const ended = (outcome: 'completed' | 'partial' | 'failed', failed: number) => {
      const state = { ...done, agents: { ...done.agents, [lead.id]: { ...lead, report: { ...lead.report!, outcome } } } };
      const counts = { ...none, waiting: 0, done: 40 - failed, failed };
      // Band and title bar say the same.
      expect(pulseOf(state, counts)).toEqual(headline(state, counts));
      return headline(state, counts);
    };
    expect(ended('completed', 0)).toEqual({ kind: 'ok', words: ['做完了', 'Finished'] });
    expect(ended('completed', 1)).toEqual({ kind: 'ok', words: ['做完了，1 个没做成', 'Finished, 1 failed'] });
    expect(ended('partial', 1)).toEqual({ kind: 'block', words: ['只做完一部分', 'Partly done'] });
    expect(ended('failed', 0)).toEqual({ kind: 'err', words: ['没做成', 'Failed'] });
    // A list of missions may not know what the lead said.
    expect(missionWords({ status: 'finished', running: 0 }).words[0]).toBe('做完了');
    expect(missionWords({ status: 'paused', running: 2 }).words[0]).toBe('正在暂停');
  });

  it('says why an interrupted mission stands still', () => {
    expect(pulseOf({ ...calm, status: 'interrupted', why: null }, none)).toEqual({ kind: 'block', words: ['程序关过，停着', 'The program was closed'] });
    expect(pulseOf({ ...calm, status: 'interrupted', why: 'program: no disk' }, none).words).toEqual(['程序出错，停着', 'The program failed']);
    expect(headline({ ...calm, status: 'interrupted' }, none).words[0]).toBe('中断了');
  });

  it('names the limit that is nearest', () => {
    const near = (totals: Partial<MissionState['totals']>, minutes: number, usd: number | null = 50) =>
      nearestLimit({ limits: { ...calm.limits, tokens: 1_000_000, usd, minutes: 100 }, totals: { ...calm.totals, tokens: 0, usd: 0, ...totals }, activeMs: minutes * 60_000 });
    expect(near({ tokens: 120_000, usd: 5 }, 3)).toEqual({ share: 0.12, words: ['token 上限的 12%', '12% of token limit'] });
    expect(near({ tokens: 120_000 }, 3).words).toEqual(['上限的 12%', '12% of the limit']);
    expect(near({ tokens: 120_000, usd: 10 }, 3).words).toEqual(['$50 上限的 20%', '20% of $50 limit']);
    expect(near({ tokens: 120_000, usd: 10 }, 30, null).words).toEqual(['时间上限的 30%', '30% of time limit']);
  });

  it('calls only that free where no model was asked at all', () => {
    expect(costsNothing(calm)).toBe(true);
    expect(costsNothing({ ...calm, simulated: false })).toBe(false);
    expect(costsNothing({ ...calm, reader: { ...calm.reader!, runner: 'api' } })).toBe(false);
  });
});
