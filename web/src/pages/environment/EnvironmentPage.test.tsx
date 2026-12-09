import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import EnvironmentPage, { LiveProbeError, liveProbeFailure, SETTINGS_TABS } from './EnvironmentPage';

describe('Categorized EnvironmentPage (v2)', () => {
  it('organizes settings into 7 calm categorized left-nav tabs', () => {
    expect(SETTINGS_TABS.map(t => t.id)).toEqual(['labs', 'routing', 'workspaces', 'bots', 'skills', 'media', 'appearance']);
    const html = renderToStaticMarkup(<EnvironmentPage />);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-settings-tab="labs"');
    for (const tab of SETTINGS_TABS) {
      expect(html).toContain(tab.label);
    }
  });

  it('preserves failed paid probe formatting and inline alert semantics', () => {
    const message = liveProbeFailure(new ApiError('先前模型进程树尚未确认退出', 409));
    expect(message).toBe('真实探测未完成：先前模型进程树尚未确认退出');
    expect(liveProbeFailure('boom')).toBe('真实探测未完成：请求失败');
    const html = renderToStaticMarkup(<LiveProbeError message={message} />);
    expect(html).toContain('class="alert bad live-error" role="alert"');
    expect(html).toContain('先前模型进程树尚未确认退出');
  });
});
