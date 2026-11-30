// Smart composer controls: Direct Target selector (智能路由 / Fabel 快速编排 / @GrokBot / @Muse),
// live scene & small-model guard preview pill, inline one-click Bot deploy, and Fabel workflow plan preview card.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  deployBot,
  fetchBotsStatus,
  orchestrateWithFabelApi,
  previewChatRoute,
  type BotId,
  type BotStatusSnapshot,
  type ChatRoutePreviewResponse,
  type ChatScene,
  type ChatSceneSubtype,
  type FabelOrchestrateResponse,
} from '../../../lib/chat-api';
import { Icon, Status, Tag } from '../../../components/ui';
import { explain } from '../hooks/explain';

export type SmartRouteTarget = 'auto' | 'fabel' | 'grokbot' | 'muse';

export interface LocalScenePreview {
  scene: 'design' | 'academic';
  subtype: ChatSceneSubtype;
  profileId: 'claudedesign' | 'academic-astra-science';
  displayName: string;
  badgeText: string;
}

const TARGET_OPTIONS: ReadonlyArray<{
  value: SmartRouteTarget;
  label: string;
  title: string;
  botId?: BotId;
}> = [
  { value: 'auto', label: '智能路由', title: '按内容自动匹配 Claude Design（设计/PPT/网页/界面）或 Astra 6.2 Max + Claude Science（学术论文）' },
  { value: 'fabel', label: 'Fabel 快速编排', title: '由 Claude Fable 快速生成多 Agent 协作计划与执行步骤' },
  { value: 'grokbot', label: '@GrokBot', title: '直连 GrokBot 快速问答与对话', botId: 'grokbot' },
  { value: 'muse', label: '@Muse', title: '直连 Muse 快速问答与对话', botId: 'muse' },
];

const SUBTYPE_LABELS: Record<string, string> = {
  ppt: 'PPT 演示',
  web: '网页设计',
  software: '软件界面',
  visual: '视觉美术',
  paper: '学术论文',
  literature: '文献综述',
  review: '同行评审',
  stats: '统计分析',
  latex: 'LaTeX 排版',
};

const STEP_MODE_LABELS: Record<'read' | 'edit' | 'verify', string> = {
  read: '分析',
  edit: '执行',
  verify: '核验',
};

const ROLE_LABELS: Record<'lead' | 'collaborator' | 'writer' | 'reviewer', string> = {
  lead: '主控',
  collaborator: '协作',
  writer: '写入',
  reviewer: '评审',
};

interface SignalRule<S extends ChatSceneSubtype> {
  subtype: S;
  weight: number;
  pattern: RegExp;
}

const DESIGN_RULES: readonly SignalRule<'ppt' | 'web' | 'software' | 'visual'>[] = [
  { subtype: 'ppt', weight: 4, pattern: /\b(?:pptx?|powerpoint|keynote)\b/i },
  { subtype: 'ppt', weight: 4, pattern: /幻灯片|演示文稿|答辩\s*ppt|汇报\s*ppt|路演\s*ppt/i },
  { subtype: 'ppt', weight: 4, pattern: /\b(?:slide\s*deck|pitch\s*deck|presentation\s*slides?)\b/i },
  { subtype: 'ppt', weight: 2, pattern: /\b(?:slides?|deck)\b|每页.*大纲|翻页演示/i },
  { subtype: 'web', weight: 4, pattern: /\blanding\s*page\b|落地页|官网首页|网页设计|前端页面设计/i },
  { subtype: 'web', weight: 4, pattern: /\b(?:web\s*design|website\s*design|homepage\s*design|web\s*ui|web\s*page|webpage)\b|页面视觉|响应式网页/i },
  { subtype: 'web', weight: 3, pattern: /(?:做|写|建|搭建|生成|设计|美化).*(?:网页|官网|网站首页|个人主页)|html\s*(?:[/+&]|和|与|and)\s*css/i },
  { subtype: 'software', weight: 4, pattern: /\b(?:ui\s*[/&]\s*ux|ui\s*design|ux\s*design|wireframes?|design\s*system)\b|ui\s*设计|ux\s*设计|交互设计|设计系统|线框图|应用界面|软件界面/i },
  { subtype: 'software', weight: 3, pattern: /\b(?:interactive\s*prototype|mockup|figma|component\s*library)\b|高保真原型|交互原型|原型设计|界面原型|(?:软件|应用|app|产品|页面|界面).*原型/i },
  { subtype: 'software', weight: 2, pattern: /软件.*界面|app\s*界面|仪表盘设计|dashboard\s*design|组件规范/i },
  { subtype: 'visual', weight: 4, pattern: /视觉设计|平面设计|海报设计|品牌视觉|品牌\s*vi|插画设计|logo\s*设计|\b(?:graphic\s*design|brand\s*identity|visual\s*design|poster\s*design|logo\s*design)\b/i },
  { subtype: 'visual', weight: 3, pattern: /海报|插画|(?:做|画|设计|制作|生成).*(?:封面|徽标|logo)|美术风格|艺术风格|\b(?:illustration|infographic|artwork|banner\s*design|poster)\b/i },
  { subtype: 'visual', weight: 2, pattern: /配色方案|字体搭配|版式设计|排版美学|\b(?:color\s*palette|typography\s*pairing)\b/i },
];

const ACADEMIC_RULES: readonly SignalRule<'paper' | 'literature' | 'review' | 'stats' | 'latex'>[] = [
  { subtype: 'paper', weight: 4, pattern: /学术论文|科研论文|论文写作|毕业论文|学位论文|开题报告|期刊投稿|\b(?:academic\s*paper|research\s*paper|scientific\s*paper|manuscript|journal\s*submission|thesis|dissertation)\b/i },
  { subtype: 'paper', weight: 4, pattern: /\b(?:neurips|icml|iclr|cvpr|iccv|eccv|acl|emnlp|aaai|kdd|sigir|ieee|acm\s*trans|ssci|arxiv|pubmed|biorxiv|medrxiv)\b|\bSCI\b|(?:EI\s*(?:期刊|会议|论文|检索))/i },
  { subtype: 'paper', weight: 3, pattern: /\b(?:nature|science|cell|lancet|pnas)\b.*(?:paper|manuscript|article|journal|submission|论文|期刊|投稿|文章)|(?:投|发|写).*(?:nature|science|cell|顶会|顶刊)/i },
  { subtype: 'paper', weight: 2, pattern: /论文(?:摘要|大纲|润色|引言|方法|实验|讨论)|相关工作|消融实验|\b(?:ablation\s*study|related\s*work|research\s*question|camera-ready)\b/i },
  { subtype: 'paper', weight: 3, pattern: /(?:英文|论文|文章)摘要|论文.*\babstract\b|\babstract\b(?=\s*(?:section|for\s+(?:the\s+)?(?:paper|manuscript|journal|conference)|writing|rewrite|polish|润色|翻译))/i },
  { subtype: 'literature', weight: 4, pattern: /文献综述|文献调研|系统综述|\b(?:literature\s*review|systematic\s*review|scoping\s*review|meta-analysis|survey\s*paper)\b/i },
  { subtype: 'literature', weight: 2, pattern: /参考文献|引文分析|文献脉络|\b(?:citation\s*analysis|bibliography|prisma)\b/i },
  { subtype: 'review', weight: 4, pattern: /同行评审|审稿意见|论文评审|模拟审稿|\b(?:peer\s*review|reviewer\s*comments?|rebuttal|meta-review|major\s*revision)\b/i },
  { subtype: 'stats', weight: 4, pattern: /实验统计分析|统计显著性|假设检验|方差分析|\b(?:statistical\s*analysis|hypothesis\s*test(?:ing)?|anova|mann-whitney|wilcoxon|chi-square|t-test|bonferroni|effect\s*size|confidence\s*interval|p-value)\b/i },
  { subtype: 'stats', weight: 3, pattern: /显著性检验|p\s*值|效应量|置信区间|回归分析|对照组实验|样本量估算/i },
  { subtype: 'latex', weight: 4, pattern: /\b(?:latex|bibtex|biblatex|overleaf|revtex|ieeetran)\b|三线表/i },
];

const DESIGN_NEGATIVE = [
  /\b(?:design\s*patterns?|system\s*design|api\s*design|schema\s*design|web\s*server|websocket|webhook|html\s*escap)/i,
  /架构设计|系统设计|接口设计|数据库设计|设计模式/,
];

const ACADEMIC_NEGATIVE = [
  /\b(?:code\s*review|pr\s*review|pull\s*request\s*review|abstract\s+(?:class|method|interface|factory|syntax))\b/i,
  /代码评审|代码审查|抽象类|抽象方法/,
];

/** Detects explicit leading `@grokbot` or `@muse` direct chat mentions in the input text. */
export function detectMentionBot(text: string): BotId | null {
  const match = text.trimStart().match(/^@(grokbot|muse)(?:\s|$|[:：,，])/i);
  if (!match?.[1]) return null;
  const id = match[1].toLowerCase();
  return id === 'grokbot' || id === 'muse' ? id : null;
}

function scoreDomain<S extends ChatSceneSubtype>(
  prompt: string,
  rules: readonly SignalRule<S>[],
  negatives: readonly RegExp[],
  genericFallback?: S,
): { score: number; subtype?: S } {
  let score = 0;
  const subScores = new Map<S, number>();
  for (const rule of rules) {
    if (!rule.pattern.test(prompt)) continue;
    score += rule.weight;
    subScores.set(rule.subtype, (subScores.get(rule.subtype) ?? 0) + rule.weight);
  }
  for (const neg of negatives) {
    if (neg.test(prompt)) score -= 2;
  }
  let subtype: S | undefined;
  let best = 0;
  for (const [sub, weight] of subScores) {
    if (genericFallback && sub === genericFallback) continue;
    if (weight > best) {
      best = weight;
      subtype = sub;
    }
  }
  if ((!subtype || best < 3) && genericFallback && (subScores.get(genericFallback) ?? 0) > best) {
    subtype = genericFallback;
  }
  return { score: Math.max(0, score), subtype };
}

/** Fast local regex scene preview mirroring `src/chat/scene-router.ts` for zero-latency composer badges. */
export function detectLocalScenePreview(prompt: string): LocalScenePreview | null {
  const trimmed = prompt.trim();
  if (!trimmed || detectMentionBot(trimmed)) return null;
  const design = scoreDomain(trimmed, DESIGN_RULES, DESIGN_NEGATIVE);
  const academic = scoreDomain(trimmed, ACADEMIC_RULES, ACADEMIC_NEGATIVE, 'paper');
  if (design.subtype === 'ppt' && design.score >= 4 && design.score >= academic.score) {
    return {
      scene: 'design',
      subtype: 'ppt',
      profileId: 'claudedesign',
      displayName: 'Claude Design',
      badgeText: '自动路由: Claude Design (claudedesign)',
    };
  }
  if (design.score < 3 && academic.score < 3) return null;
  if (academic.score >= design.score) {
    return {
      scene: 'academic',
      subtype: academic.subtype ?? 'paper',
      profileId: 'academic-astra-science',
      displayName: 'Astra 6.2 Max + Claude Science',
      badgeText: '自动路由: Astra 6.2 Max + Claude Science',
    };
  }
  return {
    scene: 'design',
    subtype: design.subtype ?? 'web',
    profileId: 'claudedesign',
    displayName: 'Claude Design',
    badgeText: '自动路由: Claude Design (claudedesign)',
  };
}

export function formatSceneBadge(scene: {
  scene: ChatScene | string;
  profileId?: string;
  displayName?: string;
  subtype?: string;
}): string | null {
  if (scene.scene === 'design' || scene.profileId === 'claudedesign') {
    return '自动路由: Claude Design (claudedesign)';
  }
  if (scene.scene === 'academic' || scene.profileId === 'academic-astra-science') {
    return '自动路由: Astra 6.2 Max + Claude Science';
  }
  if (scene.displayName) return `自动路由: ${scene.displayName}`;
  return null;
}

/** Pure Fabel preview request builder: intentionally omits `chatId` so previewing never mutates an existing chat. */
export function buildFabelPreviewRequest(prompt: string, workspaceId?: string): { prompt: string; workspaceId?: string } {
  return {
    prompt: prompt.trim(),
    ...(workspaceId ? { workspaceId } : {}),
  };
}

export function botDisplayName(id: BotId): string {
  return id === 'grokbot' ? 'GrokBot' : 'Muse';
}

export interface SmartRouteControlsProps {
  target: SmartRouteTarget;
  onTarget(target: SmartRouteTarget): void;
  input: string;
  chatId?: string;
  workspaceId?: string;
  hasAttachments?: boolean;
  disabled?: boolean;
  /** Initial/injected bot snapshots (used by tests or SSR; live client also fetches `/api/bots`). */
  initialBots?: BotStatusSnapshot[];
  /** Initial/injected route preview (used by tests or SSR). */
  initialPreview?: ChatRoutePreviewResponse | null;
  fabelPreview: FabelOrchestrateResponse | null;
  onFabelPreview(preview: FabelOrchestrateResponse | null): void;
  onLaunchFabelPlan?(preview: FabelOrchestrateResponse): void;
  /** Disable background HTTP fetching (useful for isolated unit renders). */
  disableLiveFetch?: boolean;
}

export function SmartRouteControls({
  target,
  onTarget,
  input,
  chatId,
  workspaceId,
  hasAttachments = false,
  disabled = false,
  initialBots,
  initialPreview = null,
  fabelPreview,
  onFabelPreview,
  onLaunchFabelPlan,
  disableLiveFetch = false,
}: SmartRouteControlsProps) {
  const [bots, setBots] = useState<BotStatusSnapshot[]>(() => initialBots ?? []);
  const [deployingBot, setDeployingBot] = useState<BotId | null>(null);
  const [botError, setBotError] = useState('');
  const [serverPreview, setServerPreview] = useState<ChatRoutePreviewResponse | null>(initialPreview);
  const [fabelLoading, setFabelLoading] = useState(false);
  const [fabelError, setFabelError] = useState('');
  const previewSeq = useRef(0);

  useEffect(() => {
    if (initialBots) setBots(initialBots);
  }, [initialBots]);

  useEffect(() => {
    if (disableLiveFetch) return;
    const controller = new AbortController();
    fetchBotsStatus(controller.signal)
      .then(data => { if (!controller.signal.aborted) setBots(data.bots); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [disableLiveFetch]);

  const mentionBot = useMemo(() => detectMentionBot(input), [input]);
  const activeBot: BotId | null = target === 'grokbot' || target === 'muse' ? target : mentionBot;
  const localScene = useMemo(() => (target === 'auto' && !activeBot ? detectLocalScenePreview(input) : null), [target, activeBot, input]);

  // Debounced server route + guard preview for auto mode.
  useEffect(() => {
    if (disableLiveFetch) return;
    const trimmed = input.trim();
    if (target !== 'auto' || activeBot || trimmed.length < 2) {
      setServerPreview(null);
      return;
    }
    const seq = ++previewSeq.current;
    const timer = window.setTimeout(() => {
      previewChatRoute({ prompt: trimmed, ...(chatId ? { chatId } : {}), hasAttachments, explicitTeamOrBot: false })
        .then(result => {
          if (previewSeq.current === seq) setServerPreview(result);
        })
        .catch(() => {
          if (previewSeq.current === seq) setServerPreview(null);
        });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [input, target, activeBot, chatId, hasAttachments, disableLiveFetch]);

  const botById = useMemo(() => new Map(bots.map(bot => [bot.id, bot])), [bots]);
  const activeBotStatus = activeBot ? botById.get(activeBot) : undefined;
  const activeBotRunning = Boolean(activeBotStatus?.running && activeBotStatus.healthy);

  async function handleDeployBot(id: BotId) {
    if (deployingBot) return;
    setDeployingBot(id);
    setBotError('');
    try {
      const { bot } = await deployBot(id);
      setBots(current => {
        const exists = current.some(item => item.id === bot.id);
        return exists ? current.map(item => (item.id === bot.id ? bot : item)) : [...current, bot];
      });
    } catch (cause) {
      setBotError(explain(cause, `部署 ${botDisplayName(id)} 失败`));
    } finally {
      setDeployingBot(null);
    }
  }

  async function handleFabelPreview() {
    const trimmed = input.trim();
    if (!trimmed || fabelLoading) return;
    setFabelLoading(true);
    setFabelError('');
    try {
      const result = await orchestrateWithFabelApi(buildFabelPreviewRequest(trimmed, workspaceId));
      onFabelPreview(result);
    } catch (cause) {
      setFabelError(explain(cause, 'Fabel 编排预览失败'));
    } finally {
      setFabelLoading(false);
    }
  }

  // Decide the live scene badge from server preview first, falling back to instant local regex.
  const effectiveSceneBadge = useMemo(() => {
    if (activeBot || target !== 'auto') return null;
    if (serverPreview?.scene.matched) {
      const text = formatSceneBadge(serverPreview.scene);
      const subtype = serverPreview.scene.subtype ? SUBTYPE_LABELS[serverPreview.scene.subtype] : undefined;
      return text ? { text, subtype, skills: serverPreview.recommendedSkills } : null;
    }
    if (localScene) {
      return { text: localScene.badgeText, subtype: SUBTYPE_LABELS[localScene.subtype], skills: [] as string[] };
    }
    return null;
  }, [activeBot, target, serverPreview, localScene]);

  const guardPreview = !activeBot && target === 'auto' ? serverPreview?.guard : undefined;
  const canPreviewFabel = Boolean(input.trim()) && !disabled && !fabelLoading;

  return <div className="smart-route-bar" aria-label="智能路由与直连目标">
    <div className="smart-route-row">
      <div className="smart-target-group" role="radiogroup" aria-label="对话路由目标">
        {TARGET_OPTIONS.map(option => {
          const snapshot = option.botId ? botById.get(option.botId) : undefined;
          const isRunning = Boolean(snapshot?.running && snapshot.healthy);
          const checked = target === option.value;
          return <label key={option.value} className={`smart-target-pill${checked ? ' is-active' : ''}`} title={option.title}>
            <input
              type="radio"
              name="smart-route-target"
              value={option.value}
              checked={checked}
              disabled={disabled}
              onChange={() => {
                setBotError('');
                setFabelError('');
                onTarget(option.value);
              }}
            />
            {option.botId ? (
              <span
                className={`smart-bot-dot${isRunning ? ' is-live' : ''}`}
                aria-label={isRunning ? '运行中' : '未部署'}
              />
            ) : null}
            <span>{option.label}</span>
          </label>;
        })}
      </div>

      <div className="smart-route-meta">
        {target === 'fabel' || (!activeBot && input.trim().length > 0 && target === 'auto') ? (
          <button
            type="button"
            className="btn sm ghost smart-fabel-btn"
            disabled={!canPreviewFabel}
            onClick={() => void handleFabelPreview()}
            title="使用 Fabel 提前生成多 Agent 工作流编排计划"
          >
            <Icon name="layers" size={12} />
            {fabelLoading ? '编排预览中…' : 'Fabel 编排预览'}
          </button>
        ) : null}

        {effectiveSceneBadge ? (
          <span className="smart-preview-pill is-scene" role="status">
            <Tag tone="ok">{effectiveSceneBadge.text}</Tag>
            {effectiveSceneBadge.subtype ? <small className="smart-subtype">{effectiveSceneBadge.subtype}</small> : null}
          </span>
        ) : null}

        {guardPreview && guardPreview.outcome === 'cancel_duplicate' ? (
          <span className="smart-preview-pill is-guard" role="status" title={guardPreview.decision.reason}>
            <Tag tone="wait">小模型预检: 疑似重复问题</Tag>
          </span>
        ) : guardPreview && guardPreview.outcome === 'direct_answer' ? (
          <span className="smart-preview-pill is-guard" role="status" title={guardPreview.decision.reason}>
            <Tag>小模型直答快路径{guardPreview.decision.modelUsed ? ` · ${guardPreview.decision.modelUsed}` : ''}</Tag>
          </span>
        ) : null}
      </div>
    </div>

    {activeBot ? (
      <div className={`smart-bot-strip${activeBotRunning ? ' is-live' : ' is-stopped'}`} role="region" aria-label={`${botDisplayName(activeBot)} 直连状态`}>
        <div className="smart-bot-info">
          <Status kind={activeBotRunning ? 'ok' : 'idle'}>
            {botDisplayName(activeBot)} · {activeBotRunning ? '运行中' : '未部署'}
          </Status>
          {activeBotStatus ? (
            <small className="mono muted">
              {activeBotStatus.model} · {activeBotStatus.endpoint}
              {activeBotStatus.serviceMode === 'mock' ? ' · 模拟模式' : ''}
            </small>
          ) : (
            <small className="muted">直连发送时将直接向 {botDisplayName(activeBot)} 提问并记录在当前会话中</small>
          )}
          {mentionBot && target === 'auto' ? <Tag>已识别 @{mentionBot} 前缀</Tag> : null}
        </div>
        {!activeBotRunning ? (
          <button
            type="button"
            className="btn sm primary smart-bot-deploy"
            disabled={disabled || deployingBot === activeBot}
            onClick={() => void handleDeployBot(activeBot)}
          >
            {deployingBot === activeBot ? '部署中…' : `一键部署 ${botDisplayName(activeBot)}`}
          </button>
        ) : null}
      </div>
    ) : null}

    {botError ? <p className="smart-inline-error" role="alert">{botError}</p> : null}
    {fabelError ? <p className="smart-inline-error" role="alert">{fabelError}</p> : null}

    {fabelPreview ? (
      <section className="fabel-plan-card" aria-label="Fabel 工作流编排计划">
        <header className="fabel-plan-head">
          <div className="fabel-plan-title">
            <Icon name="layers" size={14} />
            <b>Fabel 工作流编排</b>
            <Tag tone={fabelPreview.source === 'fabel-llm' ? 'ok' : 'wait'}>
              {fabelPreview.source === 'fabel-llm' ? (fabelPreview.orchestratorModel ?? 'claude-fable-5-2') : '启发式编排'}
            </Tag>
            <Tag>{fabelPreview.scene}</Tag>
          </div>
          <div className="fabel-plan-actions">
            {onLaunchFabelPlan ? (
              <button
                type="button"
                className="btn sm primary"
                disabled={disabled}
                onClick={() => onLaunchFabelPlan(fabelPreview)}
              >
                一键启动编排
              </button>
            ) : null}
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => onFabelPreview(null)}
              aria-label="关闭编排预览"
            >
              收起
            </button>
          </div>
        </header>

        <p className="fabel-plan-summary">{fabelPreview.plan.summary}</p>

        <div className="fabel-plan-agents" aria-label="规划 Agent 团队">
          <span className="fabel-agent-chip is-lead">
            <b>{fabelPreview.plan.lead.label}</b>
            <small className="mono">{ROLE_LABELS[fabelPreview.plan.lead.role]} · {fabelPreview.plan.lead.model}{fabelPreview.plan.lead.effort ? `/${fabelPreview.plan.lead.effort}` : ''}</small>
          </span>
          {fabelPreview.plan.members.map(member => (
            <span key={`${member.label}-${member.model}`} className="fabel-agent-chip">
              <b>{member.label}</b>
              <small className="mono">{ROLE_LABELS[member.role]} · {member.model}{member.effort ? `/${member.effort}` : ''}</small>
            </span>
          ))}
        </div>

        <ol className="fabel-plan-steps" aria-label="有序执行步骤">
          {fabelPreview.plan.steps.map(step => (
            <li key={step.id} className="fabel-step-row">
              <span className="fabel-step-id mono">{step.id}</span>
              <span className="fabel-step-main">
                <b>{step.title}</b>
                <small>{step.owner} · {STEP_MODE_LABELS[step.mode]} · 产物：{step.deliverable}</small>
              </span>
            </li>
          ))}
        </ol>

        {fabelPreview.plan.recommendedSkills.length > 0 ? (
          <div className="fabel-plan-skills">
            <small className="muted">推荐 Skill：</small>
            {fabelPreview.plan.recommendedSkills.map(skill => <Tag key={skill}>{skill}</Tag>)}
          </div>
        ) : null}
      </section>
    ) : null}
  </div>;
}
