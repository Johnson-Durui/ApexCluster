// 分工与小模型 (#env-routing): the team by kind of task, the team plan before sending, and the small model that may
// answer the first message of a chat. The names in the settings file (fabelOrchestrator, smallModelGuard) are older.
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
        <h2 id="env-routing-heading">分工与小模型</h2>
        <p>谁来做：按任务类型选分工，或发送前先排好分工。要不要让便宜的小模型先回答简单的话，也在这里决定。</p>
      </div>
    </div>

    <div className="settings-collection">
      <div className="settings-item routing-group" aria-label="按任务类型选分工">
        <div className="routing-group-head">
          <div>
            <h3>按任务类型选分工</h3>
            <p className="settings-help">设计、PPT、网页和软件界面交给 Claude Design；论文、综述和统计交给 Astra 6.2 Max 与 Claude Science。其中有型号在这台电脑上不能用时，由默认的分工来做，并在聊天的设置里写明。</p>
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
            启用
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

      <div className="settings-item routing-group" aria-label="分工计划">
        <div className="routing-group-head">
          <div>
            <h3>分工计划</h3>
            <p className="settings-help">发送前先由一个模型写出谁来做、分几步做，你看过再开始。</p>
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
            启用
          </label>
        </div>
        <div className="settings-grid">
          <label className="settings-field">
            写计划的型号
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
            写计划的推理档位
            <select
              aria-label="写计划的推理档位"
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
            型号不能用时，由程序按规则排分工
          </label>
        </div>
      </div>

      <div className="settings-item routing-group" aria-label="小模型先看一眼">
        <div className="routing-group-head">
          <div>
            <h3>小模型先看一眼</h3>
            <p className="settings-help">默认关闭，所有消息都交给主 Agent。打开后，新对话的第一条短消息会多调用一次便宜的小模型：只是打招呼或一句话能答的，由它直接回答，不启动团队。派子任务时也先问它是不是和正在做的重复。你的消息不会被取消。</p>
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
            启用
          </label>
        </div>
        <div className="settings-grid">
          <label className="settings-field">
            小模型
            <select
              aria-label="小模型"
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
            子任务相似到多少算重复（{Math.round(guard.dedupThreshold * 100)}%）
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
            小模型只看多少字以内的消息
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
              checked={guard.dedupEnabled && guard.dedupCheckSubtasks}
              onChange={event => {
                const on = event.target.checked;
                onChange(current => updateSmallModelGuard(current, { dedupEnabled: on, dedupCheckSubtasks: on }));
              }}
            />
            同样的子任务还在做时，不再派第二份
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
            打招呼和一句话的问题由小模型直接回答
          </label>
        </div>
      </div>
    </div>
  </section>;
}
