// Orca-inspired quiet borderless pill surface switcher + 1-click Task Layout Presets
// for the right pane of ChatWorkspace. Supports keyboard navigation (ArrowLeft/Right/Home/End).
import { useRef, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '../../../components/ui';
import { useI18n } from '../../../lib/i18n';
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
    id: 'observatory',
    icon: 'activity',
    zh: '观测台',
    en: 'Observatory',
    tipZh: '实时多 Lab 协作拓扑、决策管道与上下文窗口',
    tipEn: 'Live multi-lab topology, pipeline stages, and context windows',
  },
  {
    id: 'diff',
    icon: 'review',
    zh: '审查',
    en: 'Diff',
    tipZh: 'Git 变更与文件浏览、行级批注、跨 Lab 评审',
    tipEn: 'Git diff & file explorer, line-range review notes, cross-lab critique',
  },
  {
    id: 'terminal',
    icon: 'terminal',
    zh: '终端',
    en: 'Terminal',
    tipZh: '工作区实时流式终端、OSC 7501 状态感知与快捷脚本',
    tipEn: 'Live workspace streaming terminal, OSC 7501 status, and script chips',
  },
  {
    id: 'preview',
    icon: 'monitor',
    zh: '预览',
    en: 'Preview',
    tipZh: '本地端口自动发现、响应式视口与 Design Note 反馈',
    tipEn: 'Localhost port discovery, responsive viewports, and design feedback',
  },
  {
    id: 'arena',
    icon: 'layers',
    zh: '6-Lab',
    en: '6-Lab',
    tipZh: '6-Lab 实时矩阵对比、共享 SOUL/MEMORY 编辑与历史检索',
    tipEn: '6-Lab live arena, shared SOUL/MEMORY editor, and Session Vault search',
  },
];

export const LAYOUT_PRESETS: ReadonlyArray<{ id: LayoutPreset; zh: string; en: string }> = [
  { id: 'observatory', zh: '拓扑协作', en: 'Observatory' },
  { id: 'code-diff', zh: '代码审查', en: 'Code + Diff' },
  { id: 'terminal', zh: '开发终端', en: 'Dev + Term' },
  { id: 'preview', zh: '实时预览', en: 'UI Preview' },
  { id: 'arena', zh: '6-Lab 任务', en: '6-Lab' },
  { id: 'focus-chat', zh: '专注对话', en: 'Focus Chat' },
];

export interface WorkspaceSurfaceBarProps {
  active: WorkspaceSurface;
  onSelect(surface: WorkspaceSurface): void;
  preset: LayoutPreset;
  onPreset(preset: LayoutPreset): void;
  badges?: SurfaceBadges;
  maximised: boolean;
  onToggleMax(): void;
  onCollapse(): void;
}

export function WorkspaceSurfaceBar({
  active,
  onSelect,
  preset,
  onPreset,
  badges,
  maximised,
  onToggleMax,
  onCollapse,
}: WorkspaceSurfaceBarProps) {
  const { t } = useI18n();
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
        aria-label={t('工作台视图切换', 'Workbench Surfaces')}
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
                  aria-label={badges.terminalState === 'working' ? t('终端运行中', 'Terminal running') : t('终端等待输入', 'Terminal needs attention')}
                />
              ) : item.id === 'terminal' && badges?.terminalTabs ? (
                <span className="surface-pill-badge">{badges.terminalTabs}</span>
              ) : null}

              {item.id === 'preview' && badges?.previewPorts ? (
                <span className="surface-pill-badge">{badges.previewPorts}</span>
              ) : null}

              {item.id === 'arena' && badges?.labsReady !== undefined && badges?.labsTotal ? (
                <span className="surface-pill-badge">{badges.labsReady}/{badges.labsTotal}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="surface-bar-right">
        <select
          className="surface-preset-select"
          aria-label={t('任务布局预设', 'Task Layout Preset')}
          value={preset}
          onChange={e => onPreset(e.target.value as LayoutPreset)}
        >
          {LAYOUT_PRESETS.map(item => (
            <option key={item.id} value={item.id}>
              {t(item.zh, item.en)}
            </option>
          ))}
        </select>

        {!maximised ? (
          <button
            type="button"
            className="surface-icon-btn"
            aria-label={t('收起右侧工作台', 'Collapse right workbench')}
            title={t('收起右侧工作台', 'Collapse right workbench')}
            onClick={onCollapse}
          >
            <Icon name="panel-right" size={14} />
          </button>
        ) : null}

        <button
          type="button"
          className="surface-icon-btn"
          aria-label={maximised ? t('还原分屏', 'Restore split view') : t('最大化工作台', 'Maximize workbench')}
          title={maximised ? t('还原分屏 (Alt+A)', 'Restore split (Alt+A)') : t('最大化工作台 (Alt+A)', 'Maximize workbench (Alt+A)')}
          aria-keyshortcuts="Alt+A"
          onClick={onToggleMax}
        >
          <Icon name={maximised ? 'minimize' : 'maximize'} size={14} />
        </button>
      </div>
    </div>
  );
}
