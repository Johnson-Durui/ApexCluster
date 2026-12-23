import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import EnvironmentPage, { LiveProbeError, liveProbeFailure, SETTINGS_TABS } from './EnvironmentPage';

const css = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const rule = (text: string, selector: string) => text.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`))?.[1] ?? '';

describe('Settings', () => {
  it('keeps the bar with the save button at the very bottom of what scrolls', () => {
    expect(rule(css('../chat/settings.css'), '.settings-panel .settings-save')).toContain('bottom:calc(0px - var(--settings-save-inset,0px))');
    const main = rule(css('./environment.css'), '.env-v2-main').replace(/\s+/g, ' ');
    for (const part of ['--env-main-pb:48px', '--settings-save-inset:var(--env-main-pb)', 'position:relative', 'overflow:auto', 'var(--gutter) var(--env-main-pb)']) expect(main).toContain(part);
  });

  it('says what it is doing in plain words', () => {
    const html = renderToStaticMarkup(<EnvironmentPage />);
    expect(html).toContain('<h1>设置</h1>');
    expect(html).toContain('这台电脑');
    expect(html).not.toMatch(/6-Lab|Lab\b|Fabel|Obsidian|Porcelain|指挥|编排|席位|探测/);
  });

  it('has seven groups', () => {
    expect(SETTINGS_TABS.map(t => t.id)).toEqual(['labs', 'routing', 'workspaces', 'bots', 'skills', 'media', 'appearance']);
    const html = renderToStaticMarkup(<EnvironmentPage />);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-settings-tab="labs"');
    for (const tab of SETTINGS_TABS) {
      expect(html).toContain(tab.label);
    }
  });

  it('names the failure of a question that was asked for real, and says that the choice was cleared', () => {
    const message = liveProbeFailure(new ApiError('先前模型进程树尚未确认退出', 409));
    expect(message).toBe('没有问成：先前模型进程树尚未确认退出');
    expect(liveProbeFailure('boom')).toBe('没有问成：请求失败');
    const html = renderToStaticMarkup(<LiveProbeError message={message} />);
    expect(html).toContain('class="alert bad live-error" role="alert"');
    expect(html).toContain('先前模型进程树尚未确认退出');
    expect(html).toContain('请重新选一次');
  });
});
