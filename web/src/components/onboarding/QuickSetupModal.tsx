// What is connected: the vendors, where commands run, the look, the language, and settings files found in a project.
// It is opened from the settings and from the search; keys are entered in the settings.
import { useCallback, useEffect, useState } from 'react';
import { dispatchOpenFolderPicker, onChatPage } from '../../pages/chat/surfaces/types';
import { chatApi, type ChatCapabilities, type WorkspaceGrant } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import { useTheme, type ThemePreference } from '../../lib/theme';
import { detectWorkspaceConfig, getTelemetrySummary, type DetectedWorkspaceConfigItem, type TelemetryLabItem } from '../../lib/v2-api';
import { VENDORS } from '../../lib/vendors';
import { Icon, Modal, Status } from '../ui';
import { sandboxCell } from '../shell/StatusBar';
import './QuickSetupModal.css';

export const OPEN_QUICK_SETUP_EVENT = 'apex:open-quick-setup';

export interface QuickSetupModalProps {
  open: boolean;
  onClose: () => void;
  onNavigate?: (path: string) => void;
}

/** The company behind each name. */
const COMPANY: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', xai: 'xAI', deepseek: 'DeepSeek', meta: 'Meta' };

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

  const vendors = Object.entries(VENDORS).map(([id, name]) => {
    const live = labs.find(item => item.id.toLowerCase().includes(id) || item.provider.toLowerCase().includes(id));
    return { id, name, ready: live?.ready ?? false, models: live?.ready ? live.models ?? [] : [] };
  });
  const looks: ReadonlyArray<{ id: ThemePreference; words: string }> = [
    { id: 'light', words: t('浅色', 'Light') }, { id: 'dark', words: t('深色', 'Dark') }, { id: 'system', words: t('跟随系统', 'Same as the system') },
  ];
  const sandbox = sandboxCell(capabilities ? { status: 'ready', exec: capabilities.exec } : { status: 'loading' }, locale);

  return <Modal title={t('接上了什么', 'What is connected')} size="md" className="qsetup" onClose={onClose}
    footer={<>
      <button type="button" className="btn ghost" onClick={() => nav('/environment')}><Icon name="settings" size={14} />{t('去设置里接', 'Connect in the settings')}</button>
      <button type="button" className="btn primary" onClick={onClose}>{t('好', 'Done')}</button>
    </>}>
    <section>
      <header><h3>{t('模型厂商', 'Vendors')}</h3><button type="button" className="btn sm ghost" disabled={loading} onClick={() => loadMatrix()}><Icon name="refresh" size={13} />{t('再查一次', 'Check again')}</button></header>
      <ul className="qsetup-vendors">{vendors.map(item => <li key={item.id}>
        <b>{item.name}</b><span className="muted">{COMPANY[item.id]}</span>
        <Status kind={item.ready ? 'ok' : 'idle'}>{item.ready ? t('已接上', 'Connected') : t('没接上', 'Not connected')}</Status>
        {item.models.length ? <small className="mono muted">{item.models.slice(0, 3).join(' · ')}</small> : null}
      </li>)}</ul>
      <p className="qsetup-note">{sandbox.title ?? sandbox.text}</p>
    </section>

    <section className="qsetup-looks">
      <h3 id="qsetup-look">{t('外观', 'Look')}</h3>
      <div role="radiogroup" aria-labelledby="qsetup-look">{looks.map(item => <button key={item.id} type="button" role="radio" aria-checked={preference === item.id} className="btn sm" onClick={() => setPreference(item.id)}>{item.words}</button>)}</div>
      <h3 id="qsetup-language">{t('语言', 'Language')}</h3>
      <div role="radiogroup" aria-labelledby="qsetup-language">
        <button type="button" role="radio" aria-checked={locale === 'zh'} className="btn sm" lang="zh" onClick={() => setLocale('zh')}>简体中文</button>
        <button type="button" role="radio" aria-checked={locale === 'en'} className="btn sm" lang="en" onClick={() => setLocale('en')}>English</button>
      </div>
    </section>

    <section>
      <header><h3>{t('项目里已有的设置', 'Settings a project brings along')}</h3><button type="button" className="btn sm ghost" onClick={() => { onClose(); onChatPage(dispatchOpenFolderPicker); }}><Icon name="folder" size={13} />{t('选项目文件夹', 'Choose a project folder')}</button></header>
      {workspaces.length ? <>
        <div className="qsetup-project">
          <select aria-label={t('哪个项目', 'Which project')} value={selectedWsId} onChange={event => setSelectedWsId(event.target.value)}>
            {workspaces.map(ws => <option key={ws.id} value={ws.id}>{ws.name ? `${ws.name} · ${ws.path}` : ws.path}</option>)}
          </select>
          <button type="button" className="btn sm" disabled={detecting} onClick={() => void runDetect(selectedWsId)}>{detecting ? t('正在找…', 'Looking…') : t('再找一次', 'Look again')}</button>
        </div>
        {detected.length ? <ul className="qsetup-files">{detected.map(file => <li key={`${file.kind}-${file.path}`}>
          <b className="mono">{file.path}</b>
          <small className="muted">{Object.keys(file.scripts ?? {}).length ? t(`可以直接运行：${Object.keys(file.scripts).join('、')}`, `Ready to run: ${Object.keys(file.scripts).join(', ')}`) : file.summary ?? ''}</small>
        </li>)}</ul> : <p className="qsetup-note">{t('没有找到 orca.yaml、apex.yaml、.cursorrules 或 devcontainer.json。', 'No orca.yaml, apex.yaml, .cursorrules or devcontainer.json found.')}</p>}
      </> : <p className="qsetup-note">{t('选了项目文件夹以后，会在里面找 orca.yaml、apex.yaml、.cursorrules 和 devcontainer.json，里面写好的命令可以直接用。', 'Once you have chosen a project folder, orca.yaml, apex.yaml, .cursorrules and devcontainer.json are looked for, so that the commands written there can be used.')}</p>}
    </section>
  </Modal>;
}
