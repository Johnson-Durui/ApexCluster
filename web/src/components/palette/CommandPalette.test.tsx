// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import CommandPalette, { filterPaletteEntries, parseDirectDispatch, type PaletteEntry } from './CommandPalette';

describe('CommandPalette', () => {
  it('parses direct dispatch syntaxes (> route:, > fabel:, @grokbot, @muse)', () => {
    expect(parseDirectDispatch('> route: audit auth flow')).toEqual({ mode: 'route', prompt: 'audit auth flow' });
    expect(parseDirectDispatch('> fabel: build v2 diff panel')).toEqual({ mode: 'fabel', prompt: 'build v2 diff panel' });
    expect(parseDirectDispatch('@grokbot check latest React 19 bugs')).toEqual({ mode: 'grokbot', prompt: 'check latest React 19 bugs' });
    expect(parseDirectDispatch('@muse redesign onboarding hero')).toEqual({ mode: 'muse', prompt: 'redesign onboarding hero' });
    expect(parseDirectDispatch('> 分工：做一个落地页')).toEqual({ mode: 'fabel', prompt: '做一个落地页' });
    expect(parseDirectDispatch('> plan: a landing page')).toEqual({ mode: 'fabel', prompt: 'a landing page' });
    expect(parseDirectDispatch('observatory')).toBeNull();
  });

  it('filters entries by category and multi-token fuzzy query', () => {
    const sample: PaletteEntry[] = [
      { id: '1', category: 'surfaces', title: 'Diff Review', subtitle: 'Git patches', icon: 'review', run: vi.fn() },
      { id: '2', category: 'actions', title: 'Toggle Dark Theme', subtitle: 'Obsidian', icon: 'monitor', run: vi.fn() },
    ];
    expect(filterPaletteEntries(sample, '', 'all')).toHaveLength(2);
    expect(filterPaletteEntries(sample, '', 'surfaces').map(e => e.id)).toEqual(['1']);
    expect(filterPaletteEntries(sample, 'git diff', 'all').map(e => e.id)).toEqual(['1']);
    expect(filterPaletteEntries(sample, 'obsidian', 'surfaces')).toHaveLength(0);
  });

  it('renders nothing when closed and renders filter chips + options when open', () => {
    expect(renderToStaticMarkup(<CommandPalette open={false} onClose={vi.fn()} />)).toBe('');
    const html = renderToStaticMarkup(<CommandPalette open onClose={vi.fn()} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="listbox"');
    for (const name of ['收据', '改动', '命令', '预览', '过程', '集群', '布局：对话和收据']) expect(html).toContain(`<b>${name}</b>`);
    expect(html).not.toMatch(/Lab|Fabel|Vault|指挥|派发/);
    expect(html).toContain('@GrokBot');
    expect(html).toContain('@Muse');
  });

  it('sends what the chat page understands, and leaves an open chat open', () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    document.body.innerHTML = '<section class="chat-work"></section><div id="host"></div>';
    window.location.hash = '#/?chat=abc';
    const root = createRoot(document.getElementById('host')!);
    const heard: unknown[] = [];
    const listen = (event: Event) => heard.push([event.type, (event as CustomEvent).detail]);
    const names = ['apex:apply-layout', 'apex:switch-surface', 'apex:inject-prompt'];
    names.forEach(name => window.addEventListener(name, listen));
    act(() => root.render(<CommandPalette open onClose={vi.fn()} />));
    const type = (text: string) => act(() => {
      const input = document.querySelector<HTMLInputElement>('.cmdp-input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const first = () => act(() => { document.querySelector<HTMLButtonElement>('.cmdp-item')!.click(); });
    type('只看对话'); first();
    type('改动'); first();
    type('> 分工：做一个落地页'); first();
    type('@muse 改文案'); first();
    expect(heard).toEqual([
      ['apex:apply-layout', { preset: 'focus-chat' }],
      ['apex:switch-surface', { surface: 'diff' }],
      ['apex:inject-prompt', { text: '做一个落地页', mode: 'fabel' }],
      ['apex:inject-prompt', { text: '@Muse 改文案', target: 'muse' }],
    ]);
    expect(window.location.hash).toBe('#/?chat=abc');
    names.forEach(name => window.removeEventListener(name, listen));
    act(() => root.unmount());
  });
});
