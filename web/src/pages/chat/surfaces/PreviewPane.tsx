// Embedded Localhost Live Preview + Auto Port Discovery + Responsive Viewports
// + "Design Note -> Claude Design / Muse" feedback capture loop.
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../../../components/ui';
import { useI18n } from '../../../lib/i18n';
import * as v2Api from '../../../lib/v2-api';
import { dispatchInjectPrompt, dispatchSwitchSurface } from './types';

export type PreviewViewport = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_META: Record<PreviewViewport, { zh: string; en: string; dim: string }> = {
  desktop: { zh: '桌面', en: 'Desktop', dim: '100%' },
  tablet: { zh: '平板', en: 'Tablet', dim: '768px' },
  mobile: { zh: '手机', en: 'Mobile', dim: '390px' },
};

/** Validates that a preview URL points strictly to a local loopback http/https origin. */
export function normalizeLocalPreviewUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^:\d+/.test(trimmed)
      ? `http://127.0.0.1${trimmed}`
      : /^\d{2,5}(\/.*)?$/.test(trimmed)
        ? `http://127.0.0.1:${trimmed}`
        : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]' && host !== '::1') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildDesignNotePrompt(args: {
  url: string;
  viewport: PreviewViewport;
  selector?: string;
  note: string;
  target: 'claudedesign' | 'muse';
}): string {
  const vpLabel = `${VIEWPORT_META[args.viewport].en} (${VIEWPORT_META[args.viewport].dim})`;
  const lines = [
    args.target === 'muse'
      ? `@muse UI/UX Design Feedback from Live Preview:`
      : `### UI / Visual Design Revision (Live Preview Feedback)`,
    `- **Preview URL**: \`${args.url || 'localhost'}\``,
    `- **Viewport**: ${vpLabel}`,
    ...(args.selector?.trim() ? [`- **Target Area / Selector**: \`${args.selector.trim()}\``] : []),
    `- **Design Note**: ${args.note.trim()}`,
    '',
    'Please refine the visual layout, spacing, typography, and component implementation to resolve this design note cleanly.',
  ];
  return lines.join('\n');
}

export interface PreviewPaneProps {
  onPortsChange?(count: number): void;
  disableLiveFetch?: boolean;
}

export function PreviewPane({ onPortsChange, disableLiveFetch = false }: PreviewPaneProps) {
  const { t } = useI18n();
  const [ports, setPorts] = useState<v2Api.WorkspacePortEntry[]>([]);
  const [loadingPorts, setLoadingPorts] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [activeUrl, setActiveUrl] = useState('');
  const [urlError, setUrlError] = useState('');
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [reloadTick, setReloadTick] = useState(0);

  // Design Note -> Claude Design / Muse state
  const [selector, setSelector] = useState('');
  const [designNote, setDesignNote] = useState('');
  const [designTarget, setDesignTarget] = useState<'claudedesign' | 'muse'>('claudedesign');
  const [sentNotice, setSentNotice] = useState('');

  const scanPorts = useCallback(
    async (signal?: AbortSignal) => {
      if (disableLiveFetch) return;
      setLoadingPorts(true);
      try {
        const res = await v2Api.listWorkspacePorts(signal);
        if (signal?.aborted) return;
        const found = res.ports ?? [];
        setPorts(found);
        onPortsChange?.(found.length);
        // Auto-select the first web dev port if nothing is loaded yet
        setActiveUrl(current => {
          if (current) return current;
          const firstWeb = found.find(p => p.kind === 'web') ?? found[0];
          if (firstWeb) {
            setUrlInput(firstWeb.url);
            return firstWeb.url;
          }
          return current;
        });
      } catch {
        /* ignore scan errors */
      } finally {
        if (!signal?.aborted) setLoadingPorts(false);
      }
    },
    [disableLiveFetch, onPortsChange],
  );

  useEffect(() => {
    const controller = new AbortController();
    void scanPorts(controller.signal);
    return () => controller.abort();
  }, [scanPorts]);

  function openUrl(raw: string) {
    const normalized = normalizeLocalPreviewUrl(raw);
    if (!normalized) {
      setUrlError(t('仅允许预览本机地址（http://localhost 或 http://127.0.0.1）', 'Only loopback preview URLs (localhost / 127.0.0.1) are allowed'));
      return;
    }
    setUrlError('');
    setUrlInput(normalized);
    setActiveUrl(normalized);
    setReloadTick(v => v + 1);
  }

  function handleSendDesignNote() {
    if (!designNote.trim()) return;
    const prompt = buildDesignNotePrompt({
      url: activeUrl || urlInput || 'http://127.0.0.1',
      viewport,
      selector,
      note: designNote,
      target: designTarget,
    });
    dispatchInjectPrompt({
      text: prompt,
      mode: designTarget === 'muse' ? 'chat' : 'route',
      target: designTarget === 'muse' ? 'muse' : 'auto',
      source: designTarget === 'muse' ? 'Design Note → @Muse' : 'Design Note → Claude Design',
    });
    setDesignNote('');
    setSelector('');
    setSentNotice(
      designTarget === 'muse'
        ? t('已将设计反馈发送至 @Muse 输入框', 'Design note injected for @Muse')
        : t('已将设计反馈注入 Claude Design 输入框', 'Design note injected for Claude Design'),
    );
    window.setTimeout(() => setSentNotice(''), 2400);
  }

  return (
    <div className="preview-pane" aria-label={t('实时预览浏览器', 'Live Localhost Preview')}>
      {/* Main toolbar: URL input + viewport switcher + actions */}
      <div className="sf-toolbar">
        <form
          className="preview-url-form"
          onSubmit={e => {
            e.preventDefault();
            openUrl(urlInput);
          }}
        >
          <input
            type="text"
            value={urlInput}
            onChange={e => setUrlInput(e.target.value)}
            placeholder="http://127.0.0.1:5173"
            aria-label={t('本地预览地址', 'Localhost preview URL')}
          />
          <button type="submit" className="sf-pill-btn">
            {t('打开', 'Go')}
          </button>
        </form>

        <div className="sf-seg" role="group" aria-label={t('响应式视口', 'Responsive viewport')}>
          {(['desktop', 'tablet', 'mobile'] as const).map(vp => (
            <button
              key={vp}
              type="button"
              aria-pressed={viewport === vp}
              onClick={() => setViewport(vp)}
              title={`${VIEWPORT_META[vp].en} (${VIEWPORT_META[vp].dim})`}
            >
              {t(VIEWPORT_META[vp].zh, VIEWPORT_META[vp].en)}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="sf-pill-btn"
          onClick={() => setReloadTick(v => v + 1)}
          disabled={!activeUrl}
          title={t('重新加载页面', 'Reload preview')}
        >
          <Icon name="refresh" size={12} />
        </button>

        {activeUrl ? (
          <a
            href={activeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="sf-pill-btn"
            style={{ textDecoration: 'none' }}
            title={t('在外部浏览器打开', 'Open in external browser')}
          >
            <Icon name="external" size={12} />
          </a>
        ) : null}
      </div>

      {/* Live discovered localhost ports strip */}
      <div className="preview-ports-strip">
        <span style={{ fontSize: 11, color: 'var(--ink-muted, var(--muted))', whiteSpace: 'nowrap' }}>
          {t('本地端口：', 'Ports:')}
        </span>
        {ports.length === 0 ? (
          <span style={{ fontSize: 11.5, color: 'var(--ink-muted, var(--muted))' }}>
            {loadingPorts
              ? t('扫描本机监听端口…', 'Scanning listening ports…')
              : t('暂未检测到开发服务器端口', 'No active dev ports detected')}
          </span>
        ) : (
          ports.map(entry => (
            <button
              key={`${entry.port}-${entry.label}`}
              type="button"
              className={`sf-pill-btn${activeUrl === entry.url ? ' is-primary' : ''}`}
              style={{ height: 22, fontSize: 11 }}
              onClick={() => openUrl(entry.url)}
              title={`${entry.label} (${entry.url})`}
            >
              <span className="mono">:{entry.port}</span>
              <span>{entry.label}</span>
            </button>
          ))
        )}
        <span className="sf-grow" />
        <button
          type="button"
          className="sf-pill-btn"
          style={{ height: 22, fontSize: 11 }}
          disabled={loadingPorts}
          onClick={() => void scanPorts()}
        >
          <Icon name="refresh" size={11} />
          {t('扫描端口', 'Scan')}
        </button>
      </div>

      {urlError ? (
        <div style={{ padding: '6px 12px', color: 'var(--git-del, var(--err))', fontSize: 12 }} role="alert">
          {urlError}
        </div>
      ) : null}

      {/* Sandboxed iframe stage */}
      <div className="preview-stage">
        {activeUrl ? (
          <div className={`preview-frame-shell vp-${viewport}`}>
            <iframe
              key={`${activeUrl}-${reloadTick}`}
              src={activeUrl}
              title={t('本地应用实时预览', 'Localhost Live Preview')}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            />
          </div>
        ) : (
          <div className="sf-empty">
            <Icon name="monitor" size={28} />
            <h3>{t('嵌入式本地实时预览', 'Embedded Localhost Preview')}</h3>
            <p>
              {t(
                '输入 http://localhost:端口 或点击上方自动发现的 Dev Server 端口，即可在桌面/平板/手机视口下实时验收页面并直接向 Claude Design / Muse 发送视觉修改意见。',
                'Enter a localhost URL or click any auto-discovered dev server port above to inspect Desktop/Tablet/Mobile viewports and send visual feedback straight to Claude Design or Muse.',
              )}
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className="sf-pill-btn is-primary"
                onClick={() => dispatchSwitchSurface('terminal')}
              >
                <Icon name="terminal" size={12} />
                {t('在终端启动 Dev Server', 'Launch Dev Server in Terminal')}
              </button>
              <button type="button" className="sf-pill-btn" onClick={() => openUrl('http://127.0.0.1:5173')}>
                http://127.0.0.1:5173
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Design Note -> Claude Design / Muse quick feedback bar */}
      <form
        className="preview-design-bar"
        onSubmit={e => {
          e.preventDefault();
          handleSendDesignNote();
        }}
      >
        <div className="preview-design-row" style={{ justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 12 }}>
            {t('Design Mode 视觉反馈', 'Design Note Capture')}
            <span className="mono" style={{ marginLeft: 8, fontWeight: 400, color: 'var(--ink-muted, var(--muted))' }}>
              {VIEWPORT_META[viewport].dim}
            </span>
          </strong>
          {sentNotice ? (
            <span style={{ fontSize: 11.5, color: 'var(--git-add, var(--ok))' }}>{sentNotice}</span>
          ) : null}
          <div className="sf-seg" role="group" aria-label={t('设计反馈目标', 'Design note target')}>
            <button
              type="button"
              aria-pressed={designTarget === 'claudedesign'}
              onClick={() => setDesignTarget('claudedesign')}
            >
              Claude Design
            </button>
            <button
              type="button"
              aria-pressed={designTarget === 'muse'}
              onClick={() => setDesignTarget('muse')}
            >
              @Muse
            </button>
          </div>
        </div>
        <div className="preview-design-row">
          <input
            type="text"
            className="preview-selector-input"
            value={selector}
            onChange={e => setSelector(e.target.value)}
            placeholder={t('区域/选择器 (可选)', 'Selector / Area (opt.)')}
            aria-label={t('元素选择器或区域', 'Element selector or area')}
          />
          <input
            type="text"
            className="preview-note-input"
            value={designNote}
            onChange={e => setDesignNote(e.target.value)}
            placeholder={t(
              '描述视觉调整意见，如：Hero 间距太紧、对比度增强、移动端按钮换行…',
              'Describe visual tweaks (spacing, contrast, typography, responsive layout)…',
            )}
            aria-label={t('视觉设计修改意见', 'Visual design feedback note')}
          />
          <button type="submit" className="sf-pill-btn is-primary" disabled={!designNote.trim()}>
            <Icon name="arrow-up" size={12} />
            {t('发送到输入框', 'Send Design Note')}
          </button>
        </div>
      </form>
    </div>
  );
}
