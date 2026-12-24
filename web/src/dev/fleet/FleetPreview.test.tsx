// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SlotHost } from '../../components/shell/ShellSlots';
import { stubBrowser } from '../../pages/fleet/fieldTestKit';
import FleetPreview from './FleetPreview';

let host: HTMLElement;
let root: Root;
const open = (hash: string) => {
  window.location.hash = hash;
  act(() => root.render(<><SlotHost name="title" /><SlotHost name="actions" /><FleetPreview /></>));
};
const people = () => [...host.querySelectorAll('.ff-legend b')].reduce((sum, item) => sum + Number(item.textContent), 0);

beforeEach(() => {
  vi.useFakeTimers();
  stubBrowser();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.location.hash = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('shows as many invented agents as the address asks for, as a picture and as a list', () => {
  open('#/dev/fleet?agents=120');
  expect(host.querySelector('.ff-plane')).not.toBeNull();
  expect(people()).toBe(120);
  act(() => [...host.querySelectorAll('button')].find(button => button.textContent === '列表')!.click());
  expect(host.querySelector('[role=tree]')).not.toBeNull();
});

it('goes on by itself with live=1', () => {
  open('#/dev/fleet?agents=60&live=1&progress=0');
  expect(people()).toBe(1);
  act(() => vi.advanceTimersByTime(4_000));
  expect(people()).toBeGreaterThan(10);
});
