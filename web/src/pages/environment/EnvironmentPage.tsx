// Categorized Tabbed Settings & Environment Workspace (#/environment) for ApexCluster v2.0.
// Refactors the 13-section single-scroll Settings wall into 7 calm left-nav categories while keeping
// <SettingsPanel /> mounted so unsaved edits, dirty-draft recovery, and sticky SaveBar persist across tabs.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '../../lib/api';
import { chatApi, type ChatCapabilities, type WorkspaceGrant } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import { formatDate } from '../../lib/labels';
import { useTheme, type ThemePreference } from '../../lib/theme';
import {
  detectWorkspaceConfig,
  listWorktrees,
  removeWorktree,
  type DetectedWorkspaceConfigItem,
  type WorktreeListResponse,
} from '../../lib/v2-api';
import { EmptyState, Icon, Modal, STATUS_GLYPH, type IconName, type StatusKind } from '../../components/ui';
import { dispatchApexEvent } from '../../components/palette/CommandPalette';
import { OPEN_QUICK_SETUP_EVENT } from '../../components/onboarding/QuickSetupModal';
import { Crumb } from '../../components/shell/TopBar';
import { StatusCell, StatusCells, TopBarActions, TopBarTitle } from '../../components/shell/ShellSlots';
import SettingsPanel from '../chat/SettingsPanel';
import { LiveProbe } from '../new/LiveProbe';
import {
  apiKind,
  findingCounts,
  findingsKind,
  hhmm,
  levelKind,
  levelText,
  liveKind,
  platformParts,
  PROBE_TARGETS,
  servicesKind,
  type LiveResult,
  type LiveTarget,
  type ProbeReport,
  type ProbeResponse,
} from '../new/environmentModel';
import './environment.css';

export type SettingsTabId = 'labs' | 'routing' | 'workspaces' | 'bots' | 'skills' | 'media' | 'appearance';

export interface SettingsTabMeta {
  id: SettingsTabId;
  label: string;
  labelEn: string;
  desc: string;
  descEn: string;
  icon: IconName;
}

export const SETTINGS_TABS: readonly SettingsTabMeta[] = [
  {
    id: 'labs',
    label: '实验室与密钥',
    labelEn: 'Labs & Keys',
    desc: '本机诊断、CLI 工具、API 名册与真实探测',
    descEn: 'Local diagnostics, CLI tools, API roster & live probes',
    icon: 'shield',
  },
  {
    id: 'routing',
    label: '路由与 Fabel',
    labelEn: 'Routing & Fabel',
    desc: '6-Lab 场景路由、Fabel 编排器与小模型守卫',
    descEn: '6-Lab scene routing, Fabel orchestrator & small-model guard',
    icon: 'activity',
  },
  {
    id: 'workspaces',
    label: '工作区与工作树',
    labelEn: 'Workspaces & Worktrees',
    desc: '已授权目录、Git Worktree 隔离与 orca.yaml 迁移',
    descEn: 'Authorized folders, Git worktrees & orca.yaml migration',
    icon: 'folder',
  },
  {
    id: 'bots',
    label: 'Bots (GrokBot/Muse)',
    labelEn: 'Bots (GrokBot/Muse)',
    desc: 'GrokBot / Muse 一键部署与文档 Docker 服务',
    descEn: 'GrokBot / Muse 1-click deployment & Document Worker',
    icon: 'layers',
  },
  {
    id: 'skills',
    label: '技能与 MCP',
    labelEn: 'Skills & MCP',
    desc: '内置 14 项技能目录、外部 Skill 来源与 MCP 服务器',
    descEn: 'Built-in skills catalog, external skills & MCP servers',
    icon: 'box',
  },
  {
    id: 'media',
    label: '多模态与视频',
    labelEn: 'Media Engines',
    desc: 'GPT Image 图像引擎与多厂商视频生成配置',
    descEn: 'GPT Image & multi-provider video generation engines',
    icon: 'monitor',
  },
  {
    id: 'appearance',
    label: '外观与快捷键',
    labelEn: 'Appearance & Shortcuts',
    desc: '瓷白浅色/暗夜主题、双语界面、快捷键与高级 JSON',
    descEn: 'Porcelain Light / Obsidian theme, bilingual UI, shortcuts & JSON',
    icon: 'settings',
  },
];

export const liveProbeFailure = (cause: unknown) =>
  `真实探测未完成：${cause instanceof Error && cause.message ? cause.message : '请求失败'}`;

export function LiveProbeError({ message, alertRef }: { message: string; alertRef?: RefObject<HTMLDivElement | null> }) {
  return <div className="alert bad live-error" role="alert" ref={alertRef}>
    <strong>{message}</strong>
    <p>所选目标和额度确认已清除；如需重试，请重新选择并确认。</p>
  </div>;
}

function Kpi({ value, word, kind, caption, tone }: { value: string; word: string; kind?: StatusKind; caption: string; tone?: 'wait' | 'err' }) {
  return <div className={`env-kpi${tone ? ` is-${tone}` : ''}`}>
    <b className="env-kpi-num numeral">{value}</b>
    <span className={`env-kpi-word${kind ? ` st ${kind}` : ''}`}>{kind ? <i aria-hidden="true">{STATUS_GLYPH[kind]}</i> : null}{word}</span>
    <small>{caption}</small>
  </div>;
}

function WorkspacesSettingsPanel() {
  const { t } = useI18n();
  const [workspaces, setWorkspaces] = useState<WorkspaceGrant[]>([]);
  const [worktreesByWs, setWorktreesByWs] = useState<Record<string, WorktreeListResponse>>({});
  const [configsByWs, setConfigsByWs] = useState<Record<string, DetectedWorkspaceConfigItem[]>>({});
  const [loading, setLoading] = useState(true);
  const [busyRemove, setBusyRemove] = useState<string | null>(null);

  const loadAll = useCallback((signal?: AbortSignal) => {
    setLoading(true);
    chatApi.workspaces(signal)
      .then(res => {
        if (signal?.aborted) return;
        const list = (Array.isArray(res) ? res : []).filter(w => w.active);
        setWorkspaces(list);
        for (const ws of list) {
          listWorktrees(ws.id, signal).then(wt => {
            if (!signal?.aborted) setWorktreesByWs(prev => ({ ...prev, [ws.id]: wt }));
          }).catch(() => undefined);
          detectWorkspaceConfig(ws.id, signal).then(cfg => {
            if (!signal?.aborted) setConfigsByWs(prev => ({ ...prev, [ws.id]: cfg.detected ?? [] }));
          }).catch(() => undefined);
        }
      })
      .catch(() => undefined)
      .finally(() => { if (!signal?.aborted) setLoading(false); });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadAll(controller.signal);
    const onRefresh = () => loadAll();
    window.addEventListener('workbench:capabilities-changed', onRefresh);
    return () => {
      controller.abort();
      window.removeEventListener('workbench:capabilities-changed', onRefresh);
    };
  }, [loadAll]);

  const handleRemoveWt = async (wsId: string, wtId: string) => {
    setBusyRemove(wtId);
    try {
      await removeWorktree(wsId, wtId);
      const updated = await listWorktrees(wsId);
      setWorktreesByWs(prev => ({ ...prev, [wsId]: updated }));
    } catch {
      // ignore
    } finally {
      setBusyRemove(null);
    }
  };

  return (
    <section className="panel env-ws-panel" aria-labelledby="ws-settings-title">
      <div className="env-ptitle-row">
        <div>
          <span className="eyebrow">{t('隔离开发与迁移', 'Isolated Dev & Migration')}</span>
          <h2 id="ws-settings-title">{t('已授权工作区与 Git Worktrees', 'Authorized Workspaces & Git Worktrees')}</h2>
        </div>
        <div className="row">
          <button type="button" className="btn sm" onClick={() => loadAll()} disabled={loading}>
            <Icon name="refresh" size={13} />
            {t('刷新', 'Refresh')}
          </button>
          <button type="button" className="btn sm primary" onClick={() => dispatchApexEvent('apex:open-folder-picker')}>
            <Icon name="plus" size={13} />
            {t('绑定本机目录 / Worktree', 'Bind Folder / Worktree')}
          </button>
        </div>
      </div>

      <p className="env-lead">
        {t(
          '管理所有已授权的本机仓库目录、活跃 Git Worktree，以及自动识别的 orca.yaml / apex.yaml / .cursorrules / devcontainer.json 配置。',
          'Manage authorized local repositories, isolated Git worktrees, and auto-detected orca.yaml / apex.yaml / .cursorrules / devcontainer.json configs.',
        )}
      </p>

      {loading && workspaces.length === 0 ? (
        <p className="muted" role="status">{t('正在读取工作区…', 'Loading workspaces…')}</p>
      ) : workspaces.length === 0 ? (
        <EmptyState title={t('尚未绑定工作区', 'No Authorized Workspaces')} icon="folder">
          <p>{t('点击上方「绑定本机目录 / Worktree」即可在浏览器与桌面端同步授权目录。', 'Click "Bind Folder / Worktree" above to authorize a directory in both Web and Desktop modes.')}</p>
        </EmptyState>
      ) : (
        <div className="env-ws-cards">
          {workspaces.map(ws => {
            const wtData = worktreesByWs[ws.id];
            const cfgs = configsByWs[ws.id] ?? [];
            return (
              <div key={ws.id} className="env-ws-card">
                <div className="env-ws-card-head">
                  <Icon name="folder" size={15} />
                  <b>{ws.name || ws.path}</b>
                  <span className="mono env-ws-path">{ws.path}</span>
                </div>
                {cfgs.length > 0 ? (
                  <div className="env-ws-configs">
                    {cfgs.map(cfg => (
                      <span key={`${cfg.kind}-${cfg.path}`} className="tag ok mono" title={cfg.path}>
                        {cfg.kind}
                        {Object.keys(cfg.scripts ?? {}).length > 0 ? ` (${Object.keys(cfg.scripts).length} scripts)` : ''}
                      </span>
                    ))}
                  </div>
                ) : null}
                {wtData?.supported && wtData.worktrees.length > 0 ? (
                  <ul className="env-wt-list">
                    {wtData.worktrees.map(wt => (
                      <li key={wt.id} className="env-wt-row">
                        <span className="mono env-wt-branch">{wt.branch}</span>
                        <span className="mono env-wt-path">{wt.path}</span>
                        {wt.isMain ? <span className="tag">{t('主仓', 'Main')}</span> : null}
                        {(wt.added > 0 || wt.deleted > 0) ? (
                          <span className="mono env-wt-diff">
                            <em className="is-add">+{wt.added}</em> <em className="is-del">-{wt.deleted}</em>
                          </span>
                        ) : null}
                        {!wt.isMain ? (
                          <button
                            type="button"
                            className="btn sm danger"
                            disabled={busyRemove === wt.id}
                            onClick={() => void handleRemoveWt(ws.id, wt.id)}
                          >
                            {busyRemove === wt.id ? t('移除中…', 'Removing…') : t('移除', 'Remove')}
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function AppearanceSettingsPanel() {
  const { locale, setLocale, t } = useI18n();
  const { preference, setPreference } = useTheme();

  const themes: ReadonlyArray<{ id: ThemePreference; title: string; subtitle: string }> = [
    { id: 'light', title: t('瓷白明亮 (Porcelain Light)', 'Command Deck Porcelain (Light)'), subtitle: t('默认高对比瓷白明亮指挥界面', 'Default crisp daylight porcelain theme') },
    { id: 'dark', title: t('黑曜暗夜 (Obsidian Dark)', 'Obsidian Nocturne (Dark)'), subtitle: t('可选低眩光暗色，适合夜间多 Agent 指挥', 'Optional low-glare dark chrome for night sessions') },
    { id: 'system', title: t('跟随系统 (System)', 'Follow System'), subtitle: t('随操作系统深浅色自动切换', 'Automatically follows OS color scheme') },
  ];

  const shortcuts: ReadonlyArray<{ keys: string; desc: string }> = [
    { keys: 'Ctrl / ⌘ + K', desc: t('打开全局跳转与指令派发面板（支持 > route: / > fabel: / @grokbot / @muse）', 'Open unified Jump & Dispatch Palette (> route:, > fabel:, @grokbot, @muse)') },
    { keys: 'Alt + A', desc: t('观测台全屏 FLIP 切换', 'Toggle Observatory full-screen FLIP view') },
    { keys: 'Tab / Shift+Tab', desc: t('在命令面板中切换筛选分类', 'Cycle filter chips inside Command Palette') },
    { keys: 'Esc', desc: t('关闭弹窗、命令面板或退出当前交互焦点', 'Dismiss modals, palette, or active popovers') },
  ];

  return (
    <div className="env-appearance-stack">
      <section className="panel env-group-card">
        <div className="env-ptitle">
          <span className="eyebrow">{t('视觉与语言', 'Visual & Language')}</span>
          <h2>{t('外观主题与双语切换', 'Theme & Language')}</h2>
        </div>

        <div className="env-pref-row">
          <div>
            <b>{t('色彩主题', 'Color Theme')}</b>
            <small className="muted">{t('所有文字与状态色在深浅色下均满足 WCAG ≥ 4.5:1 对比度。', 'All text & status tokens satisfy WCAG >= 4.5:1 in both themes.')}</small>
          </div>
          <div className="seg-control" role="radiogroup" aria-label={t('选择色彩主题', 'Select color theme')}>
            {themes.map(item => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={preference === item.id}
                aria-pressed={preference === item.id}
                title={item.subtitle}
                onClick={() => setPreference(item.id)}
              >
                {item.title}
              </button>
            ))}
          </div>
        </div>

        <div className="env-pref-row">
          <div>
            <b>{t('界面语言', 'Interface Language')}</b>
            <small className="muted">{t('即时切换中英文壳层与工作台导航标签。', 'Instant bilingual switching for shell & workbench UI.')}</small>
          </div>
          <div className="seg-control" role="radiogroup" aria-label={t('选择界面语言', 'Select language')}>
            <button type="button" role="radio" aria-checked={locale === 'zh'} aria-pressed={locale === 'zh'} onClick={() => setLocale('zh')}>简体中文</button>
            <button type="button" role="radio" aria-checked={locale === 'en'} aria-pressed={locale === 'en'} onClick={() => setLocale('en')}>English</button>
          </div>
        </div>
      </section>

      <section className="panel env-group-card">
        <div className="env-ptitle">
          <span className="eyebrow">{t('键盘效率', 'Keyboard Efficiency')}</span>
          <h2>{t('全局快捷键', 'Global Shortcuts')}</h2>
        </div>
        <div className="env-shortcut-list">
          {shortcuts.map(item => (
            <div key={item.keys} className="env-shortcut-row">
              <span>{item.desc}</span>
              <kbd className="kbd">{item.keys}</kbd>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export default function EnvironmentPage() {
  const { locale, t } = useI18n();
  const [activeTab, setActiveTab] = useState<SettingsTabId>('labs');
  const [report, setReport] = useState<ProbeReport | null>(null);
  const [last, setLast] = useState<{ at: string; results: LiveResult[] } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<'check' | 'live' | null>(null);
  const [running, setRunning] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [liveError, setLiveError] = useState('');
  const liveAlert = useRef<HTMLDivElement>(null);
  const [pendingLive, setPendingLive] = useState<LiveTarget[] | null>(null);
  const [capabilities, setCapabilities] = useState<ChatCapabilities | null>(null);
  const [dirty, setDirty] = useState(0);

  const readOnlyProbe = useCallback(async () => {
    setBusy('check');
    setError('');
    try {
      setReport((await api.post<ProbeResponse>('/api/probe', { live: [], confirmCost: false })).env);
    } catch (e) {
      setError(e instanceof Error ? e.message : '环境检查失败');
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => { void readOnlyProbe(); }, [readOnlyProbe]);

  useEffect(() => {
    let controller = new AbortController();
    const load = () => {
      controller.abort();
      controller = new AbortController();
      const signal = controller.signal;
      chatApi.capabilities(signal).then(value => { if (!signal.aborted) setCapabilities(value); }).catch(() => undefined);
    };
    load();
    window.addEventListener('workbench:capabilities-changed', load);
    return () => { controller.abort(); window.removeEventListener('workbench:capabilities-changed', load); };
  }, []);

  const runLive = () => {
    if (busy || !confirmed || !selected.length) return;
    setPendingLive(PROBE_TARGETS.filter(item => selected.includes(item.id)).map(({ role, effort }) => ({ role, effort })));
  };

  const confirmLive = async () => {
    if (busy || !pendingLive?.length) return;
    const live = pendingLive;
    setPendingLive(null);
    setBusy('live');
    setRunning(live.length);
    setLiveError('');
    try {
      const response = await api.post<ProbeResponse>('/api/probe', { live, confirmCost: true });
      setReport(response.env);
      setError('');
      setLast({ at: response.env.at ?? new Date().toISOString(), results: response.live });
    } catch (e) {
      setLiveError(liveProbeFailure(e));
    } finally {
      setBusy(null);
      setRunning(null);
      setSelected([]);
      setConfirmed(false);
    }
  };

  useEffect(() => { if (liveError) liveAlert.current?.scrollIntoView({ block: 'nearest' }); }, [liveError]);

  const counts = report ? findingCounts(report.findings) : null;
  const platform = report ? platformParts(report.platform) : null;
  const currentTabMeta = SETTINGS_TABS.find(item => item.id === activeTab) ?? SETTINGS_TABS[0];

  const tabStatus = (id: SettingsTabId): StatusKind | undefined => {
    if (id === 'labs') {
      if (liveError) return 'err';
      const f = findingsKind(report);
      if (f === 'err' || f === 'child') return f;
      return apiKind(capabilities?.apiConfiguration) ?? liveKind(last?.results) ?? undefined;
    }
    if (id === 'bots') return servicesKind(capabilities?.services) ?? undefined;
    return undefined;
  };

  return <div className="env-v2-page">
    <TopBarTitle><Crumb current={t('环境与设置中心', 'Environment & Settings')} /></TopBarTitle>
    <TopBarActions>
      <button type="button" className="btn ghost" onClick={() => dispatchApexEvent(OPEN_QUICK_SETUP_EVENT)}>
        <Icon name="layers" size={14} />
        {t('6-Lab 健康矩阵', '6-Lab Matrix')}
      </button>
      <button type="button" className="btn ghost" onClick={() => void readOnlyProbe()} disabled={busy !== null}>
        <Icon name="refresh" size={14} />
        {busy ? t('检查中…', 'Checking…') : t('重新读取检查', 'Re-run Check')}
      </button>
    </TopBarActions>
    <StatusCells>
      <StatusCell>{busy === 'check' ? t('正在检查…', 'Checking…') : report ? `${t('检查于', 'Checked')} ${hhmm(report.at)}` : t('尚未完成检查', 'Not checked yet')}</StatusCell>
      {dirty ? <StatusCell>{dirty} {t('项未保存更改', 'unsaved changes')}</StatusCell> : null}
    </StatusCells>

    <header className="env-v2-head">
      <div className="env-v2-title">
        <h1>{t('环境与设置工作台', 'Environment & Settings')}</h1>
        <p>{t('6-Lab 连接诊断 · Fabel 编排 · Worktree 管理 · Bots / Skills / MCP · 外观与快捷键', '6-Lab diagnostics · Fabel routing · Worktrees · Bots / Skills / MCP · Appearance & shortcuts')}</p>
      </div>
      <section className="env-kpis" aria-label={t('检查概况', 'Diagnostic summary')}>
        <Kpi value={platform?.name ?? '—'} word={platform?.release ? `${t('平台', 'Platform')} · ${platform.release}` : t('平台', 'Platform')} caption={`Node.js ${report?.node ?? '—'}`} />
        <Kpi value={counts ? String(counts.ok).padStart(2, '0') : '—'} word={t('正常', 'OK')} kind="ok" caption={t('检查项', 'Checks')} />
        <Kpi value={counts ? String(counts.warn).padStart(2, '0') : '—'} word={t('需注意', 'Warn')} kind="child" tone={counts?.warn ? 'wait' : undefined} caption={t('建议处理', 'Advisory')} />
        <Kpi value={counts ? String(counts.error).padStart(2, '0') : '—'} word={t('有问题', 'Error')} kind="err" tone={counts?.error ? 'err' : undefined} caption={report ? `${t('检查于', 'At')} ${formatDate(report.at)}` : t('等待结果', 'Pending')} />
      </section>
    </header>

    <div className="env-v2-shell">
      <nav className="env-v2-nav" role="tablist" aria-orientation="vertical" aria-label={t('设置分类', 'Settings categories')}>
        {SETTINGS_TABS.map(tab => {
          const active = tab.id === activeTab;
          const st = tabStatus(tab.id);
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`btn-reset env-v2-tab${active ? ' is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <Icon name={tab.icon} size={15} />
              <span className="env-v2-tab-label">{locale === 'en' ? tab.labelEn : tab.label}</span>
              {st ? <span className={`env-v2-tab-st st ${st}`} aria-hidden="true"><i>{STATUS_GLYPH[st]}</i></span> : null}
            </button>
          );
        })}
        {dirty > 0 ? (
          <div className="env-v2-dirty-pill" role="status">
            <span className="mono">{dirty}</span> {t('项更改待保存', 'unsaved')}
          </div>
        ) : null}
      </nav>

      <div className="env-v2-main" role="tabpanel" aria-label={locale === 'en' ? currentTabMeta.labelEn : currentTabMeta.label}>
        <div className="env-v2-tab-banner">
          <h2>{locale === 'en' ? currentTabMeta.labelEn : currentTabMeta.label}</h2>
          <p>{locale === 'en' ? currentTabMeta.descEn : currentTabMeta.desc}</p>
        </div>

        {error ? (
          <div className="alert bad env-alert" role="alert">
            <span>{error}</span>
            <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void readOnlyProbe()}>
              {t('重新读取检查', 'Retry Check')}
            </button>
          </div>
        ) : null}

        {activeTab === 'labs' ? (
          <>
            <section className="panel" id="env-findings" aria-labelledby="findings-title">
              <div className="env-ptitle"><span className="eyebrow">{t('免费 · 只读', 'Free · Read-only')}</span><h2 id="findings-title">{t('本机检查结果', 'Local Diagnostics')}</h2></div>
              <p className="env-lead">{t('页面打开时只运行本机读取检查，不调用任何模型，也不消耗额度。', 'Read-only local inspection on open — zero API calls or quota consumption.')}</p>
              <div className="alert info">{t('工作台通过 Claude Code / Codex CLI 或 API Key 调度 6 大前沿实验室；请以这里的命令行登录与 API 名册状态为准。', 'ApexCluster dispatches across 6 frontier labs via CLI subscriptions or API keys; rely on the checks & API roster below.')}</div>
              {!report ? (
                <EmptyState title={busy ? t('正在读取环境…', 'Inspecting environment…') : t('暂无检查结果', 'No findings yet')} icon="shield" role={busy ? 'status' : undefined} />
              ) : (
                <ul className="finding-list">
                  {report.findings.map(item => (
                    <li className={`finding ${item.level}`} key={item.id}>
                      <span className={`finding-glyph st ${levelKind[item.level]}`} aria-hidden="true"><i>{STATUS_GLYPH[levelKind[item.level]]}</i></span>
                      <div><strong>{item.message}</strong>{item.detail ? <small>{item.detail}</small> : null}</div>
                      <span className={`finding-level st ${levelKind[item.level]}`}>{levelText[item.level]}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="panel" id="env-tools" aria-labelledby="tools-title">
              <div className="env-ptitle"><h2 id="tools-title">{t('已安装命令行工具', 'Installed CLI Tools')}</h2></div>
              {report ? (
                <div className="table-scroll">
                  <table className="env-tools">
                    <thead><tr><th>{t('工具', 'Tool')}</th><th>{t('版本', 'Version')}</th><th>{t('路径', 'Path')}</th><th>{t('调用方式', 'Mode')}</th></tr></thead>
                    <tbody>
                      {Object.entries(report.tools).map(([name, tool]) => (
                        <tr key={name}>
                          <td><b>{name}</b></td>
                          <td className="mono">{tool.version ?? t('未读取', 'N/A')}</td>
                          <td className="mono">{tool.path ?? t('未安装', 'Not found')}</td>
                          <td>{tool.via ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted env-empty">{t('检查完成后显示。', 'Available once inspection finishes.')}</p>
              )}
            </section>
          </>
        ) : null}

        {activeTab === 'workspaces' ? <WorkspacesSettingsPanel /> : null}
        {activeTab === 'appearance' ? <AppearanceSettingsPanel /> : null}

        {/* Keep SettingsPanel mounted across all tabs so unsaved edits & sticky SaveBar survive tab switches */}
        <section className="env-settings-host" data-settings-tab={activeTab} aria-labelledby="settings-title">
          <h2 id="settings-title" className="sr-only">{t('全局设置', 'Global settings')}</h2>
          <SettingsPanel onDirtyChange={setDirty} />
        </section>

        {activeTab === 'labs' ? (
          <>
            <LiveProbe selected={selected} onSelected={setSelected} confirmed={confirmed} onConfirmed={setConfirmed} disabled={busy !== null || Boolean(pendingLive)} running={running} onRun={runLive} last={last} />
            {liveError ? <LiveProbeError message={liveError} alertRef={liveAlert} /> : null}
          </>
        ) : null}
      </div>
    </div>

    {pendingLive ? (
      <ProbeSheet
        count={pendingLive.length}
        busy={busy !== null}
        onBack={() => setPendingLive(null)}
        onConfirm={() => void confirmLive()}
      />
    ) : null}
  </div>;
}

function ProbeSheet({ count, busy, onBack, onConfirm }: { count: number; busy: boolean; onBack(): void; onConfirm(): void }) {
  const { t } = useI18n();
  const back = useRef<HTMLButtonElement>(null);
  return <Modal
    title={t('确认运行真实探测', 'Confirm Live Probe')}
    size="sm"
    className="security-chrome"
    initialFocus={back}
    onClose={onBack}
    footer={
      <>
        <button ref={back} type="button" className="btn ghost" onClick={onBack}>{t('返回', 'Cancel')}</button>
        <button type="button" className="btn danger" disabled={busy} onClick={onConfirm}>{t('确认并运行', 'Confirm & Run')}</button>
      </>
    }
  >
    <p>{t(`将真实调用 ${count} 个模型目标，会消耗订阅额度。确认继续？`, `This will call ${count} live model target(s) and consume quota. Continue?`)}</p>
  </Modal>;
}
