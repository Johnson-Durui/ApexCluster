import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import CommandPalette, { filterPaletteEntries, parseDirectDispatch, type PaletteEntry } from './CommandPalette';

describe('CommandPalette', () => {
  it('parses direct dispatch syntaxes (> route:, > fabel:, @grokbot, @muse)', () => {
    expect(parseDirectDispatch('> route: audit auth flow')).toEqual({ mode: 'route', prompt: 'audit auth flow' });
    expect(parseDirectDispatch('> fabel: build v2 diff panel')).toEqual({ mode: 'fabel', prompt: 'build v2 diff panel' });
    expect(parseDirectDispatch('@grokbot check latest React 19 bugs')).toEqual({ mode: 'grokbot', prompt: 'check latest React 19 bugs' });
    expect(parseDirectDispatch('@muse redesign onboarding hero')).toEqual({ mode: 'muse', prompt: 'redesign onboarding hero' });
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
    expect(html).toContain('Observatory');
    expect(html).toContain('Diff');
    expect(html).toContain('@GrokBot');
    expect(html).toContain('@Muse');
  });
});
