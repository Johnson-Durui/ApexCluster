import { useCallback, useEffect, useState } from 'react';
import { chatApi, type ChatCapabilities, type WorkspaceGrant } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import { useTheme, type ThemePreference } from '../../lib/theme';
import {
  detectWorkspaceConfig,
  getTelemetrySummary,
  type DetectedWorkspaceConfigItem,
  type TelemetryLabItem,
} from '../../lib/v2-api';
import { BrandMark, Icon, Modal } from '../ui';
import { dispatchApexEvent } from '../palette/CommandPalette';
import './QuickSetupModal.css';

export const OPEN_QUICK_SETUP_EVENT = 'apex:open-quick-setup';

export interface QuickSetupModalProps {
  open: boolean;
  onClose: () => void;
  onNavigate?: (path: string) => void;
}

interface LabDisplaySpec {
  id: string;
  name: string;
  provider: string;
  accentVar: string;
  fallbackModels: string[];
}

export const SIX_LAB_SPECS: readonly LabDisplaySpec[] = [
  { id: 'anthropic', name: 'Anthropic', provider: 'Claude Code / Opus / Sonnet', accentVar: 'var(--lab-anthropic)', fallbackModels: ['claude-opus', 'claude-sonnet', 'claudedesign'] },
  { id: 'openai', name: 'OpenAI', provider: 'Codex / Astra', accentVar: 'var(--lab-openai)', fallbackModels: ['codex', 'astra-6.2-max'] },
  { id: 'google', name: 'Google', provider: 'Gemini / Carbon / Hydrogen', accentVar: 'var(--lab-google)', fallbackModels: ['gemini-pro', 'carbon', 'hydrogen'] },
  { id: 'xai', name: 'xAI', provider: 'Grok / GrokBot', accentVar: 'var(--lab-xai)', fallbackModels: ['grok', 'grokbot'] },
  { id: 'deepseek', name: 'DeepSeek', provider: 'DeepSeek Reasoner / Coder', accentVar: 'var(--lab-deepseek)', fallbackModels: ['deepseek-r1', 'deepseek-v3'] },
  { id: 'meta', name: 'Meta / Muse', provider: 'Muse Creative & Design Bot', accentVar: 'var(--lab-meta)', fallbackModels: ['muse'] },
];

export default function QuickSetupModal({ open, onClose, onNavigate }: QuickSetupModalProps) {
  const { locale, setLocale, t } = useI18n();
  const { preference, setPreference } = useTheme();
  const [labs, setLabs] = useState<TelemetryLabItem[]>([]);
  const [capabilities, setCapabilities] = useState<ChatCapabilities | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceGrant[]>([]);
  const [selectedWsId, setSelectedWsId] = useState('');
  const [detected, setDetected] = useState<DetectedWorkspaceConfigItem[]>([]);
  const [detecting, setDetecting] = useState(false);
  const [loading, setLoading] = useState(false);

  const loadMatrix = useCallback((signal?: AbortSignal) => {
    setLoading(true);
    Promise.allSettled([
      getTelemetrySummary(signal),
      chatApi.capabilities(signal),
      chatApi.workspaces(signal),
    ]).then(([telRes, capRes, wsRes]) => {
      if (signal?.aborted) return;
      if (telRes.status === 'fulfilled') setLabs(telRes.value.labs ?? []);
      if (capRes.status === 'fulfilled') setCapabilities(capRes.value);
      if (wsRes.status === 'fulfilled') {
        const list = (Array.isArray(wsRes.value) ? wsRes.value : []).filter(w => w.active);
        setWorkspaces(list);
        if (list.length > 0) setSelectedWsId(prev => prev || list[0].id);
      }
    }).finally(() => {
      if (!signal?.aborted) setLoading(false);
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    loadMatrix(controller.signal);
    return () => controller.abort();
  }, [open, loadMatrix]);

  const runDetect = useCallback(async (wsId: string) => {
    if (!wsId) return;
    setDetecting(true);
    try {
      const res = await detectWorkspaceConfig(wsId);
      setDetected(res.detected ?? []);
    } catch {
      setDetected([]);
    } finally {
      setDetecting(false);
    }
  }, []);

  useEffect(() => {
    if (open && selectedWsId) void runDetect(selectedWsId);
  }, [open, selectedWsId, runDetect]);

  if (!open) return null;

  const nav = (path: string) => {
    onClose();
    if (onNavigate) onNavigate(path);
    else window.location.hash = path;
  };

  const mergedLabs = SIX_LAB_SPECS.map(spec => {
    const live = labs.find(item => item.id.toLowerCase().includes(spec.id) || item.provider.toLowerCase().includes(spec.id));
    return {
      ...spec,
      ready: live?.ready ?? false,
      mode: live?.mode ?? 'offline',
      models: live?.models?.length ? live.models : spec.fallbackModels,
    };
  });

  const readyCount = mergedLabs.filter(l => l.ready).length;
  const themeChoices: ReadonlyArray<{ id: ThemePreference; title: string; subtitle: string; swatch: string }> = [
    { id: 'light', title: t('瓷白明亮 (Porcelain)', 'Porcelain Light'), subtitle: t('默认高对比瓷白指挥台', 'Default crisp porcelain deck'), swatch: 'is-light' },
    { id: 'dark', title: t('黑曜暗夜 (Obsidian)', 'Obsidian Nocturne'), subtitle: t('可选低眩光深色模式', 'Optional low-glare dark chrome'), swatch: 'is-dark' },
    { id: 'system', title: t('跟随系统 (System)', 'Match System'), subtitle: t('自动同步操作系统外观', 'Follows OS preference'), swatch: 'is-system' },
  ];

  return (
    <Modal
      title={t('10 秒快速配置 · 6-Lab 健康矩阵', 'Quick Setup · 6-Lab Health Matrix')}
      size="lg"
      className="qsetup-modal"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => nav('/environment')}>
            <Icon name="settings" size={14} />
            {t('进入完整设置中心', 'Open Full Settings')}
          </button>
          <button type="button" className="btn primary" onClick={onClose}>
            {t('开始使用 ApexCluster', 'Enter ApexCluster')}
          </button>
        </>
      }
    >
      <div className="qsetup-body">
        <div className="qsetup-hero">
          <BrandMark size={34} />
          <div className="qsetup-hero-text">
            <h3>ApexCluster v2.0 — {t('多实验室 Agent 指挥操作系统', 'Multi-Lab Agent Command OS')}</h3>
            <p>{t(
              '统一路由 6 大前沿实验室、Fabel 编排 DAG、Git Worktree 隔离评审、交互终端与共享 Markdown 记忆。',
              'Unified routing across 6 frontier labs, Fabel DAG orchestration, Git worktree diff review, live terminals & shared Markdown memory.',
            )}</p>
          </div>
          <div className="qsetup-ready-pill">
            <span className="mono">{loading ? '…' : `${readyCount}/6`}</span>
            <small>{t('Labs 就绪', 'Labs Ready')}</small>
          </div>
        </div>

        <section className="qsetup-section">
          <div className="qsetup-sec-head">
            <h4>{t('6-Lab 实时连通矩阵', '6-Lab Live Readiness Matrix')}</h4>
            <button type="button" className="btn sm ghost" onClick={() => loadMatrix()} disabled={loading}>
              <Icon name="refresh" size={13} />
              {t('刷新检测', 'Refresh')}
            </button>
          </div>
          <div className="qsetup-lab-grid">
            {mergedLabs.map(lab => (
              <div key={lab.id} className={`qsetup-lab-card${lab.ready ? ' is-ready' : ''}`}>
                <div className="qsetup-lab-top">
                  <span className="qsetup-lab-dot" style={{ background: lab.accentVar }} aria-hidden="true" />
                  <b>{lab.name}</b>
                  <span className={`qsetup-mode-tag is-${lab.mode}`}>
                    {lab.ready ? lab.mode.toUpperCase() : t('待配置', 'Setup')}
                  </span>
                </div>
                <small className="qsetup-lab-sub">{lab.provider}</small>
                <div className="qsetup-lab-models mono">{lab.models.slice(0, 3).join(' · ')}</div>
              </div>
            ))}
          </div>
          {capabilities?.exec ? (
            <div className="qsetup-exec-strip">
              <Icon name="shield" size={14} />
              <span>
                {t('执行沙箱：', 'Execution Sandbox: ')}
                <b className="mono">{capabilities.exec.backend ?? 'unconfigured'}</b>
                {capabilities.exec.available ? t(' · 已就绪', ' · Ready') : capabilities.exec.reason ? ` · ${capabilities.exec.reason}` : ''}
              </span>
            </div>
          ) : null}
        </section>

        <div className="qsetup-two-col">
          <section className="qsetup-section">
            <div className="qsetup-sec-head">
              <h4>{t('外观主题', 'Appearance Theme')}</h4>
            </div>
            <div className="qsetup-theme-grid" role="radiogroup" aria-label={t('选择外观主题', 'Choose appearance theme')}>
              {themeChoices.map(item => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={preference === item.id}
                  className={`btn-reset qsetup-theme-card${preference === item.id ? ' is-selected' : ''}`}
                  onClick={() => setPreference(item.id)}
                >
                  <span className={`qsetup-swatch ${item.swatch}`} aria-hidden="true" />
                  <span className="qsetup-theme-meta">
                    <b>{item.title}</b>
                    <small>{item.subtitle}</small>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="qsetup-section">
            <div className="qsetup-sec-head">
              <h4>{t('界面语言', 'Interface Language')}</h4>
            </div>
            <div className="qsetup-lang-row">
              <button
                type="button"
                className={`btn${locale === 'zh' ? ' primary' : ''}`}
                onClick={() => setLocale('zh')}
              >
                简体中文
              </button>
              <button
                type="button"
                className={`btn${locale === 'en' ? ' primary' : ''}`}
                onClick={() => setLocale('en')}
              >
                English
              </button>
            </div>
            <p className="qsetup-hint">
              {t('快捷键：Ctrl/⌘+K 全局指令面板 · Alt+A 观测台全屏', 'Shortcuts: Ctrl/⌘+K Command Palette · Alt+A Maximize Observatory')}
            </p>
          </section>
        </div>

        <section className="qsetup-section">
          <div className="qsetup-sec-head">
            <h4>{t('一键迁移工作区配置 (orca.yaml / .cursorrules / devcontainer)', '1-Click Workspace Config Detector (orca.yaml / .cursorrules / devcontainer)')}</h4>
            <button
              type="button"
              className="btn sm"
              onClick={() => { onClose(); dispatchApexEvent('apex:open-folder-picker'); }}
            >
              <Icon name="folder" size={13} />
              {t('绑定本机目录', 'Bind Folder')}
            </button>
          </div>
          {workspaces.length === 0 ? (
            <p className="qsetup-hint">
              {t('尚未绑定工作区。点击右上角「绑定本机目录」后即可自动扫描 orca.yaml、apex.yaml 与开发脚本。', 'No workspace bound yet. Click "Bind Folder" to auto-detect orca.yaml, apex.yaml & scripts.')}
            </p>
          ) : (
            <div className="qsetup-import-box">
              <div className="qsetup-ws-bar">
                <select
                  aria-label={t('选择工作区', 'Select workspace')}
                  value={selectedWsId}
                  onChange={event => setSelectedWsId(event.target.value)}
                >
                  {workspaces.map(ws => (
                    <option key={ws.id} value={ws.id}>{ws.name ? `${ws.name} — ${ws.path}` : ws.path}</option>
                  ))}
                </select>
                <button type="button" className="btn sm" disabled={detecting} onClick={() => void runDetect(selectedWsId)}>
                  {detecting ? t('扫描中…', 'Scanning…') : t('重新扫描', 'Rescan')}
                </button>
              </div>
              {detected.length === 0 ? (
                <p className="qsetup-hint">{t('当前目录未检测到 orca.yaml / apex.yaml / .cursorrules / devcontainer.json。', 'No orca.yaml, apex.yaml, .cursorrules or devcontainer.json found in this workspace.')}</p>
              ) : (
                <ul className="qsetup-detected-list">
                  {detected.map(cfg => (
                    <li key={`${cfg.kind}-${cfg.path}`}>
                      <span className="tag ok mono">{cfg.kind}</span>
                      <span className="mono qsetup-cfg-path">{cfg.path}</span>
                      <small className="muted">
                        {Object.keys(cfg.scripts ?? {}).length > 0
                          ? `${t('脚本', 'Scripts')}: ${Object.keys(cfg.scripts).join(', ')}`
                          : (cfg.summary ?? t('已识别配置', 'Detected'))}
                      </small>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}
