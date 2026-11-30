// Bot 一键部署 (#env-bots): Dedicated deployment, health status, configuration, and quick inline chat cards
// for GrokBot and Muse.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  deployBot,
  fetchBotsStatus,
  sendBotChat,
  stopBot,
  type BotDeployMode,
  type BotDirectMessageResult,
  type BotId,
  type BotServiceConfig,
  type BotStatusSnapshot,
  type ChatSettings,
} from '../../../lib/chat-api';
import { Icon, Status, Tag } from '../../../components/ui';
import { explain } from '../hooks/explain';
import { seatStyle } from '../thread/seats';
import { effectiveBotConfig, effectiveBotsConfig } from './settingsDraft';

const BOT_LIST: readonly BotId[] = ['grokbot', 'muse'];

const BOT_META: Record<BotId, { title: string; subtitle: string }> = {
  grokbot: { title: 'GrokBot', subtitle: 'xAI 官方 API 或自定义兼容网关 · 本机回环服务' },
  muse: { title: 'Muse', subtitle: 'Meta Model API 或自定义兼容网关 · 本机回环服务' },
};

const MODE_LABELS: Record<BotDeployMode, string> = {
  auto: 'auto（优先 Docker，自动回退本机）',
  docker: 'docker（Docker Compose）',
  local: 'local（本机 Node 回环进程）',
};

export function updateBotSetting(
  settings: ChatSettings,
  id: BotId,
  patch: Partial<BotServiceConfig>,
): ChatSettings {
  const bots = effectiveBotsConfig(settings);
  return {
    ...settings,
    bots: {
      ...bots,
      [id]: { ...bots[id], ...patch, id },
    },
  };
}

export interface BotsDeploySectionProps {
  settings: ChatSettings;
  onChange(update: (current: ChatSettings) => ChatSettings): void;
  /** Initial status snapshots (for tests/SSR). */
  initialBots?: BotStatusSnapshot[];
  /** Skip mount-time GET /api/bots fetch in isolated unit renders. */
  disableLiveFetch?: boolean;
}

export function BotsDeploySection({
  settings,
  onChange,
  initialBots,
  disableLiveFetch = false,
}: BotsDeploySectionProps) {
  const [snapshots, setSnapshots] = useState<BotStatusSnapshot[]>(() => initialBots ?? []);
  const [loading, setLoading] = useState(!disableLiveFetch && !initialBots);
  const [loadError, setLoadError] = useState('');
  const [busyBot, setBusyBot] = useState<Record<BotId, 'deploy' | 'stop' | 'chat' | null>>({
    grokbot: null,
    muse: null,
  });
  const [botErrors, setBotErrors] = useState<Partial<Record<BotId, string>>>({});
  const [testInputs, setTestInputs] = useState<Record<BotId, string>>({ grokbot: '', muse: '' });
  const [testResults, setTestResults] = useState<Partial<Record<BotId, BotDirectMessageResult>>>({});

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await fetchBotsStatus(signal);
      if (!signal?.aborted) setSnapshots(data.bots);
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setLoadError(explain(cause, '读取 Bot 状态失败'));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (disableLiveFetch) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [disableLiveFetch, refresh]);

  useEffect(() => {
    if (initialBots) setSnapshots(initialBots);
  }, [initialBots]);

  const snapshotById = useMemo(() => new Map(snapshots.map(item => [item.id, item])), [snapshots]);

  function upsertSnapshot(bot: BotStatusSnapshot) {
    setSnapshots(current => {
      const exists = current.some(item => item.id === bot.id);
      return exists ? current.map(item => (item.id === bot.id ? bot : item)) : [...current, bot];
    });
  }

  async function handleDeploy(id: BotId) {
    const cfg = effectiveBotConfig(settings, id);
    setBusyBot(current => ({ ...current, [id]: 'deploy' }));
    setBotErrors(current => ({ ...current, [id]: '' }));
    try {
      const { bot } = await deployBot(id, {
        mode: cfg.mode,
        port: cfg.port,
        model: cfg.model,
        upstreamBaseUrl: cfg.upstreamBaseUrl,
        mockMode: cfg.mockMode,
      });
      upsertSnapshot(bot);
    } catch (cause) {
      setBotErrors(current => ({ ...current, [id]: explain(cause, `部署 ${BOT_META[id].title} 失败`) }));
    } finally {
      setBusyBot(current => ({ ...current, [id]: null }));
    }
  }

  async function handleStop(id: BotId) {
    setBusyBot(current => ({ ...current, [id]: 'stop' }));
    setBotErrors(current => ({ ...current, [id]: '' }));
    try {
      const { bot } = await stopBot(id);
      upsertSnapshot(bot);
    } catch (cause) {
      setBotErrors(current => ({ ...current, [id]: explain(cause, `停止 ${BOT_META[id].title} 失败`) }));
    } finally {
      setBusyBot(current => ({ ...current, [id]: null }));
    }
  }

  async function handleQuickTest(id: BotId) {
    const message = testInputs[id].trim();
    if (!message || busyBot[id]) return;
    const cfg = effectiveBotConfig(settings, id);
    setBusyBot(current => ({ ...current, [id]: 'chat' }));
    setBotErrors(current => ({ ...current, [id]: '' }));
    try {
      const response = await sendBotChat(id, {
        message,
        autoDeployIfStopped: cfg.autoDeployIfStopped,
      });
      setTestResults(current => ({ ...current, [id]: response.result }));
      if (!disableLiveFetch) void refresh();
    } catch (cause) {
      setBotErrors(current => ({ ...current, [id]: explain(cause, `向 ${BOT_META[id].title} 提问失败`) }));
    } finally {
      setBusyBot(current => ({ ...current, [id]: null }));
    }
  }

  return <section className="panel settings-card" id="env-bots" aria-labelledby="env-bots-heading">
    <div className="settings-section-title">
      <div>
        <h2 id="env-bots-heading">GrokBot 与 Muse 一键部署</h2>
        <p>一键启动本机回环 Bot 服务（支持 Docker Compose 与本机 Node 回退），并可在聊天框通过 @GrokBot / @Muse 直接对话。</p>
      </div>
      <button type="button" className="button compact" disabled={loading} onClick={() => void refresh()}>
        <Icon name="refresh" size={14} />{loading ? '刷新中…' : '刷新状态'}
      </button>
    </div>

    {loadError ? <p className="chat-error" role="alert">{loadError}</p> : null}

    <div className="bots-grid">
      {BOT_LIST.map(id => {
        const cfg = effectiveBotConfig(settings, id);
        const snap = snapshotById.get(id);
        const isRunning = Boolean(snap?.running);
        const isHealthy = Boolean(snap?.running && snap.healthy);
        const busy = busyBot[id];
        const keyReady = snap?.upstreamConfigured;
        const testReply = testResults[id];
        const errorText = botErrors[id] || snap?.lastError || '';
        const endpoint = snap?.endpoint ?? `http://${cfg.host}:${cfg.port}`;

        return <article key={id} className={`settings-item bot-card${isHealthy ? ' is-running' : ''}`} data-seat={id} style={seatStyle(id)}>
          <header className="bot-card-head">
            <div className="bot-card-title">
              <span className="seat-dot" aria-hidden="true" />
              <div>
                <h3>{BOT_META[id].title}</h3>
                <small className="muted">{BOT_META[id].subtitle}</small>
              </div>
            </div>
            <div className="bot-card-badges">
              <Status kind={isHealthy ? 'ok' : isRunning ? 'err' : 'idle'}>
                {isHealthy ? '运行中' : isRunning ? '运行中（异常）' : '未部署'}
              </Status>
              {snap?.mode && snap.mode !== 'stopped' ? <Tag className="mono">{snap.mode}</Tag> : null}
              {snap?.serviceMode === 'mock' ? <Tag tone="mock">模拟模式</Tag> : null}
            </div>
          </header>

          <div className="bot-status-meta">
            <span className="mono">{endpoint}</span>
            <Tag tone={keyReady === true ? 'ok' : keyReady === false ? 'wait' : undefined}>
              {cfg.apiKeyEnv} · {keyReady === true ? '密钥已就绪' : keyReady === false ? '未检测到密钥' : '状态待检测'}
            </Tag>
            {snap?.pid ? <span className="mono muted">PID {snap.pid}</span> : null}
          </div>

          <div className="settings-grid bot-fields">
            <label className="settings-field">
              部署模式
              <select
                aria-label={`${BOT_META[id].title} 部署模式`}
                value={cfg.mode}
                onChange={event => {
                  const mode = event.target.value as BotDeployMode;
                  onChange(current => updateBotSetting(current, id, { mode }));
                }}
              >
                {(['auto', 'docker', 'local'] as const).map(mode => <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>)}
              </select>
            </label>
            <label className="settings-field">
              回环端口
              <input
                type="number"
                min={0}
                max={65535}
                value={cfg.port}
                onChange={event => {
                  const parsed = Number.parseInt(event.target.value, 10);
                  if (!Number.isFinite(parsed)) return;
                  onChange(current => updateBotSetting(current, id, { port: Math.min(65535, Math.max(0, parsed)) }));
                }}
              />
            </label>
            <label className="settings-field">
              默认模型
              <input
                className="mono"
                value={cfg.model}
                onChange={event => {
                  const model = event.target.value;
                  onChange(current => updateBotSetting(current, id, { model }));
                }}
              />
            </label>
            <label className="settings-field">
              上游地址 (Upstream URL)
              <input
                className="mono"
                value={cfg.upstreamBaseUrl}
                onChange={event => {
                  const upstreamBaseUrl = event.target.value;
                  onChange(current => updateBotSetting(current, id, { upstreamBaseUrl }));
                }}
              />
            </label>
          </div>

          <div className="bot-switches">
            <label className="settings-switch">
              <input
                type="checkbox"
                checked={cfg.autoDeployIfStopped}
                onChange={event => {
                  const autoDeployIfStopped = event.target.checked;
                  onChange(current => updateBotSetting(current, id, { autoDeployIfStopped }));
                }}
              />
              直连提问时若未部署则自动启动
            </label>
            <label className="settings-switch">
              <input
                type="checkbox"
                checked={cfg.mockMode}
                onChange={event => {
                  const mockMode = event.target.checked;
                  onChange(current => updateBotSetting(current, id, { mockMode }));
                }}
              />
              本地离线模拟模式 (mockMode)
            </label>
          </div>

          <div className="bot-actions">
            <button
              type="button"
              className="button compact primary"
              disabled={busy !== null}
              onClick={() => void handleDeploy(id)}
            >
              {busy === 'deploy' ? '部署中…' : '一键部署'}
            </button>
            <button
              type="button"
              className="button compact danger"
              disabled={busy !== null || !isRunning}
              onClick={() => void handleStop(id)}
            >
              {busy === 'stop' ? '停止中…' : '停止'}
            </button>
          </div>

          {errorText ? <p className="bot-error" role="alert">{errorText}</p> : null}

          <div className="bot-quick-test" aria-label={`${BOT_META[id].title} 快速测试`}>
            <label className="settings-field">
              <span>快速测试提问</span>
              <div className="bot-test-row">
                <input
                  value={testInputs[id]}
                  onChange={event => setTestInputs(current => ({ ...current, [id]: event.target.value }))}
                  placeholder={`向 ${BOT_META[id].title} 发送一句测试问题…`}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void handleQuickTest(id);
                    }
                  }}
                />
                <button
                  type="button"
                  className="button compact"
                  disabled={busy !== null || !testInputs[id].trim()}
                  onClick={() => void handleQuickTest(id)}
                >
                  {busy === 'chat' ? '提问中…' : '发送测试'}
                </button>
              </div>
            </label>
            {testReply ? (
              <div className="bot-test-reply" role="status">
                <header>
                  <b className="mono">{testReply.model}</b>
                  <span className="mono muted">{testReply.latencyMs} ms · {testReply.mode}</span>
                </header>
                <p>{testReply.content}</p>
              </div>
            ) : null}
          </div>
        </article>;
      })}
    </div>
  </section>;
}
