// Sidebar: Worktree-first Attention Triage Rail & Navigation for ApexCluster v2.0.
// Preserves all existing nav, accessibility, and ChatList contracts while adding unified ApexCluster branding,
// Cmd/Ctrl+K command jump button, Needs-You triage banner, Workspaces & Git branch/diff status, and bottom utility strip.
import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { api } from '../../lib/api';
import { chatApi, type ChatSummary, type WorkspaceGrant } from '../../lib/chat-api';
import { isFixedDemoId } from '../../lib/fixed-demo';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import { getGitStatus, type GitStatusResponse } from '../../lib/v2-api';
import type { RunSummary } from '../../lib/types';
import { chatStatusKind, chatStatusLabel, parseChatHash } from '../../pages/chat/chatNavigation';
import { dispatchApexEvent, OPEN_PALETTE_EVENT } from '../palette/CommandPalette';
import { OPEN_QUICK_SETUP_EVENT } from '../onboarding/QuickSetupModal';
import { BrandMark, Icon, Modal, Status, Tag, type IconName } from '../ui';
import { setReachability } from './ShellSlots';

export type NavKey = 'chat' | 'history' | 'new' | 'environment';
export const NAV_ITEMS: ReadonlyArray<{ key: NavKey; label: string; labelEn: string; href: string; icon: IconName }> = [
  { key: 'chat', label: '聊天', labelEn: 'Chat', href: '#/', icon: 'message' },
  { key: 'history', label: '任务历史', labelEn: 'History', href: '#/history', icon: 'history' },
  { key: 'new', label: '新建评审', labelEn: 'New Review', href: '#/new', icon: 'review' },
  { key: 'environment', label: '环境与连接', labelEn: 'Settings', href: '#/environment', icon: 'settings' },
];
const CHAT_LIMIT = 20;

export function navCurrent(key: NavKey, route: string): 'page' | 'true' | undefined {
  const path = route.split('?')[0] || '/';
  if (key === 'chat') return path === '/' ? (parseChatHash(route).chatId ? 'true' : 'page') : undefined;
  if (key === 'history') return path === '/history' ? 'page' : /^\/runs\/[^/]+$/.test(path) ? 'true' : undefined;
  if (key === 'new') return path === '/new' ? 'page' : undefined;
  return path === '/environment' ? 'page' : undefined;
}

export function waitingCounts(chats: ChatSummary[], runs: RunSummary[] | null) {
  return {
    chat: chats.filter(chat => chat.status === 'waiting_user').length,
    history: (runs ?? []).filter(run => run.mode !== 'mock' && run.phaseStatus === 'waiting_user' && !run.terminal).length,
  };
}

export function SidebarNav({ route, counts }: { route: string; counts: Partial<Record<NavKey, number>> }) {
  const { locale, t } = useI18n();
  return <nav className="side-nav" aria-label={t('工作区导航', 'Workspace navigation')}>
    {NAV_ITEMS.map(item => {
      const count = counts[item.key] ?? 0;
      const text = locale === 'en' ? item.labelEn : item.label;
      return <a key={item.key} href={item.href} className="side-nav-item" data-nav={item.key} aria-current={navCurrent(item.key, route)}
        aria-label={count ? (locale === 'en' ? `${text}, ${count} waiting` : `${text}，${count} 项等你处理`) : undefined}>
        <Icon name={item.icon} size={15} /><span className="side-nav-label">{text}</span>
        {count ? <span className="side-count" aria-hidden="true">{count > 99 ? '99+' : count}</span> : null}
      </a>;
    })}
  </nav>;
}

export function filterChats(chats: ChatSummary[], query: string): ChatSummary[] {
  const needle = query.trim().toLowerCase();
  return chats.filter(chat => !needle || `${chat.title} ${chat.id} ${chatStatusLabel(chat.status)}`.toLowerCase().includes(needle)).slice(0, CHAT_LIMIT);
}

function chatLabPills(chat: ChatSummary): string[] {
  const rec = chat as unknown as {
    activeLabs?: string[];
    labs?: string[];
    teamConfiguration?: { members?: Array<{ model?: string; label?: string }> };
    fabel?: boolean;
  };
  if (Array.isArray(rec.activeLabs) && rec.activeLabs.length) return rec.activeLabs.slice(0, 3);
  if (Array.isArray(rec.labs) && rec.labs.length) return rec.labs.slice(0, 3);
  if (Array.isArray(rec.teamConfiguration?.members) && rec.teamConfiguration.members.length) {
    return rec.teamConfiguration.members.map(m => (m.label || m.model || '').split(/[-/\s]/)[0]).filter(Boolean).slice(0, 3);
  }
  return [];
}

function hasFabelTag(chat: ChatSummary): boolean {
  const rec = chat as unknown as { orchestration?: string; fabelEnabled?: boolean; scene?: string };
  return Boolean(rec.fabelEnabled || rec.orchestration === 'fabel' || rec.scene === 'fabel');
}

function workspaceShortName(ws: WorkspaceGrant): string {
  if (ws.name?.trim()) return ws.name.trim();
  const clean = ws.path.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

export function ChatList({ chats, route, query, loading, error, onRetry, onNavigate }: {
  chats: ChatSummary[]; route: string; query: string; loading: boolean; error: string; onRetry(): void; onNavigate?(): void;
}) {
  const { locale, t } = useI18n();
  const visible = filterChats(chats, query);
  const current = (route.split('?')[0] || '/') === '/' ? parseChatHash(route).chatId : null;
  const showLoading = loading && !chats.length && !error;
  const empty = !visible.length && !error && !showLoading && (!loading || !!query.trim());
  return <div className="side-chats">
    {visible.length ? <ul>{visible.map(chat => {
      const labs = chatLabPills(chat);
      const isFabel = hasFabelTag(chat);
      const isWorking = chat.status === 'running' || chat.status === 'waiting_children';
      const isWaiting = chat.status === 'waiting_user';
      return <li key={chat.id}>
        <a href={`#/?chat=${encodeURIComponent(chat.id)}`} aria-current={chat.id === current ? 'page' : undefined} title={chat.title} onClick={onNavigate}>
          <span className="side-chat-head">
            <span className={`side-attn-dot${isWorking ? ' is-working' : isWaiting ? ' is-needs' : chat.status === 'completed' ? ' is-done' : ''}`} aria-hidden="true" />
            <b>{chat.title}</b>
          </span>
          <span className="side-chat-meta">
            <Status kind={chatStatusKind(chat.status)}>{chatStatusLabel(chat.status, locale)}</Status>
            {isFabel ? <span className="side-mini-pill is-fabel">Fabel</span> : null}
            {labs.map(lab => <span key={lab} className="side-mini-pill">{lab}</span>)}
            {isFixedDemoId(chat.id) ? <Tag tone="mock">▷ 演示</Tag> : null}
          </span>
        </a>
      </li>;
    })}</ul> : null}
    {error ? <div className="side-error" role="alert"><span>{error}</span><button type="button" className="btn sm" onClick={onRetry}>{t('重试', 'Retry')}</button></div> : null}
    {showLoading ? <p className="side-note" role="status">{t('正在读取记录…', 'Loading sessions…')}</p>
      : empty ? <p className="side-note">{query.trim() ? t('没有匹配的聊天', 'No matching chats') : t('你的聊天会保存在这里。', 'Your missions will appear here.')}</p> : null}
  </div>;
}

function ChatSearch({ value, onChange, inputRef }: { value: string; onChange(value: string): void; inputRef?: Ref<HTMLInputElement> }) {
  const { t } = useI18n();
  return <label className="side-search"><span className="side-prompt" aria-hidden="true">&gt;</span>
    <input ref={inputRef} type="search" aria-label={t('搜索聊天', 'Search chats')} placeholder={t('筛选会话…', 'Filter sessions…')} value={value} onChange={event => onChange(event.target.value)} />
  </label>;
}

export default function Sidebar({ route }: { route: string }) {
  const { locale, toggleLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceGrant[]>([]);
  const [gitByWs, setGitByWs] = useState<Record<string, GitStatusResponse>>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [recentOpen, setRecentOpen] = useState(false);
  const dialogSearch = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let updateTimer: number | undefined;
    const created = () => setRevision(value => value + 1);
    const updated = () => {
      if (updateTimer !== undefined) return;
      updateTimer = window.setTimeout(() => { updateTimer = undefined; setRevision(value => value + 1); }, 500);
    };
    window.addEventListener('workbench:run-created', created);
    window.addEventListener('workbench:chat-created', created);
    window.addEventListener('workbench:chat-updated', updated);
    window.addEventListener('workbench:capabilities-changed', created);
    return () => {
      window.removeEventListener('workbench:run-created', created);
      window.removeEventListener('workbench:chat-created', created);
      window.removeEventListener('workbench:chat-updated', updated);
      window.removeEventListener('workbench:capabilities-changed', created);
      if (updateTimer !== undefined) window.clearTimeout(updateTimer);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const live = () => !controller.signal.aborted;
    setLoading(true);
    chatApi.list(controller.signal)
      .then(value => { if (!live()) return; setChats(value); setError(''); setReachability('ok'); })
      .catch(cause => { if (!live()) return; setError(cause instanceof Error && cause.message ? cause.message : '聊天记录读取失败'); setReachability('offline'); })
      .finally(() => { if (live()) setLoading(false); });
    api.get<RunSummary[]>('/api/runs', controller.signal).then(value => { if (live()) setRuns(value); }).catch(() => undefined);
    chatApi.workspaces(controller.signal)
      .then(res => {
        if (!live()) return;
        const list = (Array.isArray(res) ? res : []).filter(w => w.active);
        setWorkspaces(list);
        for (const ws of list.slice(0, 4)) {
          getGitStatus(ws.id, controller.signal)
            .then(st => { if (live()) setGitByWs(prev => ({ ...prev, [ws.id]: st })); })
            .catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [route, revision]);

  const counts = useMemo(() => waitingCounts(chats, runs), [chats, runs]);
  const firstWaitingChat = useMemo(() => chats.find(c => c.status === 'waiting_user'), [chats]);
  const retry = () => setRevision(value => value + 1);
  const listProps = { chats, route, query, loading, error, onRetry: retry };
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

  return <aside className="app-side" aria-label={t('工作区', 'Workspace')}>
    <div className="side-brand">
      <BrandMark size={24} />
      <b>ApexCluster</b>
      <small>v2.0</small>
    </div>

    <div className="side-top-actions">
      <button
        type="button"
        className="btn-reset side-cmd-trigger"
        onClick={() => dispatchApexEvent(OPEN_PALETTE_EVENT)}
        aria-label={t('打开全局跳转与指令面板', 'Open command palette')}
      >
        <Icon name="search" size={14} />
        <span>{t('跳转或派发…', 'Jump or Dispatch…')}</span>
        <kbd className="kbd">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      <a className="btn primary side-new" href="#/?new=1">
        <Icon name="plus" size={15} /><span>{t('新聊天', 'New Mission')}</span>
      </a>
    </div>

    {counts.chat > 0 && firstWaitingChat ? (
      <a
        href={`#/?chat=${encodeURIComponent(firstWaitingChat.id)}`}
        className="side-needs-you"
        title={firstWaitingChat.title}
      >
        <span className="side-needs-dot" aria-hidden="true" />
        <span className="side-needs-text">
          <b>{t('等你处理', 'Needs You')}</b>
          <small>{firstWaitingChat.title}</small>
        </span>
        <span className="side-needs-badge mono">{counts.chat}</span>
      </a>
    ) : null}

    <SidebarNav route={route} counts={counts} />

    <section className="side-workspaces" aria-label={t('工作区与工作树', 'Workspaces & Worktrees')}>
      <div className="side-sec-head">
        <span>{t('工作区', 'Workspaces')}</span>
        <button
          type="button"
          className="icon-btn side-mini-btn"
          aria-label={t('绑定工作区或新建 Worktree', 'Bind workspace or create worktree')}
          title={t('绑定工作区 / Worktree', 'Bind folder / Worktree')}
          onClick={() => dispatchApexEvent('apex:open-folder-picker')}
        >
          <Icon name="plus" size={13} />
        </button>
      </div>
      {workspaces.length === 0 ? (
        <button
          type="button"
          className="btn-reset side-ws-empty"
          onClick={() => dispatchApexEvent('apex:open-folder-picker')}
        >
          <Icon name="folder" size={13} />
          <span>{t('绑定本机目录 / Worktree', 'Bind local folder / worktree')}</span>
        </button>
      ) : (
        <ul className="side-ws-list">
          {workspaces.slice(0, 4).map(ws => {
            const git = gitByWs[ws.id];
            return (
              <li key={ws.id} className="side-ws-item" title={ws.path}>
                <button
                  type="button"
                  className="btn-reset side-ws-row"
                  onClick={() => {
                    window.location.hash = '/';
                    dispatchApexEvent('apex:switch-surface', { surface: 'diff', workspaceId: ws.id });
                  }}
                >
                  <Icon name="folder" size={13} className="side-ws-icon" />
                  <span className="side-ws-name">{workspaceShortName(ws)}</span>
                  {git?.isGitRepo ? (
                    <span className="side-ws-git mono">
                      <span className="side-ws-branch">{git.branch}</span>
                      {(git.totalAdded > 0 || git.totalDeleted > 0) ? (
                        <span className="side-ws-diff">
                          {git.totalAdded > 0 ? <em className="is-add">+{git.totalAdded}</em> : null}
                          {git.totalDeleted > 0 ? <em className="is-del">-{git.totalDeleted}</em> : null}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>

    <button type="button" className="btn-reset side-tile side-recent-tile" aria-haspopup="dialog" aria-expanded={recentOpen} onClick={() => setRecentOpen(true)}>
      <Icon name="search" size={16} /><span>{t('最近聊天', 'Recent')}</span>
    </button>

    <section className="side-recent" aria-labelledby="side-recent-title">
      <div className="side-recent-head"><span id="side-recent-title">{t('活跃任务', 'Active Missions')}</span>
        <button type="button" className="icon-btn side-refresh" aria-label={t('刷新聊天列表', 'Refresh chats')} disabled={loading} onClick={retry}><Icon name="refresh" size={13} /></button>
      </div>
      <ChatSearch value={query} onChange={setQuery} />
      <ChatList {...listProps} />
    </section>

    <div className="side-foot">
      <button
        type="button"
        className="btn-reset side-foot-btn"
        onClick={() => dispatchApexEvent(OPEN_QUICK_SETUP_EVENT)}
        title={t('6-Lab 健康矩阵与快速配置', '6-Lab Health Matrix & Quick Setup')}
      >
        <Icon name="layers" size={14} />
        <span>{t('6-Lab 矩阵', '6-Lab Matrix')}</span>
      </button>
      <div className="side-foot-controls">
        <button
          type="button"
          className="icon-btn side-util-btn"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? t('切换到浅色主题', 'Switch to light theme') : t('切换到深色主题', 'Switch to dark theme')}
          title={theme === 'dark' ? t('浅色主题', 'Light theme') : t('深色主题', 'Dark theme')}
        >
          <span aria-hidden="true" className="mono">{theme === 'dark' ? '☀' : '☾'}</span>
        </button>
        <button
          type="button"
          className="icon-btn side-util-btn mono"
          onClick={toggleLocale}
          aria-label={locale === 'zh' ? 'Switch to English' : '切换到简体中文'}
          title={locale === 'zh' ? 'Switch to English' : '切换到简体中文'}
        >
          {locale === 'zh' ? 'EN' : '中'}
        </button>
      </div>
    </div>

    {recentOpen ? <Modal title={t('最近聊天', 'Recent Missions')} size="sm" className="side-recent-dialog" initialFocus={dialogSearch} onClose={() => setRecentOpen(false)}>
      <ChatSearch value={query} onChange={setQuery} inputRef={dialogSearch} />
      <ChatList {...listProps} onNavigate={() => setRecentOpen(false)} />
    </Modal> : null}
  </aside>;
}
