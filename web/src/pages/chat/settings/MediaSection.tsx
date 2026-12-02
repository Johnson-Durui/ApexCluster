// 多模态服务 (#env-media): image provider selection (local Codex, local-first GPT Image 2.6, or separately billed API).
// "以上方运行状态为准" stays true because the Environment page renders 运行状态 above this section.
import { useEffect, useRef, useState } from 'react';
import type {
  ChatSettings,
  CodexMediaSetting,
  GptImageComplexity,
  GptImageMediaConfig,
  GptImageMode,
  GptImageOutputFormat,
  GptImageQuality,
  MediaSetting,
} from '../../../lib/chat-api';

const mediaLabels = { vision: '视觉理解', image: '图像生成' } as const;
type ApiMediaKind = keyof typeof mediaLabels;
export type MediaProvider = 'codex' | 'gpt-image-2.6' | 'api';

export const GPT_IMAGE_LOCAL_ENDPOINT = 'http://127.0.0.1:8045/v1/images/generations';
export const GPT_IMAGE_LOCAL_EDIT_ENDPOINT = 'http://127.0.0.1:8045/v1/images/edits';
export const GPT_IMAGE_OPENAI_ENDPOINT = 'https://api.openai.com/v1/images/generations';
export const GPT_IMAGE_OPENAI_EDIT_ENDPOINT = 'https://api.openai.com/v1/images/edits';

const GPT_IMAGE_MODES: ReadonlyArray<{ value: GptImageMode; label: string }> = [
  { value: 'local-http', label: '本地回环网关 (local-http)' },
  { value: 'local-cli', label: '本地命令行工具 (local-cli)' },
  { value: 'openai-api', label: 'OpenAI 官方 API (openai-api, 需勾选付费确认)' },
];

const GPT_IMAGE_MODELS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'gpt-image-2.6-sunburst', label: 'gpt-image-2.6-sunburst（高质量）' },
  { value: 'gpt-image-2.6-flare', label: 'gpt-image-2.6-flare（快速）' },
];

const GPT_IMAGE_QUALITIES: ReadonlyArray<{ value: GptImageQuality; label: string }> = [
  { value: 'auto', label: 'auto（自动）' },
  { value: 'low', label: 'low（低）' },
  { value: 'medium', label: 'medium（中）' },
  { value: 'high', label: 'high（高）' },
  { value: 'xhigh', label: 'xhigh（超高）' },
  { value: 'max', label: 'max（最高）' },
];

const GPT_IMAGE_COMPLEXITIES: ReadonlyArray<{ value: GptImageComplexity; label: string }> = [
  { value: 'auto', label: 'auto（自动）' },
  { value: 'low', label: 'low（低）' },
  { value: 'medium', label: 'medium（中）' },
  { value: 'high', label: 'high（高）' },
];

const GPT_IMAGE_FORMATS: ReadonlyArray<{ value: GptImageOutputFormat; label: string }> = [
  { value: 'png', label: 'PNG (.png)' },
  { value: 'jpeg', label: 'JPEG (.jpeg)' },
  { value: 'webp', label: 'WebP (.webp)' },
];

export const newMedia = (kind: ApiMediaKind): MediaSetting => ({
  enabled: true,
  endpoint: 'http://127.0.0.1:8000/v1',
  model: '请填写模型名',
  apiKeyEnv: kind === 'vision' ? 'VISION_API_KEY' : 'IMAGE_API_KEY',
  allowPaidCalls: false,
  timeoutMs: 30_000,
  maxOutputBytes: 32 * 1024 * 1024,
});

export const newCodexMedia = (): CodexMediaSetting => ({
  enabled: true,
  allowSubscriptionCalls: false,
  timeoutMs: 180_000,
});

export const newGptImageMedia = (): GptImageMediaConfig => ({
  enabled: true,
  mode: 'local-http',
  model: 'gpt-image-2.6-sunburst',
  endpoint: GPT_IMAGE_LOCAL_ENDPOINT,
  editEndpoint: GPT_IMAGE_LOCAL_EDIT_ENDPOINT,
  apiKeyEnv: '',
  allowPaidCalls: false,
  command: '',
  args: [],
  quality: 'high',
  complexity: 'medium',
  outputFormat: 'png',
  timeoutMs: 180_000,
  maxOutputBytes: 32 * 1024 * 1024,
});

export const mediaProvider = (settings: ChatSettings): MediaProvider =>
  settings.media.gptImage?.enabled ? 'gpt-image-2.6' : settings.media.codex?.enabled ? 'codex' : 'api';

export function selectMediaProvider(settings: ChatSettings, provider: MediaProvider): ChatSettings {
  const nextMedia = { ...settings.media };
  if (provider === 'codex') {
    nextMedia.codex = { ...(settings.media.codex ?? newCodexMedia()), enabled: true };
    if (settings.media.gptImage) nextMedia.gptImage = { ...settings.media.gptImage, enabled: false };
  } else if (provider === 'gpt-image-2.6') {
    nextMedia.gptImage = { ...(settings.media.gptImage ?? newGptImageMedia()), enabled: true };
    if (settings.media.codex) nextMedia.codex = { ...settings.media.codex, enabled: false };
  } else {
    if (settings.media.codex) nextMedia.codex = { ...settings.media.codex, enabled: false };
    if (settings.media.gptImage) nextMedia.gptImage = { ...settings.media.gptImage, enabled: false };
  }
  return { ...settings, media: nextMedia };
}

export function updateCodexMedia(settings: ChatSettings, patch: Partial<CodexMediaSetting>): ChatSettings {
  return { ...settings, media: { ...settings.media, codex: { ...(settings.media.codex ?? newCodexMedia()), ...patch } } };
}

export function updateGptImageMedia(settings: ChatSettings, patch: Partial<GptImageMediaConfig>): ChatSettings {
  const current = settings.media.gptImage ?? newGptImageMedia();
  return {
    ...settings,
    media: {
      ...settings.media,
      gptImage: {
        ...current,
        ...patch,
        args: patch.args !== undefined ? [...patch.args] : [...current.args],
      },
    },
  };
}

function isLoopbackEndpoint(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
  } catch {
    return false;
  }
}

export function parseArgLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
}

/** Controlled newline-delimited CLI argument list that preserves trailing newlines while typing. */
export function ArgLinesTextarea({
  value,
  onChange,
  placeholder,
  ariaLabel,
  rows = 3,
}: {
  value: string[];
  onChange(args: string[]): void;
  placeholder?: string;
  ariaLabel?: string;
  rows?: number;
}) {
  const normalized = value.join('\n');
  const [text, setText] = useState(normalized);
  const lastNormalized = useRef(normalized);

  useEffect(() => {
    if (normalized !== lastNormalized.current) {
      lastNormalized.current = normalized;
      setText(normalized);
    }
  }, [normalized]);

  return (
    <textarea
      className="mono"
      rows={rows}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={text}
      onChange={event => {
        const nextText = event.target.value;
        const parsed = parseArgLines(nextText);
        lastNormalized.current = parsed.join('\n');
        setText(nextText);
        onChange(parsed);
      }}
      onBlur={() => {
        const cleaned = parseArgLines(text).join('\n');
        lastNormalized.current = cleaned;
        setText(cleaned);
      }}
    />
  );
}

function ApiMediaItem({ kind, settings, onChange }: { kind: ApiMediaKind; settings: ChatSettings; onChange(next: ChatSettings): void }) {
  const item = settings.media[kind];
  const update = (patch: Partial<MediaSetting>) => onChange({ ...settings, media: { ...settings.media, [kind]: { ...(item ?? newMedia(kind)), ...patch } } });
  const summary = item?.enabled ? item.allowPaidCalls ? '已配置，待运行状态确认' : '未授权独立计费 API' : item ? '已停用' : '未配置';
  return <details className="settings-item media-setting" open={!!item}>
    <summary><b>{mediaLabels[kind]}</b><span>{summary}</span></summary>
    <div className="settings-grid">
      <label className="settings-switch"><input type="checkbox" checked={item?.enabled ?? false} onChange={event => update({ enabled: event.target.checked })} />启用</label>
      <label className="settings-field">模型<input className="mono" value={item?.model ?? ''} onChange={event => update({ model: event.target.value })} /></label>
      <label className="settings-field span-2">Endpoint<input className="mono" value={item?.endpoint ?? ''} onChange={event => update({ endpoint: event.target.value })} placeholder="https://…" /></label>
      {kind === 'image' ? <label className="settings-field span-2">编辑 Endpoint（可选）<input className="mono" value={item?.editEndpoint ?? ''} onChange={event => update({ editEndpoint: event.target.value || undefined })} /></label> : null}
      <label className="settings-field span-2">API Key 环境变量名<input className="mono" value={item?.apiKeyEnv ?? ''} onChange={event => update({ apiKeyEnv: event.target.value })} autoComplete="off" /><small>例如 IMAGE_API_KEY；这里不会接收或显示密钥值。</small></label>
      <label className="span-2 paid-call-consent"><input type="checkbox" checked={item?.allowPaidCalls ?? false} onChange={event => update({ allowPaidCalls: event.target.checked })} /><span><b>允许通过该服务调用独立计费 API</b><small>未勾选时不会暴露对应图片或视觉工具。</small></span></label>
    </div>
    {item ? <button type="button" className="ghost compact settings-remove" onClick={() => { const media = { ...settings.media }; delete media[kind]; onChange({ ...settings, media }); }}>移除配置</button> : null}
  </details>;
}

function GptImageConfigPanel({ settings, onChange }: { settings: ChatSettings; onChange(next: ChatSettings): void }) {
  const cfg = settings.media.gptImage ?? newGptImageMedia();
  const update = (patch: Partial<GptImageMediaConfig>) => onChange(updateGptImageMedia(settings, { enabled: true, ...patch }));
  const isPresetModel = GPT_IMAGE_MODELS.some(option => option.value === cfg.model);
  const needsPaidConsent =
    cfg.mode === 'openai-api'
    || (cfg.mode === 'local-http' && (!isLoopbackEndpoint(cfg.endpoint) || (Boolean(cfg.editEndpoint?.trim()) && !isLoopbackEndpoint(cfg.editEndpoint ?? ''))));

  function handleModeChange(mode: GptImageMode) {
    const patch: Partial<GptImageMediaConfig> = { mode };
    if (mode === 'openai-api') {
      if (!cfg.endpoint || cfg.endpoint === GPT_IMAGE_LOCAL_ENDPOINT) patch.endpoint = GPT_IMAGE_OPENAI_ENDPOINT;
      if (!cfg.editEndpoint || cfg.editEndpoint === GPT_IMAGE_LOCAL_EDIT_ENDPOINT) patch.editEndpoint = GPT_IMAGE_OPENAI_EDIT_ENDPOINT;
      if (!cfg.apiKeyEnv) patch.apiKeyEnv = 'OPENAI_API_KEY';
    } else if (mode === 'local-http') {
      if (!cfg.endpoint || cfg.endpoint === GPT_IMAGE_OPENAI_ENDPOINT) patch.endpoint = GPT_IMAGE_LOCAL_ENDPOINT;
      if (!cfg.editEndpoint || cfg.editEndpoint === GPT_IMAGE_OPENAI_EDIT_ENDPOINT) patch.editEndpoint = GPT_IMAGE_LOCAL_EDIT_ENDPOINT;
    }
    update(patch);
  }

  return <div className="gpt-image-config">
    <div className="gpt-image-head">
      <b>GPT Image 2.6 配置（本机优先）</b>
      <p>默认通过本机回环网关或本机 CLI 调用，免付费确认；失败时直接报错，不会静默回退到 Codex 或其他 API。</p>
    </div>

    <div className="settings-grid">
      <label className="settings-field span-2">
        接入方式
        <select
          aria-label="GPT Image 2.6 接入方式"
          value={cfg.mode}
          onChange={event => handleModeChange(event.target.value as GptImageMode)}
        >
          {GPT_IMAGE_MODES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>

      <label className="settings-field">
        模型预设
        <select
          aria-label="GPT Image 2.6 模型预设"
          value={isPresetModel ? cfg.model : '__custom__'}
          onChange={event => {
            if (event.target.value !== '__custom__') update({ model: event.target.value });
          }}
        >
          {GPT_IMAGE_MODELS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          <option value="__custom__">自定义模型（在右侧填写）</option>
        </select>
      </label>

      <label className="settings-field">
        模型 ID（支持自定义）
        <input
          className="mono"
          aria-label="GPT Image 2.6 模型名"
          value={cfg.model}
          onChange={event => update({ model: event.target.value })}
          placeholder="gpt-image-2.6-sunburst"
        />
      </label>

      <label className="settings-field">
        画质 (quality)
        <select
          aria-label="GPT Image 2.6 画质"
          value={cfg.quality}
          onChange={event => update({ quality: event.target.value as GptImageQuality })}
        >
          {GPT_IMAGE_QUALITIES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>

      <label className="settings-field">
        复杂度 (complexity)
        <select
          aria-label="GPT Image 2.6 复杂度"
          value={cfg.complexity}
          onChange={event => update({ complexity: event.target.value as GptImageComplexity })}
        >
          {GPT_IMAGE_COMPLEXITIES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>

      <label className="settings-field">
        输出格式 (outputFormat)
        <select
          aria-label="GPT Image 2.6 输出格式"
          value={cfg.outputFormat}
          onChange={event => update({ outputFormat: event.target.value as GptImageOutputFormat })}
        >
          {GPT_IMAGE_FORMATS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>

      <label className="settings-field">
        超时时间（ms）
        <input
          type="number"
          min={1_000}
          max={300_000}
          step={1_000}
          value={cfg.timeoutMs}
          onChange={event => {
            const parsed = Number.parseInt(event.target.value, 10);
            if (!Number.isFinite(parsed)) return;
            update({ timeoutMs: Math.min(300_000, Math.max(1_000, parsed)) });
          }}
        />
      </label>

      {cfg.mode === 'local-cli' ? <>
        <label className="settings-field span-2">
          本地命令路径 (command)
          <input
            className="mono"
            value={cfg.command}
            onChange={event => update({ command: event.target.value })}
            placeholder="例如 python 或 F:\Tools\gpt-image-26.exe"
          />
          <small>以 shell: false 直接执行，避免命令注入。</small>
        </label>
        <label className="settings-field span-2">
          命令行参数 (args，每行一个)
          <ArgLinesTextarea
            ariaLabel="GPT Image 2.6 命令行参数"
            value={cfg.args}
            onChange={args => update({ args })}
            placeholder={'F:\\Tools\\gpt_image_cli.py\n--output-json'}
          />
        </label>
        <label className="settings-field span-2">
          环境变量名（可选，供本地 CLI 读取）
          <input
            className="mono"
            value={cfg.apiKeyEnv}
            onChange={event => update({ apiKeyEnv: event.target.value })}
            placeholder="留空即可，或填环境变量名"
            autoComplete="off"
          />
        </label>
      </> : <>
        <label className="settings-field span-2">
          生成 Endpoint
          <input
            className="mono"
            value={cfg.endpoint}
            onChange={event => update({ endpoint: event.target.value })}
            placeholder={cfg.mode === 'openai-api' ? GPT_IMAGE_OPENAI_ENDPOINT : GPT_IMAGE_LOCAL_ENDPOINT}
          />
        </label>
        <label className="settings-field span-2">
          参考图编辑 Endpoint（可选）
          <input
            className="mono"
            value={cfg.editEndpoint ?? ''}
            onChange={event => update({ editEndpoint: event.target.value })}
            placeholder={cfg.mode === 'openai-api' ? GPT_IMAGE_OPENAI_EDIT_ENDPOINT : GPT_IMAGE_LOCAL_EDIT_ENDPOINT}
          />
        </label>
        <label className="settings-field span-2">
          {cfg.mode === 'openai-api' ? 'API Key 环境变量名' : 'API Key 环境变量名（本地回环可选）'}
          <input
            className="mono"
            value={cfg.apiKeyEnv}
            onChange={event => update({ apiKeyEnv: event.target.value })}
            placeholder={cfg.mode === 'openai-api' ? 'OPENAI_API_KEY' : '本机回环网关可留空'}
            autoComplete="off"
          />
          <small>这里只填写环境变量名，不会接收或显示密钥值。</small>
        </label>
      </>}

      {needsPaidConsent ? (
        <label className="span-2 paid-call-consent">
          <input
            type="checkbox"
            checked={cfg.allowPaidCalls}
            onChange={event => update({ allowPaidCalls: event.target.checked })}
          />
          <span>
            <b>允许调用 OpenAI 官方 / 外部计费 API</b>
            <small>未勾选时不会调用非本机回环的外部计费接口。</small>
          </span>
        </label>
      ) : (
        <p className="span-2 settings-help">
          当前为本机回环 / 本机命令行模式，无需勾选外部计费授权。
        </p>
      )}
    </div>
  </div>;
}

export function MediaSettingsSection({ settings, onChange }: { settings: ChatSettings; onChange: (next: ChatSettings) => void }) {
  const provider = mediaProvider(settings);
  const updateCodex = (patch: Partial<CodexMediaSetting>) => onChange(updateCodexMedia(settings, patch));
  return <section className="panel settings-card media-provider-settings" id="env-media" aria-labelledby="env-media-heading">
    <div className="settings-section-title"><div><h2 id="env-media-heading">多模态服务</h2><p>选择图片理解、生成和参考图编辑使用的服务。实际可用状态以上方运行状态为准。</p></div></div>
    <fieldset className="media-provider-choice">
      <legend>图片提供方</legend>
      <label className={provider === 'codex' ? 'is-selected' : ''}><input type="radio" name="media-provider" value="codex" checked={provider === 'codex'} onChange={() => onChange(selectMediaProvider(settings, 'codex'))} /><span><b>本机 GPT</b><small>复用已登录的 Codex 与现有订阅，不需要填写地址、模型或密钥。</small></span></label>
      <label className={provider === 'gpt-image-2.6' ? 'is-selected' : ''}><input type="radio" name="media-provider" value="gpt-image-2.6" checked={provider === 'gpt-image-2.6'} onChange={() => onChange(selectMediaProvider(settings, 'gpt-image-2.6'))} /><span><b>GPT Image 2.6（本机优先）</b><small>支持 Sunburst / Flare 与自定义模型，优先本地回环网关或本地 CLI，也可选 OpenAI 官方接口。</small></span></label>
      <label className={provider === 'api' ? 'is-selected' : ''}><input type="radio" name="media-provider" value="api" checked={provider === 'api'} onChange={() => onChange(selectMediaProvider(settings, 'api'))} /><span><b>自定义 API</b><small>使用单独配置的视觉与图片接口，计费授权分别管理。</small></span></label>
    </fieldset>
    {provider === 'codex' ? <div className="native-media-config">
      <div><b>本机图片能力</b><p>图片由受控工具生成并作为真实文件交付。保存后仍需运行层验证本机能力，未通过时不会静默切换到 API。</p></div>
      <label className="paid-call-consent subscription-call-consent"><input type="checkbox" checked={settings.media.codex?.allowSubscriptionCalls ?? false} onChange={event => updateCodex({ enabled: true, allowSubscriptionCalls: event.target.checked })} /><span><b>允许使用现有订阅额度</b><small>未勾选时不会调用本机 GPT 图片能力。</small></span></label>
    </div> : provider === 'gpt-image-2.6' ? (
      <GptImageConfigPanel settings={settings} onChange={onChange} />
    ) : <div className="settings-collection api-media-settings">{(['vision', 'image'] as const).map(kind => <ApiMediaItem key={kind} kind={kind} settings={settings} onChange={onChange} />)}</div>}
  </section>;
}
