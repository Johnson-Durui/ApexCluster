// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleStore, show, stubBrowser, VIEW } from './fieldTestKit';
import { FleetField } from './FleetField';
import { layoutField, spotsOf } from './fleetLayout';
import { branchesOf, headsCrew, leadOf, treeOf } from './fleetModel';
import { MARGIN } from './fleetRoutes';
import type { FleetStore } from './fleetStore';

let page: ReturnType<typeof show>;
beforeEach(stubBrowser);
afterEach(() => {
  page.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const missionOf = (store: FleetStore) => store.get().mission!;
/** Where the field puts an agent; the page has a margin around it. */
const placeOf = (store: FleetStore, id: string) => spotsOf(layoutField({ w: VIEW.w - 2 * MARGIN, h: VIEW.h - 2 * MARGIN }, branchesOf(missionOf(store), leadOf(missionOf(store))!.id))).get(id)!;
const pointAt = (store: FleetStore, id: string) => ({ clientX: placeOf(store, id).cx + MARGIN, clientY: placeOf(store, id).cy + MARGIN, bubbles: true });

describe('a large mission', () => {
  const store = exampleStore(400);
  const lead = leadOf(missionOf(store))!;
  const branch = missionOf(store).agents[lead.children[0]!]!;
  const worker = treeOf(missionOf(store), branch.id).map(({ row }) => row).find(row => !row.children.length)!;

  it('names the lead and every branch, with the number of agents in it', () => {
    page = show(FleetField, store);
    expect(page.find('h2')!.textContent).toBe('总负责人');
    expect(page.all('.ff-branch')).toHaveLength(lead.children.length);
    expect(page.find('.ff-branch')!.textContent).toBe(`${branch.title}${treeOf(missionOf(store), branch.id).length}`);
  });

  it('counts everybody in the legend, each state with its mark and its word', () => {
    page = show(FleetField, store);
    const items = page.all('.ff-legend li:not(.is-alert)');
    expect(items.reduce((sum, item) => sum + Number(item.querySelector('b')!.textContent), 0)).toBe(400);
    for (const item of items) {
      expect(item.querySelector('svg')).not.toBeNull();
      expect(item.querySelector('span')!.textContent).not.toBe('');
    }
  });

  it('explains the ring of an alert, only where there is one, and counts nobody twice', () => {
    page = show(FleetField, store);
    const ring = page.find('.ff-legend .is-alert')!;
    expect(ring.textContent).toBe('有告警');
    expect(ring.querySelector('circle')!.classList.contains('is-act')).toBe(true);
    page.close();
    const calm = exampleStore(400);
    calm.load({ state: { ...missionOf(calm), alerts: {} }, seq: calm.get().seq });
    page = show(FleetField, calm);
    expect(page.find('.ff-legend .is-alert')).toBeNull();
  });

  it('does not say in the legend that somebody works on in a pause', () => {
    page = show(FleetField, exampleStore(400, 'paused'));
    expect(page.find('.ff-legend')!.textContent).toContain('做完这步就停');
    expect(page.find('.ff-legend')!.textContent).not.toContain('在做');
  });

  it('says who is under the pointer and picks it with a click', () => {
    page = show(FleetField, store);
    const plane = page.find('.ff-plane')!;
    page.fire(plane, new PointerEvent('pointermove', pointAt(store, worker.id)));
    expect(page.find('.ff-tag')!.textContent).toContain(worker.title);
    page.fire(plane, new MouseEvent('click', pointAt(store, worker.id)));
    expect(page.now.selected).toBe(worker.id);
  });

  it('draws the way of the picked agent up to the lead', () => {
    page = show(FleetField, store, { selected: worker.id });
    const levels = worker.depth;
    expect(page.all('.ff-links .is-chain')).toHaveLength(levels);
    expect(page.find('.ff-tag.is-picked')!.textContent).toContain(worker.title);
  });

  it('opens a branch by its name, keeps the keys, and goes back up with Escape', () => {
    page = show(FleetField, store);
    page.click(page.named('.ff-branch button', branch.title));
    expect(page.now.focus).toBe(branch.id);
    expect(page.find('h2')!.textContent).toBe(branch.title);
    expect(document.activeElement).toBe(page.find('.ff'));
    page.key(document.activeElement!, 'Escape');
    expect(page.now.focus).toBeNull();
  });

  it('puts the agent down first when Escape is pressed, then goes up', () => {
    page = show(FleetField, store, { selected: worker.id, focus: branch.id });
    page.key(page.find('.ff')!, 'Escape');
    expect(page.now).toEqual({ selected: null, focus: branch.id });
    page.key(page.find('.ff')!, 'Escape');
    expect(page.now.focus).toBeNull();
  });

  it('shows the whole mission again when somebody outside the open branch is picked', () => {
    const other = missionOf(store).agents[lead.children[1]!]!;
    page = show(FleetField, store, { selected: other.id, focus: branch.id });
    expect(page.now).toEqual({ selected: other.id, focus: null });
  });
});

describe('a mission that goes on', () => {
  it('moves nobody when a state changes', () => {
    const store = exampleStore(400);
    page = show(FleetField, store);
    const places = () => page.all('.ff-names > *').map(element => `${element.textContent} ${element.style.left} ${element.style.top}`);
    const before = places();
    const { mission, seq } = store.get();
    const running = Object.values(mission!.agents).find(row => row.status === 'ready' && !headsCrew(row))!;
    act(() => store.apply([{ seq: seq + 1, at: mission!.createdAt, by: 'program', type: 'agent.status', data: { id: running.id, status: 'stopped', why: 'owner' } }]));
    expect(store.get().mission!.agents[running.id]!.status).toBe('stopped');
    expect(places()).toEqual(before);
  });
});

describe('a message that is sent while one looks on', () => {
  const send = (store: FleetStore, id: string) => {
    const { mission, seq } = store.get();
    const [from, to] = Object.values(mission!.agents).filter(row => row.children.length).slice(1, 3);
    act(() => store.apply([{ seq: seq + 1, at: mission!.createdAt, by: from!.id, type: 'message.sent', data: { id, from: from!.id, to: to!.id, kind: 'inform', plain: 'x', bodyRef: null, replyTo: null, ifNoAnswer: null, hop: 0 } }]));
  };

  it('leaves a line that goes away by itself', () => {
    const store = exampleStore(400);
    page = show(FleetField, store);
    send(store, 'm9001');
    const line = page.find('.ff-trace')!;
    expect(line.getAttribute('d')).toMatch(/^M/);
    page.fire(line, new Event('animationend', { bubbles: true }));
    expect(page.find('.ff-trace')).toBeNull();
  });

  it('leaves nothing for a person who wants no motion', () => {
    document.documentElement.dataset.motion = 'reduce';
    const store = exampleStore(400);
    page = show(FleetField, store);
    send(store, 'm9002');
    expect(page.find('.ff-trace')).toBeNull();
    delete document.documentElement.dataset.motion;
  });
});

describe('a small mission', () => {
  it('names everybody below the lead and says what they do', () => {
    const store = exampleStore(24);
    page = show(FleetField, store);
    expect(page.all('.ff-node')).toHaveLength(23);
    const row = treeOf(missionOf(store), leadOf(missionOf(store))!.id).map(item => item.row).find(item => !item.children.length)!;
    const node = page.named('.ff-node', row.title);
    expect(node.querySelector('.ff-state')!.textContent).not.toBe('');
    page.click(node);
    expect(page.now.selected).toBe(row.id);
    page.click(page.find('.ff-plane')!);
    expect(page.now.selected).toBeNull();
  });

  it('opens the lead by its name above the picture', () => {
    const store = exampleStore(24);
    page = show(FleetField, store);
    page.click(page.find('h2 button')!);
    expect(page.now.selected).toBe(leadOf(missionOf(store))!.id);
  });

  it('draws a line to those it talks to, but not over the line to the agent above it', () => {
    const store = exampleStore(24);
    const mission = missionOf(store);
    const lead = leadOf(mission)!;
    const [head, other] = lead.children;
    const child = mission.agents[head!]!.children[0]!;
    const mail = { ...mission.messages[0]!, from: child };
    const only = (to: string) => {
      const view = { ...store.get(), mission: { ...mission, messages: [{ ...mail, to }] } };
      return { ...store, get: () => view };
    };
    page = show(FleetField, only(head!), { selected: child });
    expect(page.all('.ff-links .is-mail')).toHaveLength(0);
    page.close();
    page = show(FleetField, only(other!), { selected: child });
    expect(page.all('.ff-links .is-mail')).toHaveLength(1);
  });

  it('has a word for a lead that has not handed anything down', () => {
    const store = exampleStore(1);
    page = show(FleetField, store);
    expect(page.find('.ff-alone')!.textContent).not.toBe('');
  });
});
