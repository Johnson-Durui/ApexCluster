// Tabs of the right side of the workbench, the receipt first. Arrow keys, Home and End move between them.
// The task layouts (LAYOUT_PRESETS) are in the command palette.
import { useRef, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '../../../components/ui';
import { useI18n } from '../../../lib/i18n';
import { WORDS } from '../../../components/receipt/Receipt';
import type { LayoutPreset, SurfaceBadges, WorkspaceSurface } from './types';
import './surfaces.css';

interface SurfaceDef {
  id: WorkspaceSurface;
  icon: IconName;
  zh: string;
  en: string;
  tipZh: string;
  tipEn: string;
}

export const WORKSPACE_SURFACES: ReadonlyArray<SurfaceDef> = [
  {
    id: 'receipt',
    icon: 'file',
    zh: '收据',
    en: 'Receipt',
    tipZh: '在干净的副本里跑检查，看真实的结果',
    tipEn: 'Run the checks in a clean copy and see how they really ended',
  },
  {
    id: 'diff',
    icon: 'review',
    zh: '改动',
    en: 'Changes',
    tipZh: '改了哪些文件、哪些行，可以逐行写意见',
    tipEn: 'What changed, file by file and line by line, with notes',
  },
  {
    id: 'terminal',
    icon: 'terminal',
    zh: '命令',
    en: 'Commands',
    tipZh: '在项目文件夹里运行命令，看输出',
    tipEn: 'Run commands in the project folder and read their output',
  },
  {
    id: 'preview',
    icon: 'monitor',
    zh: '预览',
    en: 'Preview',
    tipZh: '打开你在本机运行的网页，按桌面、平板和手机的尺寸看',
    tipEn: 'Look at a page that runs on this computer, in desktop, tablet and phone size',
  },
  {
    id: 'observatory',
    icon: 'activity',
    zh: '过程',
    en: 'Progress',
    tipZh: '现在谁在做什么，做到了哪一步',
    tipEn: 'Who is doing what right now, and how far they are',
  },
  {
    id: 'arena',
    icon: 'layers',
    zh: '更多',
    en: 'More',
    tipZh: '比较各家模型的回答、写给模型的备忘、搜索以前的对话',
    tipEn: 'Compare answers of several models, notes for the models, search in earlier chats',
  },
];

export const LAYOUT_PRESETS: ReadonlyArray<{ id: LayoutPreset; zh: string; en: string }> = [
  { id: 'receipt', zh: '对话和收据', en: 'Chat and receipt' },
  { id: 'code-diff', zh: '对话和改动', en: 'Chat and changes' },
  { id: 'terminal', zh: '对话和命令', en: 'Chat and commands' },
  { id: 'preview', zh: '对话和预览', en: 'Chat and preview' },
  { id: 'observatory', zh: '对话和过程', en: 'Chat and progress' },
  { id: 'focus-chat', zh: '只看对话', en: 'Chat only' },
];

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
