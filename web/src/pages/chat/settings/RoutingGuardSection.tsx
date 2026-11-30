// 路由、编排与守卫 (#env-routing): Auto Scene Routing (Claude Design / Astra 6.2 Max + Claude Science),
// Fabel Rapid Orchestrator, and Small-Model Guard (dedup auto-cancel + chitchat direct-answer fast-path).
import type {
  ChatSettings,
  EffortLevel,
  FabelOrchestratorConfig,
  SceneRoutingConfig,
  SmallModelGuardConfig,
} from '../../../lib/chat-api';
import {
  effectiveFabelOrchestrator,
  effectiveSceneRouting,
  effectiveSmallModelGuard,
} from './settingsDraft';

const EFFORT_OPTIONS: readonly EffortLevel[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export const RECOMMENDED_SMALL_MODEL_OPTIONS = [
  'gpt-6-luna',
  'claude-haiku-5-5',
  'deepseek-flash',
  'muse-ember-1.0',
] as const;

export function updateSceneRouting(
  settings: ChatSettings,
  patch: Partial<SceneRoutingConfig>,
): ChatSettings {
  const next: SceneRoutingConfig = { ...effectiveSceneRouting(settings), ...patch };
  if (patch.claudeDesignBaseUrl !== undefined && !patch.claudeDesignBaseUrl.trim()) {
    delete next.claudeDesignBaseUrl;
  }
  if (patch.claudeScienceBaseUrl !== undefined && !patch.claudeScienceBaseUrl.trim()) {
    delete next.claudeScienceBaseUrl;
  }
  return { ...settings, sceneRouting: next };
}

export function updateFabelOrchestrator(
  settings: ChatSettings,
  patch: Partial<FabelOrchestratorConfig>,
): ChatSettings {
  return {
    ...settings,
    fabelOrchestrator: { ...effectiveFabelOrchestrator(settings), ...patch },
  };
}

export function updateSmallModelGuard(
  settings: ChatSettings,
  patch: Partial<SmallModelGuardConfig>,
): ChatSettings {
  return {
    ...settings,
    smallModelGuard: { ...effectiveSmallModelGuard(settings), ...patch },
  };
}

export interface RoutingGuardSectionProps {
  settings: ChatSettings;
  onChange(update: (current: ChatSettings) => ChatSettings): void;
}

export function RoutingGuardSection({ settings, onChange }: RoutingGuardSectionProps) {
  const scene = effectiveSceneRouting(settings);
  const fabel = effectiveFabelOrchestrator(settings);
  const guard = effectiveSmallModelGuard(settings);
  const smallModels = RECOMMENDED_SMALL_MODEL_OPTIONS.includes(guard.model as (typeof RECOMMENDED_SMALL_MODEL_OPTIONS)[number])
    ? [...RECOMMENDED_SMALL_MODEL_OPTIONS]
    : [guard.model, ...RECOMMENDED_SMALL_MODEL_OPTIONS];

  return <section className="panel settings-card" id="env-routing" aria-labelledby="env-routing-heading">
    <div className="settings-section-title">
      <div>
        <h2 id="env-routing-heading">智能路由、Fabel 编排与小模型守卫</h2>
        <p>配置场景自动路由（Claude Design / Astra 6.2 Max + Claude Science）、Fabel 快速编排器及小模型去重/直答守卫。</p>
      </div>
    </div>

    <div className="settings-collection">
      <div className="settings-item routing-group" aria-label="自动场景路由">
        <div className="routing-group-head">
          <div>
            <h3>自动场景路由</h3>
            <p className="settings-help">美术/PPT/网页/软件界面任务自动切入 Claude Design (`claudedesign`)；学术论文/综述/统计任务自动匹配 Astra 6.2 Max + Claude Science。</p>
          </div>
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={scene.enabled}
              onChange={event => {
                const enabled = event.target.checked;
                onChange(current => updateSceneRouting(current, { enabled }));
              }}
            />
            启用自动场景路由
          </label>
        </div>
        <div className="settings-grid">
          <label className="settings-field">
            Claude Design 目标模型 (`claudedesign`)
            <input
              className="mono"
              value={scene.claudeDesignModel}
              onChange={event => {
                const claudeDesignModel = event.target.value;
                onChange(current => updateSceneRouting(current, { claudeDesignModel }));
              }}
              placeholder="claude-opus-5-5"
            />
          </label>
          <label className="settings-field">
            Claude Design 自定义 Base URL（可选）
            <input
              className="mono"
              value={scene.claudeDesignBaseUrl ?? ''}
              onChange={event => {
                const claudeDesignBaseUrl = event.target.value;
                onChange(current => updateSceneRouting(current, { claudeDesignBaseUrl }));
              }}
              placeholder="默认官方接口，可选 HTTPS 或本机地址"
            />
          </label>
          <label className="settings-field">
            学术主模型 (`astra6.2max`)
            <input
              className="mono"
              value={scene.astraScienceModel}
              onChange={event => {
                const astraScienceModel = event.target.value;
                onChange(current => updateSceneRouting(current, { astraScienceModel }));
              }}
              placeholder="gpt-6.2-astra"
            />
          </label>
          <label className="settings-field">
            Astra 推理档位
            <select
              aria-label="Astra 推理档位"
              value={scene.astraScienceEffort}
              onChange={event => {
                const astraScienceEffort = event.target.value as EffortLevel;
                onChange(current => updateSceneRouting(current, { astraScienceEffort }));
              }}
            >
              {EFFORT_OPTIONS.map(level => <option key={level} value={level}>{level}</option>)}
            </select>
          </label>
          <label className="settings-field">
            Claude Science 目标模型 (`claude-science`)
            <input
              className="mono"
              value={scene.claudeScienceModel}
              onChange={event => {
                const claudeScienceModel = event.target.value;
                onChange(current => updateSceneRouting(current, { claudeScienceModel }));
              }}
              placeholder="claude-opus-5-5"
            />
          </label>
          <label className="settings-field">
            Claude Science 自定义 Base URL（可选）
            <input
              className="mono"
              value={scene.claudeScienceBaseUrl ?? ''}
              onChange={event => {
                const claudeScienceBaseUrl = event.target.value;
                onChange(current => updateSceneRouting(current, { claudeScienceBaseUrl }));
              }}
              placeholder="默认官方接口，可选 HTTPS 或本机地址"
            />
          </label>
        </div>
      </div>

      <div className="settings-item routing-group" aria-label="Fabel 快速编排器">
        <div className="routing-group-head">
          <div>
            <h3>Fabel 快速编排器</h3>
            <p className="settings-help">发送前由 Claude Fable 快速生成结构化多 Agent 团队与执行步骤，一键启动协作。</p>
          </div>
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={fabel.enabled}
              onChange={event => {
                const enabled = event.target.checked;
                onChange(current => updateFabelOrchestrator(current, { enabled }));
              }}
            />
            启用 Fabel 编排
          </label>
        </div>
        <div className="settings-grid">
          <label className="settings-field">
            编排模型
            <input
              className="mono"
              value={fabel.model}
              onChange={event => {
                const model = event.target.value;
                onChange(current => updateFabelOrchestrator(current, { model }));
              }}
              placeholder="claude-fable-5-2"
            />
          </label>
          <label className="settings-field">
            编排推理档位
            <select
              aria-label="Fabel 编排推理档位"
              value={fabel.effort}
              onChange={event => {
                const effort = event.target.value as EffortLevel;
                onChange(current => updateFabelOrchestrator(current, { effort }));
              }}
            >
              {EFFORT_OPTIONS.map(level => <option key={level} value={level}>{level}</option>)}
            </select>
          </label>
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={fabel.fallbackToHeuristic}
              onChange={event => {
                const fallbackToHeuristic = event.target.checked;
                onChange(current => updateFabelOrchestrator(current, { fallbackToHeuristic }));
              }}
            />
            API 不可用时允许启发式回退
          </label>
        </div>
      </div>

      <div className="settings-item routing-group" aria-label="小模型守卫">
        <div className="routing-group-head">
          <div>
            <h3>小模型去重与直答守卫</h3>
            <p className="settings-help">使用低成本小模型拦截重复/相似提问并自动取消冗余子任务；对寒暄或低价值简单问题直接快速作答，节省旗舰额度。</p>
          </div>
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={guard.enabled}
              onChange={event => {
                const enabled = event.target.checked;
                onChange(current => updateSmallModelGuard(current, { enabled }));
              }}
            />
            启用小模型守卫
          </label>
        </div>
        <div className="settings-grid">
          <label className="settings-field">
            守卫小模型
            <select
              aria-label="守卫小模型"
              className="mono"
              value={guard.model}
              onChange={event => {
                const model = event.target.value;
                onChange(current => updateSmallModelGuard(current, { model }));
              }}
            >
              {smallModels.map(id => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
          <label className="settings-field">
            重复相似度阈值（{Math.round(guard.dedupThreshold * 100)}%）
            <input
              type="number"
              min={0.5}
              max={1}
              step={0.01}
              value={guard.dedupThreshold}
              onChange={event => {
                const parsed = Number(event.target.value);
                if (!Number.isFinite(parsed)) return;
                const clamped = Math.min(1, Math.max(0.5, parsed));
                onChange(current => updateSmallModelGuard(current, { dedupThreshold: clamped }));
              }}
            />
            <small>范围 0.50 – 1.00，默认 0.82</small>
          </label>
          <label className="settings-field">
            直答快路径最大字数
            <input
              type="number"
              min={16}
              max={500}
              step={1}
              value={guard.maxTrivialChars}
              onChange={event => {
                const parsed = Number.parseInt(event.target.value, 10);
                if (!Number.isFinite(parsed)) return;
                const clamped = Math.min(500, Math.max(16, parsed));
                onChange(current => updateSmallModelGuard(current, { maxTrivialChars: clamped }));
              }}
            />
          </label>
        </div>
        <div className="routing-switches">
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={guard.dedupEnabled}
              onChange={event => {
                const dedupEnabled = event.target.checked;
                onChange(current => updateSmallModelGuard(current, { dedupEnabled }));
              }}
            />
            重复/相似问题自动取消
          </label>
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={guard.dedupCheckSubtasks}
              onChange={event => {
                const dedupCheckSubtasks = event.target.checked;
                onChange(current => updateSmallModelGuard(current, { dedupCheckSubtasks }));
              }}
            />
            多 Agent 子任务重复派发自动去重
          </label>
          <label className="settings-switch">
            <input
              type="checkbox"
              checked={guard.trivialFastPathEnabled}
              onChange={event => {
                const trivialFastPathEnabled = event.target.checked;
                onChange(current => updateSmallModelGuard(current, { trivialFastPathEnabled }));
              }}
            />
            低价值/寒暄话题小模型直答快路径
          </label>
        </div>
      </div>
    </div>
  </section>;
}
