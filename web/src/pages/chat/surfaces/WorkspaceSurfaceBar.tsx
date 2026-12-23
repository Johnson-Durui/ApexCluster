// Tabs of the right side of the workbench, the receipt first. Arrow keys, Home and End move between them.
// The task layouts (LAYOUT_PRESETS) are in the command palette.
import { useEffect, useRef, type KeyboardEvent } from 'react';
import { Icon } from '../../../components/ui';
import { useI18n } from '../../../lib/i18n';
import { WORDS } from '../../../components/receipt/Receipt';
import { WORKSPACE_SURFACES, type SurfaceBadges, type WorkspaceSurface } from './types';
import './surfaces.css';

export interface WorkspaceSurfaceBarProps {
  active: WorkspaceSurface;
  onSelect(surface: WorkspaceSurface): void;
  badges?: SurfaceBadges;
  maximised: boolean;
  onToggleMax(): void;
  onCollapse(): void;
}

export function WorkspaceSurfaceBar({
  active,
  onSelect,
  badges,
  maximised,
  onToggleMax,
  onCollapse,
}: WorkspaceSurfaceBarProps) {
  const { t, locale } = useI18n();
  const w = WORDS[locale];
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // The open tab is in sight, also where the row of tabs is wider than the window.
  useEffect(() => {
    const tab = tabRefs.current[WORKSPACE_SURFACES.findIndex(item => item.id === active)];
    const row = tab?.parentElement;
    if (!tab || !row || row.scrollWidth <= row.clientWidth) return;
    const box = tab.getBoundingClientRect(), outer = row.getBoundingClientRect();
    row.scrollLeft += box.left - outer.left - (outer.width - box.width) / 2;
  }, [active]);

  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const idx = WORKSPACE_SURFACES.findIndex(item => item.id === active);
    const total = WORKSPACE_SURFACES.length;
    const next =
      event.key === 'ArrowRight'
        ? (idx + 1) % total
        : event.key === 'ArrowLeft'
          ? (idx + total - 1) % total
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? total - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    onSelect(WORKSPACE_SURFACES[next].id);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="surface-bar">
      <div
        className="surface-tabs"
        role="tablist"
        aria-label={t('右侧看什么', 'What to show on the right')}
        onKeyDown={onTabKeyDown}
      >
        {WORKSPACE_SURFACES.map((item, idx) => {
          const selected = item.id === active;
          return (
            <button
              key={item.id}
              ref={el => {
                tabRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              id={`surface-tab-${item.id}`}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              className="surface-pill"
              title={t(item.tipZh, item.tipEn)}
              onClick={() => onSelect(item.id)}
            >
              <Icon name={item.icon} size={13} />
              <span>{t(item.zh, item.en)}</span>

              {item.id === 'receipt' && badges?.receipt ? (
                <span className={`surface-pill-badge is-${badges.receipt}`}>{badges.receipt === 'running' ? w.running : w.stamp[badges.receipt]}</span>
              ) : null}

              {item.id === 'observatory' && badges?.observatoryActive ? (
                <span className="surface-pill-badge is-accent">{badges.observatoryActive}</span>
              ) : null}

              {item.id === 'diff' && (badges?.diffFiles || badges?.diffNotes) ? (
                <span className="surface-pill-badge is-add">
                  {badges.diffFiles ? `${badges.diffFiles}` : ''}
                  {badges.diffNotes ? ` · ${badges.diffNotes}✎` : ''}
                </span>
              ) : null}

              {item.id === 'terminal' && badges?.terminalState && badges.terminalState !== 'idle' ? (
                <span
                  className={`surface-status-dot is-${badges.terminalState}`}
                  aria-label={badges.terminalState === 'working' ? t('命令正在运行', 'A command is running') : t('命令在等你输入', 'A command is waiting for you')}
                />
              ) : item.id === 'terminal' && badges?.terminalTabs ? (
                <span className="surface-pill-badge">{badges.terminalTabs}</span>
              ) : null}

              {item.id === 'preview' && badges?.previewPorts ? (
                <span className="surface-pill-badge">{badges.previewPorts}</span>
              ) : null}

            </button>
          );
        })}
      </div>

      <div className="surface-bar-right">
        {!maximised ? (
          <button
            type="button"
            className="surface-icon-btn"
            aria-label={t('收起右侧', 'Hide the right side')}
            title={t('收起右侧', 'Hide the right side')}
            onClick={onCollapse}
          >
            <Icon name="panel-right" size={14} />
          </button>
        ) : null}

        <button
          type="button"
          className="surface-icon-btn"
          aria-label={maximised ? t('回到左右两栏', 'Back to two columns') : t('铺满', 'Fill the window')}
          title={maximised ? t('回到左右两栏 (Alt+A)', 'Back to two columns (Alt+A)') : t('铺满 (Alt+A)', 'Fill the window (Alt+A)')}
          aria-keyshortcuts="Alt+A"
          onClick={onToggleMax}
        >
          <Icon name={maximised ? 'minimize' : 'maximize'} size={14} />
        </button>
      </div>
    </div>
  );
}
