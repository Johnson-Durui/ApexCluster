import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { requireModel } from '../providers/registry.js';
import type { ModelProvider, ModelSpec, ProviderUsage } from '../providers/types.js';
import {
  CHAT_SCENES, EFFORT_LEVELS, classifyChatScene, resolveModelAlias, resolveSceneRoute,
  sceneRoutingConfigFromEnv, sceneRoutingConfigSchema,
  type ChatScene, type ChatSceneSubtype, type EffortLevel, type SceneClassification,
} from './scene-router.js';
import { chatTeamInputSchema, defaultEffortForModel, delegationModeSchema, type ChatTeamInput } from './team.js';

export const fabelOrchestratorConfigSchema = z.object({
  enabled: z.boolean().default(true),
  model: z.string().trim().min(1).max(160).default('claude-fable-5-2'),
  effort: z.enum(EFFORT_LEVELS).default('low'),
  maxOutputTokens: z.number().int().min(512).max(16_384).default(2_048),
  timeoutMs: z.number().int().min(1_000).max(120_000).default(30_000),
  fallbackToHeuristic: z.boolean().default(false),
  sceneRouting: sceneRoutingConfigSchema.optional(),
}).strict();
export type FabelOrchestratorConfig = z.infer<typeof fabelOrchestratorConfigSchema>;
export const DEFAULT_FABEL_ORCHESTRATOR_CONFIG: FabelOrchestratorConfig = fabelOrchestratorConfigSchema.parse({});

export const fabelAgentSpecSchema = z.object({
  model: z.string().trim().min(1).max(160),
  label: z.string().trim().min(1).max(60),
  effort: z.enum(EFFORT_LEVELS).optional(),
  role: z.enum(['lead', 'collaborator', 'writer', 'reviewer']),
  responsibility: z.string().trim().min(1).max(400),
}).strict();
export type FabelAgentSpec = z.infer<typeof fabelAgentSpecSchema>;

export const fabelWorkflowStepSchema = z.object({
  id: z.string().trim().regex(/^step-[a-z0-9-]+$/i).max(40),
  title: z.string().trim().min(1).max(120),
  owner: z.string().trim().min(1).max(60),
  mode: z.enum(['read', 'edit', 'verify']),
  dependsOn: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  deliverable: z.string().trim().min(1).max(240),
}).strict();
export type FabelWorkflowStep = z.infer<typeof fabelWorkflowStepSchema>;

export const fabelWorkflowPlanSchema = z.object({
  summary: z.string().trim().min(1).max(400),
  scene: z.enum(CHAT_SCENES),
  delegation: delegationModeSchema.default('proactive'),
  allowLeadWrite: z.boolean().default(false),
  requireAcceptanceReview: z.boolean().default(false),
  lead: fabelAgentSpecSchema.refine(agent => agent.role === 'lead', 'lead.role must be "lead"'),
  members: z.array(fabelAgentSpecSchema.refine(agent => agent.role !== 'lead', 'member.role must not be "lead"')).max(8).default([]),
  steps: z.array(fabelWorkflowStepSchema).min(1).max(12),
  recommendedSkills: z.array(z.string().trim().min(1).max(64)).max(12).default([]),
}).strict();
export type FabelWorkflowPlan = z.infer<typeof fabelWorkflowPlanSchema>;

export type FabelOrchestrationErrorCode = 'INVALID_INPUT' | 'MODEL_UNAVAILABLE' | 'PROVIDER_FAILED' | 'INVALID_PLAN';

export class FabelOrchestrationError extends Error {
  constructor(readonly code: FabelOrchestrationErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'FabelOrchestrationError';
  }
}

export function fabelOrchestratorConfigFromEnv(env: NodeJS.ProcessEnv = process.env): FabelOrchestratorConfig {
  const model = env.FABEL_ORCHESTRATOR_MODEL?.trim() || undefined;
  const effort = env.FABEL_ORCHESTRATOR_EFFORT?.trim() || undefined;
  return fabelOrchestratorConfigSchema.parse({
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    sceneRouting: sceneRoutingConfigFromEnv(env),
  });
}

export interface OrchestrateWithFabelInput {
  prompt: string;
  registry: ReadonlyMap<string, ModelSpec>;
  config?: Partial<FabelOrchestratorConfig>;
  provider?: ModelProvider;
  sceneHint?: ChatScene | SceneClassification;
  offline?: boolean;
  availableModels?: ReadonlySet<string>;
  signal?: AbortSignal;
}

export interface FabelOrchestrationResult {
  source: 'fabel-llm' | 'heuristic';
  orchestratorModel: string;
  orchestratorEffort: EffortLevel;
  scene: ChatScene;
  subtype?: ChatSceneSubtype;
  plan: FabelWorkflowPlan;
  team: ChatTeamInput;
  steps: FabelWorkflowStep[];
  recommendedSkills: string[];
  kickoffContext: string;
  promptAddendum?: string;
  fallbackReason?: string;
  usage?: Omit<ProviderUsage, 'type'>;
}

const PROMPT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'prompts', 'fabel-orchestrator.md');
let cachedPrompt: string | undefined;
function loadFabelSystemPrompt(): string {
  return (cachedPrompt ??= readFileSync(PROMPT_PATH, 'utf8').replaceAll('\r\n', '\n').trim());
}

const pickEffort = (spec: ModelSpec, preferred: readonly string[]): EffortLevel =>
  (preferred.find(level => spec.efforts.includes(level)) ?? defaultEffortForModel(spec)) as EffortLevel;

function resolveConcreteModel(
  ref: string,
  registry: ReadonlyMap<string, ModelSpec>,
  sceneRouting: FabelOrchestratorConfig['sceneRouting'],
): { spec: ModelSpec; aliasEffort?: EffortLevel } {
  const aliased = resolveModelAlias(ref, sceneRouting);
  const spec = registry.get(aliased ? aliased.model : ref);
  if (!spec) throw new FabelOrchestrationError('INVALID_PLAN', `Model "${ref}" is not registered in models.registry.json`);
  return { spec, ...(aliased?.effort ? { aliasEffort: aliased.effort } : {}) };
}

function orderAndValidateSteps(steps: readonly FabelWorkflowStep[]): FabelWorkflowStep[] {
  const byId = new Map<string, FabelWorkflowStep>();
  for (const step of steps) {
    if (byId.has(step.id)) throw new FabelOrchestrationError('INVALID_PLAN', `Duplicate workflow step id: ${step.id}`);
    byId.set(step.id, step);
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  const ordered: FabelWorkflowStep[] = [];
  const visit = (step: FabelWorkflowStep): void => {
    if (visited.has(step.id)) return;
    if (active.has(step.id)) throw new FabelOrchestrationError('INVALID_PLAN', `Cyclic dependency detected at step: ${step.id}`);
    active.add(step.id);
    for (const depId of step.dependsOn) {
      const dep = byId.get(depId);
      if (!dep) throw new FabelOrchestrationError('INVALID_PLAN', `Step "${step.id}" depends on unknown step "${depId}"`);
      visit(dep);
    }
    active.delete(step.id);
    visited.add(step.id);
    ordered.push(step);
  };
  for (const step of steps) visit(step);
  return ordered;
}

function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  try { return JSON.parse(candidate); } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(candidate.slice(start, end + 1)); }
      catch (cause) { throw new FabelOrchestrationError('INVALID_PLAN', 'The model that plans the work returned broken JSON', { cause }); }
    }
    throw new FabelOrchestrationError('INVALID_PLAN', 'The model that plans the work did not return a plan');
  }
}

function validateAndMaterializePlan(
  rawPlan: FabelWorkflowPlan,
  registry: ReadonlyMap<string, ModelSpec>,
  sceneRouting: FabelOrchestratorConfig['sceneRouting'],
): { plan: FabelWorkflowPlan; team: ChatTeamInput; steps: FabelWorkflowStep[] } {
  const resolveAgent = (agent: FabelAgentSpec, kind: 'Lead' | 'Member'): FabelAgentSpec => {
    const resolved = resolveConcreteModel(agent.model, registry, sceneRouting);
    const effort = agent.effort ?? resolved.aliasEffort ?? defaultEffortForModel(resolved.spec) as EffortLevel;
    try { requireModel(registry, resolved.spec.id, effort); }
    catch (cause) { throw new FabelOrchestrationError('INVALID_PLAN', `${kind} model "${resolved.spec.id}" does not support effort "${effort}"`, { cause }); }
    return { ...agent, model: resolved.spec.id, effort };
  };
  const lead = resolveAgent(rawPlan.lead, 'Lead');
  const members = rawPlan.members.map(member => resolveAgent(member, 'Member'));
  if (rawPlan.requireAcceptanceReview) {
    if (rawPlan.delegation === 'none') throw new FabelOrchestrationError('INVALID_PLAN', 'requireAcceptanceReview cannot be enabled when delegation is "none"');
    if (!members.some(m => m.role === 'reviewer')) throw new FabelOrchestrationError('INVALID_PLAN', 'requireAcceptanceReview requires at least one reviewer member');
  }
  const steps = orderAndValidateSteps(rawPlan.steps);
  const plan: FabelWorkflowPlan = { ...rawPlan, lead, members, steps };
  const team = chatTeamInputSchema.parse({
    leadModel: lead.model, leadLabel: lead.label, leadEffort: lead.effort, delegation: plan.delegation,
    members: members.map(m => ({ model: m.model, label: m.label, effort: m.effort, role: m.role as 'collaborator' | 'writer' | 'reviewer' })),
    allowLeadWrite: plan.allowLeadWrite, requireAcceptanceReview: plan.requireAcceptanceReview,
  });
  return { plan, team, steps };
}

function selectFirst(pool: ReadonlyMap<string, ModelSpec>, preferred: readonly string[], exclude: Set<string>): ModelSpec | undefined {
  for (const id of preferred) if (!exclude.has(id) && pool.has(id)) return pool.get(id);
  for (const spec of pool.values()) if (!exclude.has(spec.id)) return spec;
  return undefined;
}

function chainSteps(items: ReadonlyArray<Omit<FabelWorkflowStep, 'id' | 'dependsOn'>>): FabelWorkflowStep[] {
  return items.map((item, idx) => ({ ...item, id: `step-${idx + 1}`, dependsOn: idx === 0 ? [] : [`step-${idx}`] }));
}

function buildHeuristicPlan(
  prompt: string,
  pool: ReadonlyMap<string, ModelSpec>,
  classification: SceneClassification,
  cfg: FabelOrchestratorConfig,
): { plan: FabelWorkflowPlan; promptAddendum?: string } {
  // The person reads this plan before the work starts: in the language of the message, and in everyday words.
  const chinese = /[\u3400-\u9fff]/.test(prompt);
  const t = (zh: string, en: string) => chinese ? zh : en;
  const needsEdit = /实现|编写|修改|创建|重构|修复|代码|脚本|落盘|生成|制作|设计|写一篇|撰写|\b(?:implement|build|create|write|edit|refactor|fix|generate|design|draft)\b/i.test(prompt);
  const needsDebug = /bug|报错|异常|失败|排查|调试|崩溃|\b(?:debug|error|failing|crash|stack\s*trace)\b/i.test(prompt);

  if (classification.scene === 'design') {
    const route = resolveSceneRoute(prompt, pool, cfg.sceneRouting, { forcedScene: 'design', ...(classification.subtype ? { forcedSubtype: classification.subtype } : {}) });
    if (!route.matched || route.scene !== 'design') throw new FabelOrchestrationError('INVALID_PLAN', 'Failed to synthesize heuristic design workflow');
    const leadSpec = pool.get(route.team.leadModel)!;
    const used = new Set([leadSpec.id]);
    const writer = selectFirst(pool, ['claude-sonnet-5-5', 'gpt-6.2-sol', 'grok-4.7'], used);
    if (writer) used.add(writer.id);
    const reviewer = selectFirst(pool, ['gpt-6.2-astra', 'gemini-4-carbon', 'deepseek-v4-pro'], used);
    const designer = t('设计', 'Design'), builder = t('制作', 'Build'), critic = t('检查', 'Check');
    const members: FabelAgentSpec[] = [
      ...(writer ? [{ model: writer.id, label: builder, effort: pickEffort(writer, ['high', 'medium']), role: 'writer' as const, responsibility: t('把设计做成能打开、能用的文件。', 'Turns the design into files that open and work.') }] : []),
      ...(reviewer ? [{ model: reviewer.id, label: critic, effort: pickEffort(reviewer, ['high', 'max', 'medium']), role: 'reviewer' as const, responsibility: t('只看不改：看主次、对比度、各种屏幕宽度下的样子。', 'Looks, changes nothing: order, contrast, and how it looks at other widths.') }] : []),
    ];
    const plan = fabelWorkflowPlanSchema.parse({
      summary: t('一个设计，一个制作，另一个检查。', 'One designs, one builds, another one checks.'),
      scene: 'design', delegation: members.length ? 'proactive' : 'none', allowLeadWrite: !writer, requireAcceptanceReview: Boolean(reviewer),
      lead: { model: leadSpec.id, label: designer, effort: pickEffort(leadSpec, ['max', 'xhigh', 'high']), role: 'lead', responsibility: t('定方向、颜色和版式，最后交付。', 'Sets the direction, colours and layout, and delivers.') },
      members,
      steps: chainSteps([
        { title: t('先定方向', 'Set the direction'), owner: designer, mode: 'read', deliverable: t('给谁看、先看什么、颜色、字体和版式', 'Who it is for, what comes first, colours, type and layout') },
        { title: t('做出来', 'Build it'), owner: writer ? builder : designer, mode: 'edit', deliverable: t('能打开的文件', 'Files that open') },
        ...(reviewer ? [{ title: t('另一个来检查', 'Another one checks it'), owner: critic, mode: 'verify' as const, deliverable: t('发现的问题，写明在哪里', 'What is wrong, and where') }] : []),
        { title: t('修好，交付', 'Fix and deliver'), owner: designer, mode: 'read', deliverable: t('成品和说明', 'The result and a short note') },
      ]),
      recommendedSkills: route.recommendedSkills,
    });
    return { plan, promptAddendum: route.promptAddendum };
  }

  if (classification.scene === 'academic') {
    const route = resolveSceneRoute(prompt, pool, cfg.sceneRouting, { forcedScene: 'academic', ...(classification.subtype ? { forcedSubtype: classification.subtype } : {}) });
    if (!route.matched || route.scene !== 'academic') throw new FabelOrchestrationError('INVALID_PLAN', 'Failed to synthesize heuristic academic workflow');
    const leadSpec = pool.get(route.team.leadModel)!;
    const revInput = route.team.members[0];
    const revModel = typeof revInput === 'string' ? revInput : revInput?.model;
    const revSpec = revModel ? pool.get(revModel) : undefined;
    const revLabel = typeof revInput === 'object' && revInput?.label ? revInput.label : t('审稿', 'Referee');
    const revEffort = typeof revInput === 'object' && revInput?.effort ? revInput.effort as EffortLevel : revSpec ? pickEffort(revSpec, ['max', 'high']) : undefined;
    const collab = selectFirst(pool, ['gemini-4-carbon', 'claude-fable-5-2', 'deepseek-v4-pro'], new Set([leadSpec.id, ...(revSpec ? [revSpec.id] : [])]));
    const leadLabel = route.team.leadLabel ?? t('主笔', 'Author');
    const librarian = t('查资料', 'Sources');
    const members: FabelAgentSpec[] = [
      ...(collab ? [{ model: collab.id, label: librarian, effort: pickEffort(collab, ['high', 'medium']), role: 'collaborator' as const, responsibility: t('整理相关研究，核对引用，标出缺证据的地方。', 'Sorts the related work, checks citations, marks what lacks evidence.') }] : []),
      ...(revSpec ? [{ model: revSpec.id, label: revLabel, effort: revEffort, role: 'reviewer' as const, responsibility: t('只审不写：方法、数学和统计、引用。', 'Reviews, does not write: method, mathematics and statistics, citations.') }] : []),
    ];
    const plan = fabelWorkflowPlanSchema.parse({
      summary: revSpec ? t('一个写，另一家的模型来审，每条引用都要查得到。', 'One writes, a model from another vendor reviews, every citation can be traced.') : t('边写边核对，每条引用都要查得到。', 'Written and checked step by step, every citation can be traced.'),
      scene: 'academic', delegation: members.length ? 'proactive' : 'none', allowLeadWrite: true, requireAcceptanceReview: Boolean(revSpec),
      lead: { model: leadSpec.id, label: leadLabel, effort: (route.team.leadEffort as EffortLevel | undefined) ?? pickEffort(leadSpec, ['max', 'high']), role: 'lead', responsibility: t('定结构，写正文，最后定稿。', 'Sets the structure, writes the text, finishes it.') },
      members,
      steps: chainSteps([
        { title: t('说清问题和证据要求', 'Say what is asked and what counts as evidence'), owner: leadLabel, mode: 'read', deliverable: t('问题、篇幅和格式要求、引用核对单', 'The question, length and format, a list for checking citations') },
        ...(collab ? [{ title: t('整理资料', 'Sort the sources'), owner: librarian, mode: 'read' as const, deliverable: t('对照表，没核实的标出来', 'A table that marks what is not verified') }] : []),
        { title: t('写初稿', 'Write the draft'), owner: leadLabel, mode: 'edit', deliverable: t('初稿、公式和计算', 'The draft, formulas and calculations') },
        ...(revSpec ? [{ title: t('另一家来审', 'Another vendor reviews'), owner: revLabel, mode: 'verify' as const, deliverable: t('审稿意见：方法、数学和统计、引用', 'A review: method, mathematics and statistics, citations') }] : []),
        { title: t('按意见改好，定稿', 'Work the review in and finish'), owner: leadLabel, mode: 'read', deliverable: t('定稿', 'The final text') },
      ]),
      recommendedSkills: route.recommendedSkills,
    });
    return { plan, promptAddendum: route.promptAddendum };
  }

  const fableRef = resolveModelAlias(cfg.model, cfg.sceneRouting)?.model ?? cfg.model;
  const leadSpec = pool.get(fableRef) ?? selectFirst(pool, ['claude-fable-5-2', 'claude-opus-5-5', 'gpt-6.2-astra'], new Set());
  if (!leadSpec) throw new FabelOrchestrationError('MODEL_UNAVAILABLE', 'No registered models available to build a workflow plan');
  const used = new Set([leadSpec.id]);
  const writer = needsEdit ? selectFirst(pool, ['gpt-6.2-sol', 'claude-sonnet-5-5', 'grok-4.7'], used) : undefined;
  if (writer) used.add(writer.id);
  const collab = selectFirst(pool, ['gemini-4-hydrogen', 'deepseek-v4-pro', 'gemini-4-carbon', 'grok-4.7'], used);
  if (collab) used.add(collab.id);
  const reviewer = selectFirst(pool, ['gpt-6.2-astra', 'claude-opus-5-5', 'deepseek-v4-pro'], used);
  const lead = t('负责人', 'Lead'), analyst = t('分析', 'Analysis'), builder = t('动手', 'Changes'), checker = t('检查', 'Check');
  const members: FabelAgentSpec[] = [
    ...(collab ? [{ model: collab.id, label: analyst, effort: pickEffort(collab, ['medium', 'high', 'low']), role: 'collaborator' as const, responsibility: t('看清现状、依赖和容易出错的地方。', 'Finds out how things are, what depends on what, and where it can go wrong.') }] : []),
    ...(writer ? [{ model: writer.id, label: builder, effort: pickEffort(writer, ['high', 'max', 'medium']), role: 'writer' as const, responsibility: t('只改需要改的，并运行相关的检查。', 'Changes only what is needed and runs the checks for it.') }] : []),
    ...(reviewer ? [{ model: reviewer.id, label: checker, effort: pickEffort(reviewer, ['high', 'max', 'medium']), role: 'reviewer' as const, responsibility: t('只看不改：对照要求核对，看有没有弄坏别的地方。', 'Changes nothing: compares the work with the request and looks for what it broke.') }] : []),
  ];
  const steps = chainSteps([
    { title: t('说清要做什么、怎样算做完', 'Say what to do and when it is done'), owner: lead, mode: 'read', deliverable: t('范围、不碰的部分、怎样检查', 'What is in, what is left alone, how it is checked') },
    ...(collab ? [{ title: t('看清现状', 'Look at how things are'), owner: analyst, mode: 'read' as const, deliverable: t('发现和风险', 'Findings and risks') }] : []),
    ...(writer ? [{ title: t('动手改，自己先检查', 'Make the change and run the checks'), owner: builder, mode: 'edit' as const, deliverable: t('改动，和检查的结果', 'The change and what the checks said') }] : []),
    ...(reviewer ? [{ title: t('另一个来检查', 'Another one checks it'), owner: checker, mode: 'verify' as const, deliverable: t('通过或不通过，写明依据', 'Passed or not, and why') }] : []),
    { title: t('收到一起，交付', 'Bring it together and deliver'), owner: lead, mode: 'read', deliverable: t('结果，和还没解决的事', 'The result, and what is still open') },
  ]);
  const plan = fabelWorkflowPlanSchema.parse({
    summary: members.length ? t(`${1 + members.length} 个模型一起做，分 ${steps.length} 步。`, `${1 + members.length} models work on it, in ${steps.length} steps.`) : t(`一个模型来做，分 ${steps.length} 步。`, `One model works on it, in ${steps.length} steps.`),
    scene: 'general', delegation: members.length ? 'proactive' : 'none',
    allowLeadWrite: needsEdit && !writer, requireAcceptanceReview: Boolean(reviewer),
    lead: { model: leadSpec.id, label: lead, effort: leadSpec.efforts.includes(cfg.effort) ? cfg.effort : pickEffort(leadSpec, ['low', 'medium', 'high']), role: 'lead', responsibility: t('拆开任务，分给别人，把结果收到一起。', 'Splits the task, hands out the parts, brings the result together.') },
    members, steps, recommendedSkills: ['workflow-planning', ...(needsDebug ? ['systematic-debugging'] : [])],
  });
  return { plan };
}

function buildKickoffContext(plan: FabelWorkflowPlan, source: 'fabel-llm' | 'heuristic', promptAddendum?: string): string {
  const lines = [
    `# Team plan (${source === 'fabel-llm' ? 'written by a model' : 'made by fixed rules'})`,
    '', `- **Scene**: \`${plan.scene}\``, `- **Summary**: ${plan.summary}`,
    `- **Delegation**: \`${plan.delegation}\` | **Lead Write**: \`${plan.allowLeadWrite}\` | **Acceptance Review**: \`${plan.requireAcceptanceReview}\``,
    '', '## Team Roster',
    `- **Lead**: ${plan.lead.label} (\`${plan.lead.model}\` @ \`${plan.lead.effort ?? 'default'}\`) — ${plan.lead.responsibility}`,
    ...plan.members.map(m => `- **${m.role}**: ${m.label} (\`${m.model}\` @ \`${m.effort ?? 'default'}\`) — ${m.responsibility}`),
    '', '## Ordered Workflow Steps',
    ...plan.steps.map((s, i) => `${i + 1}. \`${s.id}\` [${s.mode}] **${s.title}** (Owner: ${s.owner}${s.dependsOn.length ? `; Depends: ${s.dependsOn.join(', ')}` : ''}) → ${s.deliverable}`),
  ];
  if (plan.recommendedSkills.length) lines.push('', '## Recommended Skills', ...plan.recommendedSkills.map(id => `- \`${id}\``));
  if (promptAddendum) lines.push('', '---', '', promptAddendum);
  return lines.join('\n');
}

export async function orchestrateWithFabel(input: OrchestrateWithFabelInput): Promise<FabelOrchestrationResult> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new FabelOrchestrationError('INVALID_INPUT', 'Prompt must be a non-empty string');
  const cfg = fabelOrchestratorConfigSchema.parse(input.config ?? {});
  const pool = input.availableModels ? new Map([...input.registry.entries()].filter(([id]) => input.availableModels!.has(id))) : input.registry;
  if (pool.size === 0) throw new FabelOrchestrationError('MODEL_UNAVAILABLE', 'Model registry has no available models');

  const classification = typeof input.sceneHint === 'string'
    ? classifyChatScene(prompt, { forcedScene: input.sceneHint })
    : input.sceneHint ?? classifyChatScene(prompt);
  const orchestratorModelId = resolveModelAlias(cfg.model, cfg.sceneRouting)?.model ?? cfg.model;

  const runHeuristic = (fallbackReason?: string): FabelOrchestrationResult => {
    const built = buildHeuristicPlan(prompt, pool, classification, cfg);
    const { plan, team, steps } = validateAndMaterializePlan(built.plan, pool, cfg.sceneRouting);
    return {
      source: 'heuristic', orchestratorModel: orchestratorModelId, orchestratorEffort: cfg.effort,
      scene: plan.scene, ...(classification.subtype ? { subtype: classification.subtype } : {}),
      plan, team, steps, recommendedSkills: [...plan.recommendedSkills],
      kickoffContext: buildKickoffContext(plan, 'heuristic', built.promptAddendum),
      ...(built.promptAddendum ? { promptAddendum: built.promptAddendum } : {}),
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  };
  if (input.offline) return runHeuristic();

  const failOrFallback = (err: FabelOrchestrationError): FabelOrchestrationResult => {
    if (cfg.fallbackToHeuristic) return runHeuristic(err.message);
    throw err;
  };

  let orchestratorSpec: ModelSpec;
  try { orchestratorSpec = requireModel(input.registry, orchestratorModelId, cfg.effort); }
  catch (cause) { return failOrFallback(new FabelOrchestrationError('MODEL_UNAVAILABLE', `The model chosen for planning, "${orchestratorModelId}" with effort "${cfg.effort}", is not available`, { cause })); }
  if (!input.provider) return failOrFallback(new FabelOrchestrationError('MODEL_UNAVAILABLE', 'No provider is set up for the model that plans the work'));
  if (input.provider.protocol !== orchestratorSpec.protocol) return failOrFallback(new FabelOrchestrationError('MODEL_UNAVAILABLE', `Provider protocol "${input.provider.protocol}" does not match "${orchestratorSpec.protocol}"`));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('Planning took too long')), cfg.timeoutMs);
  const onParentAbort = () => controller.abort(input.signal?.reason);
  input.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const session = input.provider.open({
      model: orchestratorSpec, effort: cfg.effort, system: loadFabelSystemPrompt(),
      tools: [], maxOutputTokens: cfg.maxOutputTokens, cacheKey: `fabel-orchestrator-${classification.scene}`,
    });
    const payload = JSON.stringify({
      prompt,
      sceneHint: { scene: classification.scene, subtype: classification.subtype ?? null, signals: classification.matchedSignals },
      availableModels: [...pool.values()].map(m => ({ id: m.id, provider: m.provider, family: m.family, efforts: m.efforts, contextWindow: m.contextWindow })),
    });
    let rawText = '';
    let stopReason: string | undefined;
    let usage: Omit<ProviderUsage, 'type'> | undefined;
    for await (const event of session.send({ text: payload }, controller.signal)) {
      if (event.type === 'text') rawText += event.delta;
      else if (event.type === 'usage') { const { type: _t, ...rest } = event; usage = rest; }
      else if (event.type === 'end') stopReason = event.reason;
    }
    if (stopReason !== 'stop') throw new FabelOrchestrationError('PROVIDER_FAILED', `Planning ended early: ${stopReason ?? 'no reason given'}`);
    const parsedPlan = fabelWorkflowPlanSchema.safeParse(extractJsonObject(rawText));
    if (!parsedPlan.success) {
      throw new FabelOrchestrationError('INVALID_PLAN', `The plan has fields that are not valid: ${parsedPlan.error.issues.map(i => i.path.join('.') || 'plan').join(', ')}`);
    }
    const { plan, team, steps } = validateAndMaterializePlan(parsedPlan.data, pool, cfg.sceneRouting);
    let promptAddendum: string | undefined;
    if (plan.scene !== 'general') {
      try {
        const route = resolveSceneRoute(prompt, pool, cfg.sceneRouting, { forcedScene: plan.scene, ...(classification.subtype ? { forcedSubtype: classification.subtype } : {}) });
        if (route.matched) promptAddendum = route.promptAddendum;
      } catch { /* Scene addendum is optional if user's custom model pool differs from scene defaults. */ }
    }
    return {
      source: 'fabel-llm', orchestratorModel: orchestratorSpec.id, orchestratorEffort: cfg.effort,
      scene: plan.scene, ...(classification.subtype ? { subtype: classification.subtype } : {}),
      plan, team, steps, recommendedSkills: [...plan.recommendedSkills],
      kickoffContext: buildKickoffContext(plan, 'fabel-llm', promptAddendum),
      ...(promptAddendum ? { promptAddendum } : {}), ...(usage ? { usage } : {}),
    };
  } catch (error) {
    const wrapped = error instanceof FabelOrchestrationError
      ? error
      : new FabelOrchestrationError('PROVIDER_FAILED', error instanceof Error ? error.message : String(error), { cause: error });
    return failOrFallback(wrapped);
  } finally {
    clearTimeout(timeout);
    input.signal?.removeEventListener('abort', onParentAbort);
  }
}
