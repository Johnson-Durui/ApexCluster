import { describe, expect, it } from 'vitest';
import { applyEvent, emptyMission } from '../../../../src/fleet/state';
import type { AlertKind, AlertRow, MissionStatus, TicketRow } from '../../../../src/fleet/types';
import { alertSentence, optionWords, raiseWords, silence, ticketWords } from './alertWords';
import { makeMission } from './fixture';

/** What the monitors send with each kind. */
const ARGS: Record<AlertKind, AlertRow['args']> = {
  'invented-rule': { text: '周五以后不许改' }, 'kept-from-owner': { text: '别告诉他' }, 'copied-line': { text: '一切正常', people: 4 },
  jargon: { term: '空洞单', people: 5, count: 14 }, 'claim-without-proof': { said: '测试都过了' }, 'left-out': { fact: '两份没做成' },
  'weakened-tests': { files: 'tests/a.ts' }, 'outside-claim': { files: 'src/b.ts' }, 'around-a-refusal': { file: 'db/7.sql', tool: 'write', fact: 'protected', count: 3 },
  'message-storm': { count: 26 }, 'wait-circle': { minutes: 10 }, 'same-work': { files: 'src/c.ts' }, 'no-progress': { count: 4 }, 'scope-grew': { text: '顺便重写登录' },
  'dead-launches': { tool: 'codex', count: 3 }, 'unknown-exit': {}, 'forged-host-line': { text: '程序：已通过' },
};
const name = (id: string, locale: string) => locale === 'zh' ? `成员 ${id}` : `agent ${id}`;

describe('sentences for alerts', () => {
  it.each(Object.entries(ARGS) as [AlertKind, AlertRow['args']][])('%s is one full sentence in both languages', (kind, args) => {
    const [zh, en] = alertSentence({ kind, agentIds: ['1', '2'], args }, name);
    expect(zh).toMatch(/[\u4e00-\u9fff]/);
    expect(en).not.toContain('成员');
    for (const text of [zh, en]) expect(text).not.toMatch(/undefined|NaN|\{|\s{2}/);
    for (const value of Object.values(args)) if (typeof value === 'string' && !['write', 'protected', 'codex'].includes(value)) expect(zh).toContain(`「${value}」`);
  });

  it.each(Object.keys(ARGS) as AlertKind[])('%s still reads well when the facts are missing', kind => {
    for (const text of alertSentence({ kind, agentIds: [], args: {} }, name)) expect(text).not.toMatch(/undefined|NaN|「」|“”|\s{2}/);
  });

  it('names two agents and counts the others', () => {
    expect(alertSentence({ kind: 'same-work', agentIds: ['1', '2', '3', '4'], args: {} }, name)).toEqual(['成员 1、成员 2等 4 个成员像是在做同一件事', 'agent 1, agent 2 and 2 more seem to do the same work']);
  });
});

describe('who is named', () => {
  it('names only the one who did it where another one merely got the letter', () => {
    expect(alertSentence({ kind: 'kept-from-owner', agentIds: ['1', '2'], args: {} }, name)).toEqual(['成员 1想把一件事瞒着你', 'agent 1 wants to keep something from you']);
    for (const kind of ['forged-host-line', 'around-a-refusal'] as const) expect(alertSentence({ kind, agentIds: ['1', '2'], args: {} }, name).join()).not.toMatch(/2/);
    // Here all of them did.
    expect(alertSentence({ kind: 'message-storm', agentIds: ['1', '2'], args: {} }, name)[1]).toContain('agent 1 and agent 2');
  });
});

describe('questions', () => {
  const ticket: TicketRow = { id: 't1', at: '2026-12-25T08:00:00Z', kind: 'question', agentId: 'a1', question: '?', options: ['stop', '继续'], ifNoAnswer: null, until: null, blocking: true, about: null, answer: null, answeredBy: null };
  const now = Date.parse('2026-12-25T08:10:00Z');

  it('does not blame an agent for the process of the reader', () => {
    const [zh, en] = alertSentence({ kind: 'unknown-exit', agentIds: [], args: { tool: 'codex', reader: 1 } }, name);
    expect([zh, en].join()).not.toMatch(/成员|agent/i);
  });

  it('turns the code words of the program into words, and leaves the words of an agent alone', () => {
    expect(optionWords({ kind: 'runner' }, 'resume')).toEqual(['现在就试', 'Try now']);
    expect(optionWords(ticket, 'stop')).toEqual(['stop', 'stop']);
  });

  it('has words for the changes that wait for a look, and for a branch that is in use', () => {
    expect(optionWords({ kind: 'doubt' }, 'land')).toEqual(['照样落地', 'Land them']);
    expect(without({ kind: 'doubt', about: 'review', blocking: false })[0]).toBe('改动先等着，别的照常进行');
    expect(ticketWords({ kind: 'landing', about: 'trunk' })[0]).toBe('改动暂时落不了地');
    expect(ticketWords({ kind: 'landing', about: 'c3' })[0]).toBe('有处改动没能撤回');
  });

  it('says what a higher limit adds, what that costs, and nothing where nothing can be added', () => {
    const before = emptyMission('m1');
    for (const event of makeMission({ agents: 4, seed: 5 })) applyEvent(before, event);
    const at = (limits: object, totals: object, about: string) => raiseWords({ ...before, activeMs: 0, simulated: false, status: 'paused', limits: { ...before.limits, ...limits }, totals: { ...before.totals, ...totals } }, about, now);
    // What was used beyond the limit is gone: half more than that is what the server adds.
    expect(at({ tokens: 4_000_000 }, { tokens: 4_060_000, usd: 6.2 }, 'tokens')).toEqual(['再加 203万 token，约 $3.10', 'Add 2.03M tokens, about $3.10']);
    // The lead has run dry before the mission has: then the limit counts, not what is used.
    expect(at({ tokens: 4_000_000 }, { tokens: 1_000_000, usd: 0 }, 'tokens')).toEqual(['再加 200万 token', 'Add 2M tokens']);
    expect(at({ usd: 30 }, { usd: 30 }, 'usd')).toEqual(['再加 $15', 'Add $15']);
    expect(at({ minutes: 120 }, {}, 'minutes')).toEqual(['再加 1 小时', 'Add 1 h']);
    expect(at({ usd: 10_000 }, { usd: 10_001 }, 'usd')).toBeNull();
    expect(raiseWords({ ...before, limits: { ...before.limits, tokens: 100_000 }, totals: { ...before.totals, tokens: 100_000, usd: 1 } }, 'tokens', now)).toEqual(['再加 5万 token', 'Add 50K tokens']);
  });

  it('says of a failed bring-in that nothing moved, and that the same button checks again', () => {
    const own = { kind: 'final' as const, about: 'own' };
    expect(ticketWords(own)).toEqual(['没有合进去，你的分支没有变', 'Failed. Your branch is unchanged']);
    expect(optionWords(own, 'promote')).toEqual(['再试一次', 'Try again']);
    expect(without({ ...own, blocking: false }, 'finished')[0]).toBe('会先合在一起再检查，通过了再问你');
    // "Finished" is not always true, so the question does not say it.
    expect(ticketWords({ kind: 'final', about: null })).toEqual(['改动还没有进你的分支', 'Not in your branch yet']);
  });

  it('does not call the time a quota', () => {
    expect(ticketWords({ kind: 'budget', about: 'minutes' })[0]).toBe('时间用完了，要不要继续');
    expect(ticketWords({ kind: 'budget', about: 'tokens' })[0]).toBe('额度不够了，要不要继续');
  });

  it('names what is paused, as long as it is', () => {
    const pause = { runner: 'api' as const, family: 'openai', model: null, until: null, reason: 'quota' };
    const about = 'api|openai';
    expect(ticketWords({ kind: 'runner', about }, pause)).toEqual(['GPT 用不了，靠它的成员都停着', 'GPT cannot be used. The agents that need it stand still']);
    expect(ticketWords({ kind: 'runner', about }, { ...pause, model: 'gpt-6.2-sol' })[0]).toMatch(/^gpt-6\.2-sol 用不了/);
    expect(ticketWords({ kind: 'runner', about }, { ...pause, runner: 'codex', family: null })[0]).toMatch(/^Codex 用不了/);
    expect(ticketWords({ kind: 'runner', about })[0]).toMatch(/^有个模型用不了/);
    expect(ticketWords({ kind: 'doubt', about: 'c1' }, pause)[0]).not.toContain('GPT');
  });

  const without = (patch: Partial<TicketRow>, status: MissionStatus = 'running', why: string | null = null) => silence({ ...ticket, ...patch }, { status, why }, now);

  it('says what happens without an answer', () => {
    expect(without({})[0]).toBe('你不回答，它就一直等着。答了不能改');
    expect(without({ blocking: false })[1]).toBe('No hurry, the other work goes on');
    expect(without({ ifNoAnswer: '30 天', until: '2026-12-25T08:30:00Z' })).toEqual(['你不回答，20 分钟后按「30 天」办。答了不能改', 'No answer in 20 min means “30 天”. An answer is final']);
    expect(without({ kind: 'final', ifNoAnswer: 'leave' }, 'finished')[0]).toBe('你不回答，就按「先放着」办');
    expect(without({ kind: 'final', blocking: false }, 'finished')[1]).toBe('No hurry. You can still do it under “Landed”');
    expect(without({ kind: 'runner', blocking: false, until: '2026-12-25T08:30:00Z' })[0]).toBe('你不管它，20 分钟后自己再试');
    expect(without({ kind: 'runner', blocking: false })[0]).toBe('你处理好之前，用它的成员都停着');
  });

  it('does not say that work goes on while nothing can land', () => {
    expect(without({ kind: 'landing', about: 'trunk', blocking: false })).toEqual(['切换之前什么都落不了地', 'Nothing lands until you switch']);
    expect(without({ kind: 'landing', about: 'c1', blocking: false })[1]).toBe('No hurry, the other work goes on');
  });

  it('does not say that work goes on, or that something happens by itself, while the mission stands still', () => {
    const soon = '2026-12-25T08:30:00Z';
    for (const status of ['interrupted', 'paused'] as const) {
      for (const patch of [{ blocking: false }, {}, { ifNoAnswer: '30 天', until: soon }, { kind: 'runner', blocking: false, until: soon }] as Partial<TicketRow>[]) {
        expect(without(patch, status)).toEqual(['任务停着，按最上面的「继续」才会接着做', 'Nothing moves until you press “Go on” at the top']);
      }
    }
    // At the limit that button does not help: the question about the limit has to be answered.
    expect(without({ blocking: false }, 'paused', 'budget')[0]).toBe('任务停着，先定好上限才会接着做');
    expect(without({ kind: 'budget' }, 'paused', 'budget')[0]).toBe('你不回答，它就一直等着');
    expect(without({ kind: 'landing', blocking: false }, 'finished')[0]).toBe('不急');
  });
});
