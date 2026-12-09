import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import Welcome from '../Welcome';
import { ArenaMemoryPane } from './ArenaMemoryPane';
import { buildSplitRows, DiffReviewPane, formatReviewNotesMarkdown } from './DiffReviewPane';
import { buildDesignNotePrompt, normalizeLocalPreviewUrl, PreviewPane } from './PreviewPane';
import { parseAnsiSpans, TerminalPane } from './TerminalPane';
import { resolveLayoutPreset } from './types';
import { WorkspaceSurfaceBar } from './WorkspaceSurfaceBar';

describe('ApexCluster v2.0 Multi-Surface Workbench', () => {
  it('renders all 5 Orca-style surface pills, badges, and layout presets in WorkspaceSurfaceBar', () => {
    const html = renderToStaticMarkup(
      <WorkspaceSurfaceBar
        active="diff"
        onSelect={vi.fn()}
        preset="code-diff"
        onPreset={vi.fn()}
        badges={{ observatoryActive: 2, diffFiles: 5, diffNotes: 3, terminalState: 'working', previewPorts: 2, labsReady: 6, labsTotal: 6 }}
        maximised={false}
        onToggleMax={vi.fn()}
        onCollapse={vi.fn()}
      />,
    );
    expect(html).toContain('观测台');
    expect(html).toContain('审查');
    expect(html).toContain('终端');
    expect(html).toContain('预览');
    expect(html).toContain('6-Lab');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('is-working');
    expect(html).toContain('6/6');
    expect(resolveLayoutPreset('focus-chat').collapsed).toBe(true);
    expect(resolveLayoutPreset('code-diff')).toEqual({ surface: 'diff', collapsed: false, fraction: 0.38 });
  });

  it('pairs side-by-side diff rows, formats review notes, and guides unbound workspaces', () => {
    const split = buildSplitRows([
      { type: 'context', oldLine: 1, newLine: 1, content: 'const a = 1;' },
      { type: 'del', oldLine: 2, newLine: null, content: 'const b = 2;' },
      { type: 'add', oldLine: null, newLine: 2, content: 'const b = 3;' },
      { type: 'add', oldLine: null, newLine: 3, content: 'const c = 4;' },
    ]);
    expect(split).toHaveLength(3);
    expect(split[1].left?.content).toBe('const b = 2;');
    expect(split[1].right?.content).toBe('const b = 3;');
    expect(split[2].left).toBeNull();
    expect(split[2].right?.content).toBe('const c = 4;');

    const md = formatReviewNotesMarkdown(
      [{ id: '1', file: 'src/app.ts', startLine: 10, endLine: 14, comment: 'Check null guard', tag: 'bug', createdAt: '' }],
      'critique',
      'astra',
    );
    expect(md).toContain('Cross-Lab Code Critique');
    expect(md).toContain('`src/app.ts` (L10-L14)');
    expect(md).toContain('[BUG]');

    const unbound = renderToStaticMarkup(<DiffReviewPane disableLiveFetch />);
    expect(unbound).toContain('尚未绑定项目工作区');
    expect(unbound).toContain('绑定本机目录 / Worktree');
  });

  it('parses ANSI SGR colors safely, strips OSC 7501 sequences, and renders TerminalPane', () => {
    const spans = parseAnsiSpans('\x1b]7501;working;building\x07\x1b[1;32mPASS\x1b[0m tests');
    expect(spans).toHaveLength(2);
    expect(spans[0].text).toBe('PASS');
    expect(spans[0].style?.color).toBe('#4ade80');
    expect(spans[0].style?.fontWeight).toBe(650);
    expect(spans[1].text).toBe(' tests');

    const html = renderToStaticMarkup(<TerminalPane disableLiveFetch />);
    expect(html).toContain('新建终端');
    expect(html).toContain('git status');
    expect(html).toContain('npm test');
  });

  it('validates loopback-only preview URLs, builds Design Notes, and renders PreviewPane', () => {
    expect(normalizeLocalPreviewUrl('5173')).toBe('http://127.0.0.1:5173/');
    expect(normalizeLocalPreviewUrl('http://localhost:3000/app')).toBe('http://localhost:3000/app');
    expect(normalizeLocalPreviewUrl('https://evil.example.com')).toBeNull();
    expect(normalizeLocalPreviewUrl('javascript:alert(1)')).toBeNull();

    const prompt = buildDesignNotePrompt({
      url: 'http://127.0.0.1:5173/',
      viewport: 'mobile',
      selector: '.hero-cta',
      note: 'Increase contrast and spacing',
      target: 'claudedesign',
    });
    expect(prompt).toContain('Mobile (390px)');
    expect(prompt).toContain('.hero-cta');
    expect(prompt).toContain('Increase contrast and spacing');

    const html = renderToStaticMarkup(<PreviewPane disableLiveFetch />);
    expect(html).toContain('Design Mode 视觉反馈');
    expect(html).toContain('Claude Design');
    expect(html).toContain('@Muse');
  });

  it('renders 6-Lab Arena, Shared Memory, Session Vault, and elevated Welcome preserving exact demo text', () => {
    const arenaHtml = renderToStaticMarkup(
      <ArenaMemoryPane
        chat={null}
        streams={[]}
        capabilities={[{ role: 'claude', available: true } as never]}
        disableLiveFetch
      />,
    );
    expect(arenaHtml).toContain('6-Lab 矩阵与对比');
    expect(arenaHtml).toContain('共享记忆 SOUL / MEMORY');
    expect(arenaHtml).toContain('Session Vault 检索');
    expect(arenaHtml).toContain('Anthropic · Claude');

    const welcomeHtml = renderToStaticMarkup(
      <Welcome
        workspaceName="ApexCluster"
        capabilities={[{ role: 'claude', available: true } as never]}
        leaving={false}
        onStart={vi.fn()}
        onDemo={vi.fn()}
      />,
    );
    expect(welcomeHtml).toContain('ApexCluster v2.0');
    expect(welcomeHtml).toContain('10 秒快速配置 / 导入 orca.yaml');
    // Exact demo replacement string required by web/demo/vite.config.ts:
    expect(welcomeHtml).toContain('演示一个完整项目 · 会议室预约工具 · 4 分钟 →');
  });
});
