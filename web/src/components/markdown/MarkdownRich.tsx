// Rich safe GFM + Mermaid Markdown renderer for ApexCluster v2.0.
// Security invariant: ZERO dangerouslySetInnerHTML / innerHTML anywhere. Every text node is rendered through React,
// URLs are strictly allowlisted, and Mermaid SVGs are parsed + sanitized via DOMParser before node mounting.
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../ui';
import './markdown-rich.css';

export type TableAlign = 'left' | 'center' | 'right' | null;
export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export type RichBlock =
  | { kind: 'heading'; level: 3 | 4 | 5; text: string }
  | { kind: 'hr' }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'mermaid'; text: string }
  | { kind: 'blockquote'; callout?: CalloutKind; lines: string[] }
  | { kind: 'table'; headers: string[]; aligns: TableAlign[]; rows: string[][] }
  | { kind: 'list'; ordered: boolean; taskList: boolean; items: Array<{ text: string; checked?: boolean }> }
  | { kind: 'paragraph'; lines: string[] };

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const TASK_RE = /^\s{0,3}[-*+]\s+\[([ xX])\]\s+(.*)$/;
const BULLET_RE = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED_RE = /^\s{0,3}\d{1,3}[.)]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;
const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += trimmed[i];
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAligns(line: string): TableAlign[] {
  return splitTableRow(line).map(cell => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function looksLikeTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index];
  const sep = lines[index + 1];
  if (!header.includes('|')) return false;
  return TABLE_SEP_RE.test(sep);
}

/** Parses Markdown text into structured blocks (pure, unit-testable without DOM). */
export function parseMarkdownRich(source: string): RichBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: RichBlock[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; taskList: boolean; items: Array<{ text: string; checked?: boolean }> } | null = null;

  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push({ kind: 'paragraph', lines: paragraph });
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      blocks.push({ kind: 'list', ...list });
      list = null;
    }
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Fenced code / mermaid block
    const fence = FENCE_RE.exec(line);
    if (fence) {
      flushAll();
      const marker = fence[1];
      const markerChar = marker[0];
      const lang = (fence[2] ?? '').trim().toLowerCase();
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const trimmed = lines[i].trimStart();
        if (trimmed.startsWith(markerChar.repeat(marker.length)) && trimmed.replace(new RegExp(`^${markerChar}+`), '').trim() === '') {
          break;
        }
        body.push(lines[i]);
        i++;
      }
      const text = body.join('\n');
      if (lang === 'mermaid') blocks.push({ kind: 'mermaid', text });
      else blocks.push({ kind: 'code', lang, text });
      continue;
    }

    if (!line.trim()) {
      flushAll();
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      flushAll();
      blocks.push({ kind: 'hr' });
      continue;
    }

    // Headings (# / ## -> h3, ### -> h4, ####+ -> h5; matches thread.test.tsx `# 结论` -> `<h3>结论</h3>`)
    const heading = HEADING_RE.exec(line);
    if (heading) {
      flushAll();
      const hashes = heading[1].length;
      const level: 3 | 4 | 5 = hashes <= 2 ? 3 : hashes === 3 ? 4 : 5;
      blocks.push({ kind: 'heading', level, text: heading[2] });
      continue;
    }

    // GFM Table
    if (looksLikeTableStart(lines, i)) {
      flushAll();
      const headers = splitTableRow(lines[i]);
      const aligns = parseTableAligns(lines[i + 1]);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      i--; // outer loop increments
      blocks.push({ kind: 'table', headers, aligns, rows });
      continue;
    }

    // Blockquote / GitHub alert
    const quote = QUOTE_RE.exec(line);
    if (quote) {
      flushAll();
      const quoteLines: string[] = [quote[1]];
      while (i + 1 < lines.length) {
        const nextQuote = QUOTE_RE.exec(lines[i + 1]);
        if (!nextQuote) break;
        quoteLines.push(nextQuote[1]);
        i++;
      }
      let callout: CalloutKind | undefined;
      const firstCallout = CALLOUT_RE.exec(quoteLines[0]?.trim() ?? '');
      if (firstCallout) {
        callout = firstCallout[1].toLowerCase() as CalloutKind;
        quoteLines.shift();
      }
      blocks.push({ kind: 'blockquote', callout, lines: quoteLines });
      continue;
    }

    // Task list / Bullet list / Ordered list
    const task = TASK_RE.exec(line);
    const bullet = task ? null : BULLET_RE.exec(line);
    const ordered = task || bullet ? null : ORDERED_RE.exec(line);
    if (task || bullet || ordered) {
      flushParagraph();
      const isOrdered = Boolean(ordered);
      const isTask = Boolean(task);
      if (list && (list.ordered !== isOrdered || list.taskList !== isTask)) flushList();
      list ??= { ordered: isOrdered, taskList: isTask, items: [] };
      if (task) list.items.push({ text: task[2], checked: task[1].toLowerCase() === 'x' });
      else if (bullet) list.items.push({ text: bullet[1] });
      else if (ordered) list.items.push({ text: ordered[1] });
      continue;
    }

    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1].text += `\n${line.trim()}`;
      continue;
    }

    flushList();
    paragraph.push(line);
  }

  flushAll();
  return blocks;
}

/** Strictly allowlists safe navigation schemes; blocks javascript:, data:, vbscript:, etc. */
export function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

// Combined safe inline tokenizer: code span | link | autolink | bold | strike | italic.
// A _ belongs to a name far more often than to emphasis: member_list_2025.csv, __init__.py, src/_old_/a.ts. So it only marks
// words that stand alone: no letter, number or _ beside it, and no path or ending that goes on. And a sign with a space on its
// inner side marks nothing, as in 2 * 3 * 4. Whatever is not emphasis is shown with all its signs.
const ALONE = String.raw`(?<![\p{L}\p{N}_/\\.\-])`;
const ENDS = String.raw`(?![\p{L}\p{N}_]|[/\\.\-][\p{L}\p{N}_])`;
const inside = (sign: string): string => String.raw`([^\s${sign}](?:[^${sign}\n]*[^\s${sign}])?)`;
const INLINE_SOURCE =
  String.raw`(\x60[^\x60\n]+\x60)|(\[([^\]\n]+)\]\(([^)\s]+)\))|(https?:\/\/[^\s<>()]+)`
  + String.raw`|(\*\*${inside('*')}\*\*|${ALONE}__${inside('_')}__${ENDS})|(~~${inside('~')}~~)|(\*${inside('*')}\*|${ALONE}_${inside('_')}_${ENDS})`;

/** Renders safe inline Markdown into React nodes without innerHTML. */
export function renderInlineRich(text: string, depth = 0): ReactNode[] {
  if (depth > 4) return [<Fragment key="max-depth">{text}</Fragment>];
  const regex = new RegExp(INLINE_SOURCE, 'gu');
  const out: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push(<Fragment key={`t-${key++}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }

    if (match[1]) {
      // Inline code
      out.push(<code key={`c-${key++}`}>{match[1].slice(1, -1)}</code>);
    } else if (match[2]) {
      // [label](href)
      const label = match[3];
      const href = match[4];
      if (isSafeHref(href)) {
        const external = /^https?:\/\//i.test(href);
        out.push(
          <a
            key={`a-${key++}`}
            className="md-link"
            href={href}
            target={external ? '_blank' : undefined}
            rel={external ? 'noopener noreferrer' : undefined}
          >
            {label}
          </a>,
        );
      } else {
        out.push(<Fragment key={`u-${key++}`}>{match[2]}</Fragment>);
      }
    } else if (match[5]) {
      // Bare https:// autolink
      const href = match[5].replace(/[.,;:!?]+$/, '');
      const trailing = match[5].slice(href.length);
      if (isSafeHref(href)) {
        out.push(
          <Fragment key={`auto-${key++}`}>
            <a className="md-link" href={href} target="_blank" rel="noopener noreferrer">{href}</a>
            {trailing}
          </Fragment>,
        );
      } else {
        out.push(<Fragment key={`auto-raw-${key++}`}>{match[5]}</Fragment>);
      }
    } else if (match[6]) {
      out.push(<strong key={`b-${key++}`}>{renderInlineRich(match[7] ?? match[8] ?? '', depth + 1)}</strong>);
    } else if (match[9]) {
      out.push(<del key={`d-${key++}`}>{renderInlineRich(match[10] ?? '', depth + 1)}</del>);
    } else if (match[11]) {
      out.push(<em key={`i-${key++}`}>{renderInlineRich(match[12] ?? match[13] ?? '', depth + 1)}</em>);
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    out.push(<Fragment key={`tail-${key++}`}>{text.slice(lastIndex)}</Fragment>);
  }
  return out;
}

function renderLines(lines: string[]): ReactNode[] {
  return lines.flatMap((line, index): ReactNode[] =>
    index
      ? [<br key={`br-${index}`} />, ...renderInlineRich(line).map((node, inner) => <Fragment key={`${index}-${inner}`}>{node}</Fragment>)]
      : renderInlineRich(line),
  );
}

// Lightweight zero-dependency syntax tokenizer for common languages (pure React spans).
const CODE_TOKEN_RE =
  /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b(?:const|let|var|function|return|import|export|from|default|type|interface|class|extends|implements|async|await|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|new|typeof|keyof|in|of|def|elif|pass|with|as|lambda|yield|pub|fn|struct|enum|impl|match|mut|SELECT|FROM|WHERE|JOIN|INSERT|UPDATE|DELETE|CREATE|TABLE|true|false|null|undefined|None|True|False)\b)|(\b(?:Promise|Array|Record|Map|Set|ReactNode|JSX|string|number|boolean|void|any|unknown|Error|Date|RegExp|HTMLElement)\b)|(\b\d+(?:\.\d+)?\b)/g;

const HIGHLIGHT_LANGS = new Set([
  'ts', 'tsx', 'typescript', 'js', 'jsx', 'javascript', 'py', 'python', 'json',
  'bash', 'sh', 'shell', 'powershell', 'ps1', 'css', 'yaml', 'yml', 'sql', 'rs', 'rust', 'go',
]);

function highlightCode(text: string, lang: string): ReactNode {
  if (lang === 'diff' || lang === 'patch') {
    const lines = text.split('\n');
    return lines.map((line, index) => {
      const cls = line.startsWith('@@')
        ? 'md-diff-line is-hunk'
        : line.startsWith('+') && !line.startsWith('+++')
          ? 'md-diff-line is-add'
          : line.startsWith('-') && !line.startsWith('---')
            ? 'md-diff-line is-del'
            : 'md-diff-line';
      return (
        <span key={index} className={cls}>
          {line}
          {index < lines.length - 1 ? '\n' : ''}
        </span>
      );
    });
  }

  if (!lang || !HIGHLIGHT_LANGS.has(lang) || text.length > 24000) {
    return text;
  }

  const nodes: ReactNode[] = [];
  const tokenRegex = new RegExp(CODE_TOKEN_RE.source, 'g');
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    if (match[1]) nodes.push(<span key={key++} className="md-tok-com">{token}</span>);
    else if (match[2]) nodes.push(<span key={key++} className="md-tok-str">{token}</span>);
    else if (match[3]) nodes.push(<span key={key++} className="md-tok-kw">{token}</span>);
    else if (match[4]) nodes.push(<span key={key++} className="md-tok-type">{token}</span>);
    else if (match[5]) nodes.push(<span key={key++} className="md-tok-num">{token}</span>);
    else nodes.push(token);
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const lineCount = text ? text.split('\n').length : 0;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="md-code-block" data-lang={lang || 'text'}>
      <div className="md-code-head">
        <span className="md-code-meta">
          <span className="md-lang-pill">{lang || 'code'}</span>
          <span className="md-code-lines-count">{lineCount} {lineCount === 1 ? 'line' : 'lines'}</span>
        </span>
        <button
          type="button"
          className={`md-code-copy${copied ? ' is-copied' : ''}`}
          onClick={() => void handleCopy()}
          aria-label="复制代码"
        >
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre>
        <code>{highlightCode(text, lang)}</code>
      </pre>
    </div>
  );
}

/** Recursively strips script elements, foreignObject scripts, event handler attributes and javascript: hrefs from SVG. */
function sanitizeSvgElement(root: Element): Element {
  const blockedTags = new Set(['script', 'iframe', 'object', 'embed']);
  const walk = (el: Element) => {
    const children = Array.from(el.children);
    for (const child of children) {
      if (blockedTags.has(child.tagName.toLowerCase())) {
        child.remove();
        continue;
      }
      walk(child);
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || ((name === 'href' || name === 'xlink:href') && val.startsWith('javascript:'))) {
        el.removeAttribute(attr.name);
      }
    }
  };
  walk(root);
  return root;
}

function MermaidBlock({ code }: { code: string }) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const stageRef = useRef<HTMLDivElement>(null);
  const [showSource, setShowSource] = useState(false);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (showSource || typeof window === 'undefined' || typeof DOMParser === 'undefined') return;
    let cancelled = false;
    setStatus('loading');
    setErrorMsg('');

    void (async () => {
      try {
        const mod = await import('mermaid');
        const mermaid = mod.default;
        const isDark = document.documentElement.dataset.theme === 'dark';
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: isDark ? 'dark' : 'default',
          fontFamily: 'inherit',
        });
        const renderId = `apex-mmd-${rawId}-${Date.now()}`;
        const { svg } = await mermaid.render(renderId, code);
        if (cancelled) return;
        const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
        const svgEl = doc.documentElement;
        if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg') {
          throw new Error('Mermaid SVG output invalid');
        }
        sanitizeSvgElement(svgEl);
        if (stageRef.current) {
          stageRef.current.replaceChildren(document.importNode(svgEl, true));
        }
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : 'Mermaid 图表渲染失败');
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [code, rawId, showSource]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  }

  return (
    <div className="md-mermaid-card" data-mermaid="true">
      <div className="md-mermaid-head">
        <span className="md-code-meta">
          <span className="md-lang-pill">mermaid</span>
          <span>架构 / 流程图</span>
        </span>
        <span className="md-mermaid-actions">
          <button
            type="button"
            className="md-code-copy"
            onClick={() => setShowSource(value => !value)}
          >
            {showSource ? '查看图表' : '查看源码'}
          </button>
          <button type="button" className={`md-code-copy${copied ? ' is-copied' : ''}`} onClick={() => void handleCopy()}>
            <Icon name={copied ? 'check' : 'copy'} size={12} />
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </span>
      </div>
      {showSource ? (
        <div className="md-code-block" style={{ border: 0, borderRadius: 0 }}>
          <pre><code>{code}</code></pre>
        </div>
      ) : status === 'error' ? (
        <div className="md-mermaid-error">
          <span>Mermaid 渲染回退：{errorMsg}</span>
          <pre><code>{code}</code></pre>
        </div>
      ) : (
        <div className="md-mermaid-stage" ref={stageRef}>
          {status === 'loading' ? <span className="md-mermaid-status">Mermaid 图表渲染中…</span> : null}
        </div>
      )}
    </div>
  );
}

const CALLOUT_LABELS: Record<CalloutKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

export function MarkdownRich({ text, className = '' }: { text: string; className?: string }) {
  const blocks = parseMarkdownRich(text);
  return (
    <div className={`md-rich ${className}`.trim()}>
      {blocks.map((block, index) => {
        if (block.kind === 'heading') {
          if (block.level === 3) return <h3 key={index}>{renderInlineRich(block.text)}</h3>;
          if (block.level === 4) return <h4 key={index}>{renderInlineRich(block.text)}</h4>;
          return <h5 key={index}>{renderInlineRich(block.text)}</h5>;
        }
        if (block.kind === 'hr') return <hr key={index} />;
        if (block.kind === 'mermaid') return <MermaidBlock key={index} code={block.text} />;
        if (block.kind === 'code') return <CodeBlock key={index} lang={block.lang} text={block.text} />;
        if (block.kind === 'blockquote') {
          return (
            <blockquote key={index} className={`md-quote${block.callout ? ` is-${block.callout}` : ''}`}>
              {block.callout ? <span className="md-quote-badge">{CALLOUT_LABELS[block.callout]}</span> : null}
              <p>{renderLines(block.lines)}</p>
            </blockquote>
          );
        }
        if (block.kind === 'table') {
          return (
            <div key={index} className="md-table-wrap">
              <table className="md-table">
                <thead>
                  <tr>
                    {block.headers.map((header, cellIdx) => (
                      <th key={cellIdx} style={block.aligns[cellIdx] ? { textAlign: block.aligns[cellIdx]! } : undefined}>
                        {renderInlineRich(header)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIdx) => (
                    <tr key={rowIdx}>
                      {block.headers.map((_, cellIdx) => (
                        <td key={cellIdx} style={block.aligns[cellIdx] ? { textAlign: block.aligns[cellIdx]! } : undefined}>
                          {renderInlineRich(row[cellIdx] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.kind === 'list') {
          if (block.taskList) {
            return (
              <ul key={index} className="md-task-list">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx} className={`md-task-item${item.checked ? ' is-done' : ''}`}>
                    <input type="checkbox" checked={Boolean(item.checked)} readOnly disabled aria-label={item.checked ? '已完成' : '待完成'} />
                    <span>{renderLines(item.text.split('\n'))}</span>
                  </li>
                ))}
              </ul>
            );
          }
          const items = block.items.map((item, itemIdx) => <li key={itemIdx}>{renderLines(item.text.split('\n'))}</li>);
          return block.ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>;
        }
        return <p key={index}>{renderLines(block.lines)}</p>;
      })}
    </div>
  );
}
