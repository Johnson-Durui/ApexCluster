import { describe, expect, it } from 'vitest';
import { applyEvent, emptyMission } from '../../../../src/fleet/state';
import type { AgentRow, MissionState } from '../../../../src/fleet/types';
import { askBefore, bringAsk, endsWith, haltAsk, stopAgentAsk, stopAsk } from './askWords';
import { makeMission } from './fixture';

const mission = (): MissionState => {
  const state = emptyMission('m1');
  for (const event of makeMission({ agents: 30, seed: 5, progress: 0.4 })) applyEvent(state, event);
  return state;
};

describe('the question before a mission is stopped', () => {
  it('says "for good" already on the button where "stop" could be a pause', () => {
    const running = mission();
    expect(stopAsk({ ...running, status: 'running' }).button).toEqual(['停止', 'Stop']);
    expect(stopAsk({ ...running, status: 'paused', why: 'owner' }).button).toEqual(['永久停止', 'Stop for good']);
    expect(stopAsk({ ...running, status: 'interrupted' }).button).toEqual(['永久停止', 'Stop for good']);
    // At a limit the card and the bar offer the same act, so they call it the same.
    const limit = { ...running, status: 'paused' as const, why: 'budget' };
    expect([stopAsk(limit).button, askBefore(limit, { kind: 'budget', about: 'tokens' }, 'stop')!.button]).toEqual([['停止', 'Stop'], ['停止', 'Stop']]);
    expect(stopAsk(running).yes).toEqual(['永久停止', 'Stop for good']);
  });

  it('speaks of changes only where there can be some, and of interrupted missions only where there are some', () => {
    const { workspace, ...rest } = mission();
    expect(stopAsk({ ...rest, workspace }).question[0]).toBe('所有成员马上停下，不能再继续。落地的改动和记录留着，没落地的留在各自的分支上。');
    expect(stopAsk({ ...rest, workspace: null }).question).toEqual(['所有成员马上停下，不能再继续。记录留着。', 'Every agent stops at once, and the mission cannot go on. The record stays.']);
    expect(haltAsk(['One'], false).question[1]).toBe('This stops 1 mission: “One”. At once, and for good. Landed changes and the record stay; the rest stays on its branches.');
    expect(haltAsk(['One'], true).question[1]).toContain('for good. Interrupted ones are left as they are and can still go on. Landed');
    // Whoever is not named is counted.
    expect(haltAsk(['一', '二', '三', '四', '五', '六', '七'], false).question[0]).toContain('停止 7 个任务：「一」、「二」、「三」、「四」、「五」，还有 2 个。');
  });
});

describe('the question before an agent is stopped', () => {
  /** a1 leads a2 (with a3 and a4, which is done) and a5; a6 waits for a3, a7 for a6, a8 for nobody. */
  const small = (): MissionState => {
    const state = mission();
    const before = Object.values(state.agents)[1]!;
    const row = (id: string, parentId: string | null, over: Partial<AgentRow> = {}): AgentRow => ({ ...before, id, parentId, title: `T${id}`, status: 'running', wait: null, after: [], children: [], ...over });
    const waits = (id: string, after: string[]) => row(id, 'a1', { status: 'waiting', wait: { for: 'siblings', since: '', until: null }, after });
    const rows = [row('a1', null, { children: ['a2', 'a5', 'a6', 'a7', 'a8'] }), row('a2', 'a1', { children: ['a3', 'a4'] }), row('a3', 'a2'), row('a4', 'a2', { status: 'done' }), row('a5', 'a1'), waits('a6', ['a3']), waits('a7', ['a6', 'a5']), row('a8', 'a1')];
    return { ...state, order: rows.map(({ id }) => id), agents: Object.fromEntries(rows.map(item => [item.id, item])) };
  };

  it('counts who ends with it, also those elsewhere that wait for one of them', () => {
    expect(endsWith(small(), 'a2')).toEqual({ below: 1, elsewhere: 2 });
    expect(endsWith(small(), 'a5')).toEqual({ below: 0, elsewhere: 1 });
    expect(endsWith(small(), 'a8')).toEqual({ below: 0, elsewhere: 0 });
  });

  it('names the agent, the number and what is left', () => {
    const crew = stopAgentAsk(small(), 'a2');
    expect(crew.question).toEqual(['「Ta2」和下面没做完的 1 个成员停下，不能再继续。等它们的 2 个成员也会停下。落地的改动留着，没落地的留在各自的分支上。',
      '“Ta2” and the unfinished agent below it stop and cannot go on. 2 agents that wait for them stop too. Landed changes stay; the rest stays on its branches.']);
    expect([crew.button[0], crew.yes[0]]).toEqual(['停掉这一组', '停掉这 2 个']);
    const alone = stopAgentAsk({ ...small(), workspace: null }, 'a8');
    expect(alone.question).toEqual(['「Ta8」停下，不能再继续。', '“Ta8” stops and cannot go on.']);
    expect([alone.button[0], alone.yes[0]]).toEqual(['停掉它', '停掉它']);
  });
});

describe('the question before the branch of the person moves', () => {
  const at = (landed: number, promoted: MissionState['promoted'], checks = ['npm test']) => {
    const state = mission();
    return bringAsk({ ...state, promoted, checks, totals: { ...state.totals, landed } });
  };
  const before = { commit: 'c1', at: '' };

  it('names the branch, the files of the person and the way back', () => {
    expect(at(14, null).button).toEqual(['合进 main', 'Bring it into main']);
    expect(at(14, null).question).toEqual(['14 处改动会合进 main，你文件夹里的文件也跟着变。以后在这里只能一处一处撤回。',
      '14 changes go into main, and the files in your folder change with it. Here changes can only be taken back one at a time.']);
    expect(at(1, null).question).toEqual(['1 处改动会合进 main，你文件夹里的文件也跟着变。', '1 change goes into main, and the files in your folder change with it.']);
    expect(at(3, before).question[0]).toContain('上次以后落地的和撤回的都会合进 main');
    expect(at(0, before).question[0]).toBe('撤回的改动会从 main 里去掉，你文件夹里的文件也跟着变。');
    // Without a branch of its own name the words close up.
    const state = mission();
    const nameless = { ...state, promoted: before, workspace: { ...state.workspace!, branch: null }, totals: { ...state.totals, landed: 0 } };
    expect([bringAsk(nameless).button[0], bringAsk(nameless).question[0]]).toEqual(['合进你的分支', '撤回的改动会从你的分支里去掉，你文件夹里的文件也跟着变。']);
  });

  it('does not let changes that nobody tested pass for checked ones', () => {
    expect(at(14, null, []).question[1]).toMatch(/None of them was tested\.$/);
    expect(at(0, before, []).question[0]).not.toContain('没有测试过');
  });
});

describe('the answers to a ticket', () => {
  it('that cannot be taken back are asked once more, and the words of an agent never are', () => {
    const state = mission();
    const asks = (kind: 'budget' | 'doubt' | 'final' | 'question', option: string, about: string | null = null) => askBefore(state, { kind, about }, option)?.yes[0] ?? null;
    expect(asks('budget', 'finish')).toBe('收尾并结束');
    expect(asks('budget', 'stop')).toBe('永久停止');
    expect(asks('budget', 'raise')).toBeNull();
    expect(asks('doubt', 'set aside', 'review')).toBe('不落地');
    expect(asks('doubt', 'land', 'review')).toBeNull();
    expect(asks('final', 'promote')).toBe('合进去');
    // The first yes was given already, and this only checks again.
    expect(asks('final', 'promote', 'own')).toBeNull();
    expect(asks('question', 'stop')).toBeNull();
  });
});
