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
      catch (cause) { throw new FabelOrchestrationError('INVALID_PLAN', 'Fabel returned malformed JSON workflow plan', { cause }); }
    }
    throw new FabelOrchestrationError('INVALID_PLAN', 'Fabel response did not contain a JSON workflow plan');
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
    const members: FabelAgentSpec[] = [
      ...(writer ? [{ model: writer.id, label: 'Design Builder', effort: pickEffort(writer, ['high', 'medium']), role: 'writer' as const, responsibility: `Build concrete ${route.subtype} deliverables, markup, styles, or slide artifacts.` }] : []),
      ...(reviewer ? [{ model: reviewer.id, label: 'Design Reviewer', effort: pickEffort(reviewer, ['high', 'max', 'medium']), role: 'reviewer' as const, responsibility: 'Independently verify visual hierarchy, contrast, responsiveness, and rendering evidence.' }] : []),
    ];
    const plan = fabelWorkflowPlanSchema.parse({
      summary: `Claude Design rapid ${route.subtype} workflow with dedicated build and independent visual review.`,
      scene: 'design', delegation: members.length ? 'proactive' : 'none', allowLeadWrite: !writer, requireAcceptanceReview: Boolean(reviewer),
      lead: { model: leadSpec.id, label: 'Claude Design', effort: pickEffort(leadSpec, ['max', 'xhigh', 'high']), role: 'lead', responsibility: `Own ${route.subtype} creative direction, design tokens, hierarchy, and final delivery.` },
      members,
      steps: chainSteps([
        { title: 'Define visual brief & design system', owner: 'Claude Design', mode: 'read', deliverable: 'Target audience, hierarchy, palette, typography, and layout outline' },
        { title: `Produce ${route.subtype} deliverable`, owner: writer ? 'Design Builder' : 'Claude Design', mode: 'edit', deliverable: `Executable or exportable ${route.subtype} artifact files` },
        ...(reviewer ? [{ title: 'Independent visual & UX review', owner: 'Design Reviewer', mode: 'verify' as const, deliverable: 'Structured review report covering hierarchy, contrast, and defects' }] : []),
        { title: 'Polish & deliver final design', owner: 'Claude Design', mode: 'read', deliverable: 'Verified final design summary and artifact links' },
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
    const revLabel = typeof revInput === 'object' && revInput?.label ? revInput.label : 'Academic Reviewer';
    const revEffort = typeof revInput === 'object' && revInput?.effort ? revInput.effort as EffortLevel : revSpec ? pickEffort(revSpec, ['max', 'high']) : undefined;
    const collab = selectFirst(pool, ['gemini-4-carbon', 'claude-fable-5-2', 'deepseek-v4-pro'], new Set([leadSpec.id, ...(revSpec ? [revSpec.id] : [])]));
    const leadLabel = route.team.leadLabel ?? 'Claude Science';
    const members: FabelAgentSpec[] = [
      ...(collab ? [{ model: collab.id, label: 'Literature & Data Analyst', effort: pickEffort(collab, ['high', 'medium']), role: 'collaborator' as const, responsibility: 'Organize related work taxonomy, check citations, and flag missing evidence.' }] : []),
      ...(revSpec ? [{ model: revSpec.id, label: revLabel, effort: revEffort, role: 'reviewer' as const, responsibility: 'Perform cross-family methodological, mathematical/statistical, and citation integrity peer review.' }] : []),
    ];
    const plan = fabelWorkflowPlanSchema.parse({
      summary: `Cross-family academic (${route.subtype}) workflow pairing Astra 6.2 Max and Claude Science for traceable rigor.`,
      scene: 'academic', delegation: members.length ? 'proactive' : 'none', allowLeadWrite: true, requireAcceptanceReview: Boolean(revSpec),
      lead: { model: leadSpec.id, label: leadLabel, effort: (route.team.leadEffort as EffortLevel | undefined) ?? pickEffort(leadSpec, ['max', 'high']), role: 'lead', responsibility: `Lead ${route.subtype} structure, scientific rigor, and final manuscript synthesis.` },
      members,
      steps: chainSteps([
        { title: 'Scope research question & evidence criteria', owner: leadLabel, mode: 'read', deliverable: 'Research framing, venue constraints, and citation verification checklist' },
        ...(collab ? [{ title: 'Synthesize literature & data matrix', owner: 'Literature & Data Analyst', mode: 'read' as const, deliverable: 'Structured comparison table with verified vs. [citation needed] markers' }] : []),
        { title: `Draft ${route.subtype} manuscript & analysis`, owner: leadLabel, mode: 'edit', deliverable: `Traceable ${route.subtype} draft, formulas, or LaTeX/stats artifact` },
        ...(revSpec ? [{ title: 'Cross-family peer & statistical review', owner: revLabel, mode: 'verify' as const, deliverable: 'Independent peer-review verdict on soundness, math/stats, and citations' }] : []),
        { title: 'Incorporate revisions & finalize', owner: leadLabel, mode: 'read', deliverable: 'Final peer-reviewed academic deliverable' },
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
  const members: FabelAgentSpec[] = [
    ...(collab ? [{ model: collab.id, label: 'Specialist Analyst', effort: pickEffort(collab, ['medium', 'high', 'low']), role: 'collaborator' as const, responsibility: 'Analyze context, dependencies, edge cases, and technical trade-offs.' }] : []),
    ...(writer ? [{ model: writer.id, label: 'Implementation Builder', effort: pickEffort(writer, ['high', 'max', 'medium']), role: 'writer' as const, responsibility: 'Apply minimal, verified workspace edits and execute targeted checks.' }] : []),
    ...(reviewer ? [{ model: reviewer.id, label: 'Independent Reviewer', effort: pickEffort(reviewer, ['high', 'max', 'medium']), role: 'reviewer' as const, responsibility: 'Perform independent evidence-based verification and regression review.' }] : []),
  ];
  const steps = chainSteps([
    { title: 'Decompose goal & acceptance criteria', owner: 'Fabel Orchestrator', mode: 'read', deliverable: 'Scoped plan with explicit boundaries and verification criteria' },
    ...(collab ? [{ title: 'Analyze architecture & constraints', owner: 'Specialist Analyst', mode: 'read' as const, deliverable: 'Structured technical findings and risk checklist' }] : []),
    ...(writer ? [{ title: 'Execute implementation & local checks', owner: 'Implementation Builder', mode: 'edit' as const, deliverable: 'Applied edits with command and test receipts' }] : []),
    ...(reviewer ? [{ title: 'Independent verification review', owner: 'Independent Reviewer', mode: 'verify' as const, deliverable: 'Evidence-backed pass/fail verification report' }] : []),
    { title: 'Synthesize & deliver final response', owner: 'Fabel Orchestrator', mode: 'read', deliverable: 'Verified final summary with remaining risks' },
  ]);
  const plan = fabelWorkflowPlanSchema.parse({
    summary: `Fabel rapid multi-agent workflow with ${1 + members.length} agent(s) and ${steps.length} ordered steps.`,
    scene: 'general', delegation: members.length ? 'proactive' : 'none',
    allowLeadWrite: needsEdit && !writer, requireAcceptanceReview: Boolean(reviewer),
    lead: { model: leadSpec.id, label: 'Fabel Orchestrator', effort: leadSpec.efforts.includes(cfg.effort) ? cfg.effort : pickEffort(leadSpec, ['low', 'medium', 'high']), role: 'lead', responsibility: 'Rapidly decompose requirements, coordinate specialists, and synthesize final delivery.' },
    members, steps, recommendedSkills: ['workflow-planning', ...(needsDebug ? ['systematic-debugging'] : [])],
  });
  return { plan };
}

function buildKickoffContext(plan: FabelWorkflowPlan, source: 'fabel-llm' | 'heuristic', promptAddendum?: string): string {
  const lines = [
    `# Fabel Rapid Workflow Plan (${source === 'fabel-llm' ? 'LLM Orchestrated' : 'Deterministic Heuristic'})`,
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
  catch (cause) { return failOrFallback(new FabelOrchestrationError('MODEL_UNAVAILABLE', `Fabel orchestrator model "${orchestratorModelId}" with effort "${cfg.effort}" is unavailable`, { cause })); }
  if (!input.provider) return failOrFallback(new FabelOrchestrationError('MODEL_UNAVAILABLE', 'Fabel live orchestration requires an injected ModelProvider when offline is false'));
  if (input.provider.protocol !== orchestratorSpec.protocol) return failOrFallback(new FabelOrchestrationError('MODEL_UNAVAILABLE', `Provider protocol "${input.provider.protocol}" does not match "${orchestratorSpec.protocol}"`));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('Fabel orchestration timed out')), cfg.timeoutMs);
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
    if (stopReason !== 'stop') throw new FabelOrchestrationError('PROVIDER_FAILED', `Fabel planning ended unexpectedly with reason: ${stopReason ?? 'missing'}`);
    const parsedPlan = fabelWorkflowPlanSchema.safeParse(extractJsonObject(rawText));
    if (!parsedPlan.success) {
      throw new FabelOrchestrationError('INVALID_PLAN', `Fabel returned invalid workflow plan fields: ${parsedPlan.error.issues.map(i => i.path.join('.') || 'plan').join(', ')}`);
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
