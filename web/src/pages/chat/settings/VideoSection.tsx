// 视频生成服务 (#env-video): selectable video engine (builtin-ffmpeg / minimax / seedance / flow),
// live runtime probe via GET /api/media/video/status, and one-click MiniMax-H3 start/stop controls.
import { useCallback, useEffect, useState } from 'react';
import {
  getVideoMediaStatus,
  startMinimaxVideo,
  stopMinimaxVideo,
  type BuiltinFfmpegVideoConfig,
  type BuiltinVideoMotionEffect,
  type ChatSettings,
  type FlowTransport,
  type FlowVideoConfig,
  type MinimaxVideoConfig,
  type SeedanceJianyingKind,
  type SeedanceTransport,
  type SeedanceVideoConfig,
  type VideoMediaConfig,
  type VideoMediaStatusResponse,
  type VideoProviderId,
  type VideoProviderRuntimeStatus,
} from '../../../lib/chat-api';
import { Icon, Status, Tag } from '../../../components/ui';
import { explain } from '../hooks/explain';
import { ArgLinesTextarea } from './MediaSection';

const VIDEO_PROVIDERS: ReadonlyArray<{
  id: VideoProviderId;
  title: string;
  subtitle: string;
}> = [
  {
    id: 'builtin-ffmpeg',
    title: '内置 FFmpeg 合成',
    subtitle: '零外部服务依赖；支持分镜图片 Ken Burns / 动效转场合成或纯提示词动态卡片 MP4。',
  },
  {
    id: 'minimax',
    title: '本地 MiniMax-H3',
    subtitle: '本机 ComfyUI (127.0.0.1:8188) 高质量文生/首尾帧视频生成，支持一键启停与同步音频。',
  },
  {
    id: 'seedance',
    title: '本地 Seedance',
    subtitle: '支持 Streamable HTTP MCP（含 JianyingHubMCP）、本地回环 REST 网关或本地 CLI。',
  },
  {
    id: 'flow',
    title: '本地 Flow',
    subtitle: '支持本地回环视频网关（免付费确认）或本地 CLI，也可选远程 HTTPS 接口。',
  },
];

const MOTION_EFFECTS: ReadonlyArray<{ value: BuiltinVideoMotionEffect; label: string }> = [
  { value: 'ken-burns', label: 'ken-burns（肯·伯恩斯慢推拉）' },
  { value: 'zoom-in', label: 'zoom-in（缓推放大）' },
  { value: 'pan-left', label: 'pan-left（平滑左移）' },
  { value: 'static', label: 'static（静止画面）' },
];

const SEEDANCE_TRANSPORTS: ReadonlyArray<{ value: SeedanceTransport; label: string }> = [
  { value: 'mcp-http', label: 'Streamable HTTP MCP (mcp-http)' },
  { value: 'local-http', label: '本地 HTTP REST 网关 (local-http)' },
  { value: 'local-cli', label: '本地命令行工具 (local-cli)' },
];

const SEEDANCE_KINDS: ReadonlyArray<{ value: SeedanceJianyingKind; label: string }> = [
  { value: 'hub', label: 'hub（剪映无限画布 / Seedance）' },
  { value: 'editor', label: 'editor（剪映多轨时间轴）' },
];

const FLOW_TRANSPORTS: ReadonlyArray<{ value: FlowTransport; label: string }> = [
  { value: 'local-http', label: 'HTTP REST 接口 (local-http)' },
  { value: 'local-cli', label: '本地命令行工具 (local-cli)' },
];

export function defaultVideoMedia(): VideoMediaConfig {
  return {
    enabled: false,
    provider: 'builtin-ffmpeg',
    timeoutMs: 600_000,
    maxOutputBytes: 100 * 1024 * 1024,
    builtin: {
      ffmpegPath: '',
      ffprobePath: '',
      defaultFps: 24,
      defaultDurationSec: 5,
      defaultWidth: 1280,
      defaultHeight: 720,
      motionEffect: 'ken-burns',
    },
    minimax: {
      endpoint: 'http://127.0.0.1:8188',
      installDir: '',
      autoStart: false,
      startupTimeoutMs: 120_000,
      pollIntervalMs: 2_000,
      defaultWidth: 864,
      defaultHeight: 480,
      defaultDurationSec: 5,
      steps: 8,
      enableAudio: true,
      unetModel: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
      loraModel: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
      clipModel: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
      videoVaeModel: 'minimax_h3_video_vae_int8_convrot.safetensors',
      audioVaeModel: 'minimax_h3_audio_vae_fp32.safetensors',
    },
    seedance: {
      transport: 'mcp-http',
      endpoint: 'http://127.0.0.1:19876/mcp',
      statusEndpoint: '',
      mcpToolName: '',
      jianyingKind: 'hub',
      apiKeyEnv: '',
      tokenFilePath: '',
      command: '',
      args: [],
      pollIntervalMs: 3_000,
    },
    flow: {
      transport: 'local-http',
      endpoint: 'http://127.0.0.1:18792/v1/videos/generations',
      statusEndpoint: '',
      model: 'veo-3.1-lite',
      apiKeyEnv: '',
      allowPaidCalls: false,
      command: '',
      args: [],
      pollIntervalMs: 3_000,
    },
  };
}

export interface VideoMediaPatch {
  enabled?: boolean;
  provider?: VideoProviderId;
  timeoutMs?: number;
  maxOutputBytes?: number;
  builtin?: Partial<BuiltinFfmpegVideoConfig>;
  minimax?: Partial<MinimaxVideoConfig>;
  seedance?: Partial<SeedanceVideoConfig>;
  flow?: Partial<FlowVideoConfig>;
}

export function effectiveVideoMedia(settings: ChatSettings): VideoMediaConfig {
  const defaults = defaultVideoMedia();
  const current = settings.media.video;
  if (!current) return defaults;
  return {
    ...defaults,
    ...current,
    builtin: { ...defaults.builtin, ...(current.builtin ?? {}) },
    minimax: { ...defaults.minimax, ...(current.minimax ?? {}) },
    seedance: {
      ...defaults.seedance,
      ...(current.seedance ?? {}),
      args: [...(current.seedance?.args ?? defaults.seedance.args)],
    },
    flow: {
      ...defaults.flow,
      ...(current.flow ?? {}),
      args: [...(current.flow?.args ?? defaults.flow.args)],
    },
  };
}

export function updateVideoMedia(settings: ChatSettings, patch: VideoMediaPatch): ChatSettings {
  const base = effectiveVideoMedia(settings);
  const next: VideoMediaConfig = {
    ...base,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
    ...(patch.timeoutMs !== undefined ? { timeoutMs: patch.timeoutMs } : {}),
    ...(patch.maxOutputBytes !== undefined ? { maxOutputBytes: patch.maxOutputBytes } : {}),
    builtin: patch.builtin ? { ...base.builtin, ...patch.builtin } : base.builtin,
    minimax: patch.minimax ? { ...base.minimax, ...patch.minimax } : base.minimax,
    seedance: patch.seedance
      ? {
          ...base.seedance,
          ...patch.seedance,
          args: patch.seedance.args !== undefined ? [...patch.seedance.args] : [...base.seedance.args],
        }
      : base.seedance,
    flow: patch.flow
      ? {
          ...base.flow,
          ...patch.flow,
          args: patch.flow.args !== undefined ? [...patch.flow.args] : [...base.flow.args],
        }
      : base.flow,
  };
  return {
    ...settings,
    media: {
      ...settings.media,
      video: next,
    },
  };
}

function providerStatusBadge(status?: VideoProviderRuntimeStatus): { kind: 'ok' | 'child' | 'idle'; label: string } {
  if (!status) return { kind: 'idle', label: '待检测' };
  if (status.ready) return { kind: 'ok', label: '已就绪' };
  if (status.running) return { kind: 'child', label: '运行中' };
  return { kind: 'idle', label: '未就绪' };
}

function clampInt(raw: string, min: number, max: number): number | null {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
}

export interface VideoSettingsSectionProps {
  settings: ChatSettings;
  onChange(update: (current: ChatSettings) => ChatSettings): void;
  /** Initial status snapshot (for tests/SSR). */
  initialStatus?: VideoMediaStatusResponse | null;
  /** Skip mount-time GET /api/media/video/status fetch in isolated unit renders. */
  disableLiveFetch?: boolean;
}

export function VideoSettingsSection({
  settings,
  onChange,
  initialStatus,
  disableLiveFetch = false,
}: VideoSettingsSectionProps) {
  const cfg = effectiveVideoMedia(settings);
  const [liveStatus, setLiveStatus] = useState<VideoMediaStatusResponse | null>(() => initialStatus ?? null);
  const [loading, setLoading] = useState(!disableLiveFetch && initialStatus === undefined);
  const [loadError, setLoadError] = useState('');
  const [minimaxBusy, setMinimaxBusy] = useState<'start' | 'stop' | null>(null);
  const [minimaxError, setMinimaxError] = useState('');

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    try {
      const response = await getVideoMediaStatus(signal);
      if (!signal?.aborted) setLiveStatus(response);
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setLoadError(explain(cause, '读取视频引擎实时状态失败（工作台后端可能未在线）'));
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
    if (initialStatus !== undefined) setLiveStatus(initialStatus);
  }, [initialStatus]);

  function applyMinimaxStatus(nextStatus: VideoProviderRuntimeStatus) {
    setLiveStatus(current => {
      if (current) {
        return {
          ...current,
          providers: {
            ...current.providers,
            minimax: nextStatus,
          },
        };
      }
      return {
        enabled: cfg.enabled,
        activeProvider: cfg.provider,
        providers: {
          'builtin-ffmpeg': { provider: 'builtin-ffmpeg', ready: false, detail: '待检测' },
          minimax: nextStatus,
          seedance: { provider: 'seedance', ready: false, detail: '待检测' },
          flow: { provider: 'flow', ready: false, detail: '待检测' },
        },
      };
    });
  }

  async function handleStartMinimax() {
    if (minimaxBusy) return;
    setMinimaxBusy('start');
    setMinimaxError('');
    try {
      const response = await startMinimaxVideo();
      applyMinimaxStatus(response.status);
    } catch (cause) {
      setMinimaxError(explain(cause, '启动本地 MiniMax-H3 失败'));
    } finally {
      setMinimaxBusy(null);
    }
  }

  async function handleStopMinimax() {
    if (minimaxBusy) return;
    setMinimaxBusy('stop');
    setMinimaxError('');
    try {
      const response = await stopMinimaxVideo();
      applyMinimaxStatus(response.status);
    } catch (cause) {
      setMinimaxError(explain(cause, '停止本地 MiniMax-H3 失败'));
    } finally {
      setMinimaxBusy(null);
    }
  }

  const update = (patch: VideoMediaPatch) => onChange(current => updateVideoMedia(current, patch));
  const activeRuntime = liveStatus?.providers?.[cfg.provider];
  const activeBadge = providerStatusBadge(activeRuntime);
  const builtinStatus = liveStatus?.providers?.['builtin-ffmpeg'];
  const minimaxStatus = liveStatus?.providers?.minimax;
  const seedanceStatus = liveStatus?.providers?.seedance;
  const flowStatus = liveStatus?.providers?.flow;
  const maxOutputMb = Math.max(1, Math.round(cfg.maxOutputBytes / (1024 * 1024)));

  return <section className="panel settings-card video-media-settings" id="env-video" aria-labelledby="env-video-heading">
    <div className="settings-section-title">
      <div>
        <h2 id="env-video-heading">视频生成服务</h2>
        <p>启用 `video_generate` 工具并在内置 FFmpeg、本地 MiniMax-H3、Seedance 与 Flow 之间选择默认引擎。单引擎失败不会静默切换到其他引擎。</p>
      </div>
      <div className="video-section-actions">
        <label className="settings-switch">
          <input
            type="checkbox"
            checked={cfg.enabled}
            onChange={event => update({ enabled: event.target.checked })}
          />
          启用视频生成
        </label>
        <button type="button" className="button compact" disabled={loading} onClick={() => void refresh()}>
          <Icon name="refresh" size={14} />{loading ? '刷新中…' : '刷新状态'}
        </button>
      </div>
    </div>

    <div className={`video-status-banner${loadError ? ' is-error' : activeRuntime?.ready ? ' is-ready' : ''}`} role={loadError ? 'alert' : 'status'}>
      {loadError ? (
        <span>{loadError}</span>
      ) : activeRuntime ? (
        <>
          <Status kind={activeBadge.kind}>{activeBadge.label}</Status>
          <span className="video-status-detail">{activeRuntime.detail}</span>
          <div className="video-status-tags">
            {activeRuntime.endpoint ? <Tag className="mono">{activeRuntime.endpoint}</Tag> : null}
            {activeRuntime.binaryPath ? <Tag className="mono" title={activeRuntime.binaryPath}>FFmpeg: {activeRuntime.binaryPath}</Tag> : null}
            {activeRuntime.pid ? <Tag className="mono">PID {activeRuntime.pid}</Tag> : null}
            {activeRuntime.queueRunning !== undefined || activeRuntime.queuePending !== undefined ? (
              <Tag>队列 运行 {activeRuntime.queueRunning ?? 0} / 等待 {activeRuntime.queuePending ?? 0}</Tag>
            ) : null}
          </div>
        </>
      ) : (
        <span className="muted">{loading ? '正在检测本机视频生成引擎状态…' : '尚未读取实时状态；点击“刷新状态”检测可用视频引擎。'}</span>
      )}
    </div>

    <fieldset className="video-provider-grid">
      <legend>默认视频引擎</legend>
      {VIDEO_PROVIDERS.map(item => {
        const selected = cfg.provider === item.id;
        const badge = providerStatusBadge(liveStatus?.providers?.[item.id]);
        return <label key={item.id} className={`video-provider-card${selected ? ' is-selected' : ''}`}>
          <input
            type="radio"
            name="video-provider"
            value={item.id}
            checked={selected}
            onChange={() => update({ provider: item.id })}
          />
          <span className="video-provider-body">
            <span className="video-provider-head">
              <b>{item.title}</b>
              <Status kind={badge.kind}>{badge.label}</Status>
            </span>
            <small>{item.subtitle}</small>
          </span>
        </label>;
      })}
    </fieldset>

    <div className="settings-grid video-global-limits">
      <label className="settings-field">
        单次生成超时（ms）
        <input
          type="number"
          min={5_000}
          max={1_800_000}
          step={5_000}
          value={cfg.timeoutMs}
          onChange={event => {
            const parsed = clampInt(event.target.value, 5_000, 1_800_000);
            if (parsed !== null) update({ timeoutMs: parsed });
          }}
        />
      </label>
      <label className="settings-field">
        最大输出体积（MB）
        <input
          type="number"
          min={1}
          max={200}
          step={1}
          value={maxOutputMb}
          onChange={event => {
            const parsed = clampInt(event.target.value, 1, 200);
            if (parsed !== null) update({ maxOutputBytes: parsed * 1024 * 1024 });
          }}
        />
      </label>
    </div>

    {cfg.provider === 'builtin-ffmpeg' ? (
      <div className="settings-item video-provider-panel">
        <div className="video-panel-head">
          <div>
            <h3>内置 FFmpeg 合成配置</h3>
            <p className="settings-help">
              当前检测路径：
              <code className="mono">{builtinStatus?.binaryPath || '未检测到或尚未刷新（将自动扫描 PATH / FFMPEG_PATH / 本机媒体工具目录）'}</code>
            </p>
          </div>
          {builtinStatus ? <Tag tone={builtinStatus.ready ? 'ok' : 'wait'}>{builtinStatus.detail}</Tag> : null}
        </div>
        <div className="settings-grid">
          <label className="settings-field span-2">
            自定义 FFmpeg 路径（可选，留空自动探测）
            <input
              className="mono"
              value={cfg.builtin.ffmpegPath}
              onChange={event => update({ builtin: { ffmpegPath: event.target.value } })}
              placeholder="例如 F:\Tools\ffmpeg\bin\ffmpeg.exe"
            />
          </label>
          <label className="settings-field span-2">
            自定义 FFprobe 路径（可选，留空自动探测）
            <input
              className="mono"
              value={cfg.builtin.ffprobePath}
              onChange={event => update({ builtin: { ffprobePath: event.target.value } })}
              placeholder="例如 F:\Tools\ffmpeg\bin\ffprobe.exe"
            />
          </label>
          <label className="settings-field">
            镜头动效 (motionEffect)
            <select
              aria-label="FFmpeg 镜头动效"
              value={cfg.builtin.motionEffect}
              onChange={event => update({ builtin: { motionEffect: event.target.value as BuiltinVideoMotionEffect } })}
            >
              {MOTION_EFFECTS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="settings-field">
            默认帧率 (FPS)
            <input
              type="number"
              min={1}
              max={60}
              value={cfg.builtin.defaultFps}
              onChange={event => {
                const parsed = clampInt(event.target.value, 1, 60);
                if (parsed !== null) update({ builtin: { defaultFps: parsed } });
              }}
            />
          </label>
          <label className="settings-field">
            默认宽度（px）
            <input
              type="number"
              min={128}
              max={3840}
              step={2}
              value={cfg.builtin.defaultWidth}
              onChange={event => {
                const parsed = clampInt(event.target.value, 128, 3840);
                if (parsed !== null) update({ builtin: { defaultWidth: parsed } });
              }}
            />
          </label>
          <label className="settings-field">
            默认高度（px）
            <input
              type="number"
              min={128}
              max={2160}
              step={2}
              value={cfg.builtin.defaultHeight}
              onChange={event => {
                const parsed = clampInt(event.target.value, 128, 2160);
                if (parsed !== null) update({ builtin: { defaultHeight: parsed } });
              }}
            />
          </label>
          <label className="settings-field">
            默认时长（秒）
            <input
              type="number"
              min={1}
              max={120}
              value={cfg.builtin.defaultDurationSec}
              onChange={event => {
                const parsed = clampInt(event.target.value, 1, 120);
                if (parsed !== null) update({ builtin: { defaultDurationSec: parsed } });
              }}
            />
          </label>
        </div>
      </div>
    ) : null}

    {cfg.provider === 'minimax' ? (
      <div className="settings-item video-provider-panel">
        <div className="video-panel-head">
          <div>
            <h3>本地 MiniMax-H3 (ComfyUI) 配置</h3>
            <p className="settings-help">直连本机回环 ComfyUI 节点图（24fps，宽高对齐 32 的倍数，帧数对齐 17k+5），不经过系统代理。</p>
          </div>
          <div className="video-minimax-actions">
            <button
              type="button"
              className="button compact primary"
              disabled={minimaxBusy !== null || Boolean(minimaxStatus?.running)}
              onClick={() => void handleStartMinimax()}
            >
              {minimaxBusy === 'start' ? '启动中…' : '一键启动'}
            </button>
            <button
              type="button"
              className="button compact danger"
              disabled={minimaxBusy !== null || !minimaxStatus?.running}
              onClick={() => void handleStopMinimax()}
            >
              {minimaxBusy === 'stop' ? '停止中…' : '停止'}
            </button>
          </div>
        </div>

        <div className="video-minimax-bar">
          <Status kind={minimaxStatus?.ready ? 'ok' : minimaxStatus?.running ? 'child' : 'idle'}>
            {minimaxStatus?.ready ? '运行中（已就绪）' : minimaxStatus?.running ? '运行中' : '未运行'}
          </Status>
          <span className="mono">{minimaxStatus?.endpoint ?? cfg.minimax.endpoint}</span>
          {minimaxStatus?.managedByWorkbench === true ? <Tag tone="ok">工作台托管</Tag> : null}
          {minimaxStatus?.running && minimaxStatus.managedByWorkbench === false ? <Tag tone="wait">外部进程</Tag> : null}
          {minimaxStatus?.installDirExists === true ? <Tag tone="ok">安装目录已找到</Tag> : null}
          {minimaxStatus?.installDirExists === false ? <Tag tone="err">安装目录缺失</Tag> : null}
          {minimaxStatus?.pid ? <Tag className="mono">PID {minimaxStatus.pid}</Tag> : null}
          {minimaxStatus?.queueRunning !== undefined || minimaxStatus?.queuePending !== undefined ? (
            <Tag>队列 {minimaxStatus.queueRunning ?? 0} 运行 / {minimaxStatus.queuePending ?? 0} 等待</Tag>
          ) : null}
          {minimaxStatus?.detail ? <small className="muted">{minimaxStatus.detail}</small> : null}
        </div>

        {minimaxError ? <p className="bot-error" role="alert">{minimaxError}</p> : null}

        <div className="settings-grid">
          <label className="settings-field span-2">
            安装目录 (installDir，留空自动探测或设置 MINIMAX_H3_DIR)
            <input
              className="mono"
              value={cfg.minimax.installDir}
              onChange={event => update({ minimax: { installDir: event.target.value } })}
              placeholder="留空自动探测本机 MiniMax-H3 目录，或填写安装路径"
            />
          </label>
          <label className="settings-field span-2">
            ComfyUI 回环地址 (endpoint)
            <input
              className="mono"
              value={cfg.minimax.endpoint}
              onChange={event => update({ minimax: { endpoint: event.target.value } })}
              placeholder="http://127.0.0.1:8188"
            />
          </label>
          <label className="settings-field">
            默认宽度（32 的倍数）
            <input
              type="number"
              min={64}
              max={1920}
              step={32}
              value={cfg.minimax.defaultWidth}
              onChange={event => {
                const parsed = clampInt(event.target.value, 64, 1920);
                if (parsed !== null) update({ minimax: { defaultWidth: parsed } });
              }}
            />
          </label>
          <label className="settings-field">
            默认高度（32 的倍数）
            <input
              type="number"
              min={64}
              max={1920}
              step={32}
              value={cfg.minimax.defaultHeight}
              onChange={event => {
                const parsed = clampInt(event.target.value, 64, 1920);
                if (parsed !== null) update({ minimax: { defaultHeight: parsed } });
              }}
            />
          </label>
          <label className="settings-field">
            默认时长（秒）
            <input
              type="number"
              min={1}
              max={30}
              value={cfg.minimax.defaultDurationSec}
              onChange={event => {
                const parsed = clampInt(event.target.value, 1, 30);
                if (parsed !== null) update({ minimax: { defaultDurationSec: parsed } });
              }}
            />
          </label>
          <label className="settings-field">
            采样步数 (steps)
            <input
              type="number"
              min={1}
              max={50}
              value={cfg.minimax.steps}
              onChange={event => {
                const parsed = clampInt(event.target.value, 1, 50);
                if (parsed !== null) update({ minimax: { steps: parsed } });
              }}
            />
          </label>
        </div>

        <div className="bot-switches">
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={cfg.minimax.autoStart}
              onChange={event => update({ minimax: { autoStart: event.target.checked } })}
            />
            生成时若未运行则自动拉起 MiniMax-H3 (autoStart)
          </label>
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={cfg.minimax.enableAudio}
              onChange={event => update({ minimax: { enableAudio: event.target.checked } })}
            />
            启用同步音频生成 (enableAudio)
          </label>
        </div>

        <details className="settings-item video-advanced-models">
          <summary><b>高级模型文件名与启动超时</b><span>ComfyUI 权重配置</span></summary>
          <div className="settings-grid">
            <label className="settings-field span-2">
              UNET 模型 (unetModel)
              <input className="mono" value={cfg.minimax.unetModel} onChange={event => update({ minimax: { unetModel: event.target.value } })} />
            </label>
            <label className="settings-field span-2">
              LoRA 模型 (loraModel)
              <input className="mono" value={cfg.minimax.loraModel} onChange={event => update({ minimax: { loraModel: event.target.value } })} />
            </label>
            <label className="settings-field span-2">
              CLIP 文本编码器 (clipModel)
              <input className="mono" value={cfg.minimax.clipModel} onChange={event => update({ minimax: { clipModel: event.target.value } })} />
            </label>
            <label className="settings-field">
              视频 VAE (videoVaeModel)
              <input className="mono" value={cfg.minimax.videoVaeModel} onChange={event => update({ minimax: { videoVaeModel: event.target.value } })} />
            </label>
            <label className="settings-field">
              音频 VAE (audioVaeModel)
              <input className="mono" value={cfg.minimax.audioVaeModel} onChange={event => update({ minimax: { audioVaeModel: event.target.value } })} />
            </label>
            <label className="settings-field">
              启动超时（ms）
              <input
                type="number"
                min={5_000}
                max={600_000}
                step={5_000}
                value={cfg.minimax.startupTimeoutMs}
                onChange={event => {
                  const parsed = clampInt(event.target.value, 5_000, 600_000);
                  if (parsed !== null) update({ minimax: { startupTimeoutMs: parsed } });
                }}
              />
            </label>
            <label className="settings-field">
              轮询间隔（ms）
              <input
                type="number"
                min={500}
                max={30_000}
                step={500}
                value={cfg.minimax.pollIntervalMs}
                onChange={event => {
                  const parsed = clampInt(event.target.value, 500, 30_000);
                  if (parsed !== null) update({ minimax: { pollIntervalMs: parsed } });
                }}
              />
            </label>
          </div>
        </details>
      </div>
    ) : null}

    {cfg.provider === 'seedance' ? (
      <div className="settings-item video-provider-panel">
        <div className="video-panel-head">
          <div>
            <h3>本地 Seedance 配置</h3>
            <p className="settings-help">兼容 JianyingHubMCP（Streamable HTTP + SSE + Bearer Device Token）及通用本地 Seedance HTTP/CLI 适配。</p>
          </div>
          {seedanceStatus ? <Tag tone={seedanceStatus.ready ? 'ok' : 'wait'}>{seedanceStatus.detail}</Tag> : null}
        </div>
        <div className="settings-grid">
          <label className="settings-field">
            接入方式 (transport)
            <select
              aria-label="Seedance 接入方式"
              value={cfg.seedance.transport}
              onChange={event => update({ seedance: { transport: event.target.value as SeedanceTransport } })}
            >
              {SEEDANCE_TRANSPORTS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="settings-field">
            轮询间隔（ms）
            <input
              type="number"
              min={500}
              max={30_000}
              step={500}
              value={cfg.seedance.pollIntervalMs}
              onChange={event => {
                const parsed = clampInt(event.target.value, 500, 30_000);
                if (parsed !== null) update({ seedance: { pollIntervalMs: parsed } });
              }}
            />
          </label>

          {cfg.seedance.transport === 'local-cli' ? <>
            <label className="settings-field span-2">
              本地命令路径 (command)
              <input
                className="mono"
                value={cfg.seedance.command}
                onChange={event => update({ seedance: { command: event.target.value } })}
                placeholder="例如 python 或 F:\Tools\seedance-cli.exe"
              />
            </label>
            <label className="settings-field span-2">
              命令行参数 (args，每行一个)
              <ArgLinesTextarea
                ariaLabel="Seedance 命令行参数"
                value={cfg.seedance.args}
                onChange={args => update({ seedance: { args } })}
                placeholder={'F:\\Tools\\seedance_runner.py\n--mode=video'}
              />
            </label>
            <label className="settings-field span-2">
              API Key / Token 环境变量名（可选）
              <input
                className="mono"
                value={cfg.seedance.apiKeyEnv}
                onChange={event => update({ seedance: { apiKeyEnv: event.target.value } })}
                placeholder="例如 SEEDANCE_API_KEY"
                autoComplete="off"
              />
            </label>
          </> : <>
            <label className="settings-field span-2">
              服务 Endpoint
              <input
                className="mono"
                value={cfg.seedance.endpoint}
                onChange={event => update({ seedance: { endpoint: event.target.value } })}
                placeholder="http://127.0.0.1:19876/mcp"
              />
            </label>
            <label className="settings-field span-2">
              状态检查 Endpoint（可选，statusEndpoint）
              <input
                className="mono"
                value={cfg.seedance.statusEndpoint}
                onChange={event => update({ seedance: { statusEndpoint: event.target.value } })}
                placeholder="留空则按协议自动探测"
              />
            </label>
            {cfg.seedance.transport === 'mcp-http' ? <>
              <label className="settings-field">
                自定义 MCP 工具名 (mcpToolName)
                <input
                  className="mono"
                  value={cfg.seedance.mcpToolName}
                  onChange={event => update({ seedance: { mcpToolName: event.target.value } })}
                  placeholder="留空自动使用 JianyingHubMCP 工具流"
                />
              </label>
              <label className="settings-field">
                剪映工作区类型 (jianyingKind)
                <select
                  aria-label="Seedance 剪映类型"
                  value={cfg.seedance.jianyingKind}
                  onChange={event => update({ seedance: { jianyingKind: event.target.value as SeedanceJianyingKind } })}
                >
                  {SEEDANCE_KINDS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              <label className="settings-field span-2">
                本地 Token 文件路径 (tokenFilePath，可选)
                <input
                  className="mono"
                  value={cfg.seedance.tokenFilePath}
                  onChange={event => update({ seedance: { tokenFilePath: event.target.value } })}
                  placeholder="留空默认读取 %LOCALAPPDATA%\JianyingHubMCP\http-device-token"
                />
              </label>
            </> : null}
            <label className="settings-field span-2">
              Bearer Token 环境变量名 (apiKeyEnv，可选)
              <input
                className="mono"
                value={cfg.seedance.apiKeyEnv}
                onChange={event => update({ seedance: { apiKeyEnv: event.target.value } })}
                placeholder="例如 SEEDANCE_MCP_TOKEN"
                autoComplete="off"
              />
              <small>仅记录环境变量名，不保存密钥明文。</small>
            </label>
          </>}
        </div>
      </div>
    ) : null}

    {cfg.provider === 'flow' ? (
      <div className="settings-item video-provider-panel">
        <div className="video-panel-head">
          <div>
            <h3>本地 Flow 配置</h3>
            <p className="settings-help">支持本地回环 HTTP 视频网关（免付费确认）、本地 CLI，或需显式授权的远程 HTTPS 视频接口。</p>
          </div>
          {flowStatus ? <Tag tone={flowStatus.ready ? 'ok' : 'wait'}>{flowStatus.detail}</Tag> : null}
        </div>
        <div className="settings-grid">
          <label className="settings-field">
            接入方式 (transport)
            <select
              aria-label="Flow 接入方式"
              value={cfg.flow.transport}
              onChange={event => update({ flow: { transport: event.target.value as FlowTransport } })}
            >
              {FLOW_TRANSPORTS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="settings-field">
            模型名 (model)
            <input
              className="mono"
              value={cfg.flow.model}
              onChange={event => update({ flow: { model: event.target.value } })}
              placeholder="veo-3.1-lite"
            />
          </label>

          {cfg.flow.transport === 'local-cli' ? <>
            <label className="settings-field span-2">
              本地命令路径 (command)
              <input
                className="mono"
                value={cfg.flow.command}
                onChange={event => update({ flow: { command: event.target.value } })}
                placeholder="例如 python 或 F:\Tools\flow-video-cli.exe"
              />
            </label>
            <label className="settings-field span-2">
              命令行参数 (args，每行一个)
              <ArgLinesTextarea
                ariaLabel="Flow 命令行参数"
                value={cfg.flow.args}
                onChange={args => update({ flow: { args } })}
                placeholder={'F:\\Tools\\flow_cli.py\n--format=mp4'}
              />
            </label>
            <label className="settings-field">
              环境变量名（可选）
              <input
                className="mono"
                value={cfg.flow.apiKeyEnv}
                onChange={event => update({ flow: { apiKeyEnv: event.target.value } })}
                placeholder="例如 FLOW_API_KEY"
                autoComplete="off"
              />
            </label>
          </> : <>
            <label className="settings-field span-2">
              视频生成 Endpoint
              <input
                className="mono"
                value={cfg.flow.endpoint}
                onChange={event => update({ flow: { endpoint: event.target.value } })}
                placeholder="http://127.0.0.1:18792/v1/videos/generations"
              />
            </label>
            <label className="settings-field span-2">
              状态检查 Endpoint（可选，statusEndpoint）
              <input
                className="mono"
                value={cfg.flow.statusEndpoint}
                onChange={event => update({ flow: { statusEndpoint: event.target.value } })}
                placeholder="留空则默认按提交返回的任务 URL 轮询"
              />
            </label>
            <label className="settings-field">
              API Key 环境变量名（本地回环可选）
              <input
                className="mono"
                value={cfg.flow.apiKeyEnv}
                onChange={event => update({ flow: { apiKeyEnv: event.target.value } })}
                placeholder="例如 FLOW_API_KEY"
                autoComplete="off"
              />
            </label>
          </>}

          <label className="settings-field">
            轮询间隔（ms）
            <input
              type="number"
              min={500}
              max={30_000}
              step={500}
              value={cfg.flow.pollIntervalMs}
              onChange={event => {
                const parsed = clampInt(event.target.value, 500, 30_000);
                if (parsed !== null) update({ flow: { pollIntervalMs: parsed } });
              }}
            />
          </label>

          {cfg.flow.transport === 'local-http' ? (
            <label className="span-2 paid-call-consent">
              <input
                type="checkbox"
                checked={cfg.flow.allowPaidCalls}
                onChange={event => update({ flow: { allowPaidCalls: event.target.checked } })}
              />
              <span>
                <b>允许调用非回环 HTTPS 计费接口 (allowPaidCalls)</b>
                <small>本机回环地址（127.0.0.1 / localhost）无需勾选；填写远程 HTTPS 地址时必须勾选确认。</small>
              </span>
            </label>
          ) : null}
        </div>
      </div>
    ) : null}
  </section>;
}
