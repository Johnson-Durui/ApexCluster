import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { isSafeHref, MarkdownRich, parseMarkdownRich } from './MarkdownRich';

const render = (text: string) => renderToStaticMarkup(<MarkdownRich text={text} />);

describe('MarkdownRich safe GFM & Mermaid renderer', () => {
  it('never injects raw HTML and blocks unsafe URL schemes', () => {
    const html = render(
      '<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n[evil](javascript:alert(1))\n[ok](https://example.com)',
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(isSafeHref('javascript:alert(1)')).toBe(false);
    expect(isSafeHref('data:text/html,<h1>x</h1>')).toBe(false);
    expect(isSafeHref('https://apexcluster.dev')).toBe(true);
    expect(isSafeHref('#section-1')).toBe(true);
  });

  it('renders headings, inline styles, task lists, callouts, and responsive GFM tables', () => {
    const md = [
      '# 结论',
      '### 细节',
      '支持 **加粗**、*斜体*、~~删除线~~ 与 `inline()`.',
      '',
      '- [x] 已完成任务',
      '- [ ] 待处理任务',
      '',
      '> [!WARNING]',
      '> 注意检查权限边界',
      '',
      '| Lab | Mode | Score |',
      '| :--- | :---: | ---: |',
      '| Claude | API | 99 |',
      '| Astra | CLI | 98 |',
    ].join('\n');
    const html = render(md);
    expect(html).toContain('<h3>结论</h3>');
    expect(html).toContain('<h4>细节</h4>');
    expect(html).toContain('<strong>加粗</strong>');
    expect(html).toContain('<em>斜体</em>');
    expect(html).toContain('<del>删除线</del>');
    expect(html).toContain('<code>inline()</code>');
    expect(html).toContain('md-task-list');
    expect(html).toContain('checked=""');
    expect(html).toContain('md-quote is-warning');
    expect(html).toContain('Warning');
    expect(html).toContain('<table class="md-table">');
    expect(html).toContain('text-align:right');
    expect(html).toContain('Claude');
  });

  it('renders syntax-tinted fenced code blocks with language pill, copy button, and diff line coloring', () => {
    const html = render('```ts\nconst answer = 42;\n```\n\n```diff\n@@ -1,2 +1,2 @@\n-oldLine\n+newLine\n```');
    expect(html).toContain('md-lang-pill">ts</span>');
    expect(html).toContain('md-tok-kw">const</span>');
    expect(html).toContain('md-tok-num">42</span>');
    expect(html).toContain('复制');
    expect(html).toContain('md-diff-line is-hunk');
    expect(html).toContain('md-diff-line is-del');
    expect(html).toContain('md-diff-line is-add');
  });

  it('parses and renders mermaid code blocks cleanly in SSR without innerHTML', () => {
    const blocks = parseMarkdownRich('```mermaid\nflowchart LR\n  A --> B\n```');
    expect(blocks).toEqual([{ kind: 'mermaid', text: 'flowchart LR\n  A --> B' }]);
    const html = render('```mermaid\nflowchart LR\n  A --> B\n```');
    expect(html).toContain('data-mermaid="true"');
    expect(html).toContain('mermaid');
    expect(html).toContain('查看源码');
  });

  it('shows names and sums with every sign: only words that stand alone are emphasised', () => {
    const shown = (text: string) => render(text).replace(/<[^>]+>/g, '');
    for (const text of [
      'The old one is member_list_2025.csv, keep memberlist2025.csv.', '删掉 会员_名单_2025.csv 就行', 'edit __init__.py and src/_old_/a.ts', 'MAX__RETRY__COUNT',
      '2 * 3 * 4 = 24', '5 * or * 6', 'a ** b ** c',
    ]) expect(shown(text)).toBe(text);
    const html = render('_one_ and __two__, (_three_), **four**, *five*, ~~six~~, 见_这里_。');
    for (const part of ['<em>one</em>', '<strong>two</strong>', '(<em>three</em>)', '<strong>four</strong>', '<em>five</em>', '<del>six</del>']) expect(html).toContain(part);
  });
});
