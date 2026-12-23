import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { VENDORS } from '../../lib/vendors';
import QuickSetupModal from './QuickSetupModal';

describe('what is connected', () => {
  it('shows nothing while it is closed', () => {
    expect(renderToStaticMarkup(<QuickSetupModal open={false} onClose={vi.fn()} />)).toBe('');
  });

  it('lists every vendor, claims nothing before the server has answered, and offers look and language', () => {
    const html = renderToStaticMarkup(<QuickSetupModal open onClose={vi.fn()} />);
    expect(Object.keys(VENDORS)).toEqual(['anthropic', 'openai', 'google', 'xai', 'deepseek', 'meta']);
    for (const name of Object.values(VENDORS)) expect(html).toContain(`<b>${name}</b>`);
    expect(html.match(/没接上/g)).toHaveLength(6);
    expect(html).not.toContain('已接上');
    for (const words of ['浅色', '深色', '跟随系统', '简体中文', 'English', 'orca.yaml']) expect(html).toContain(words);
    expect(html).not.toMatch(/Lab|Fabel|指挥|v2|瓷白|黑曜/);
  });
});
