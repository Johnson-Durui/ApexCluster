import { describe, expect, it } from 'vitest';
import { applyEvent, emptyMission } from '../../../../src/fleet/state';
import type { AgentRow, MissionState, MissionStatus } from '../../lib/fleet-api';
import { makeMission } from './fixture';
import { askingOf, branchesOf, chainOf, countMarks, filterTree, flaggedOf, markOf, relationsOf, showsTree, stateSign, stateWord, treeOf, visibleRange } from './fleetModel';

const mission = (agents: number): MissionState => {
  const state = emptyMission('example');
  for (const event of makeMission({ agents, seed: 9, language: 'zh' })) applyEvent(state, event);
  return state;
};
const big = mission(700);
const small = mission(30);
const zh = (words: string) => words;

describe('marks', () => {
  const row = (over: Partial<AgentRow>) => ({ id: 'a2', status: 'waiting', wait: null, ...over }) as AgentRow;
  const wait = (reason: NonNullable<AgentRow['wait']>['for']) => row({ wait: { for: reason, since: '', until: null } });

  it('tell what waits for a person from what waits for others', () => {
    expect(markOf(wait('owner'), new Set(['a2']), 'running')).toBe('you');
    // Answered while the mission stands still: nothing waits for the person any more.
    expect(markOf(wait('owner'), new Set(), 'interrupted')).toBe('ready');
    expect(markOf(wait('mail'), new Set(), 'running')).toBe('wait');
    expect(markOf(wait('children'), new Set(), 'running')).toBe('wait');
    expect(markOf(wait('landing'), new Set(), 'running')).toBe('hand');
    expect(markOf(row({ status: 'running' }), new Set(), 'running')).toBe('run');
  });

  it('show nobody at work when the program has ended in the middle, and name what ends', () => {
    const working = row({ status: 'running', stopping: false });
    const word = (status: MissionStatus, agent = working) => [markOf(agent, new Set(), status), stateWord(agent, new Set(), status, zh)];
    expect(word('running')).toEqual(['run', '在做']);
    expect(word('interrupted')).toEqual(['cut', '停在半路']);
    // A pause lets the step come to its end, and that costs something: it is not hidden.
    expect(word('paused')).toEqual(['run', '做完这步就停']);
    expect(word('running', { ...working, stopping: true })).toEqual(['run', '正在停止']);
    const [cut, before] = [countMarks({ ...big, status: 'interrupted' }, 'a1', new Set()), countMarks(big, 'a1', new Set())];
    expect(cut.run).toBe(0);
    expect(before.run).toBeGreaterThan(0);
    // Who has to do a step again can be found, and is not lost among those in line.
    expect([cut.cut, cut.ready]).toEqual([before.run, before.ready]);
  });

  it('lead to an open ticket whatever the agent does meanwhile', () => {
    expect(markOf(row({ status: 'done' }), new Set(['a2']), 'running')).toBe('you');
    expect(stateWord(row({ status: 'done' }), new Set(['a2']), 'running', zh)).toBe('等你回答');
    expect(stateWord(row({ status: 'done' }), new Set(), 'running', zh)).toBe('做完了');
  });

  it('say of an agent how much of its work it handed in', () => {
    const report = (outcome: 'completed' | 'partial' | 'failed') => row({ status: 'done', report: { outcome } as AgentRow['report'] });
    const said = (agent: AgentRow, asking = new Set<string>()) => [markOf(agent, asking, 'running'), stateSign(agent, asking, 'running'), stateWord(agent, asking, 'running', zh)];
    expect(said(report('completed'))).toEqual(['ok', 'ok', '做完了']);
    expect(said(report('partial'))).toEqual(['ok', 'block', '只做完一部分']);
    expect(said(report('failed'))).toEqual(['ok', 'err', '没做成']);
    expect(said(report('partial'), new Set(['a2']))).toEqual(['you', 'you', '等你回答']);
  });

  it('count the authors of all changes for which one question stands', () => {
    const [change, other, own] = Object.values(big.candidates);
    const held = { ...change!, state: 'held' as const, why: 'review' as const };
    const candidates = { a: held, b: { ...other!, state: 'landed' as const }, c: { ...own!, state: 'held' as const, why: 'doubt' as const } };
    const question = (answer: string | null) => ({ t: { ...Object.values(big.tickets)[0]!, kind: 'doubt' as const, agentId: null, about: 'review', answer } });
    expect([...askingOf({ tickets: question(null), candidates })]).toEqual([held.agentId]);
    // Before it is asked, and after it was answered, there is nothing for the person to do.
    expect(askingOf({ tickets: {}, candidates }).size).toBe(0);
    expect(askingOf({ tickets: question('land'), candidates }).size).toBe(0);
  });

  it('come from open tickets and from alerts that are more than a note', () => {
    const open = Object.values(big.tickets).filter(ticket => ticket.answer === null);
    expect([...askingOf(big)].sort()).toEqual([...new Set(open.map(ticket => ticket.agentId))].sort());
    const [first] = Object.values(big.alerts);
    const alert = (over: object) => ({ x: { ...first!, agentIds: ['a5'], closed: false, ...over } });
    expect(flaggedOf(alert({ level: 'act' }))).toEqual(new Map([['a5', 'act']]));
    expect(flaggedOf(alert({ level: 'note' })).size).toBe(0);
    expect(flaggedOf(alert({ level: 'act', closed: true })).size).toBe(0);
    expect(flaggedOf({ y: { ...first!, agentIds: ['a5'], level: 'look', closed: false }, ...alert({ level: 'act' }) }).get('a5')).toBe('act');
  });
});

describe('the tree', () => {
  it('has a place for every agent of the branches, in the order of creation', () => {
    const branches = branchesOf(big, 'a1');
    const placed = branches.flatMap(branch => [branch.id, ...branch.crews.flatMap(crew => [...crew.level ? [crew.id] : [], ...crew.members])]);
    expect([...placed].sort()).toEqual(big.order.filter(id => id !== 'a1').sort());
    expect(new Set(placed).size).toBe(placed.length);
    expect(branches.some(branch => branch.crews.some(crew => crew.level === 2))).toBe(true);
  });

  it('gives the members of the agent itself a branch of their own', () => {
    const branch = branchesOf(small, 'a1').at(-1)!;
    const flat = branchesOf(mission(6), 'a1');
    expect(branch.id).not.toBe('a1');
    expect(flat).toEqual([{ id: 'a1', crews: [{ id: 'a1', members: ['a2', 'a3', 'a4', 'a5', 'a6'], level: 0 }] }]);
  });

  it('puts a new member at the end and leaves everybody else where they were', () => {
    const crew = branchesOf(big, 'a1').flatMap(branch => branch.crews).find(item => item.members.length > 4)!;
    const head = big.agents[crew.id]!;
    const extra = { ...big.agents[crew.members[0]!]!, id: 'new' };
    const grown: MissionState = { ...big, agents: { ...big.agents, new: extra, [head.id]: { ...head, children: [...head.children, 'new'] } } };
    expect(branchesOf(grown, 'a1').flatMap(branch => branch.crews).find(item => item.id === crew.id)!.members).toEqual([...crew.members, 'new']);
  });

  it('is shown with names when it is small or when nobody in it leads others', () => {
    expect(showsTree(small, 'a1')).toBe(true);
    expect(showsTree(big, 'a1')).toBe(false);
    const wide = { a1: { id: 'a1', role: 'lead', children: Array.from({ length: 90 }, (_, index) => `w${index}`) } } as unknown as MissionState['agents'];
    for (const id of wide.a1!.children) wide[id] = { id, role: 'worker', children: [] as string[] } as AgentRow;
    expect(showsTree({ ...big, agents: wide }, 'a1')).toBe(true);
  });

  it('lists everybody once, each below the one above', () => {
    const rows = treeOf(big, 'a1');
    expect(rows).toHaveLength(big.order.length);
    rows.forEach(({ row, level }, index) => {
      expect(level).toBe(row.depth);
      if (row.parentId) expect(rows.findIndex(other => other.row.id === row.parentId)).toBeLessThan(index);
    });
    expect(Object.values(countMarks(big, 'a1', askingOf(big))).reduce((sum, count) => sum + count, 0)).toBe(big.order.length);
  });

  it('knows the way up, those below and whom an agent wrote with', () => {
    const last = big.messages.findLast(message => big.agents[message.from])!;
    const { chain, partners } = relationsOf(big, last.from);
    expect(chain).toEqual(chainOf(big, last.from));
    expect(chain[0]).toBe('a1');
    expect(chain.at(-1)).toBe(last.from);
    expect(partners[0]).toBe(last.to);
    expect(partners.length).toBeLessThanOrEqual(12);
  });
});

describe('the list', () => {
  it('finds by words, place and state', () => {
    const rows = treeOf(big, 'a1');
    const some = rows[20]!.row;
    expect(filterTree(rows, { text: some.title, kind: null }, new Set(), 'running').map(({ row }) => row.id)).toContain(some.id);
    expect(filterTree(rows, { text: '', kind: 'run' }, new Set(), 'running').every(({ row }) => row.status === 'running')).toBe(true);
    expect(filterTree(rows, { text: 'nothing like this', kind: null }, new Set(), 'running')).toEqual([]);
  });

  it('keeps only the rows in view and a few around them', () => {
    expect(visibleRange(0, 320, 32, 2_000)).toEqual({ from: 0, to: 20 });
    expect(visibleRange(3_200, 320, 32, 2_000)).toEqual({ from: 90, to: 120 });
    expect(visibleRange(63_900, 320, 32, 2_000)).toEqual({ from: 1986, to: 2_000 });
    expect(visibleRange(0, 320, 32, 0)).toEqual({ from: 0, to: 0 });
  });
});
