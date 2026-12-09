import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import { searchVault, type VaultSearchResultItem } from '../../lib/v2-api';
import { Icon, type IconName } from '../ui';
import './CommandPalette.css';

export type PaletteFilter = 'all' | 'sessions' | 'skills' | 'surfaces' | 'actions';

export interface PaletteEntry {
  id: string;
  category: Exclude<PaletteFilter, 'all'>;
  title: string;
  subtitle?: string;
  badge?: string;
  shortcut?: string;
  icon: IconName;
  keywords?: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate?: (path: string) => void;
  onOpenQuickSetup?: () => void;
}

export const OPEN_PALETTE_EVENT = 'apex:open-palette';

export function dispatchApexEvent(name: string, detail?: unknown): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export function parseDirectDispatch(raw: string): { mode: 'route' | 'fabel' | 'grokbot' | 'muse'; prompt: string } | null {
  const trimmed = raw.trim();
  const routeMatch = /^>\s*route\s*:\s*(.+)$/i.exec(trimmed);
  if (routeMatch) return { mode: 'route', prompt: routeMatch[1].trim() };
  const fabelMatch = /^>\s*fabel\s*:\s*(.+)$/i.exec(trimmed);
  if (fabelMatch) return { mode: 'fabel', prompt: fabelMatch[1].trim() };
  const grokMatch = /^@grokbot\s+(.+)$/i.exec(trimmed);
  if (grokMatch) return { mode: 'grokbot', prompt: grokMatch[1].trim() };
  const museMatch = /^@muse\s+(.+)$/i.exec(trimmed);
  if (museMatch) return { mode: 'muse', prompt: museMatch[1].trim() };
  return null;
}

export function filterPaletteEntries(entries: PaletteEntry[], query: string, filter: PaletteFilter): PaletteEntry[] {
  const needle = query.trim().toLowerCase();
  return entries.filter(item => {
    if (filter !== 'all' && item.category !== filter) return false;
    if (!needle) return true;
    const hay = `${item.title} ${item.subtitle ?? ''} ${item.badge ?? ''} ${item.keywords ?? ''}`.toLowerCase();
    return needle.split(/\s+/).every(token => hay.includes(token));
  });
}

export default function CommandPalette({ open, onClose, onNavigate, onOpenQuickSetup }: CommandPaletteProps) {
  const { locale, toggleLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PaletteFilter>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [vaultResults, setVaultResults] = useState<VaultSearchResultItem[]>([]);
  const [searchingVault, setSearchingVault] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const nav = useCallback((path: string) => {
    if (onNavigate) onNavigate(path);
    else if (typeof window !== 'undefined') window.location.hash = path;
  }, [onNavigate]);

  const closeAndRun = useCallback((fn: () => void) => {
    onClose();
    fn();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setFilter('all');
    setSelectedIndex(0);
    setVaultResults([]);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2 || parseDirectDispatch(trimmed)) {
      setVaultResults([]);
      setSearchingVault(false);
      return;
    }
    const controller = new AbortController();
    setSearchingVault(true);
    const timer = window.setTimeout(() => {
      searchVault(trimmed, controller.signal)
        .then(res => { if (!controller.signal.aborted) setVaultResults(res.results ?? []); })
        .catch(() => { if (!controller.signal.aborted) setVaultResults([]); })
        .finally(() => { if (!controller.signal.aborted) setSearchingVault(false); });
    }, 110);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const staticEntries = useMemo<PaletteEntry[]>(() => [
    // Surfaces
    {
      id: 'surface-observatory',
      category: 'surfaces',
      title: t('切换到 观测台 (Observatory)', 'Switch to Observatory'),
      subtitle: t('多 Lab 协作光纤拓扑 · Fabel 流水线 · 上下文视图', 'Multi-lab fibre topology, Fabel pipeline & context'),
      badge: 'Surface',
      icon: 'activity',
      keywords: 'observatory topology fabel map 观测台 拓扑',
      run: () => { nav('/'); dispatchApexEvent('apex:switch-surface', { surface: 'observatory' }); },
    },
    {
      id: 'surface-diff',
      category: 'surfaces',
      title: t('切换到 Diff 评审与行内批注', 'Switch to Diff Review & Annotations'),
      subtitle: t('多文件变更审阅 · 拖拽划行批注 · 一键发往模型或跨 Lab 审计', 'Multi-file diff review, line notes & cross-lab critique'),
      badge: 'Surface',
      icon: 'review',
      keywords: 'diff git review annotate patch 差异 评审 批注',
      run: () => { nav('/'); dispatchApexEvent('apex:switch-surface', { surface: 'diff' }); },
    },
    {
      id: 'surface-terminal',
      category: 'surfaces',
      title: t('切换到 交互式工作区终端 (Terminal)', 'Switch to Workspace Terminal'),
      subtitle: t('流式输出 · OSC 7501 状态感知 · orca.yaml 快捷脚本', 'Streaming PTY output, OSC 7501 status & quick scripts'),
      badge: 'Surface',
      icon: 'terminal',
      keywords: 'terminal shell pty osc 终端 命令行',
      run: () => { nav('/'); dispatchApexEvent('apex:switch-surface', { surface: 'terminal' }); },
    },
    {
      id: 'surface-preview',
      category: 'surfaces',
      title: t('切换到 实时预览浏览器 (Live Preview)', 'Switch to Live Preview Browser'),
      subtitle: t('自动端口发现 · 响应式视口 · Design Mode 视觉反馈直通 Muse', 'Auto port discovery, responsive viewports & design notes'),
      badge: 'Surface',
      icon: 'monitor',
      keywords: 'preview browser localhost ports design mode 预览 浏览器 端口',
      run: () => { nav('/'); dispatchApexEvent('apex:switch-surface', { surface: 'preview' }); },
    },
    {
      id: 'surface-arena',
      category: 'surfaces',
      title: t('切换到 6-Lab Arena · 共享记忆 · Vault', 'Switch to 6-Lab Arena, Shared Memory & Vault'),
      subtitle: t('6 大前沿实验室状态矩阵 · SOUL.md / MEMORY.md · 会话检索', '6-Lab matrix, editable SOUL/MEMORY & Session Vault'),
      badge: 'Surface',
      icon: 'layers',
      keywords: 'arena 6-lab memory soul vault 对比 记忆 库',
      run: () => { nav('/'); dispatchApexEvent('apex:switch-surface', { surface: 'arena' }); },
    },

    // Layout Presets & Core Actions
    {
      id: 'action-new-chat',
      category: 'actions',
      title: t('新建多 Lab 聊天任务', 'New Multi-Lab Chat Mission'),
      subtitle: t('启动全新多模型协作会话', 'Start a fresh routed multi-agent mission'),
      shortcut: 'N',
      icon: 'plus',
      keywords: 'new chat mission 新建 聊天 任务',
      run: () => nav('/?new=1'),
    },
    {
      id: 'action-folder-picker',
      category: 'actions',
      title: t('绑定本机工作区 / 新建 Git Worktree', 'Bind Local Folder / New Git Worktree'),
      subtitle: t('浏览本机目录、识别 orca.yaml 并隔离分支工作树', 'Browse folders, detect orca.yaml & create isolated worktrees'),
      icon: 'folder',
      keywords: 'folder workspace worktree git bind 目录 工作区 工作树',
      run: () => { nav('/'); dispatchApexEvent('apex:open-folder-picker'); },
    },
    {
      id: 'action-quick-setup',
      category: 'actions',
      title: t('打开 10 秒快速配置 & 6-Lab 健康矩阵', 'Open Quick Setup & 6-Lab Health Matrix'),
      subtitle: t('检查 6 大实验室连通性、外观主题与配置导入', 'Inspect 6-Lab readiness, theme & orca.yaml importer'),
      icon: 'shield',
      keywords: 'setup onboarding 6-lab health matrix 快速配置 引导 健康',
      run: () => {
        if (onOpenQuickSetup) onOpenQuickSetup();
        else dispatchApexEvent('apex:open-quick-setup');
      },
    },
    {
      id: 'action-grokbot',
      category: 'actions',
      title: t('召唤 @GrokBot（实时情报与快速诊断）', 'Launch @GrokBot (Live Intelligence & Triage)'),
      subtitle: t('向 GrokBot 快速派发实时检索、排查与分析指令', 'Dispatch live research or triage directly to GrokBot'),
      badge: 'Bot',
      icon: 'activity',
      keywords: 'grokbot bot xai research 实时 情报',
      run: () => { nav('/'); dispatchApexEvent('apex:inject-prompt', { prompt: '@GrokBot ', mode: 'grokbot', targetBot: 'grokbot' }); },
    },
    {
      id: 'action-muse',
      category: 'actions',
      title: t('召唤 @Muse（创意构思与视觉设计）', 'Launch @Muse (Creative & UX Design)'),
      subtitle: t('向 Muse 派发视觉探索、交互原型与文案润色任务', 'Dispatch creative direction, UX & design critique to Muse'),
      badge: 'Bot',
      icon: 'edit',
      keywords: 'muse bot meta design creative 创意 设计',
      run: () => { nav('/'); dispatchApexEvent('apex:inject-prompt', { prompt: '@Muse ', mode: 'muse', targetBot: 'muse' }); },
    },
    {
      id: 'action-layout-code-diff',
      category: 'actions',
      title: t('布局预设：代码 + Diff 评审', 'Layout Preset: Code + Diff Review'),
      badge: 'Layout',
      icon: 'panel-right',
      keywords: 'layout preset split diff 布局 预设',
      run: () => { nav('/'); dispatchApexEvent('apex:apply-layout', { layout: 'code-diff' }); },
    },
    {
      id: 'action-layout-dev-term',
      category: 'actions',
      title: t('布局预设：开发 + 实时终端', 'Layout Preset: Dev + Live Terminal'),
      badge: 'Layout',
      icon: 'terminal',
      keywords: 'layout preset terminal dev 布局 终端',
      run: () => { nav('/'); dispatchApexEvent('apex:apply-layout', { layout: 'dev-terminal' }); },
    },
    {
      id: 'action-layout-ui-preview',
      category: 'actions',
      title: t('布局预设：UI 设计 + 实时预览', 'Layout Preset: UI Design + Live Preview'),
      badge: 'Layout',
      icon: 'monitor',
      keywords: 'layout preset ui preview 布局 预览',
      run: () => { nav('/'); dispatchApexEvent('apex:apply-layout', { layout: 'ui-preview' }); },
    },
    {
      id: 'action-layout-mission',
      category: 'actions',
      title: t('布局预设：6-Lab 指挥中心 (Mission)', 'Layout Preset: 6-Lab Mission Control'),
      badge: 'Layout',
      icon: 'layers',
      keywords: 'layout preset mission 6-lab 指挥',
      run: () => { nav('/'); dispatchApexEvent('apex:apply-layout', { layout: 'mission' }); },
    },
    {
      id: 'action-theme',
      category: 'actions',
      title: theme === 'dark' ? t('切换到浅色主题 (Porcelain Light)', 'Switch to Porcelain Light Theme') : t('切换到深色主题 (Obsidian Dark)', 'Switch to Obsidian Dark Theme'),
      subtitle: t('全局无闪烁切换高对比主题', 'Instant flicker-free high-contrast theme switch'),
      badge: theme === 'dark' ? 'Dark → Light' : 'Light → Dark',
      icon: 'monitor',
      keywords: 'theme dark light obsidian porcelain 主题 深色 浅色',
      run: () => toggleTheme(),
    },
    {
      id: 'action-locale',
      category: 'actions',
      title: locale === 'zh' ? 'Switch Language to English (EN)' : '切换界面语言为简体中文 (中)',
      subtitle: t('实时切换双语界面', 'Switch UI language immediately'),
      badge: locale === 'zh' ? '中 → EN' : 'EN → 中',
      icon: 'flag',
      keywords: 'language locale chinese english i18n 语言 中文 英文',
      run: () => toggleLocale(),
    },
    {
      id: 'action-settings',
      category: 'actions',
      title: t('打开环境与设置工作台', 'Open Environment & Settings Workspace'),
      subtitle: t('Labs & Keys · 路由与 Fabel · Bots · Skills · MCP · 外观', 'Labs & Keys, Routing & Fabel, Bots, Skills, MCP & Appearance'),
      icon: 'settings',
      keywords: 'settings environment config api keys 设置 环境 配置',
      run: () => nav('/environment'),
    },
    {
      id: 'action-history',
      category: 'actions',
      title: t('打开任务历史与评审队列', 'Open Run History & Review Queue'),
      icon: 'history',
      keywords: 'history runs archive 历史 队列',
      run: () => nav('/history'),
    },
    {
      id: 'action-new-review',
      category: 'actions',
      title: t('新建双模型评审运行', 'New Dual-Model Review Run'),
      icon: 'review',
      keywords: 'new review dual model 新建 评审',
      run: () => nav('/new'),
    },
  ], [locale, nav, onOpenQuickSetup, t, theme, toggleLocale, toggleTheme]);

  const directEntry = useMemo<PaletteEntry | null>(() => {
    const parsed = parseDirectDispatch(query);
    if (!parsed) return null;
    if (parsed.mode === 'fabel') {
      return {
        id: 'direct-fabel',
        category: 'actions',
        title: t(`Fabel 编排派发：${parsed.prompt}`, `Fabel DAG Dispatch: ${parsed.prompt}`),
        subtitle: t('注入聊天框并启用 Fabel 多阶段工作流编排', 'Inject into composer with Fabel orchestration'),
        badge: 'Fabel',
        icon: 'layers',
        run: () => { nav('/'); dispatchApexEvent('apex:inject-prompt', { prompt: parsed.prompt, mode: 'fabel' }); },
      };
    }
    if (parsed.mode === 'grokbot' || parsed.mode === 'muse') {
      const label = parsed.mode === 'grokbot' ? '@GrokBot' : '@Muse';
      return {
        id: `direct-${parsed.mode}`,
        category: 'actions',
        title: `${label}: ${parsed.prompt}`,
        subtitle: t('直发至专属 Bot 通道', 'Send directly to specialized bot channel'),
        badge: label,
        icon: 'activity',
        run: () => { nav('/'); dispatchApexEvent('apex:inject-prompt', { prompt: `${label} ${parsed.prompt}`, mode: parsed.mode, targetBot: parsed.mode }); },
      };
    }
    return {
      id: 'direct-route',
      category: 'actions',
      title: t(`6-Lab 智能路由派发：${parsed.prompt}`, `6-Lab Smart Route Dispatch: ${parsed.prompt}`),
      subtitle: t('注入聊天框并由场景路由器自动选择最优实验室组合', 'Inject into composer with automatic 6-Lab scene routing'),
      badge: 'Route',
      icon: 'arrow-right',
      run: () => { nav('/'); dispatchApexEvent('apex:inject-prompt', { prompt: parsed.prompt, mode: 'route' }); },
    };
  }, [nav, query, t]);

  const vaultEntries = useMemo<PaletteEntry[]>(() => vaultResults.map(item => ({
    id: `vault-${item.kind}-${item.id}`,
    category: item.kind === 'skill' ? 'skills' : 'sessions',
    title: item.title,
    subtitle: item.snippet,
    badge: item.kind === 'skill' ? 'Skill' : item.kind === 'message' ? t('消息', 'Message') : t('会话', 'Chat'),
    icon: item.kind === 'skill' ? 'box' : 'message',
    run: () => {
      if (item.kind === 'skill') {
        nav('/');
        dispatchApexEvent('apex:inject-prompt', { prompt: `/${item.id} `, skillId: item.id });
      } else {
        const targetId = item.chatId || item.id;
        nav(`/?chat=${encodeURIComponent(targetId)}`);
      }
    },
  })), [nav, t, vaultResults]);

  const entries = useMemo(() => {
    const filteredStatic = filterPaletteEntries(staticEntries, query, filter);
    const filteredVault = vaultEntries.filter(v => filter === 'all' || v.category === filter);
    return [
      ...(directEntry ? [directEntry] : []),
      ...filteredVault,
      ...filteredStatic,
    ];
  }, [directEntry, filter, query, staticEntries, vaultEntries]);

  useEffect(() => {
    setSelectedIndex(prev => (entries.length ? Math.min(prev, entries.length - 1) : 0));
  }, [entries.length]);

  const filters: ReadonlyArray<{ id: PaletteFilter; label: string }> = [
    { id: 'all', label: t('全部', 'All') },
    { id: 'sessions', label: t('会话', 'Sessions') },
    { id: 'skills', label: t('技能', 'Skills') },
    { id: 'surfaces', label: t('视图', 'Surfaces') },
    { id: 'actions', label: t('指令', 'Actions') },
  ];

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (entries.length) setSelectedIndex(i => (i + 1) % entries.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (entries.length) setSelectedIndex(i => (i - 1 + entries.length) % entries.length);
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const idx = filters.findIndex(f => f.id === filter);
      const next = event.shiftKey ? (idx - 1 + filters.length) % filters.length : (idx + 1) % filters.length;
      setFilter(filters[next].id);
      setSelectedIndex(0);
      return;
    }
    if (event.key === 'Enter' && entries[selectedIndex]) {
      event.preventDefault();
      closeAndRun(entries[selectedIndex].run);
    }
  };

  if (!open) return null;

  return (
    <div className="cmdp-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        className="cmdp-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('全局跳转与指令面板', 'Command & Dispatch Palette')}
        onKeyDown={handleKeyDown}
      >
        <div className="cmdp-input-row">
          <Icon name="search" size={16} className="cmdp-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="cmdp-input"
            value={query}
            onChange={event => { setQuery(event.target.value); setSelectedIndex(0); }}
            placeholder={t('跳转会话、视图、技能，或输入 > route: / > fabel: / @grokbot …', 'Jump to sessions, surfaces, skills, or type > route: / > fabel: / @grokbot …')}
            aria-label={t('搜索或派发指令', 'Search or dispatch command')}
            aria-autocomplete="list"
          />
          <kbd className="kbd">ESC</kbd>
        </div>

        <div className="cmdp-filters" role="tablist" aria-label={t('筛选分类', 'Filter categories')}>
          {filters.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={filter === item.id}
              className={`pill-tab cmdp-chip${filter === item.id ? ' is-active' : ''}`}
              onClick={() => { setFilter(item.id); setSelectedIndex(0); inputRef.current?.focus(); }}
            >
              {item.label}
            </button>
          ))}
          {searchingVault ? <span className="cmdp-searching">{t('检索 Vault…', 'Searching Vault…')}</span> : null}
        </div>

        <div className="cmdp-list" role="listbox" aria-label={t('匹配结果', 'Matching commands')}>
          {entries.length === 0 ? (
            <div className="cmdp-empty">
              {t('没有找到匹配项。试试输入 "> route: 你的任务" 直接派发。', 'No matches. Try "> route: your task" to dispatch directly.')}
            </div>
          ) : entries.map((item, idx) => {
            const selected = idx === selectedIndex;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={selected}
                data-selected={selected ? 'true' : undefined}
                className="btn-reset cmdp-item"
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => closeAndRun(item.run)}
              >
                <span className="cmdp-item-icon"><Icon name={item.icon} size={15} /></span>
                <span className="cmdp-item-text">
                  <b>{item.title}</b>
                  {item.subtitle ? <small>{item.subtitle}</small> : null}
                </span>
                {item.badge ? <span className="cmdp-badge">{item.badge}</span> : null}
                {item.shortcut ? <kbd className="kbd">{item.shortcut}</kbd> : null}
              </button>
            );
          })}
        </div>

        <div className="cmdp-foot">
          <span><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> {t('移动', 'Move')}</span>
          <span><kbd className="kbd">↵</kbd> {t('执行', 'Run')}</span>
          <span><kbd className="kbd">Tab</kbd> {t('切换分类', 'Filter')}</span>
          <span className="cmdp-foot-tip">{t('支持 > route: · > fabel: · @grokbot · @muse', 'Supports > route: · > fabel: · @grokbot · @muse')}</span>
        </div>
      </div>
    </div>
  );
}
