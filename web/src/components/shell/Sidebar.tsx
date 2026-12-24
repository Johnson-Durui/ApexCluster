// The side bar: start something, what waits for you, the pages, the project folders and the recent chats. On a phone it is
// the bar at the bottom (shell.css).
import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { api } from '../../lib/api';
import { chatApi, type ChatSummary, type WorkspaceGrant } from '../../lib/chat-api';
import { FLEET_UPDATED, fleetApi } from '../../lib/fleet-api';
import { isFixedDemoId } from '../../lib/fixed-demo';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import { getGitStatus, type GitStatusResponse } from '../../lib/v2-api';
import type { RunSummary } from '../../lib/types';
import { chatListState, parseChatHash } from '../../pages/chat/chatNavigation';
import { dispatchOpenFolderPicker, onChatPage } from '../../pages/chat/surfaces/types';
import { dispatchApexEvent, OPEN_PALETTE_EVENT } from '../palette/CommandPalette';
import { BrandMark, Icon, Modal, Status, Tag, type IconName } from '../ui';
import { setReachability } from './ShellSlots';

/** Shown beside the name; Sidebar.test.tsx compares it with package.json. */
export const VERSION = '3.0';

export type NavKey = 'chat' | 'fleet' | 'history' | 'environment';
export const NAV_ITEMS: ReadonlyArray<{ key: NavKey; label: string; labelEn: string; href: string; icon: IconName }> = [
  { key: 'chat', label: '聊天', labelEn: 'Chats', href: '#/', icon: 'message' },
  { key: 'fleet', label: '集群', labelEn: 'Fleet', href: '#/fleet', icon: 'fleet' },
  { key: 'history', label: '评审', labelEn: 'Reviews', href: '#/history', icon: 'review' },
  { key: 'environment', label: '设置', labelEn: 'Settings', href: '#/environment', icon: 'settings' },
];
const CHAT_LIMIT = 20;
/** With fewer chats than this the list is quicker to read than to filter. */
const FILTER_FROM = 7;

export function navCurrent(key: NavKey, route: string): 'page' | 'true' | undefined {
  const path = route.split('?')[0] || '/';
  if (key === 'chat') return path === '/' ? (parseChatHash(route).chatId ? 'true' : 'page') : undefined;
  if (key === 'fleet') return path === '/fleet' ? 'page' : undefined;
  if (key === 'history') return path === '/history' ? 'page' : path === '/new' || /^\/runs\/[^/]+$/.test(path) ? 'true' : undefined;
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
  return chats.filter(chat => !needle || `${chat.title} ${chat.id} ${chatListState(chat).label}`.toLowerCase().includes(needle)).slice(0, CHAT_LIMIT);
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
    {visible.length ? <ul>{visible.map(chat => ({ chat, state: chatListState(chat, locale) })).map(({ chat, state }) => <li key={chat.id}>
      <a href={`#/?chat=${encodeURIComponent(chat.id)}`} aria-current={chat.id === current ? 'page' : undefined} title={state.reason ? `${chat.title}\n${state.reason}` : chat.title} onClick={onNavigate}>
        <b>{chat.title}</b>
        <span className="side-chat-meta">
          <Status kind={state.kind} className={state.className}>{state.label}</Status>
          {isFixedDemoId(chat.id) ? <Tag tone="mock">{t('▷ 演示', '▷ example')}</Tag> : null}
        </span>
      </a>
    </li>)}</ul> : null}
    {error ? <div className="side-error" role="alert"><span>{error}</span><button type="button" className="btn sm" onClick={onRetry}>{t('重试', 'Retry')}</button></div> : null}
    {showLoading ? <p className="side-note" role="status">{t('正在读取记录…', 'Loading…')}</p>
      : empty ? <p className="side-note">{query.trim() ? t('没有匹配的聊天', 'No matching chats') : t('你的聊天会保存在这里。', 'Your chats are kept here.')}</p> : null}
  </div>;
}

function ChatSearch({ value, onChange, inputRef }: { value: string; onChange(value: string): void; inputRef?: Ref<HTMLInputElement> }) {
  const { t } = useI18n();
  return <label className="side-search">
    <input ref={inputRef} type="search" aria-label={t('搜索聊天', 'Search chats')} placeholder={t('找一段聊天…', 'Find a chat…')} value={value} onChange={event => onChange(event.target.value)} />
  </label>;
}

export default function Sidebar({ route }: { route: string }) {
  const { locale, toggleLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [fleetTickets, setFleetTickets] = useState(0);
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
    window.addEventListener(FLEET_UPDATED, updated);
    return () => {
      window.removeEventListener('workbench:run-created', created);
      window.removeEventListener('workbench:chat-created', created);
      window.removeEventListener('workbench:chat-updated', updated);
      window.removeEventListener('workbench:capabilities-changed', created);
      window.removeEventListener(FLEET_UPDATED, updated);
      if (updateTimer !== undefined) window.clearTimeout(updateTimer);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const live = () => !controller.signal.aborted;
    setLoading(true);
    chatApi.list(controller.signal)
      .then(value => { if (!live()) return; setChats(value); setError(''); setReachability('ok'); })
      .catch(cause => { if (!live()) return; setError(cause instanceof Error && cause.message ? cause.message : t('聊天记录读不出来', 'The chats could not be read')); setReachability('offline'); })
      .finally(() => { if (live()) setLoading(false); });
    api.get<RunSummary[]>('/api/runs', controller.signal).then(value => { if (live()) setRuns(value); }).catch(() => undefined);
    fleetApi.summary(controller.signal).then(value => { if (live()) setFleetTickets(value.tickets); }).catch(() => undefined);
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
  }, [route, revision, t]);

  // The last event of a turn arrives a moment before the server has closed the turn. Look again while something is
  // running, so that a finished chat does not stay "Running" in the list.
  useEffect(() => {
    if (!chats.some(chat => chat.status === 'running' || chat.status === 'queued')) return;
    const timer = window.setTimeout(() => { chatApi.list().then(setChats).catch(() => undefined); }, 4_000);
    return () => window.clearTimeout(timer);
  }, [chats]);

  const counts = useMemo(() => waitingCounts(chats, runs), [chats, runs]);
  const firstWaitingChat = useMemo(() => chats.find(c => c.status === 'waiting_user'), [chats]);
  const retry = () => setRevision(value => value + 1);
  const listProps = { chats, route, query, loading, error, onRetry: retry };
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

  return <aside className="app-side" aria-label={t('工作区', 'Workspace')}>
    <div className="side-brand"><BrandMark size={22} /><b>ApexCluster</b><small>{VERSION}</small></div>

    <a className="btn primary side-new" href="#/?new=1"><Icon name="plus" size={15} /><span>{t('新聊天', 'New chat')}</span></a>
    <button type="button" className="btn-reset side-find" onClick={() => dispatchApexEvent(OPEN_PALETTE_EVENT)}>
      <Icon name="search" size={15} /><span>{t('搜索', 'Search')}</span><kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
    </button>

    {counts.chat > 0 && firstWaitingChat ? (
      <a
        href={`#/?chat=${encodeURIComponent(firstWaitingChat.id)}`}
        className="side-needs-you"
        title={firstWaitingChat.title}
      >
        <span className="side-needs-dot" aria-hidden="true" />
        <span className="side-needs-text">
          <b>{t('等你回答', 'Waiting for you')}</b>
          <small>{firstWaitingChat.title}</small>
        </span>
        <span className="side-needs-badge mono">{counts.chat}</span>
      </a>
    ) : null}

    <SidebarNav route={route} counts={{ ...counts, fleet: fleetTickets }} />

    <section className="side-workspaces" aria-label={t('项目', 'Projects')}>
      <div className="side-sec-head">
        <span>{t('项目', 'Projects')}</span>
        <button type="button" className="icon-btn side-mini-btn" aria-label={t('加一个项目文件夹', 'Add a project folder')} title={t('加一个项目文件夹', 'Add a project folder')} onClick={() => onChatPage(dispatchOpenFolderPicker)}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      {workspaces.length ? <ul>{workspaces.slice(0, 4).map(ws => {
        const git = gitByWs[ws.id];
        return <li key={ws.id}>
          <a className="side-project" href={`#/?new=1&folder=${encodeURIComponent(ws.id)}`} title={git?.isGitRepo ? `${ws.path} · ${git.branch}` : ws.path}>
            <Icon name="folder" size={15} /><span>{workspaceShortName(ws)}</span>
            {git?.isGitRepo && git.totalAdded + git.totalDeleted > 0 ? <small className="mono" aria-label={t(`${git.totalAdded} 行新增，${git.totalDeleted} 行删除`, `${git.totalAdded} lines added, ${git.totalDeleted} removed`)}>
              {git.totalAdded ? <em className="is-add">+{git.totalAdded}</em> : null}{git.totalDeleted ? <em className="is-del">−{git.totalDeleted}</em> : null}
            </small> : null}
          </a>
        </li>;
      })}</ul> : <p className="side-note">{t('还没有选过项目文件夹。', 'No project folder yet.')}</p>}
    </section>

    <button type="button" className="btn-reset side-tile" aria-haspopup="dialog" aria-expanded={recentOpen} onClick={() => setRecentOpen(true)}>
      <Icon name="history" size={16} /><span>{t('最近', 'Recent')}</span>
      {counts.chat ? <span className="side-count" aria-hidden="true">{counts.chat}</span> : null}
    </button>

    <section className="side-recent" aria-labelledby="side-recent-title">
      <div className="side-sec-head"><span id="side-recent-title">{t('最近聊天', 'Recent chats')}</span>
        <button type="button" className="icon-btn side-mini-btn" aria-label={t('刷新聊天列表', 'Refresh the chats')} title={t('刷新', 'Refresh')} disabled={loading} onClick={retry}><Icon name="refresh" size={13} /></button>
      </div>
      {chats.length >= FILTER_FROM || query ? <ChatSearch value={query} onChange={setQuery} /> : null}
      <ChatList {...listProps} />
    </section>

    <div className="side-foot">
      <button type="button" className="btn-reset" onClick={toggleTheme}>{theme === 'dark' ? t('浅色', 'Light') : t('深色', 'Dark')}</button>
      <button type="button" className="btn-reset" lang={locale === 'zh' ? 'en' : 'zh'} onClick={toggleLocale}>{locale === 'zh' ? 'English' : '中文'}</button>
    </div>

    {recentOpen ? <Modal title={t('最近聊天', 'Recent chats')} size="sm" className="side-recent-dialog" initialFocus={dialogSearch} onClose={() => setRecentOpen(false)}>
      <ChatSearch value={query} onChange={setQuery} inputRef={dialogSearch} />
      <ChatList {...listProps} onNavigate={() => setRecentOpen(false)} />
    </Modal> : null}
  </aside>;
}
