// The top bar: where you are, and what can be done here. Pages fill both sides through <TopBarTitle> and <TopBarActions>.
import { Fragment, type ReactNode } from 'react';
import { useI18n, type Locale } from '../../lib/i18n';
import { Icon } from '../ui';
import { SlotHost, useSlotClaimed } from './ShellSlots';

export interface CrumbPart { label: string; href?: string }

export function Crumb({ trail = [], current, heading = false, page = false, children }: { trail?: CrumbPart[]; current: ReactNode; heading?: boolean; /** The page has no row of its own in the side bar, so it is marked as the current one here. */ page?: boolean; children?: ReactNode }) {
  return <div className="crumb">
    {trail.map((part, index) => <Fragment key={`${part.label}-${index}`}>
      {part.href ? <a href={part.href}>{part.label}</a> : <span>{part.label}</span>}
      <span className="crumb-sep" aria-hidden="true">/</span>
    </Fragment>)}
    {heading ? <h1 className="crumb-current">{current}</h1> : <span className="crumb-current" aria-current={page ? 'page' : undefined}>{current}</span>}
    {children}
  </div>;
}

export type ConnState = 'live' | 'connecting' | 'recovering' | 'offline' | 'demo';
export const CONN_WORDS: Record<ConnState, { glyph: string; word: string; wordEn: string }> = {
  live: { glyph: '●', word: '已连接', wordEn: 'Connected' },
  connecting: { glyph: '◌', word: '正在连接', wordEn: 'Connecting' },
  recovering: { glyph: '↻', word: '正在恢复连接', wordEn: 'Reconnecting' },
  offline: { glyph: '✕', word: '服务离线', wordEn: 'Offline' },
  demo: { glyph: '▷', word: '预设的演示', wordEn: 'Prepared example' },
};

export function ConnChip({ state, active = false, className = '' }: { state: ConnState; active?: boolean; className?: string }) {
  const { t } = useI18n();
  const { glyph, word, wordEn } = CONN_WORDS[state];
  return <span className={`conn-chip is-${state} ${className}`.trim()} role="status" data-active={active && state === 'live' ? '' : undefined}>
    <i aria-hidden="true">{glyph}</i>{t(word, wordEn)}
  </span>;
}

type Fallback = { title: ReactNode; actions?: ReactNode };
const DEV_NAMES: Record<string, string> = { trace: '执行轨迹', observatory: '分工图', thread: '聊天', inspector: '明细', fleet: '集群' };

export function routeFallback(route: string, locale: Locale = 'zh'): Fallback {
  const t = (zh: string, en: string) => locale === 'en' ? en : zh;
  const [path = '/', query = ''] = route.split('?');
  const params = new URLSearchParams(query);
  const reviews = { label: t('评审', 'Reviews'), href: '#/history' };
  if (path === '/' || path === '') return { title: <Crumb current={params.get('chat') ? t('正在打开聊天…', 'Opening the chat…') : t('新聊天', 'New chat')} /> };
  if (path === '/history') return { title: <Crumb current={reviews.label} />, actions: <a className="btn primary" href="#/new"><Icon name="plus" size={15} />{t('新建评审', 'New review')}</a> };
  if (path === '/fleet') return { title: <Crumb current={t('集群', 'Fleet')} /> };
  if (path === '/new') return { title: <Crumb trail={[reviews]} current={t('新建评审', 'New review')} page />, actions: <a className="btn ghost" href="#/history">{t('取消', 'Cancel')}</a> };
  if (path === '/environment') return { title: <Crumb current={t('设置', 'Settings')} /> };
  if (/^\/runs\/[^/]+$/.test(path)) return { title: <Crumb trail={[reviews]} current={t('评审详情', 'Review')} /> };
  const dev = /^\/dev\/([a-z]+)$/.exec(path)?.[1];
  if (dev && import.meta.env.DEV && DEV_NAMES[dev]) return { title: <Crumb trail={[{ label: '开发演示' }]} current={DEV_NAMES[dev]} /> };
  return { title: <Crumb current={t('页面不存在', 'Page not found')} /> };
}

export default function TopBar({ route }: { route: string }) {
  const { t, locale } = useI18n();
  const titleClaimed = useSlotClaimed('title');
  const actionsClaimed = useSlotClaimed('actions');
  const fallback = routeFallback(route, locale);
  return <header className="app-top" aria-label={t('顶部栏', 'Top bar')}>
    <div className="top-title"><SlotHost name="title" />{titleClaimed ? null : fallback.title}</div>
    <div className="top-actions"><SlotHost name="actions" />{actionsClaimed ? null : fallback.actions}</div>
  </header>;
}
