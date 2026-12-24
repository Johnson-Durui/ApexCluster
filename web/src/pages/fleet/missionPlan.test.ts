import { describe, expect, it } from 'vitest';
import { HARD_LIMITS, type Limits, type Profile, type Seat } from '../../../../src/fleet/types';
import type { RunnerInfo } from '../../lib/fleet-api';
import { atOnce, canReview, LIMIT_KEYS, orderOf, payers, roughCost, seatFrom, seatKey, sizeLimits, wrongLimits, type Plan } from './missionPlan';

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
    const [small, medium, large] = (['small', 'medium', 'large'] as const).map(size => sizeLimits(size, LARGE));
    for (const key of ['agents', 'depth', 'tokens'] as const) {
      expect(small![key]).toBeLessThan(medium![key]);
      expect(medium![key]).toBeLessThan(large![key]);
    }
    expect(large).toBe(LARGE);
    expect(sizeLimits('medium', { ...LARGE, agents: 20 }).agents).toBe(20);
    expect(wrongLimits(small!, HARD_LIMITS)).toEqual([]);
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
    expect([...payers({ ...byKey, worker: bySubscription.worker }, RUNNERS)].sort()).toEqual(['api-key', 'subscription']);
  });

  it('gives a rough guess only when the price is known', () => {
    expect(roughCost(LARGE, byKey, RUNNERS)).toBeCloseTo(180);
    expect(roughCost({ ...LARGE, usd: 20 }, byKey, RUNNERS)).toBe(20);
    expect(roughCost(LARGE, bySubscription, RUNNERS)).toBeNull();
    expect(roughCost(LARGE, { ...byKey, worker: seatFrom('api|free', RUNNERS)! }, RUNNERS)).toBeNull();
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
  const plan: Plan = { request: '给会议室预约工具加上手机页面\n要能离线用', workspaceId: 'w1', checks: ['npm test'], review: true, web: false, profile: byKey, limits: LARGE };

  it('asks for checks and a review only where files can change', () => {
    expect(orderOf(plan, { git: true }, 'zh', 'id-1')).toMatchObject({ workspaceId: 'w1', checks: ['npm test'], review: 'other-family', language: 'zh', confirmCost: true, clientRequestId: 'id-1', request: plan.request });
    expect(orderOf(plan, { git: false }, 'en', 'id-1')).toMatchObject({ checks: [], review: 'none' });
    expect(orderOf({ ...plan, workspaceId: null }, { git: null }, 'en', 'id-1')).toMatchObject({ workspaceId: null, checks: [], review: 'none' });
  });

  it('has a title of one line', () => {
    const { title } = orderOf(plan, { git: true }, 'zh', 'id-1');
    expect(title).not.toContain('\n');
    expect(title.length).toBeGreaterThan(4);
  });
});
