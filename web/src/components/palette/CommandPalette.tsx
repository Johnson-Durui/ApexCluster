// Search and commands (Ctrl K): earlier chats, skills, the panes at the right and what can be done from anywhere.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import { searchVault, type VaultSearchResultItem } from '../../lib/v2-api';
import { dispatchApplyLayout, dispatchInjectPrompt, dispatchOpenFolderPicker, dispatchReceiptHook, dispatchSwitchSurface, LAYOUT_PRESETS, onChatPage, WORKSPACE_SURFACES } from '../../pages/chat/surfaces/types';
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

/** What can be typed to start at once: `> plan: …` splits the work up first, `> route: …` leaves the choice to the workbench. */
export function parseDirectDispatch(raw: string): { mode: 'route' | 'fabel' | 'grokbot' | 'muse'; prompt: string } | null {
  const trimmed = raw.trim();
  const routeMatch = /^>\s*route\s*:\s*(.+)$/i.exec(trimmed);
  if (routeMatch) return { mode: 'route', prompt: routeMatch[1].trim() };
  const fabelMatch = /^>\s*(?:fabel|plan|分工)\s*[:：]\s*(.+)$/i.exec(trimmed);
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
    { id: 'new-chat', category: 'actions', title: t('新聊天', 'New chat'), icon: 'plus', keywords: 'new chat 新建 聊天 任务', run: () => nav('/?new=1') },
    { id: 'folder', category: 'actions', title: t('选项目文件夹', 'Choose a project folder'), subtitle: t('也可以在一份单独的副本里工作（git worktree）', 'Or work in a separate copy (git worktree)'), icon: 'folder', keywords: 'folder workspace worktree git 目录 工作区 文件夹 副本', run: () => onChatPage(dispatchOpenFolderPicker) },
    { id: 'hook', category: 'actions', title: t('让 agent 每次改完都交一张收据', 'Let your agent hand in a receipt every time'), subtitle: 'Claude Code · Codex', icon: 'file', keywords: 'hook receipt claude codex 收据 自动', run: () => onChatPage(dispatchReceiptHook) },
    ...WORKSPACE_SURFACES.map((item): PaletteEntry => ({ id: `surface-${item.id}`, category: 'surfaces', title: t(item.zh, item.en), subtitle: t(item.tipZh, item.tipEn), icon: item.icon, keywords: `${item.id} ${item.zh} ${item.en}`, run: () => onChatPage(() => dispatchSwitchSurface(item.id)) })),
    { id: 'reviews', category: 'surfaces', title: t('评审', 'Reviews'), subtitle: t('几家模型各写一份方案，互相检查，再由你拍板', 'Several models each write a plan and check each other, then you decide'), icon: 'review', keywords: 'history runs review 任务历史 评审 队列', run: () => nav('/history') },
    { id: 'fleet', category: 'surfaces', title: t('集群', 'Fleet'), subtitle: t('一件大事，很多成员同时做', 'One big job, many agents at work'), icon: 'fleet', keywords: 'fleet agents crew mission 集群 任务 成员', run: () => nav('/fleet') },
    { id: 'new-review', category: 'actions', title: t('新建评审', 'New review'), icon: 'review', keywords: 'new review 新建 评审', run: () => nav('/new') },
    { id: 'settings', category: 'surfaces', title: t('设置', 'Settings'), subtitle: t('模型和密钥、命令在哪里跑、技能、外部工具', 'Models and keys, where commands run, skills, external tools'), icon: 'settings', keywords: 'settings environment config api keys 设置 环境 配置 密钥', run: () => nav('/environment') },
    { id: 'setup', category: 'actions', title: t('看看接上了什么', 'See what is connected'), icon: 'check', keywords: 'setup vendors health 快速配置 厂商 检查', run: () => { if (onOpenQuickSetup) onOpenQuickSetup(); else dispatchApexEvent('apex:open-quick-setup'); } },
    { id: 'grokbot', category: 'actions', title: '@GrokBot', subtitle: t('查最新的消息，或者帮忙排查问题', 'Looks up the latest news or helps to find a fault'), icon: 'message', keywords: 'grokbot bot xai research 实时 搜索', run: () => onChatPage(() => dispatchInjectPrompt({ text: '@GrokBot ', target: 'grokbot' })) },
    { id: 'muse', category: 'actions', title: '@Muse', subtitle: t('出设计点子，改文案', 'Ideas for design and wording'), icon: 'message', keywords: 'muse bot meta design creative 创意 设计 文案', run: () => onChatPage(() => dispatchInjectPrompt({ text: '@Muse ', target: 'muse' })) },
    ...LAYOUT_PRESETS.map((item): PaletteEntry => ({ id: `layout-${item.id}`, category: 'actions', title: t(`布局：${item.zh}`, `Layout: ${item.en}`), icon: 'panel-right', keywords: `layout 布局 ${item.id}`, run: () => onChatPage(() => dispatchApplyLayout(item.id)) })),
    { id: 'theme', category: 'actions', title: theme === 'dark' ? t('换成浅色', 'Switch to light') : t('换成深色', 'Switch to dark'), icon: 'monitor', keywords: 'theme dark light 主题 深色 浅色 外观', run: () => toggleTheme() },
    { id: 'language', category: 'actions', title: locale === 'zh' ? 'Switch to English' : '换成中文', icon: 'flag', keywords: 'language locale chinese english 语言 中文 英文', run: () => toggleLocale() },
  ], [locale, nav, onOpenQuickSetup, t, theme, toggleLocale, toggleTheme]);

  const directEntry = useMemo<PaletteEntry | null>(() => {
    const parsed = parseDirectDispatch(query);
    if (!parsed) return null;
    const common = { category: 'actions' as const, icon: 'arrow-right' as const };
    if (parsed.mode === 'fabel') return { ...common, id: 'direct-plan', title: parsed.prompt, subtitle: t('先排好分工，再开始做', 'Split the work up first, then start'), run: () => onChatPage(() => dispatchInjectPrompt({ text: parsed.prompt, mode: 'fabel' })) };
    if (parsed.mode === 'route') return { ...common, id: 'direct-route', title: parsed.prompt, subtitle: t('写进新消息，由工作台选谁来做', 'Put it into the message and let the workbench choose who does it'), run: () => onChatPage(() => dispatchInjectPrompt({ text: parsed.prompt, mode: 'route' })) };
    const target = parsed.mode, name = target === 'grokbot' ? '@GrokBot' : '@Muse';
    return { ...common, id: `direct-${target}`, title: parsed.prompt, subtitle: t(`发给 ${name}`, `Send it to ${name}`), run: () => onChatPage(() => dispatchInjectPrompt({ text: `${name} ${parsed.prompt}`, target })) };
  }, [query, t]);

  const vaultEntries = useMemo<PaletteEntry[]>(() => vaultResults.map(item => ({
    id: `vault-${item.kind}-${item.id}`,
    category: item.kind === 'skill' ? 'skills' : 'sessions',
    title: item.title,
    subtitle: item.snippet,
    badge: item.kind === 'skill' ? t('技能', 'Skill') : item.kind === 'message' ? t('消息', 'Message') : t('聊天', 'Chat'),
    icon: item.kind === 'skill' ? 'box' : 'message',
    run: () => {
      if (item.kind === 'skill') {
        onChatPage(() => dispatchInjectPrompt({ text: `/${item.id} ` }));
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
    { id: 'sessions', label: t('聊天', 'Chats') },
    { id: 'skills', label: t('技能', 'Skills') },
    { id: 'surfaces', label: t('页面', 'Pages') },
    { id: 'actions', label: t('动作', 'Actions') },
  ];

  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('[data-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [selectedIndex, entries]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // The keys that choose a word in an input method belong to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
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
        aria-label={t('搜索和动作', 'Search and actions')}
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
            placeholder={t('找聊天、技能、页面，或者要做的动作', 'Find a chat, a skill, a page or something to do')}
            aria-label={t('搜索', 'Search')}
            aria-autocomplete="list"
          />
          <kbd className="kbd">ESC</kbd>
        </div>

        <div className="cmdp-filters" role="tablist" aria-label={t('只看哪一类', 'Show only')}>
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
          {searchingVault ? <span className="cmdp-searching">{t('正在找以前的聊天…', 'Searching earlier chats…')}</span> : null}
        </div>

        <div ref={list} className="cmdp-list" role="listbox" aria-label={t('找到的', 'Found')}>
          {entries.length === 0 ? (
            <div className="cmdp-empty">
              {t('没有找到。', 'Nothing found.')}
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
          <span><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> {t('上下选', 'Move')}</span>
          <span><kbd className="kbd">↵</kbd> {t('打开', 'Open')}</span>
          <span><kbd className="kbd">Tab</kbd> {t('换一类', 'Next group')}</span>
          <span className="cmdp-foot-tip">{t('写 > 分工：要做的事，直接开始', 'Write > plan: what to do, to start at once')}</span>
        </div>
      </div>
    </div>
  );
}
