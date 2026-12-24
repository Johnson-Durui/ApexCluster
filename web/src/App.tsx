import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { EmptyState } from './components/ui';
import Sidebar from './components/shell/Sidebar';
import TopBar from './components/shell/TopBar';
import StatusBar from './components/shell/StatusBar';
import PageBoundary from './components/shell/PageBoundary';
import CommandPalette, { OPEN_PALETTE_EVENT } from './components/palette/CommandPalette';
import QuickSetupModal, { OPEN_QUICK_SETUP_EVENT } from './components/onboarding/QuickSetupModal';
import { dismissToast, toast, Toasts } from './components/Toast';
import { ThemeProvider } from './lib/theme';
import { I18nProvider, useI18n } from './lib/i18n';
import './components/shell/shell.css';
import type { Run } from './lib/types';

const HomePage = lazy(() => import('./pages/home/HomePage'));
const ChatPage = lazy(() => import('./pages/chat/ChatPage'));
const NewPage = lazy(() => import('./pages/new/NewPage'));
const EnvironmentPage = lazy(() => import('./pages/environment/EnvironmentPage'));
const RunPage = lazy(() => import('./pages/run/RunPage'));
const FleetPage = lazy(() => import('./pages/fleet/FleetPage'));
const TracePage = import.meta.env.DEV ? lazy(() => import('./dev/trace/TracePage')) : null;
const ObservatoryPreview = import.meta.env.DEV ? lazy(() => import('./dev/observatory/ObservatoryPreview')) : null;
const ThreadPreview = import.meta.env.DEV ? lazy(() => import('./dev/thread/ThreadPreview')) : null;
const InspectorPreview = import.meta.env.DEV ? lazy(() => import('./dev/inspector/InspectorPreview')) : null;
const FleetPreview = import.meta.env.DEV ? lazy(() => import('./dev/fleet/FleetPreview')) : null;

export function navigate(path: string) { window.location.hash = path; }

type Section = 'chat' | 'fleet' | 'runs' | 'new' | 'environment' | 'run' | 'trace' | 'observatory' | 'thread' | 'inspector' | 'fleet-dev' | 'missing';
const DEV_SECTIONS: Record<string, Section> = { '/dev/trace': 'trace', '/dev/observatory': 'observatory', '/dev/thread': 'thread', '/dev/inspector': 'inspector', '/dev/fleet': 'fleet-dev' };

/** These pages fill the frame and scroll inside. */
const FULL_SCREEN: Partial<Record<Section, string>> = { run: ' is-run', chat: ' is-chat', fleet: ' is-fleet', 'fleet-dev': ' is-fleet' };

function AppContent() {
  const { t } = useI18n();
  const [route, setRoute] = useState(window.location.hash.slice(1) || '/');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickSetupOpen, setQuickSetupOpen] = useState(false);
  const main = useRef<HTMLElement>(null);
  const routePath = route.split('?')[0] || '/';
  const routeId = /^\/runs\/([A-Za-z0-9._-]+)$/.exec(routePath)?.[1];
  const section: Section = routePath === '/' ? 'chat' : routePath === '/fleet' ? 'fleet' : routePath === '/history' ? 'runs' : routePath === '/new' ? 'new' : routePath === '/environment' ? 'environment' : routeId ? 'run' : import.meta.env.DEV && DEV_SECTIONS[routePath] ? DEV_SECTIONS[routePath] : 'missing';

  useEffect(() => {
    const handle = () => setRoute(window.location.hash.slice(1) || '/');
    window.addEventListener('hashchange', handle);
    return () => window.removeEventListener('hashchange', handle);
  }, []);

  useEffect(() => { main.current?.scrollTo?.({ top: 0 }); window.scrollTo(0, 0); }, [route]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen(open => !open);
      }
    };
    const onOpenPalette = () => setPaletteOpen(true);
    const onOpenQuickSetup = () => setQuickSetupOpen(true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(OPEN_PALETTE_EVENT, onOpenPalette);
    window.addEventListener(OPEN_QUICK_SETUP_EVENT, onOpenQuickSetup);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(OPEN_PALETTE_EVENT, onOpenPalette);
      window.removeEventListener(OPEN_QUICK_SETUP_EVENT, onOpenQuickSetup);
    };
  }, []);

  const createdRun = useRef<string | null>(null);
  useEffect(() => {
    const created = (event: Event) => {
      const run = (event as CustomEvent<{ id: string; title: string }>).detail;
      createdRun.current = run.id;
      toast({ id: 'created-run', className: 'created-run-notice', sticky: true, closeLabel: t('关掉这条提示', 'Close this note'), title: t(`评审开始了：${run.title}`, `The review has started: ${run.title}`), actions: [{ label: t('打开看看', 'Open it'), href: `#/runs/${run.id}` }] });
    };
    window.addEventListener('workbench:run-created', created);
    return () => window.removeEventListener('workbench:run-created', created);
  }, [t]);
  useEffect(() => { if (createdRun.current && route === `/runs/${createdRun.current}`) { dismissToast('created-run'); createdRun.current = null; } }, [route]);

  return <div className="app" data-section={section}>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); main.current?.focus(); }}>{t('跳到主要内容', 'Skip to main content')}</a>
    <Sidebar route={route} />
    <div className="app-main">
      <TopBar route={route} />
      <main id="main-content" ref={main} tabIndex={-1} className={`app-view${FULL_SCREEN[section] ?? ''}`}>
        {/* one boundary for the whole chat section, and one for the fleet (both pages stay mounted); resetKey clears a crash on every route change */}
        <PageBoundary key={section === 'chat' || section === 'fleet' ? section : route} resetKey={route}>
          <Suspense fallback={<div role="status" className="loading">{t('正在打开…', 'Loading…')}</div>}>
            {section === 'chat' ? <ChatPage />
              : section === 'fleet' ? <FleetPage route={route} />
              : section === 'runs' ? <HomePage />
              : section === 'new' ? <NewPage onCreated={(run: Run) => navigate(`/runs/${run.id}`)} />
              : section === 'environment' ? <EnvironmentPage />
              : section === 'run' ? <RunPage key={routeId} id={routeId!} />
              : section === 'trace' && TracePage ? <TracePage />
              : section === 'observatory' && ObservatoryPreview ? <ObservatoryPreview />
              : section === 'thread' && ThreadPreview ? <ThreadPreview />
              : section === 'inspector' && InspectorPreview ? <InspectorPreview />
              : section === 'fleet-dev' && FleetPreview ? <FleetPreview />
              : <div className="page"><EmptyState title={t('这个页面不存在', 'Page not found')} icon="help"><div className="empty-actions"><a href="#/" className="btn primary">{t('回到聊天', 'Back to the chat')}</a><a href="#/history" className="btn">{t('评审', 'Reviews')}</a></div></EmptyState></div>}
          </Suspense>
        </PageBoundary>
      </main>
    </div>
    <StatusBar />
    <CommandPalette
      open={paletteOpen}
      onClose={() => setPaletteOpen(false)}
      onNavigate={navigate}
      onOpenQuickSetup={() => setQuickSetupOpen(true)}
    />
    <QuickSetupModal
      open={quickSetupOpen}
      onClose={() => setQuickSetupOpen(false)}
      onNavigate={navigate}
    />
    <Toasts />
  </div>;
}

export default function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <AppContent />
      </I18nProvider>
    </ThemeProvider>
  );
}
