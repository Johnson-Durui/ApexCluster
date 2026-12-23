// The page that is being built, at the width of a computer, a tablet or a phone; and a line to say what should change.
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../../../components/ui';
import { useI18n, type Locale } from '../../../lib/i18n';
import * as v2Api from '../../../lib/v2-api';
import { dispatchInjectPrompt, dispatchSwitchSurface } from './types';

export type PreviewViewport = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_META: Record<PreviewViewport, { zh: string; en: string; dim: string }> = {
  desktop: { zh: '电脑', en: 'Computer', dim: '100%' },
  tablet: { zh: '平板', en: 'Tablet', dim: '768px' },
  mobile: { zh: '手机', en: 'Phone', dim: '390px' },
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

export function buildDesignNotePrompt(args: { url: string; viewport: PreviewViewport; selector?: string; note: string }, locale: Locale = 'zh'): string {
  const view = VIEWPORT_META[args.viewport], where = args.selector?.trim();
  const width = view.dim === '100%' ? '' : locale === 'en' ? `, ${view.dim} wide` : `，宽 ${view.dim}`;
  return (locale === 'en'
    ? [`Change the page ${args.url || 'on localhost'} (seen on a ${view.en.toLowerCase()}${width}):`, '', args.note.trim(), ...(where ? [`Where: ${where}`] : []), '', 'Look at the result at this width before you say it is done.']
    : [`改一下 ${args.url || '本机'} 这个网页（在${view.zh}上看${width}）：`, '', args.note.trim(), ...(where ? [`位置：${where}`] : []), '', '改完先按这个宽度看一遍，再说做完了。']).join('\n');
}

export interface PreviewPaneProps {
  onPortsChange?(count: number): void;
  disableLiveFetch?: boolean;
}

export function PreviewPane({ onPortsChange, disableLiveFetch = false }: PreviewPaneProps) {
  const { t, locale } = useI18n();
  const [ports, setPorts] = useState<v2Api.WorkspacePortEntry[]>([]);
  const [loadingPorts, setLoadingPorts] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [activeUrl, setActiveUrl] = useState('');
  const [urlError, setUrlError] = useState('');
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [reloadTick, setReloadTick] = useState(0);

  // What should change, and where
  const [selector, setSelector] = useState('');
  const [designNote, setDesignNote] = useState('');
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
    // An address from the list comes from our own server; one that was typed must be on this computer.
    const normalized = ports.some(item => item.url === raw) ? raw : normalizeLocalPreviewUrl(raw);
    if (!normalized) {
      setUrlError(t('这里只能打开这台电脑上的网页，例如 localhost:5173。', 'Only pages on this computer can be opened here, for example localhost:5173.'));
      return;
    }
    setUrlError('');
    setUrlInput(normalized);
    setActiveUrl(normalized);
    setReloadTick(v => v + 1);
  }

  function handleSendDesignNote() {
    if (!designNote.trim()) return;
    dispatchInjectPrompt({
      text: buildDesignNotePrompt({ url: activeUrl || urlInput || 'http://127.0.0.1', viewport, selector, note: designNote }, locale),
      mode: 'route',
      source: t('看网页时写的', 'From the preview'),
    });
    setDesignNote('');
    setSelector('');
    setSentNotice(t('写进输入框了，看一眼再发。', 'It is in the message box. Read it, then send.'));
    window.setTimeout(() => setSentNotice(''), 4000);
  }

  return (
    <div className="preview-pane" aria-label={t('预览', 'Preview')}>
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
            aria-label={t('这台电脑上的网址', 'Address on this computer')}
          />
          <button type="submit" className="sf-pill-btn">
            {t('打开', 'Go')}
          </button>
        </form>

        <div className="sf-seg" role="group" aria-label={t('按多宽看', 'Width')}>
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
          title={t('重新加载', 'Reload')}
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
            title={t('在浏览器里打开', 'Open in the browser')}
          >
            <Icon name="external" size={12} />
          </a>
        ) : null}
      </div>

      {/* Live discovered localhost ports strip */}
      <div className="preview-ports-strip">
        {ports.length === 0 ? (
          <span className="sf-hint">
            {loadingPorts
              ? t('正在找这台电脑上运行着的网页…', 'Looking for pages that run on this computer…')
              : t('没有找到运行着的网页。', 'No page is running.')}
          </span>
        ) : (
          ports.map(entry => (
            <button
              key={`${entry.port}-${entry.label}`}
              type="button"
              className={`sf-pill-btn${activeUrl === entry.url ? ' is-primary' : ''}`}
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
          disabled={loadingPorts}
          onClick={() => void scanPorts()}
        >
          <Icon name="refresh" size={11} />
          {t('再找一次', 'Look again')}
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
              title={t('正在做的网页', 'The page in progress')}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            />
          </div>
        ) : (
          <div className="sf-empty">
            <Icon name="monitor" size={28} />
            <h3>{t('看看网页做成什么样', 'See the page')}</h3>
            <p>
              {t(
                '在“命令”里把网页运行起来，再在这里打开。看到要改的地方，直接写在下面。',
                'Start the page under "Commands", then open it here. Write below what should change.',
              )}
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className="sf-pill-btn is-primary"
                onClick={() => dispatchSwitchSurface('terminal')}
              >
                <Icon name="terminal" size={12} />
                {t('去运行', 'Start it')}
              </button>
              <button type="button" className="sf-pill-btn" onClick={() => openUrl('http://127.0.0.1:5173')}>
                http://127.0.0.1:5173
              </button>
            </div>
          </div>
        )}
      </div>

      {/* What should change */}
      <form
        className="preview-design-bar"
        onSubmit={e => {
          e.preventDefault();
          handleSendDesignNote();
        }}
      >
        <div className="preview-design-row">
          <input
            type="text"
            className="preview-note-input"
            value={designNote}
            onChange={e => setDesignNote(e.target.value)}
            placeholder={t(
              '哪里要改？例如：按钮在手机上换行了',
              'What should change? For example: the button wraps on a phone',
            )}
            aria-label={t('哪里要改', 'What should change')}
          />
          <input
            type="text"
            className="preview-selector-input"
            value={selector}
            onChange={e => setSelector(e.target.value)}
            placeholder={t('哪一块（可不填）', 'Which part (optional)')}
            aria-label={t('页面上的哪一块', 'Which part of the page')}
          />
          <button type="submit" className="sf-pill-btn is-primary" disabled={!designNote.trim()}>{t('写进输入框', 'Put it in the message')}</button>
          {sentNotice ? <span className="sf-hint" role="status">{sentNotice}</span> : null}
        </div>
      </form>
    </div>
  );
}
