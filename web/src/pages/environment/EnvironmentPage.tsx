// Settings (#/environment): seven groups at the left, one open at the right. <SettingsPanel /> stays mounted while the
// group changes, so that what was typed and not saved yet is still there.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '../../lib/api';
import { chatApi, type ChatCapabilities, type WorkspaceGrant } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import { useTheme, type ThemePreference } from '../../lib/theme';
import {
  detectWorkspaceConfig,
  listWorktrees,
  removeWorktree,
  type DetectedWorkspaceConfigItem,
  type WorktreeListResponse,
} from '../../lib/v2-api';
import { EmptyState, Icon, Modal, STATUS_GLYPH, type IconName, type StatusKind } from '../../components/ui';
import { dispatchOpenFolderPicker, dispatchOpenQuickSetup } from '../chat/surfaces/types';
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
  { id: 'labs', label: '模型', labelEn: 'Models', desc: '这台电脑上装了什么，接上了哪几家。', descEn: 'What is installed on this computer, and which vendors are connected.', icon: 'shield' },
  { id: 'routing', label: '谁来做', labelEn: 'Who works', desc: '新聊天默认交给谁。', descEn: 'Who works on a new chat unless you choose.', icon: 'activity' },
  { id: 'workspaces', label: '项目文件夹', labelEn: 'Project folders', desc: '模型只能读写这里列出的文件夹。', descEn: 'The models can read and write only the folders listed here.', icon: 'folder' },
  { id: 'bots', label: '机器人', labelEn: 'Bots', desc: 'GrokBot、Muse，和读文档的服务。', descEn: 'GrokBot, Muse, and the service that reads documents.', icon: 'layers' },
  { id: 'skills', label: '技能', labelEn: 'Skills', desc: '内置的技能、自己的技能和 MCP 服务。', descEn: 'Built-in skills, skills of your own, and MCP servers.', icon: 'box' },
  { id: 'media', label: '图片和视频', labelEn: 'Pictures and video', desc: '由哪一家来画、来拍。', descEn: 'Which vendor makes them.', icon: 'monitor' },
  { id: 'appearance', label: '外观', labelEn: 'Appearance', desc: '颜色、语言和快捷键。', descEn: 'Colours, language and keys.', icon: 'settings' },
];

export const liveProbeFailure = (cause: unknown) =>
  `没有问成：${cause instanceof Error && cause.message ? cause.message : '请求失败'}`;

export function LiveProbeError({ message, alertRef }: { message: string; alertRef?: RefObject<HTMLDivElement | null> }) {
  return <div className="alert bad live-error" role="alert" ref={alertRef}>
    <strong>{message}</strong>
    <p>刚才的选择已经清掉。要再试，请重新选一次。</p>
  </div>;
}

function WorkspacesSettingsPanel() {
  const { t } = useI18n();
  const [workspaces, setWorkspaces] = useState<WorkspaceGrant[]>([]);
  const [worktreesByWs, setWorktreesByWs] = useState<Record<string, WorktreeListResponse>>({});
  const [configsByWs, setConfigsByWs] = useState<Record<string, DetectedWorkspaceConfigItem[]>>({});
  const [loading, setLoading] = useState(true);
  const [busyRemove, setBusyRemove] = useState<string | null>(null);
  const [problem, setProblem] = useState('');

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
      setProblem('');
    } catch (cause) {
      setProblem(cause instanceof Error && cause.message ? cause.message : t('没有删掉', 'It was not removed'));
    } finally {
      setBusyRemove(null);
    }
  };

  return (
    <section className="panel env-ws-panel" aria-labelledby="ws-settings-title">
      <div className="env-ptitle-row">
        <h2 id="ws-settings-title">{t('项目文件夹', 'Project folders')}</h2>
        <div className="row">
          <button type="button" className="btn sm" onClick={() => loadAll()} disabled={loading}>
            <Icon name="refresh" size={13} />
            {t('刷新', 'Refresh')}
          </button>
          <button type="button" className="btn sm primary" onClick={dispatchOpenFolderPicker}>
            <Icon name="plus" size={13} />
            {t('加一个文件夹', 'Add a folder')}
          </button>
        </div>
      </div>

      {problem ? <p className="form-error" role="alert">{problem}</p> : null}

      {loading && workspaces.length === 0 ? (
        <p className="muted" role="status">{t('正在读取…', 'Loading…')}</p>
      ) : workspaces.length === 0 ? (
        <EmptyState title={t('还没有文件夹', 'No folder yet')} icon="folder">
          <p>{t('加一个文件夹，模型才能读和改里面的代码。', 'Add a folder, and the models can read and change the code in it.')}</p>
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
                        {Object.keys(cfg.scripts ?? {}).length > 0 ? ` · ${Object.keys(cfg.scripts).length} ${t('条命令', 'commands')}` : ''}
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
                        {wt.isMain ? <span className="tag">{t('本来的文件夹', 'The original folder')}</span> : null}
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
                            {busyRemove === wt.id ? t('正在删…', 'Removing…') : t('删掉这份副本', 'Remove this copy')}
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

  const themes: ReadonlyArray<{ id: ThemePreference; title: string }> = [
    { id: 'light', title: t('浅色', 'Light') }, { id: 'dark', title: t('深色', 'Dark') }, { id: 'system', title: t('跟随系统', 'Same as the system') },
  ];

  const shortcuts: ReadonlyArray<{ keys: string; desc: string }> = [
    { keys: 'Ctrl / ⌘ + K', desc: t('搜索聊天、文件夹和能做的事', 'Search chats, folders and things to do') },
    { keys: 'Alt + A', desc: t('在“收据”和“过程”的大图之间切换', 'Open and close the large view of what happened') },
    { keys: 'Ctrl / ⌘ + Enter', desc: t('发送', 'Send') },
    { keys: 'Esc', desc: t('关掉打开的窗口', 'Close the open window') },
  ];

  return (
    <div className="env-appearance-stack">
      <section className="panel env-group-card">
        <div className="env-ptitle"><h2>{t('颜色和语言', 'Colours and language')}</h2></div>

        <div className="env-pref-row">
          <b>{t('颜色', 'Colours')}</b>
          <div className="seg-control" role="radiogroup" aria-label={t('颜色', 'Colours')}>
            {themes.map(item => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={preference === item.id}
                aria-pressed={preference === item.id}
                onClick={() => setPreference(item.id)}
              >
                {item.title}
              </button>
            ))}
          </div>
        </div>

        <div className="env-pref-row">
          <b>{t('语言', 'Language')}</b>
          <div className="seg-control" role="radiogroup" aria-label={t('语言', 'Language')}>
            <button type="button" role="radio" aria-checked={locale === 'zh'} aria-pressed={locale === 'zh'} onClick={() => setLocale('zh')}>中文</button>
            <button type="button" role="radio" aria-checked={locale === 'en'} aria-pressed={locale === 'en'} onClick={() => setLocale('en')}>English</button>
          </div>
        </div>
      </section>

      <section className="panel env-group-card">
        <div className="env-ptitle">
          <h2>{t('快捷键', 'Keys')}</h2>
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
      setError(e instanceof Error ? e.message : t('检查没有做完', 'The check did not finish'));
    } finally {
      setBusy(null);
    }
  }, [t]);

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
    <TopBarTitle><Crumb current={t('设置', 'Settings')} /></TopBarTitle>
    <TopBarActions>
      <button type="button" className="btn ghost" onClick={dispatchOpenQuickSetup}>
        <Icon name="layers" size={14} />
        {t('接上了什么', 'What is connected')}
      </button>
      <button type="button" className="btn ghost" onClick={() => void readOnlyProbe()} disabled={busy !== null}>
        <Icon name="refresh" size={14} />
        {busy === 'check' ? t('正在检查…', 'Checking…') : t('再检查一次', 'Check again')}
      </button>
    </TopBarActions>
    <StatusCells>
      {dirty ? <StatusCell>{t(`${dirty} 处还没有存`, `${dirty} not saved yet`)}</StatusCell> : null}
    </StatusCells>

    <header className="env-v2-head">
      <h1>{t('设置', 'Settings')}</h1>
      <p role="status">{counts && report ? <>
        {counts.error ? <b className="st err">{t(`${counts.error} 项有问题`, `${counts.error} ${counts.error === 1 ? 'problem' : 'problems'}`)}</b> : null}
        {counts.warn ? <b className="st child">{t(`${counts.warn} 项要留意`, `${counts.warn} to look at`)}</b> : null}
        <span>{t(`检查了 ${report.findings.length} 项，${counts.ok} 项正常`, `${counts.ok} of ${report.findings.length} checks are fine`)}</span>
        <span>{[platform?.name, platform?.release].filter(Boolean).join(' ')}</span>
        <span>Node.js {report.node}</span>
        <span>{hhmm(report.at)}</span>
      </> : busy === 'check' ? t('正在检查这台电脑…', 'Checking this computer…') : null}</p>
    </header>

    <div className="env-v2-shell">
      <nav className="env-v2-nav" role="tablist" aria-orientation="vertical" aria-label={t('设置', 'Settings')}>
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
            {t(`${dirty} 处还没有存`, `${dirty} not saved yet`)}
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
              {t('再检查一次', 'Check again')}
            </button>
          </div>
        ) : null}

        {activeTab === 'labs' ? (
          <>
            <section className="panel" id="env-findings" aria-labelledby="findings-title">
              <div className="env-ptitle"><h2 id="findings-title">{t('这台电脑', 'This computer')}</h2></div>
              <p className="env-lead">{t('只看装了什么、登录了没有，不调用模型，不花钱。', 'Looks at what is installed and signed in. Calls no model and costs nothing.')}</p>
              {!report ? (
                <EmptyState title={busy ? t('正在检查…', 'Checking…') : t('还没有结果', 'No result yet')} icon="shield" role={busy ? 'status' : undefined} />
              ) : (
                <>
                  <Findings items={report.findings.filter(item => item.level !== 'ok')} />
                  <details className="env-fine" open={counts?.ok === report.findings.length || undefined}>
                    <summary>{t(`${counts?.ok ?? 0} 项正常`, `${counts?.ok ?? 0} are fine`)}</summary>
                    <Findings items={report.findings.filter(item => item.level === 'ok')} />
                  </details>
                </>
              )}
            </section>

            <section className="panel" id="env-tools" aria-labelledby="tools-title">
              <div className="env-ptitle"><h2 id="tools-title">{t('找到的程序', 'Programs found')}</h2></div>
              {report ? (
                <div className="table-scroll">
                  <table className="env-tools">
                    <thead><tr><th>{t('程序', 'Program')}</th><th>{t('版本', 'Version')}</th><th>{t('在哪里', 'Where')}</th><th>{t('怎么启动', 'Started by')}</th></tr></thead>
                    <tbody>
                      {Object.entries(report.tools).map(([name, tool]) => (
                        <tr key={name}>
                          <td><b>{name}</b></td>
                          <td className="mono">{tool.version ?? '—'}</td>
                          <td className="mono">{tool.path ?? t('没有装', 'Not installed')}</td>
                          <td>{tool.via ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted env-empty">{t('检查完就会显示。', 'Shown when the check is done.')}</p>
              )}
            </section>
          </>
        ) : null}

        {activeTab === 'workspaces' ? <WorkspacesSettingsPanel /> : null}
        {activeTab === 'appearance' ? <AppearanceSettingsPanel /> : null}

        {/* Keep SettingsPanel mounted across all tabs so unsaved edits & sticky SaveBar survive tab switches */}
        <section className="env-settings-host" data-settings-tab={activeTab} aria-labelledby="settings-title">
          <h2 id="settings-title" className="sr-only">{t('设置', 'Settings')}</h2>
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

function Findings({ items }: { items: ProbeReport['findings'] }) {
  return items.length ? <ul className="finding-list">{items.map(item => <li className={`finding ${item.level}`} key={item.id}>
    <span className={`finding-glyph st ${levelKind[item.level]}`} aria-hidden="true"><i>{STATUS_GLYPH[levelKind[item.level]]}</i></span>
    <div><strong>{item.message}</strong>{item.detail ? <small>{item.detail}</small> : null}</div>
    {item.level === 'ok' ? null : <span className={`finding-level st ${levelKind[item.level]}`}>{levelText[item.level]}</span>}
  </li>)}</ul> : null;
}

function ProbeSheet({ count, busy, onBack, onConfirm }: { count: number; busy: boolean; onBack(): void; onConfirm(): void }) {
  const { t } = useI18n();
  const back = useRef<HTMLButtonElement>(null);
  return <Modal
    title={t('真的问一次', 'Ask for real')}
    size="sm"
    className="security-chrome"
    initialFocus={back}
    onClose={onBack}
    footer={
      <>
        <button ref={back} type="button" className="btn ghost" onClick={onBack}>{t('返回', 'Cancel')}</button>
        <button type="button" className="btn danger" disabled={busy} onClick={onConfirm}>{t('问', 'Ask')}</button>
      </>
    }
  >
    <p>{t(`会真的向 ${count} 个模型各发一个很短的问题，算在你的额度里。`, `Sends one very short question to ${count} ${count === 1 ? 'model' : 'models'}. It counts against your plan.`)}</p>
  </Modal>;
}
