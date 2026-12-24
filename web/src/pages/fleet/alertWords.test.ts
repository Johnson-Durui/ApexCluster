import { describe, expect, it } from 'vitest';
import type { AlertKind, AlertRow, TicketRow } from '../../../../src/fleet/types';
import { alertSentence, optionWords, silence, ticketWords } from './alertWords';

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

describe('questions', () => {
  const ticket: TicketRow = { id: 't1', at: '2026-12-25T08:00:00Z', kind: 'question', agentId: 'a1', question: '?', options: ['stop', '继续'], ifNoAnswer: null, until: null, blocking: true, about: null, answer: null, answeredBy: null };
  const now = Date.parse('2026-12-25T08:10:00Z');

  it('does not blame an agent for the process of the reader', () => {
    const [zh, en] = alertSentence({ kind: 'unknown-exit', agentIds: [], args: { tool: 'codex', reader: 1 } }, name);
    expect([zh, en].join()).not.toMatch(/成员|agent/i);
  });

  it('turns the code words of the program into words, and leaves the words of an agent alone', () => {
    expect(optionWords({ kind: 'budget' }, 'raise')).toEqual(['加一半额度', 'Raise it by half']);
    expect(optionWords(ticket, 'stop')).toEqual(['stop', 'stop']);
  });

  it('names what is paused, as long as it is', () => {
    const pause = { runner: 'api' as const, family: 'openai', model: null, until: null, reason: 'quota' };
    expect(ticketWords({ kind: 'runner' }, pause)).toEqual(['GPT 用不了，靠它的成员都停着', 'GPT cannot be used. The agents that need it stand still']);
    expect(ticketWords({ kind: 'runner' }, { ...pause, model: 'gpt-6.2-sol' })[0]).toMatch(/^gpt-6\.2-sol 用不了/);
    expect(ticketWords({ kind: 'runner' }, { ...pause, runner: 'codex', family: null })[0]).toMatch(/^Codex 用不了/);
    expect(ticketWords({ kind: 'runner' })[0]).toMatch(/^有个模型用不了/);
    expect(ticketWords({ kind: 'doubt' }, pause)[0]).not.toContain('GPT');
  });

  it('says what happens without an answer', () => {
    expect(silence(ticket, now)[0]).toBe('你不回答，它就一直等着');
    expect(silence({ ...ticket, blocking: false }, now)[1]).toBe('No hurry, the other work goes on');
    expect(silence({ ...ticket, ifNoAnswer: '30 天', until: '2026-12-25T08:30:00Z' }, now)).toEqual(['你不回答，20 分钟后就按「30 天」办', 'Without an answer, in 20 min: “30 天”']);
    expect(silence({ ...ticket, kind: 'final', ifNoAnswer: 'leave' }, now)[0]).toBe('你不回答，就按「先放着」办');
    expect(silence({ ...ticket, kind: 'final', blocking: false }, now)[1]).toBe('No hurry, it can stay where it is');
    expect(silence({ ...ticket, kind: 'runner', blocking: false, until: '2026-12-25T08:30:00Z' }, now)[0]).toBe('你不管它，20 分钟后自己再试');
    expect(silence({ ...ticket, kind: 'runner', blocking: false }, now)[0]).toBe('你处理好之前，用它的成员都停着');
  });
});
