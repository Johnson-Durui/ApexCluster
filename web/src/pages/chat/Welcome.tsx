// Elevated ApexCluster v2.0 Command OS Welcome screen:
// Flagship hero, live 6-Lab readiness strip, 6 one-click starter mission cards (Architecture, Full-Stack Build,
// Design + Live Preview, Deep Research, Fabel Rapid Swarm, GrokBot/Muse Direct), Quick Setup / orca.yaml CTA,
// and exact demo entry string preserved for web/demo/vite.config.ts compatibility.
import { BrandMark, Icon, type IconName } from '../../components/ui';
import type { DriverCapability } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import type { SmartRouteTarget } from './composer/SmartRouteControls';
import { dispatchOpenFolderPicker, dispatchOpenQuickSetup, dispatchSwitchSurface, type WorkspaceSurface } from './surfaces/types';

interface MissionCard {
  id: string;
  icon: IconName;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  tag: string;
  promptZh: string;
  promptEn: string;
  target?: SmartRouteTarget;
  surface?: WorkspaceSurface;
}

const MISSIONS: ReadonlyArray<MissionCard> = [
  {
    id: 'arch',
    icon: 'layers',
    titleZh: '系统架构与方案评审',
    titleEn: 'Architecture & Review',
    descZh: '主控拆解需求并由多 Lab 独立评审边界与风险',
    descEn: 'Decompose requirements with cross-lab architecture review',
    tag: '6-Lab Auto',
    promptZh: '帮我梳理这个项目的整体架构、核心模块边界与可改进的工程风险：',
    promptEn: 'Audit this project architecture, core module boundaries, and engineering risks: ',
    target: 'auto',
  },
  {
    id: 'build',
    icon: 'review',
    titleZh: '全栈工程实现 + Diff 审查',
    titleEn: 'Full-Stack Build + Diff',
    descZh: '编写代码并打开右侧 Diff Review 实时行级审查',
    descEn: 'Implement features with live side-by-side Git Diff review',
    tag: 'Code + Diff',
    promptZh: '帮我定位并修复以下工程问题，并补齐单元测试：',
    promptEn: 'Locate and fix the following engineering issue with unit tests: ',
    target: 'auto',
    surface: 'diff',
  },
  {
    id: 'design',
    icon: 'monitor',
    titleZh: 'UI 视觉设计与实时预览',
    titleEn: 'Design + Live Preview',
    descZh: '自动路由 Claude Design 打造高级界面并实时预览',
    descEn: 'Auto-route to Claude Design with embedded localhost preview',
    tag: 'Claude Design',
    promptZh: '请为我设计并实现一个现代极简、高质感的响应式网页界面（UI/UX 设计与前端落地页）：',
    promptEn: 'Design and build a refined, minimalist responsive web UI / landing page for: ',
    target: 'auto',
    surface: 'preview',
  },
  {
    id: 'research',
    icon: 'scale',
    titleZh: '深度科研与学术写作',
    titleEn: 'Deep Research & Paper',
    descZh: '自动路由 Astra 6.2 Max + Claude Science 学术协作',
    descEn: 'Auto-route to Astra 6.2 Max + Claude Science pipeline',
    tag: 'Astra + Science',
    promptZh: '请协助我撰写一篇学术论文的方法论章节、消融实验设计与文献综述：',
    promptEn: 'Help draft a rigorous research paper methodology, ablation design, and literature review on: ',
    target: 'auto',
  },
  {
    id: 'fabel',
    icon: 'activity',
    titleZh: 'Fabel 急速多智能体编排',
    titleEn: 'Fabel Rapid Swarm',
    descZh: '一键生成 DAG 多角色协作计划并并行派发执行',
    descEn: 'Generate a structured multi-agent DAG plan and launch fast',
    tag: 'Fabel DAG',
    promptZh: '使用 Fabel 编排多智能体团队并行完成以下完整交付目标：',
    promptEn: 'Orchestrate a parallel multi-agent Fabel workflow to deliver: ',
    target: 'fabel',
    surface: 'observatory',
  },
  {
    id: 'bot',
    icon: 'message',
    titleZh: 'GrokBot / Muse 极速直连',
    titleEn: 'GrokBot / Muse Direct',
    descZh: '低延迟直连 xAI GrokBot 或 Meta Muse 快速问答',
    descEn: 'Low-latency direct conversation with GrokBot or Muse',
    tag: 'Direct Bot',
    promptZh: '@grokbot 帮我快速头脑风暴并对比几个关键方案：',
    promptEn: '@grokbot Quickly brainstorm and compare key approaches for: ',
    target: 'grokbot',
  },
];

const LAB_STRIP = [
  { id: 'anthropic', label: 'Claude', roles: ['claude', 'opus'] },
  { id: 'openai', label: 'Astra · Sol', roles: ['astra', 'sol'] },
  { id: 'google', label: 'Gemini', roles: ['carbon', 'hydrogen'] },
  { id: 'xai', label: 'Grok', roles: ['grok', 'grokbot'] },
  { id: 'deepseek', label: 'DeepSeek', roles: ['deepseek'] },
  { id: 'meta', label: 'Muse', roles: ['muse', 'mini'] },
];

export default function Welcome({
  workspaceName,
  capabilities = [],
  leaving,
  onStart,
  onDemo,
}: {
  workspaceName?: string;
  capabilities?: DriverCapability[];
  /** Sending: the block fades out (CSS, 160ms). */
  leaving: boolean;
  onStart(text: string, opts?: { target?: SmartRouteTarget; surface?: WorkspaceSurface }): void;
  onDemo(): void;
}) {
  const { locale, t } = useI18n();
  const readyCount = capabilities.filter(c => c.available).length;

  return (
    <div className={`welcome welcome-v2${leaving ? ' is-leaving' : ''}`}>
      <div className="welcome-hero-head">
        <BrandMark size={36} />
        <div className="welcome-hero-copy">
          <p className="welcome-kicker mono">
            ApexCluster v2.0 · {workspaceName ? t(`工作区：${workspaceName}`, `Workspace: ${workspaceName}`) : t('多 Lab 智能体指挥台', 'Multi-Lab Agent Command OS')}
          </p>
          <h2>
            {workspaceName
              ? t(`我们在 ${workspaceName} 中构建什么？`, `What are we shipping in ${workspaceName}?`)
              : t('今天，调度 6 大前沿实验室完成什么？', 'Orchestrate 6 frontier labs from one command deck.')}
          </h2>
        </div>
      </div>

      <p className="welcome-lede">
        {t(
          '写下目标即可。系统会自动路由最适合的实验室组合、在右侧实时呈现拓扑/代码差异/终端与本地预览，并在关键决策点停下来等你确认。',
          'State your goal. ApexCluster routes across 6 frontier labs, streams live topology, Git diff review, terminal, and localhost preview side-by-side, and pauses at human approval gates.',
        )}
      </p>

      {/* Live 6-Lab status strip */}
      <div className="welcome-lab-strip" aria-label={t('6-Lab 实时连接状态', '6-Lab live status')}>
        {LAB_STRIP.map(lab => {
          const isReady = capabilities.some(c => lab.roles.includes(c.role.toLowerCase()) && c.available);
          return (
            <span key={lab.id} className="welcome-lab-pill">
              <span className={`welcome-lab-dot${isReady ? ' is-ready' : ''}`} aria-hidden="true" />
              <span>{lab.label}</span>
            </span>
          );
        })}
        {readyCount > 0 ? (
          <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted, var(--muted))' }}>
            {t(`${readyCount} 个席位在线`, `${readyCount} seats online`)}
          </span>
        ) : null}
      </div>

      {/* 1-click starter mission cards */}
      <div className="welcome-missions" role="group" aria-label={t('快捷任务模板', 'Starter missions')}>
        {MISSIONS.map(m => (
          <button
            key={m.id}
            type="button"
            className="welcome-mission-card"
            onClick={() => {
              onStart(locale === 'en' ? m.promptEn : m.promptZh, { target: m.target, surface: m.surface });
              if (m.surface) dispatchSwitchSurface(m.surface);
            }}
          >
            <span className="welcome-mission-top">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Icon name={m.icon} size={14} />
                {t(m.titleZh, m.titleEn)}
              </span>
              <span className="welcome-mission-tag">{m.tag}</span>
            </span>
            <small>{t(m.descZh, m.descEn)}</small>
          </button>
        ))}
      </div>

      {/* Quick Setup / Import orca.yaml & Workspace CTA + exact Demo link */}
      <div className="welcome-cta-row">
        <button type="button" className="sf-pill-btn is-primary" onClick={dispatchOpenQuickSetup}>
          <Icon name="settings" size={12} />
          {t('10 秒快速配置 / 导入 orca.yaml', 'Quick Setup / Import orca.yaml')}
        </button>

        <button type="button" className="sf-pill-btn" onClick={dispatchOpenFolderPicker}>
          <Icon name="folder" size={12} />
          {workspaceName ? t('切换目录 / Git Worktree', 'Switch Folder / Worktree') : t('绑定项目目录 / Worktree', 'Bind Folder / Worktree')}
        </button>

        <p className="welcome-demo" style={{ marginLeft: 'auto' }}>
          <button type="button" className="btn-reset welcome-demo-link" onClick={onDemo}>
            演示一个完整项目 · 会议室预约工具 · 4 分钟 →
          </button>
          <small>{t('预设流程，不调用模型', 'Preset walkthrough · no model cost')}</small>
        </p>
      </div>
    </div>
  );
}
