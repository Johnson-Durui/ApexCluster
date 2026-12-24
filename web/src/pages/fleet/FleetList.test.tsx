// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleStore, show, stubBrowser } from './fieldTestKit';
import { FleetList } from './FleetList';
import { leadOf, treeOf } from './fleetModel';

const store = exampleStore(900);
const mission = store.get().mission!;
const lead = leadOf(mission)!;
const everybody = treeOf(mission, lead.id).map(({ row }) => row);

let page: ReturnType<typeof show>;
beforeEach(stubBrowser);
afterEach(() => {
  page.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const tree = () => page.find('[role=tree]')!;
const active = () => document.getElementById(tree().getAttribute('aria-activedescendant')!)!;
const type = (text: string) => act(() => {
  const input = page.find('input')! as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('the list', () => {
  it('keeps only the lines in view in the page and still says how many there are', () => {
    page = show(FleetList, store);
    const lines = page.all('[role=treeitem]');
    expect(lines.length).toBeGreaterThan(20);
    expect(lines.length).toBeLessThan(60);
    expect(lines[0]!.getAttribute('aria-setsize')).toBe('900');
    expect(lines[0]!.textContent).toContain('总负责人');
    expect(lines.map(line => line.getAttribute('aria-level')).slice(0, 3)).toEqual(['1', '2', '3']);
  });

  it('walks with the keys and keeps the picked line in view and announced', () => {
    page = show(FleetList, store);
    page.key(tree(), 'ArrowDown');
    expect(page.now.selected).toBe(lead.id);
    page.key(tree(), 'ArrowDown');
    expect(page.now.selected).toBe(everybody[1]!.id);
    page.key(tree(), 'End');
    page.fire(tree(), new Event('scroll'));
    expect(page.now.selected).toBe(everybody.at(-1)!.id);
    expect(active().textContent).toContain(everybody.at(-1)!.title);
    expect(active().getAttribute('aria-selected')).toBe('true');
    page.key(tree(), 'ArrowLeft');
    expect(page.now.selected).toBe(everybody.at(-1)!.parentId);
    page.key(tree(), 'Home');
    expect(page.now.selected).toBe(lead.id);
  });

  it('opens the crew of a manager with Enter and leaves it with Escape', () => {
    const manager = mission.agents[lead.children[0]!]!;
    page = show(FleetList, store, { selected: manager.id });
    page.key(tree(), 'Enter');
    expect(page.now.focus).toBe(manager.id);
    expect(page.find('[role=treeitem]')!.getAttribute('aria-setsize')).toBe(String(treeOf(mission, manager.id).length));
    page.key(tree(), 'Escape');
    page.key(tree(), 'Escape');
    expect(page.now).toEqual({ selected: null, focus: null });
  });

  it('only walks with the keys where an agent would take the place of the list, and opens with Enter', () => {
    const onWalk = vi.fn();
    const at = everybody[1]!.id;
    page = show(props => <FleetList {...props} at={at} onWalk={onWalk} />, store);
    page.key(tree(), 'ArrowDown');
    expect(onWalk).toHaveBeenLastCalledWith(everybody[2]!.id);
    expect(page.now.selected).toBeNull();
    page.key(tree(), 'Enter');
    expect(page.now.selected).toBe(at);
  });

  it('finds by name and says so when there is nobody', () => {
    page = show(FleetList, store);
    type(everybody[1]!.title);
    expect(page.all('[role=treeitem]').some(line => line.textContent!.includes(everybody[1]!.title))).toBe(true);
    expect(Number(page.find('[role=treeitem]')!.getAttribute('aria-setsize'))).toBeLessThan(900);
    type('nobody has this name');
    expect(page.all('[role=treeitem]')).toEqual([]);
    expect(page.find('.ff-stage')!.textContent).toContain('没有找到');
  });

  it('shows one state only, and all again with a second click', () => {
    page = show(FleetList, store);
    const chip = page.named('.ff-legend button', '没做成');
    page.click(chip);
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(page.find('[role=treeitem]')!.getAttribute('aria-setsize')).toBe(chip.querySelector('b')!.textContent);
    page.click(chip);
    expect(page.find('[role=treeitem]')!.getAttribute('aria-setsize')).toBe('900');
  });
});
