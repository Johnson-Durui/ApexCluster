import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { requireModel } from '../providers/registry.js';
import type { ModelSpec } from '../providers/types.js';
import { isLoopbackHost, isPrivateNonLoopbackIp } from './bots/config.js';
import { chatTeamInputSchema, defaultEffortForModel, type ChatTeamInput } from './team.js';

export const CHAT_SCENES = ['design', 'academic', 'general'] as const;
export type ChatScene = (typeof CHAT_SCENES)[number];
export const DESIGN_SCENE_SUBTYPES = ['ppt', 'web', 'software', 'visual'] as const;
export type DesignSceneSubtype = (typeof DESIGN_SCENE_SUBTYPES)[number];
export const ACADEMIC_SCENE_SUBTYPES = ['paper', 'literature', 'review', 'stats', 'latex'] as const;
export type AcademicSceneSubtype = (typeof ACADEMIC_SCENE_SUBTYPES)[number];
export type ChatSceneSubtype = DesignSceneSubtype | AcademicSceneSubtype;
export const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

const optionalBaseUrlSchema = z.string().trim().url().refine(value => {
  const url = URL.parse(value);
  if (!url) return false;
  if (url.username || url.password || url.search || url.hash) return false;
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return false;
  return !isPrivateNonLoopbackIp(url.hostname);
}, 'Base URL must be public HTTPS or loopback HTTP without private non-loopback IPs, credentials, query, or fragment').optional();

export const sceneRoutingConfigSchema = z.object({
  enabled: z.boolean().default(true),
  claudeDesignModel: z.string().trim().min(1).max(160).default('claude-opus-5-5'),
  claudeDesignBaseUrl: optionalBaseUrlSchema,
  astraScienceModel: z.string().trim().min(1).max(160).default('gpt-6.2-astra'),
  astraScienceEffort: z.enum(EFFORT_LEVELS).default('max'),
  claudeScienceModel: z.string().trim().min(1).max(160).default('claude-opus-5-5'),
  claudeScienceBaseUrl: optionalBaseUrlSchema,
}).strict();

export type SceneRoutingConfig = z.infer<typeof sceneRoutingConfigSchema>;
export const DEFAULT_SCENE_ROUTING_CONFIG: SceneRoutingConfig = sceneRoutingConfigSchema.parse({});
export const parseSceneRoutingConfig = (raw: unknown = {}): SceneRoutingConfig => sceneRoutingConfigSchema.parse(raw ?? {});

export function sceneRoutingConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SceneRoutingConfig {
  const pick = (key: string) => env[key]?.trim() || undefined;
  const claudeDesignModel = pick('CLAUDEDESIGN_MODEL');
  const claudeDesignBaseUrl = pick('CLAUDEDESIGN_BASE_URL');
  const claudeScienceModel = pick('CLAUDE_SCIENCE_MODEL');
  const claudeScienceBaseUrl = pick('CLAUDE_SCIENCE_BASE_URL');
  return sceneRoutingConfigSchema.parse({
    ...(claudeDesignModel ? { claudeDesignModel } : {}),
    ...(claudeDesignBaseUrl ? { claudeDesignBaseUrl } : {}),
    ...(claudeScienceModel ? { claudeScienceModel } : {}),
    ...(claudeScienceBaseUrl ? { claudeScienceBaseUrl } : {}),
  });
}

export interface ResolvedModelAlias {
  alias: string;
  model: string;
  effort?: EffortLevel;
  profileLabel: string;
  baseUrl?: string;
}

/** Resolve virtual product/scene aliases to concrete registered model IDs without mutating the model registry. */
export function resolveModelAlias(alias: string, config?: Partial<SceneRoutingConfig>): ResolvedModelAlias | undefined {
  const key = alias.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (!key) return undefined;
  const cfg = parseSceneRoutingConfig(config);
  if (key === 'claudedesign' || key === 'claude-design') {
    return {
      alias: 'claudedesign', model: cfg.claudeDesignModel, effort: 'max', profileLabel: 'Claude Design',
      ...(cfg.claudeDesignBaseUrl ? { baseUrl: cfg.claudeDesignBaseUrl } : {}),
    };
  }
  if (key === 'astra6.2max' || key === 'astra-6.2-max' || key === 'gpt-6.2-astra-max') {
    return { alias: 'astra6.2max', model: cfg.astraScienceModel, effort: cfg.astraScienceEffort, profileLabel: 'Astra 6.2 Max' };
  }
  if (key === 'claude-science' || key === 'claudescience') {
    return {
      alias: 'claude-science', model: cfg.claudeScienceModel, effort: 'max', profileLabel: 'Claude Science',
      ...(cfg.claudeScienceBaseUrl ? { baseUrl: cfg.claudeScienceBaseUrl } : {}),
    };
  }
  if (key === 'fabel' || key === 'fable' || key === 'claude-fabel' || key === 'claude-fable') {
    return { alias: 'fabel', model: 'claude-fable-5-2', effort: 'low', profileLabel: 'Claude Fable' };
  }
  return undefined;
}

export interface ClassifyChatSceneOptions {
  forcedScene?: ChatScene;
  forcedSubtype?: ChatSceneSubtype;
  minScore?: number;
}

export interface SceneClassification {
  scene: ChatScene;
  subtype?: ChatSceneSubtype;
  confidence: number;
  score: number;
  matchedSignals: string[];
  reason: string;
}

interface SignalRule<S extends string> { label: string; subtype: S; weight: number; pattern: RegExp }

const DESIGN_RULES: readonly SignalRule<DesignSceneSubtype>[] = [
  { label: 'ppt', subtype: 'ppt', weight: 4, pattern: /\b(?:pptx?|powerpoint|keynote)\b/i },
  { label: '幻灯片/演示文稿', subtype: 'ppt', weight: 4, pattern: /幻灯片|演示文稿|答辩\s*ppt|汇报\s*ppt|路演\s*ppt/i },
  { label: 'slide-deck', subtype: 'ppt', weight: 4, pattern: /\b(?:slide\s*deck|pitch\s*deck|presentation\s*slides?)\b/i },
  { label: 'slides', subtype: 'ppt', weight: 2, pattern: /\b(?:slides?|deck)\b|每页.*大纲|翻页演示/i },
  { label: 'landing-page', subtype: 'web', weight: 4, pattern: /\blanding\s*page\b|落地页|官网首页|网页设计|前端页面设计/i },
  { label: 'web-design', subtype: 'web', weight: 4, pattern: /\b(?:web\s*design|website\s*design|homepage\s*design|web\s*ui|web\s*page|webpage)\b|页面视觉|响应式网页/i },
  { label: '网页/官网', subtype: 'web', weight: 3, pattern: /(?:做|写|建|搭建|生成|设计|美化).*(?:网页|官网|网站首页|个人主页)|html\s*(?:[/+&]|和|与|and)\s*css/i },
  { label: 'html-css', subtype: 'web', weight: 1, pattern: /\b(?:html5?|css3?|tailwind)\b/i },
  { label: 'ui-ux-design', subtype: 'software', weight: 4, pattern: /\b(?:ui\s*[/&]\s*ux|ui\s*design|ux\s*design|wireframes?|design\s*system)\b|ui\s*设计|ux\s*设计|交互设计|设计系统|线框图|应用界面|软件界面/i },
  { label: 'prototype-mockup', subtype: 'software', weight: 3, pattern: /\b(?:interactive\s*prototype|mockup|figma|component\s*library)\b|高保真原型|交互原型|原型设计|界面原型|(?:软件|应用|app|产品|页面|界面).*原型/i },
  { label: 'software-ui', subtype: 'software', weight: 2, pattern: /软件.*界面|app\s*界面|仪表盘设计|dashboard\s*design|组件规范/i },
  { label: 'visual-design', subtype: 'visual', weight: 4, pattern: /视觉设计|平面设计|海报设计|品牌视觉|品牌\s*vi|插画设计|logo\s*设计|\b(?:graphic\s*design|brand\s*identity|visual\s*design|poster\s*design|logo\s*design)\b/i },
  { label: 'poster-art', subtype: 'visual', weight: 3, pattern: /海报|插画|(?:做|画|设计|制作|生成).*(?:封面|徽标|logo)|美术风格|艺术风格|\b(?:illustration|infographic|artwork|banner\s*design|poster)\b/i },
  { label: 'palette-typography', subtype: 'visual', weight: 2, pattern: /配色方案|字体搭配|版式设计|排版美学|\b(?:color\s*palette|typography\s*pairing)\b/i },
];

const ACADEMIC_RULES: readonly SignalRule<AcademicSceneSubtype>[] = [
  { label: 'academic-paper', subtype: 'paper', weight: 4, pattern: /学术论文|科研论文|论文写作|毕业论文|学位论文|开题报告|期刊投稿|\b(?:academic\s*paper|research\s*paper|scientific\s*paper|manuscript|journal\s*submission|thesis|dissertation)\b/i },
  { label: 'venues', subtype: 'paper', weight: 4, pattern: /\b(?:neurips|icml|iclr|cvpr|iccv|eccv|acl|emnlp|aaai|kdd|sigir|ieee|acm\s*trans|ssci|arxiv|pubmed|biorxiv|medrxiv)\b|\bSCI\b|(?:EI\s*(?:期刊|会议|论文|检索))/i },
  { label: 'top-journals', subtype: 'paper', weight: 3, pattern: /\b(?:nature|science|cell|lancet|pnas)\b.*(?:paper|manuscript|article|journal|submission|论文|期刊|投稿|文章)|(?:投|发|写).*(?:nature|science|cell|顶会|顶刊)/i },
  { label: 'paper-sections', subtype: 'paper', weight: 2, pattern: /论文(?:摘要|大纲|润色|引言|方法|实验|讨论)|相关工作|消融实验|\b(?:ablation\s*study|related\s*work|research\s*question|camera-ready)\b/i },
  { label: 'abstract-paper', subtype: 'paper', weight: 3, pattern: /(?:英文|论文|文章)摘要|论文.*\babstract\b|\babstract\b(?=\s*(?:section|for\s+(?:the\s+)?(?:paper|manuscript|journal|conference)|writing|rewrite|polish|润色|翻译))/i },
  { label: 'literature-review', subtype: 'literature', weight: 4, pattern: /文献综述|文献调研|系统综述|\b(?:literature\s*review|systematic\s*review|scoping\s*review|meta-analysis|survey\s*paper)\b/i },
  { label: 'citations', subtype: 'literature', weight: 2, pattern: /参考文献|引文分析|文献脉络|\b(?:citation\s*analysis|bibliography|prisma)\b/i },
  { label: 'peer-review', subtype: 'review', weight: 4, pattern: /同行评审|审稿意见|论文评审|模拟审稿|\b(?:peer\s*review|reviewer\s*comments?|rebuttal|meta-review|major\s*revision)\b/i },
  { label: 'stats-analysis', subtype: 'stats', weight: 4, pattern: /实验统计分析|统计显著性|假设检验|方差分析|\b(?:statistical\s*analysis|hypothesis\s*test(?:ing)?|anova|mann-whitney|wilcoxon|chi-square|t-test|bonferroni|effect\s*size|confidence\s*interval|p-value)\b/i },
  { label: 'stats-zh', subtype: 'stats', weight: 3, pattern: /显著性检验|p\s*值|效应量|置信区间|回归分析|对照组实验|样本量估算/i },
  { label: 'latex-bibtex', subtype: 'latex', weight: 4, pattern: /\b(?:latex|bibtex|biblatex|overleaf|revtex|ieeetran)\b|三线表/i },
];

const DESIGN_NEGATIVE = [
  /\b(?:design\s*patterns?|system\s*design|api\s*design|schema\s*design|web\s*server|websocket|webhook|html\s*escap)/i,
  /架构设计|系统设计|接口设计|数据库设计|设计模式/,
];
const ACADEMIC_NEGATIVE = [
  /\b(?:code\s*review|pr\s*review|pull\s*request\s*review|abstract\s+(?:class|method|interface|factory|syntax))\b/i,
  /代码评审|代码审查|抽象类|抽象方法/,
];

function evaluateDomain<S extends string>(
  prompt: string,
  rules: readonly SignalRule<S>[],
  negatives: readonly RegExp[],
  genericFallback?: S,
) {
  let score = 0;
  const matched: string[] = [];
  const subScores = new Map<S, number>();
  for (const rule of rules) {
    if (!rule.pattern.test(prompt)) continue;
    score += rule.weight;
    matched.push(rule.label);
    subScores.set(rule.subtype, (subScores.get(rule.subtype) ?? 0) + rule.weight);
  }
  for (const neg of negatives) if (neg.test(prompt)) score -= 2;
  let subtype: S | undefined;
  let best = 0;
  for (const [sub, weight] of subScores) {
    if (genericFallback && sub === genericFallback) continue;
    if (weight > best) { best = weight; subtype = sub; }
  }
  if ((!subtype || best < 3) && genericFallback && (subScores.get(genericFallback) ?? 0) > best) {
    subtype = genericFallback;
  }
  return { score: Math.max(0, score), subtype, matched };
}

export function classifyChatScene(prompt: string, options: ClassifyChatSceneOptions = {}): SceneClassification {
  const minScore = options.minScore ?? 3;
  const trimmed = prompt.trim();
  if (options.forcedScene) {
    const inferred = options.forcedScene === 'design'
      ? evaluateDomain(trimmed, DESIGN_RULES, DESIGN_NEGATIVE).subtype ?? 'web'
      : options.forcedScene === 'academic'
        ? evaluateDomain(trimmed, ACADEMIC_RULES, ACADEMIC_NEGATIVE, 'paper').subtype ?? 'paper'
        : undefined;
    const subtype = options.forcedSubtype ?? inferred;
    return {
      scene: options.forcedScene, ...(subtype ? { subtype } : {}),
      confidence: 1, score: 10, matchedSignals: [`forced:${options.forcedScene}`],
      reason: `Explicitly forced scene: ${options.forcedScene}`,
    };
  }
  if (!trimmed) {
    return { scene: 'general', confidence: 1, score: 0, matchedSignals: [], reason: 'Empty prompt defaults to general' };
  }
  const design = evaluateDomain(trimmed, DESIGN_RULES, DESIGN_NEGATIVE);
  const academic = evaluateDomain(trimmed, ACADEMIC_RULES, ACADEMIC_NEGATIVE, 'paper');
  const conf = (base: number, score: number) => Math.min(0.99, Number((base + score * 0.08).toFixed(2)));

  if (design.subtype === 'ppt' && design.score >= 4 && design.score >= academic.score) {
    return { scene: 'design', subtype: 'ppt', confidence: conf(0.6, design.score), score: design.score, matchedSignals: design.matched, reason: `Matched design(ppt): ${design.matched.join(', ')}` };
  }
  if (design.score < minScore && academic.score < minScore) {
    return { scene: 'general', confidence: 0.9, score: 0, matchedSignals: [], reason: 'No specialized design or academic scene signals reached threshold' };
  }
  if (academic.score >= design.score) {
    const sub = academic.subtype ?? 'paper';
    return { scene: 'academic', subtype: sub, confidence: conf(0.55, academic.score), score: academic.score, matchedSignals: academic.matched, reason: `Matched academic(${sub}): ${academic.matched.join(', ')}` };
  }
  const sub = design.subtype ?? 'web';
  return { scene: 'design', subtype: sub, confidence: conf(0.55, design.score), score: design.score, matchedSignals: design.matched, reason: `Matched design(${sub}): ${design.matched.join(', ')}` };
}

const DESIGN_SKILLS_BY_SUBTYPE: Record<DesignSceneSubtype, readonly string[]> = {
  ppt: ['ppt-master', 'frontend-slides', 'canvas-design', 'frontend-design', 'ui-ux-pro-max'],
  web: ['frontend-design', 'ui-ux-pro-max', 'frontend-slides', 'canvas-design', 'ppt-master'],
  software: ['ui-ux-pro-max', 'frontend-design', 'canvas-design', 'frontend-slides', 'ppt-master'],
  visual: ['canvas-design', 'frontend-design', 'ui-ux-pro-max', 'ppt-master', 'frontend-slides'],
};
const ACADEMIC_SKILLS_BY_SUBTYPE: Record<AcademicSceneSubtype, readonly string[]> = {
  paper: ['scientific-writing', 'literature-review', 'peer-review', 'venue-templates', 'statistical-analysis'],
  literature: ['literature-review', 'scientific-writing', 'peer-review', 'venue-templates', 'statistical-analysis'],
  review: ['peer-review', 'statistical-analysis', 'scientific-writing', 'literature-review', 'venue-templates'],
  stats: ['statistical-analysis', 'peer-review', 'scientific-writing', 'literature-review', 'venue-templates'],
  latex: ['venue-templates', 'scientific-writing', 'literature-review', 'peer-review', 'statistical-analysis'],
};

const PROMPT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'prompts');
const promptCache = new Map<string, string>();
function loadPromptAddendum(fileName: string): string {
  let content = promptCache.get(fileName);
  if (content === undefined) {
    content = readFileSync(path.join(PROMPT_DIR, fileName), 'utf8').replaceAll('\r\n', '\n').trim();
    promptCache.set(fileName, content);
  }
  return content;
}

const pickEffort = (spec: ModelSpec, preferred: readonly string[]) =>
  preferred.find(level => spec.efforts.includes(level)) ?? defaultEffortForModel(spec);

export interface MatchedDesignSceneRoute {
  matched: true;
  scene: 'design';
  subtype: DesignSceneSubtype;
  profileId: 'claudedesign';
  displayName: 'Claude Design';
  alias: 'claudedesign';
  aliases: readonly ['claudedesign'];
  recommendedSkills: string[];
  team: ChatTeamInput;
  promptAddendum: string;
  classification: SceneClassification;
  baseUrlOverrides?: Record<string, string>;
}
export interface MatchedAcademicSceneRoute {
  matched: true;
  scene: 'academic';
  subtype: AcademicSceneSubtype;
  profileId: 'academic-astra-science';
  displayName: 'Astra 6.2 Max + Claude Science';
  aliases: readonly ['astra6.2max', 'claude-science'];
  recommendedSkills: string[];
  team: ChatTeamInput;
  promptAddendum: string;
  classification: SceneClassification;
  baseUrlOverrides?: Record<string, string>;
}
export interface UnmatchedSceneRoute {
  matched: false;
  scene: 'general';
  classification: SceneClassification;
}
export type SceneRouteResult = MatchedDesignSceneRoute | MatchedAcademicSceneRoute | UnmatchedSceneRoute;

export function resolveSceneRoute(
  prompt: string,
  registry: ReadonlyMap<string, ModelSpec>,
  config?: Partial<SceneRoutingConfig>,
  options?: ClassifyChatSceneOptions,
): SceneRouteResult {
  const cfg = parseSceneRoutingConfig(config);
  if (!cfg.enabled) {
    return {
      matched: false, scene: 'general',
      classification: { scene: 'general', confidence: 1, score: 0, matchedSignals: [], reason: 'Scene routing is disabled in configuration' },
    };
  }
  const classification = classifyChatScene(prompt, options);
  if (classification.scene === 'general') return { matched: false, scene: 'general', classification };

  if (classification.scene === 'design') {
    const subtype: DesignSceneSubtype = (DESIGN_SCENE_SUBTYPES as readonly string[]).includes(classification.subtype ?? '')
      ? (classification.subtype as DesignSceneSubtype) : 'web';
    const leadSpec = registry.get(cfg.claudeDesignModel);
    if (!leadSpec) throw new Error(`Configured claudeDesignModel "${cfg.claudeDesignModel}" is not registered in models.registry.json`);
    const leadEffort = pickEffort(leadSpec, ['max', 'xhigh', 'high']);
    requireModel(registry, leadSpec.id, leadEffort);
    const companionSpec = leadSpec.id !== 'claude-sonnet-5-5' ? registry.get('claude-sonnet-5-5') : undefined;
    const members: ChatTeamInput['members'] = companionSpec
      ? [{ model: companionSpec.id, label: 'Claude Design Companion', effort: pickEffort(companionSpec, ['high', 'medium']), role: 'collaborator' }]
      : [];
    const team = chatTeamInputSchema.parse({
      leadModel: leadSpec.id, leadLabel: 'Claude Design', leadEffort,
      delegation: members.length > 0 ? 'explicit' : 'none', members, allowLeadWrite: true, requireAcceptanceReview: false,
    });
    return {
      matched: true, scene: 'design', subtype, profileId: 'claudedesign', displayName: 'Claude Design',
      alias: 'claudedesign', aliases: ['claudedesign'],
      recommendedSkills: [...DESIGN_SKILLS_BY_SUBTYPE[subtype]], team,
      promptAddendum: loadPromptAddendum('scene-design.md'), classification: { ...classification, subtype },
      ...(cfg.claudeDesignBaseUrl ? { baseUrlOverrides: { [leadSpec.id]: cfg.claudeDesignBaseUrl } } : {}),
    };
  }

  const subtype: AcademicSceneSubtype = (ACADEMIC_SCENE_SUBTYPES as readonly string[]).includes(classification.subtype ?? '')
    ? (classification.subtype as AcademicSceneSubtype) : 'paper';
  const astraSpec = requireModel(registry, cfg.astraScienceModel, cfg.astraScienceEffort);
  const scienceSpec = registry.get(cfg.claudeScienceModel);
  if (!scienceSpec) throw new Error(`Configured claudeScienceModel "${cfg.claudeScienceModel}" is not registered in models.registry.json`);
  const scienceEffort = pickEffort(scienceSpec, ['max', 'xhigh', 'high']);
  requireModel(registry, scienceSpec.id, scienceEffort);
  const astraLeads = subtype === 'stats' || subtype === 'review';
  const lead = astraLeads
    ? { model: astraSpec.id, label: 'Astra 6.2 Max', effort: cfg.astraScienceEffort }
    : { model: scienceSpec.id, label: 'Claude Science', effort: scienceEffort };
  const reviewer = astraLeads
    ? { model: scienceSpec.id, label: 'Claude Science', effort: scienceEffort }
    : { model: astraSpec.id, label: 'Astra 6.2 Max', effort: cfg.astraScienceEffort };
  const team = chatTeamInputSchema.parse({
    leadModel: lead.model, leadLabel: lead.label, leadEffort: lead.effort, delegation: 'proactive',
    members: [{ model: reviewer.model, label: reviewer.label, effort: reviewer.effort, role: 'reviewer' }],
    allowLeadWrite: true, requireAcceptanceReview: true,
  });
  return {
    matched: true, scene: 'academic', subtype, profileId: 'academic-astra-science',
    displayName: 'Astra 6.2 Max + Claude Science', aliases: ['astra6.2max', 'claude-science'],
    recommendedSkills: [...ACADEMIC_SKILLS_BY_SUBTYPE[subtype]], team,
    promptAddendum: loadPromptAddendum('scene-science.md'), classification: { ...classification, subtype },
    ...(cfg.claudeScienceBaseUrl ? { baseUrlOverrides: { [scienceSpec.id]: cfg.claudeScienceBaseUrl } } : {}),
  };
}
