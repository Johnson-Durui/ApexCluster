import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import QuickSetupModal, { SIX_LAB_SPECS } from './QuickSetupModal';

describe('QuickSetupModal', () => {
  it('defines all 6 frontier labs with dedicated accent tokens', () => {
    expect(SIX_LAB_SPECS).toHaveLength(6);
    expect(SIX_LAB_SPECS.map(l => l.id)).toEqual(['anthropic', 'openai', 'google', 'xai', 'deepseek', 'meta']);
  });

  it('renders nothing when closed and renders the 6-Lab matrix, theme picker, language & config detector when open', () => {
    expect(renderToStaticMarkup(<QuickSetupModal open={false} onClose={vi.fn()} />)).toBe('');
    const html = renderToStaticMarkup(<QuickSetupModal open onClose={vi.fn()} />);
    expect(html).toContain('ApexCluster v2.0');
    for (const lab of SIX_LAB_SPECS) {
      expect(html).toContain(lab.name);
    }
    expect(html).toContain('Obsidian');
    expect(html).toContain('Porcelain');
    expect(html).toContain('简体中文');
    expect(html).toContain('English');
    expect(html).toContain('orca.yaml');
  });
});
