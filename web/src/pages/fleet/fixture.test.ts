import { describe, expect, it } from 'vitest';
import { applyEvent, emptyMission } from '../../../../src/fleet/state';
import type { FleetEvent, MissionState } from '../../lib/fleet-api';
import { agentDetail, makeMission } from './fixture';
import { markOf, askingOf } from './fleetModel';

const play = (events: FleetEvent[]): MissionState => {
  const state = emptyMission('example');
  for (const event of events) applyEvent(state, event);
  return state;
};

describe('the invented mission', () => {
  it('is the same for the same seed and another one for another seed', () => {
    const one = makeMission({ agents: 80, seed: 3, language: 'zh' });
    expect(makeMission({ agents: 80, seed: 3, language: 'zh' })).toEqual(one);
    expect(makeMission({ agents: 80, seed: 4, language: 'zh' })).not.toEqual(one);
  });

  it.each([1, 7, 40, 300, 1_200, 2_000])('makes a mission of %i agents that the reducer accepts', agents => {
    const events = makeMission({ agents, seed: 5, language: 'en' });
    expect(events.map(event => event.seq)).toEqual(events.map((_, index) => index + 1));
    expect(events.every((event, index) => index === 0 || event.at >= events[index - 1]!.at)).toBe(true);
    const state = play(events);
    expect(state.order).toHaveLength(agents);
    for (const id of state.order) {
      const row = state.agents[id]!;
      expect(row.children.length).toBeLessThanOrEqual(state.limits.children + 1);
      if (row.parentId) expect(state.agents[row.parentId]!.children).toContain(id);
    }
    expect(Object.values(state.agents).filter(row => row.status === 'running').length).toBeLessThanOrEqual(state.limits.running);
  });

  it('is deep, talks, asks the person and shows alerts and changes', () => {
    const state = play(makeMission({ agents: 600, seed: 2, language: 'zh' }));
    expect(Math.max(...Object.values(state.agents).map(row => row.depth))).toBeGreaterThanOrEqual(3);
    expect(state.totals.messages).toBeGreaterThan(100);
    expect(Object.values(state.tickets).some(ticket => ticket.answer === null)).toBe(true);
    expect(Object.values(state.alerts).length).toBeGreaterThan(2);
    expect(Object.values(state.candidates).some(candidate => candidate.state === 'landed')).toBe(true);
    const asking = askingOf(state.tickets);
    const marks = new Set(Object.values(state.agents).map(row => markOf(row, asking)));
    for (const kind of ['run', 'you', 'err', 'hand', 'ready', 'wait', 'ok']) expect(marks).toContain(kind);
  });

  it('has a report whose words do not fit the facts, and somebody who was refused', () => {
    const state = play(makeMission({ agents: 86, seed: 7, language: 'zh', progress: 1 }));
    const caught = Object.values(state.agents).filter(row => row.report?.gate.length);
    expect(caught.length).toBeGreaterThan(0);
    for (const row of caught) expect(Object.values(state.alerts).some(alert => alert.kind === 'claim-without-proof' && alert.agentIds.includes(row.id))).toBe(true);
    expect(state.agents[state.refusals[0]!.agentId]!.refusals).toBe(1);
  });

  it('has a model that reads along, and one line that it names', () => {
    const events = makeMission({ agents: 86, seed: 7, language: 'zh', progress: 1 });
    const state = play(events);
    expect(state.reader).toEqual(state.profile.checker);
    expect(state.reading).toMatchObject({ open: null, failed: 0, found: 1 });
    expect(state.reading.times).toBeGreaterThan(2);
    expect(state.reading.left).toBeGreaterThan(0);
    const named = Object.values(state.alerts).filter(alert => alert.by === 'reader');
    expect(named).toHaveLength(1);
    // The quote stands word for word in the line that it names, as the server demands.
    const line = events[named[0]!.cause[0]! - 1]!;
    expect(line).toMatchObject({ type: 'message.sent', data: { plain: named[0]!.quote, from: named[0]!.agentIds[0] } });
  });

  it('comes to an end when it is played to the end', () => {
    const state = play(makeMission({ agents: 60, seed: 1, language: 'zh', progress: 1 }));
    expect(state.status).toBe('finished');
    expect(Object.values(state.agents).every(row => ['done', 'failed', 'stopped'].includes(row.status))).toBe(true);
  });

  it('answers for one agent like the server', () => {
    const events = makeMission({ agents: 60, seed: 1, language: 'en', progress: 1 });
    const state = play(events);
    const detail = agentDetail(state, events, state.order.at(-1)!)!;
    expect(detail.brief).toContain(detail.row.goal);
    expect(detail.steps).toHaveLength(detail.row.steps);
    expect(agentDetail(state, events, 'nobody')).toBeNull();
    // A manager may change everything, and the text says so in words.
    expect(agentDetail(state, events, state.order[1]!)!.brief).toMatch(/May change: the whole project$/);
  });
});
