// For the tests of the field and the list: an invented mission, the pieces of a browser that happy-dom does not have,
// and a page that remembers what is picked and open.
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { applyEvent, emptyMission } from '../../../../src/fleet/state';
import type { MissionStatus } from '../../lib/fleet-api';
import type { FieldProps } from './FleetField';
import { makeMission } from './fixture';
import { createFleetStore, type FleetStore } from './fleetStore';

export const VIEW = { w: 1_300, h: 700 };

export function exampleStore(agents: number, status?: MissionStatus): FleetStore {
  const events = makeMission({ agents, seed: 9 });
  const state = emptyMission('example');
  for (const event of events) applyEvent(state, event);
  if (status) state.status = status;
  const store = createFleetStore();
  store.load({ state, seq: events.length });
  return store;
}

/** happy-dom lays nothing out, so every element gets the size of the view. */
export function stubBrowser(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(VIEW.w);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(VIEW.h);
}

/** Shows the field or the list with a memory for what is picked and open. */
export function show(Shown: (props: FieldProps) => React.ReactNode, store: FleetStore, start: { selected?: string; focus?: string } = {}) {
  const now = { selected: start.selected ?? null as string | null, focus: start.focus ?? null as string | null };
  function Page() {
    const [selected, setSelected] = useState(now.selected);
    const [focus, setFocus] = useState(now.focus);
    now.selected = selected;
    now.focus = focus;
    return <Shown store={store} selected={selected} onPick={setSelected} focus={focus} onFocus={setFocus} />;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(<Page />));
  return {
    now,
    find: (selector: string) => host.querySelector<HTMLElement>(selector),
    all: (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)],
    named: (selector: string, text: string) => [...host.querySelectorAll<HTMLElement>(selector)].find(element => element.textContent!.includes(text))!,
    fire: (element: Element, event: Event) => act(() => { element.dispatchEvent(event); }),
    click: (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); }),
    key: (element: Element, key: string) => act(() => { element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }),
    close: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}
