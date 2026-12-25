import { describe, expect, it } from 'vitest';
import { HARD_LIMITS, type Limits, type Profile, type Seat } from '../../../../src/fleet/types';
import type { RunnerInfo } from '../../lib/fleet-api';
import { atOnce, canRead, canReview, folderWords, guess, LIMIT_KEYS, orderOf, payers, roughCost, seatFrom, seatKey, sizeLimits, startWords, wrongLimits, type Plan } from './missionPlan';

const LARGE: Limits = { agents: 200, depth: 3, children: 12, running: 8, steps: 24, tokens: 20_000_000, usd: null, minutes: 480, messages: 40, returns: 3 };
const RUNNERS: RunnerInfo[] = [
  { kind: 'api', ok: true, paidBy: 'api-key', concurrency: 32, models: [{ id: 'big', family: 'anthropic', efforts: ['high'], defaultEffort: 'high', inputPerMillion: 5, outputPerMillion: 25 }, { id: 'free', family: 'openai', efforts: [], defaultEffort: '', inputPerMillion: null, outputPerMillion: null }] },
  { kind: 'claude-code', ok: true, paidBy: 'subscription', concurrency: 3, models: [{ id: 'big', family: 'anthropic', efforts: ['high'], defaultEffort: 'high', inputPerMillion: null, outputPerMillion: null }] },
];
const everybody = (seat: Seat): Profile => ({ lead: seat, manager: seat, worker: seat, checker: seat });
const byKey = everybody(seatFrom('api|big', RUNNERS)!);
const bySubscription = everybody(seatFrom('claude-code|big', RUNNERS)!);

describe('sizes', () => {
  it('grow from small to the numbers of the server and stay inside them', () => {
    const [small, medium, large] = (['small', 'medium', 'large'] as const).map(size => sizeLimits(size, LARGE, HARD_LIMITS));
    for (const key of ['agents', 'depth', 'tokens'] as const) {
      expect(small![key]).toBeLessThan(medium![key]);
      expect(medium![key]).toBeLessThan(large![key]);
    }
    expect(large).toBe(LARGE);
    expect(sizeLimits('medium', { ...LARGE, agents: 20 }, HARD_LIMITS).agents).toBe(20);
    expect(wrongLimits(small!, HARD_LIMITS)).toEqual([]);
  });

  it('go beyond the server\'s own numbers only when the person takes the huge one, and never beyond the hard limits or its money', () => {
    const given = { ...LARGE, usd: 40, children: 8, tokens: 5_000_000, minutes: 240 };
    expect(sizeLimits('huge', given, HARD_LIMITS)).toEqual({ ...given, agents: 1_000, depth: 4, children: 12, running: 16, tokens: 25_000_000, minutes: 480 });
    expect(sizeLimits('huge', given, { ...HARD_LIMITS, agents: 500, running: 8 })).toMatchObject({ agents: 500, running: 8 });
    // A server that gives more by itself does not get a "huge" that is smaller than its "large".
    expect(sizeLimits('huge', { ...given, agents: 1_500 }, HARD_LIMITS).agents).toBe(1_500);
  });

  it('names the numbers that the server would refuse', () => {
    expect(wrongLimits({ ...LARGE, agents: 0, tokens: 1.5, usd: -1 }, HARD_LIMITS)).toEqual(['agents', 'tokens', 'usd']);
    expect(wrongLimits({ ...LARGE, agents: HARD_LIMITS.agents + 1 }, HARD_LIMITS)).toEqual(['agents']);
    expect(LIMIT_KEYS).toHaveLength(Object.keys(LARGE).length);
  });

  it('never promise more steps at once than the runner allows', () => {
    expect(atOnce(LARGE, byKey, RUNNERS)).toBe(8);
    expect(atOnce(LARGE, bySubscription, RUNNERS)).toBe(3);
    expect(atOnce({ ...LARGE, agents: 2 }, byKey, RUNNERS)).toBe(2);
  });
});

describe('who pays', () => {
  it('is known for every seat', () => {
    expect(payers({ ...byKey, worker: bySubscription.worker }, RUNNERS)).toEqual(['api-key', 'subscription']);
    expect(payers(byKey, RUNNERS)).toEqual(['api-key']);
  });

  it('stands on the button that starts, and so does that nothing will be written', () => {
    expect(startWords(['api-key', 'nothing'], false)).toEqual(['开始，这会花钱', 'Start. This costs money']);
    expect(startWords(['subscription'], false)).toEqual(['开始，这会用掉额度', 'Start. This uses your quota']);
    expect(startWords(['subscription', 'api-key'], true)).toEqual(['开始（只读），会花钱，也用额度', 'Start (read only). This costs money and quota']);
    expect(startWords(['nothing'], false)).toEqual(['开始', 'Start']);
  });

  it('gives a rough guess only when the price is known', () => {
    expect(guess(1_124.6)).toEqual(['约 $1,125', 'about $1,125']);
    expect(guess(0.456)[0]).toBe('约 $0.46');
    expect(roughCost(LARGE, byKey, RUNNERS)).toBeCloseTo(180);
    expect(roughCost({ ...LARGE, usd: 20 }, byKey, RUNNERS)).toBe(20);
    expect(roughCost(LARGE, bySubscription, RUNNERS)).toBeNull();
    expect(roughCost(LARGE, { ...byKey, worker: seatFrom('api|free', RUNNERS)! }, RUNNERS)).toBeNull();
  });

  it('offers to read what the agents write only when the model of the checkers can be used', () => {
    expect(canRead(byKey, RUNNERS)).toBe(true);
    expect(canRead({ ...byKey, checker: bySubscription.checker }, [RUNNERS[0]!, { ...RUNNERS[1]!, ok: false }])).toBe(false);
    expect(canRead({ ...byKey, checker: bySubscription.checker }, [RUNNERS[0]!])).toBe(false);
  });

  it('offers a review only when a second vendor is there', () => {
    expect(canReview(RUNNERS)).toBe(true);
    expect(canReview([RUNNERS[1]!])).toBe(false);
    expect(canReview([{ ...RUNNERS[0]!, ok: false }, RUNNERS[1]!])).toBe(false);
    expect(seatKey(byKey.lead)).toBe('api|big');
    expect(seatFrom('api|gone', RUNNERS)).toBeNull();
  });
});

describe('the order', () => {
  const plan: Plan = { request: '给会议室预约工具加上手机页面\n要能离线用', workspaceId: 'w1', checks: ['npm test'], review: true, web: false, reader: true, profile: byKey, limits: LARGE };

  it('asks for checks and a review only where files can change', () => {
    expect(orderOf(plan, { git: true, committed: true }, 'zh', 'id-1')).toMatchObject({ workspaceId: 'w1', checks: ['npm test'], review: 'other-family', reader: true, language: 'zh', confirmCost: true, clientRequestId: 'id-1', request: plan.request });
    expect(orderOf(plan, { git: false, committed: false }, 'en', 'id-1')).toMatchObject({ checks: [], review: 'none' });
    expect(orderOf(plan, { git: true, committed: false }, 'en', 'id-1')).toMatchObject({ checks: [], review: 'none' });
    expect(orderOf({ ...plan, workspaceId: null }, { git: null, committed: null }, 'en', 'id-1')).toMatchObject({ workspaceId: null, checks: [], review: 'none' });
  });

  it('says of a folder what the agents will not see or cannot do, and nothing when there is nothing to say', () => {
    expect(folderWords({ git: true, committed: true, uncommitted: 0 })).toBeNull();
    expect(folderWords({ git: null, committed: null, uncommitted: 0 })).toBeNull();
    expect(folderWords({ git: false, committed: false, uncommitted: 0 })![0]).toBe('不是 git 仓库：成员只能读，不能改。');
    expect(folderWords({ git: true, committed: true, uncommitted: 1 })).toEqual(['有 1 个文件没有提交，成员看不到这些改动。最好先提交。', '1 file not committed. The agents will not see those changes, so better commit first.']);
    // Before the first commit every file is uncommitted: one sentence, the one that matters.
    expect(folderWords({ git: true, committed: false, uncommitted: 7 })![0]).toBe('在 git 里还没有提交过：成员只能读，不能改。先提交一次就能改。');
  });

  it('has a title of one line', () => {
    const { title } = orderOf(plan, { git: true, committed: true }, 'zh', 'id-1');
    expect(title).not.toContain('\n');
    expect(title.length).toBeGreaterThan(4);
  });
});
