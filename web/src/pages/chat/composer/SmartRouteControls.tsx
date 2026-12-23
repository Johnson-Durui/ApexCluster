// What the workbench has to say about the message that is being written: who will probably take it, a bot that is not
// running yet, the plan that was asked for. Nothing of it is shown when there is nothing to say. Who works on a message is
// chosen in WhoWorks.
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
import { Status, Tag } from '../../../components/ui';
import { useI18n, type Locale } from '../../../lib/i18n';
import { explain } from '../hooks/explain';

export type SmartRouteTarget = 'auto' | 'fabel' | 'grokbot' | 'muse';

export interface LocalScenePreview {
  scene: 'design' | 'academic';
  subtype: ChatSceneSubtype;
  profileId: 'claudedesign' | 'academic-astra-science';
}

/** What a message looks like, and who takes it then (src/chat/scene-router.ts decides). */
const SUBTYPES: Record<string, [zh: string, en: string]> = {
  ppt: ['一份演示文稿', 'a slide deck'],
  web: ['网页设计', 'web design'],
  software: ['界面设计', 'interface design'],
  visual: ['画面设计', 'visual design'],
  paper: ['论文写作', 'a paper'],
  literature: ['文献综述', 'a literature review'],
  review: ['论文评审', 'a paper review'],
  stats: ['统计分析', 'statistics'],
  latex: ['LaTeX 排版', 'LaTeX typesetting'],
};
const SCENES: Record<string, { zh: string; en: string; who: [zh: string, en: string] }> = {
  design: { zh: '设计', en: 'design', who: ['Claude', 'Claude'] },
  academic: { zh: '学术写作', en: 'academic writing', who: ['GPT 和 Claude', 'GPT and Claude'] },
};

const STEPS: Record<'read' | 'edit' | 'verify', [zh: string, en: string]> = { read: ['读', 'reads'], edit: ['写', 'writes'], verify: ['检查', 'checks'] };
const ROLES: Record<'lead' | 'collaborator' | 'writer' | 'reviewer', [zh: string, en: string]> = { lead: ['带头', 'leads'], collaborator: ['帮忙', 'helps'], writer: ['写', 'writes'], reviewer: ['检查', 'checks'] };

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
    };
  }
  if (design.score < 3 && academic.score < 3) return null;
  if (academic.score >= design.score) {
    return {
      scene: 'academic',
      subtype: academic.subtype ?? 'paper',
      profileId: 'academic-astra-science',
    };
  }
  return {
    scene: 'design',
    subtype: design.subtype ?? 'web',
    profileId: 'claudedesign',
  };
}

/** One sentence about who takes the message, or nothing when it is an ordinary one. */
export function sceneWords(scene: { scene: ChatScene | string; subtype?: string }, locale: Locale = 'zh'): string | null {
  const known = SCENES[scene.scene];
  if (!known) return null;
  const kind = scene.subtype ? SUBTYPES[scene.subtype] : undefined;
  return locale === 'en' ? `This looks like ${kind?.[1] ?? known.en}, so ${known.who[1]} will take it` : `看起来是${kind?.[0] ?? known.zh}，会交给 ${known.who[0]}`;
}

/** The request for a plan; it leaves out `chatId` so that looking at a plan never changes a chat. */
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
  input: string;
  /** This message opens the chat and nobody was chosen by hand: only then does the kind of task decide who takes it. */
  opensChat: boolean;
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
  input,
  opensChat,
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
  const { t, locale } = useI18n();
  const say = (words: [zh: string, en: string]) => t(words[0], words[1]);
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
      setBotError(explain(cause, t(`${botDisplayName(id)} 没有启动`, `${botDisplayName(id)} did not start`)));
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
      setFabelError(explain(cause, t('分工没有排出来', 'The plan could not be made')));
    } finally {
      setFabelLoading(false);
    }
  }

  // The server decides; until it has answered, the same rules in this file give a first guess.
  const guess = !opensChat || activeBot || target !== 'auto' ? null : serverPreview?.scene.matched ? serverPreview.scene : localScene;
  const taker = guess ? serverPreview?.teamNote ?? sceneWords(guess, locale) : null;
  const guard = serverPreview?.guard;
  const answered = !activeBot && target === 'auto' && guard?.outcome === 'direct_answer' ? guard.decision.reason : null;
  if (!taker && answered === null && !activeBot && target !== 'fabel' && !fabelPreview && !botError && !fabelError) return null;

  return <div className="notes" aria-label={t('关于这条消息', 'About this message')}>
    {taker ? <p role="status">{taker}</p> : null}
    {answered !== null ? <p role="status" title={answered}>{t('这一句会先由一个小模型直接回答', 'A small model will answer this one directly')}</p> : null}
    {target === 'fabel' && !activeBot && !fabelPreview ? (
      <p>
        {t('发送以后先排分工，再开始做。', 'When you send this, the work is split up first.')}{' '}
        <button type="button" className="btn-reset notes-link" disabled={!input.trim() || disabled || fabelLoading} onClick={() => void handleFabelPreview()}>
          {fabelLoading ? t('正在排…', 'Making the plan…') : t('现在就看看怎么分', 'Show me the plan now')}
        </button>
      </p>
    ) : null}

    {activeBot ? (
      <div className={`smart-bot-strip${activeBotRunning ? ' is-live' : ' is-stopped'}`} role="region" aria-label={botDisplayName(activeBot)}>
        <div className="smart-bot-info">
          <Status kind={activeBotRunning ? 'ok' : 'idle'}>{activeBotRunning ? t(`${botDisplayName(activeBot)} 在运行`, `${botDisplayName(activeBot)} is running`) : t(`${botDisplayName(activeBot)} 还没启动`, `${botDisplayName(activeBot)} is not running`)}</Status>
          {activeBotStatus ? <small className="mono muted">{activeBotStatus.model} · {activeBotStatus.endpoint}{activeBotStatus.serviceMode === 'mock' ? t(' · 只回写好的答案', ' · prepared answers only') : ''}</small> : null}
        </div>
        {!activeBotRunning ? (
          <button type="button" className="btn sm primary smart-bot-deploy" disabled={disabled || deployingBot === activeBot} onClick={() => void handleDeployBot(activeBot)}>
            {deployingBot === activeBot ? t('正在启动…', 'Starting…') : t(`启动 ${botDisplayName(activeBot)}`, `Start ${botDisplayName(activeBot)}`)}
          </button>
        ) : null}
      </div>
    ) : null}

    {botError ? <p className="smart-inline-error" role="alert">{botError}</p> : null}
    {fabelError ? <p className="smart-inline-error" role="alert">{fabelError}</p> : null}

    {fabelPreview ? (
      <section className="fabel-plan-card" aria-label={t('分工', 'Who does what')}>
        <header className="fabel-plan-head">
          <div className="fabel-plan-title">
            <b>{t('分工', 'Who does what')}</b>
            <small className="muted">{fabelPreview.source === 'fabel-llm' ? fabelPreview.orchestratorModel : t('按规则排的，没有调用模型', 'made by rules, no model was called')}</small>
          </div>
          <div className="fabel-plan-actions">
            {onLaunchFabelPlan ? <button type="button" className="btn sm primary" disabled={disabled} onClick={() => onLaunchFabelPlan(fabelPreview)}>{t('就这样，开始', 'Good, start')}</button> : null}
            <button type="button" className="btn sm ghost" onClick={() => onFabelPreview(null)}>{t('收起', 'Close')}</button>
          </div>
        </header>

        <p className="fabel-plan-summary">{fabelPreview.plan.summary}</p>

        <div className="fabel-plan-agents" aria-label={t('有谁', 'Who takes part')}>
          {[fabelPreview.plan.lead, ...fabelPreview.plan.members].map((member, index) => (
            <span key={`${member.label}-${member.model}`} className={`fabel-agent-chip${index ? '' : ' is-lead'}`}>
              <b>{member.label}</b>
              <small>{say(ROLES[member.role])} · <span className="mono">{member.model}</span></small>
            </span>
          ))}
        </div>

        <ol className="fabel-plan-steps" aria-label={t('先后顺序', 'In this order')}>
          {fabelPreview.plan.steps.map((step, index) => (
            <li key={step.id} className="fabel-step-row">
              <span className="fabel-step-id mono">{index + 1}</span>
              <span className="fabel-step-main">
                <b>{step.title}</b>
                <small>{step.owner} · {say(STEPS[step.mode])} · {t('交出 ', 'hands in ')}{step.deliverable}</small>
              </span>
            </li>
          ))}
        </ol>

        {fabelPreview.plan.recommendedSkills.length > 0 ? (
          <div className="fabel-plan-skills">
            <small className="muted">{t('会用到的技能：', 'Skills it will use: ')}</small>
            {fabelPreview.plan.recommendedSkills.map(skill => <Tag key={skill}>{skill}</Tag>)}
          </div>
        ) : null}
      </section>
    ) : null}
  </div>;
}
