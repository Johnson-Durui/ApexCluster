import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApiChatBinding } from '../src/chat/api-driver.js';
import {
  FabelOrchestrationError,
  fabelAgentSpecSchema,
  fabelOrchestratorConfigFromEnv,
  fabelOrchestratorConfigSchema,
  fabelWorkflowPlanSchema,
  fabelWorkflowStepSchema,
  orchestrateWithFabel,
} from '../src/chat/fabel-orchestrator.js';
import { loadRoster } from '../src/chat/roster.js';
import { buildApiTeamConfiguration, synthesizeApiTeamRoster } from '../src/chat/team.js';
import { loadModelRegistry } from '../src/providers/registry.js';
import { ScriptedProvider } from '../src/providers/scripted.js';
import type { ProviderEvent } from '../src/providers/types.js';

const configDir = fileURLToPath(new URL('../config/', import.meta.url));
const registry = loadModelRegistry(configDir);
const flagshipRoster = loadRoster(path.join(configDir, 'roster.json'), registry);

function makeOfflineApi() {
  return createApiChatBinding(flagshipRoster, registry, null, {
    offline: true,
    providerFor: model => new ScriptedProvider(() => [{ type: 'end', reason: 'stop' }], model.protocol),
  });
}

function scriptedJsonProvider(
  jsonText: string,
  inspect?: (turn: { modelId: string; effort: string; system: string; promptText: string }) => void,
) {
  return new ScriptedProvider(turn => {
    inspect?.({
      modelId: turn.init.model.id,
      effort: turn.init.effort,
      system: turn.init.system,
      promptText: turn.input.text ?? '',
    });
    const events: ProviderEvent[] = [
      { type: 'usage', input: 320, cachedInput: 0, output: 180 },
      { type: 'text', delta: jsonText },
      { type: 'end', reason: 'stop' },
    ];
    return events;
  }, 'anthropic-messages');
}

test('Fabel Zod schemas validate valid plans, env config, and reject malformed payloads', () => {
  const cfg = fabelOrchestratorConfigFromEnv({
    FABEL_ORCHESTRATOR_MODEL: 'fabel',
    FABEL_ORCHESTRATOR_EFFORT: 'medium',
  });
  assert.equal(cfg.model, 'fabel');
  assert.equal(cfg.effort, 'medium');
  assert.equal(cfg.fallbackToHeuristic, false);

  assert.throws(() => fabelOrchestratorConfigSchema.parse({ timeoutMs: 100 }));
  assert.throws(() => fabelAgentSpecSchema.parse({ model: 'gpt-6.2-sol', label: 'Sol', role: 'invalid', responsibility: 'code' }));
  assert.throws(() => fabelWorkflowStepSchema.parse({ id: 'bad-id', title: 't', owner: 'o', mode: 'read', deliverable: 'd' }));
  assert.throws(() => fabelWorkflowPlanSchema.parse({
    summary: 'bad lead role',
    scene: 'general',
    lead: { model: 'claude-fable-5-2', label: 'Fabel', role: 'reviewer', responsibility: 'wrong' },
    members: [],
    steps: [{ id: 'step-1', title: 's', owner: 'Fabel', mode: 'read', deliverable: 'd' }],
  }));
});

test('orchestrateWithFabel executes LLM planning via ScriptedProvider, resolves fabel alias, and orders steps', async () => {
  const api = makeOfflineApi();
  const teamConfig = buildApiTeamConfiguration(api);
  const availableIds = new Set(teamConfig.options.filter(o => o.available).map(o => o.id));

  let seenModel = '';
  let seenEffort = '';
  let seenSystem = '';
  let seenPayload: { prompt?: string; availableModels?: Array<{ id: string }> } = {};

  // Intentionally return step-2 before step-1 inside a fenced JSON block to verify extraction + topological ordering.
  const fencedPlan = [
    '```json',
    JSON.stringify({
      summary: 'Rapid cross-family engineering workflow for API rate limiter.',
      scene: 'general',
      delegation: 'proactive',
      allowLeadWrite: false,
      requireAcceptanceReview: true,
      lead: {
        model: 'claude-fable-5-2',
        label: 'Fabel Lead',
        effort: 'low',
        role: 'lead',
        responsibility: 'Decompose tasks and coordinate final delivery.',
      },
      members: [
        {
          model: 'gpt-6.2-sol',
          label: 'Sol Builder',
          effort: 'high',
          role: 'writer',
          responsibility: 'Implement rate limiter middleware and unit tests.',
        },
        {
          model: 'gpt-6.2-astra',
          label: 'Astra Reviewer',
          effort: 'max',
          role: 'reviewer',
          responsibility: 'Verify edge cases and test receipts independently.',
        },
      ],
      steps: [
        { id: 'step-2', title: 'Implement middleware', owner: 'Sol Builder', mode: 'edit', dependsOn: ['step-1'], deliverable: 'src/rate-limit.ts' },
        { id: 'step-1', title: 'Design token bucket spec', owner: 'Fabel Lead', mode: 'read', dependsOn: [], deliverable: 'Interface spec' },
        { id: 'step-3', title: 'Verify rate limit tests', owner: 'Astra Reviewer', mode: 'verify', dependsOn: ['step-2'], deliverable: 'Test pass report' },
      ],
      recommendedSkills: ['workflow-planning'],
    }),
    '```',
  ].join('\n');

  const provider = scriptedJsonProvider(fencedPlan, info => {
    seenModel = info.modelId;
    seenEffort = info.effort;
    seenSystem = info.system;
    seenPayload = JSON.parse(info.promptText) as typeof seenPayload;
  });

  const result = await orchestrateWithFabel({
    prompt: '实现一个内存令牌桶限流中间件并补齐单元测试',
    registry,
    config: { model: 'fabel' },
    provider,
    offline: false,
  });

  assert.equal(seenModel, 'claude-fable-5-2');
  assert.equal(seenEffort, 'low');
  assert.ok(seenSystem.includes('Fabel Rapid Workflow Orchestrator'));
  assert.ok((seenPayload.availableModels?.length ?? 0) >= 15);

  assert.equal(result.source, 'fabel-llm');
  assert.equal(result.orchestratorModel, 'claude-fable-5-2');
  assert.equal(result.orchestratorEffort, 'low');
  assert.deepEqual(result.steps.map(s => s.id), ['step-1', 'step-2', 'step-3']);
  assert.equal(result.usage?.input, 320);
  assert.equal(result.usage?.output, 180);
  assert.ok(result.kickoffContext.includes('Fabel Lead'));
  assert.ok(result.kickoffContext.includes('step-1'));
  assert.ok(availableIds.has(result.team.leadModel));

  const synthesized = synthesizeApiTeamRoster(result.team, api);
  assert.equal(synthesized.team.lead.model, 'claude-fable-5-2');
  assert.equal(synthesized.team.members.length, 2);
  assert.equal(synthesized.team.requireAcceptanceReview, true);
});

test('orchestrateWithFabel fails closed without silent downgrade when offline:false and fallbackToHeuristic:false', async () => {
  // 1. Missing provider
  await assert.rejects(
    () => orchestrateWithFabel({ prompt: '分析代码架构', registry, offline: false }),
    error => error instanceof FabelOrchestrationError && error.code === 'MODEL_UNAVAILABLE',
  );

  // 2. Provider throws transport failure
  const failingProvider = new ScriptedProvider(() => {
    throw new Error('upstream 503');
  }, 'anthropic-messages');
  await assert.rejects(
    () => orchestrateWithFabel({ prompt: '分析代码架构', registry, provider: failingProvider, offline: false }),
    error => error instanceof FabelOrchestrationError && error.code === 'PROVIDER_FAILED',
  );

  // 3. Provider returns refusal
  const refusalProvider = new ScriptedProvider(() => [
    { type: 'usage', input: 10, cachedInput: 0, output: 1 },
    { type: 'end', reason: 'refusal' },
  ], 'anthropic-messages');
  await assert.rejects(
    () => orchestrateWithFabel({ prompt: '分析代码架构', registry, provider: refusalProvider, offline: false }),
    error => error instanceof FabelOrchestrationError && error.code === 'PROVIDER_FAILED',
  );

  // 4. Provider returns unregistered model
  const badModelProvider = scriptedJsonProvider(JSON.stringify({
    summary: 'Bad model test',
    scene: 'general',
    lead: { model: 'unregistered-model-99', label: 'Ghost', role: 'lead', responsibility: 'Lead' },
    members: [],
    steps: [{ id: 'step-1', title: 'Run', owner: 'Ghost', mode: 'read', deliverable: 'Output' }],
  }));
  await assert.rejects(
    () => orchestrateWithFabel({ prompt: '分析代码架构', registry, provider: badModelProvider, offline: false }),
    error => error instanceof FabelOrchestrationError && error.code === 'INVALID_PLAN',
  );

  // 5. Provider returns cyclic step dependencies
  const cyclicProvider = scriptedJsonProvider(JSON.stringify({
    summary: 'Cyclic test',
    scene: 'general',
    lead: { model: 'claude-fable-5-2', label: 'Fabel', effort: 'low', role: 'lead', responsibility: 'Lead' },
    members: [],
    steps: [
      { id: 'step-1', title: 'A', owner: 'Fabel', mode: 'read', dependsOn: ['step-2'], deliverable: 'A' },
      { id: 'step-2', title: 'B', owner: 'Fabel', mode: 'read', dependsOn: ['step-1'], deliverable: 'B' },
    ],
  }));
  await assert.rejects(
    () => orchestrateWithFabel({ prompt: '分析代码架构', registry, provider: cyclicProvider, offline: false }),
    error => error instanceof FabelOrchestrationError && error.code === 'INVALID_PLAN',
  );

  // 6. Explicit fallbackToHeuristic: true degrades transparently with fallbackReason
  const recovered = await orchestrateWithFabel({
    prompt: '分析代码架构并整理风险清单',
    registry,
    config: { fallbackToHeuristic: true },
    provider: failingProvider,
    offline: false,
  });
  assert.equal(recovered.source, 'heuristic');
  assert.match(recovered.fallbackReason ?? '', /upstream 503/);
});

test('orchestrateWithFabel deterministic offline heuristic composes scene-tailored teams compatible with team.ts', async () => {
  const api = makeOfflineApi();

  // 1. Design scene
  const design = await orchestrateWithFabel({
    prompt: '帮我设计一个产品发布会落地页和配色方案',
    registry,
    offline: true,
  });
  assert.equal(design.source, 'heuristic');
  assert.equal(design.scene, 'design');
  assert.equal(design.subtype, 'web');
  assert.equal(design.team.leadLabel, '设计');
  assert.equal(design.team.leadModel, 'claude-opus-5-5');
  assert.ok(design.recommendedSkills.includes('frontend-design'));
  assert.ok(design.kickoffContext.includes('先定方向'));
  const designRoster = synthesizeApiTeamRoster(design.team, api);
  assert.equal(designRoster.team.lead.model, 'claude-opus-5-5');
  assert.equal(designRoster.team.requireAcceptanceReview, true);

  // 2. Academic scene
  const academic = await orchestrateWithFabel({
    prompt: '帮我写一篇 NeurIPS 学术论文的方法章节并安排同行评审',
    registry,
    offline: true,
  });
  assert.equal(academic.source, 'heuristic');
  assert.equal(academic.scene, 'academic');
  assert.ok(academic.team.leadModel === 'claude-opus-5-5' || academic.team.leadModel === 'gpt-6.2-astra');
  const allAcademicModels = [
    academic.team.leadModel,
    ...academic.team.members.map(m => (typeof m === 'string' ? m : m.model)),
  ];
  assert.ok(allAcademicModels.includes('gpt-6.2-astra'));
  assert.ok(allAcademicModels.includes('claude-opus-5-5'));
  assert.ok(academic.recommendedSkills.includes('scientific-writing'));
  assert.ok(academic.kickoffContext.includes('Astra 6.2 Max'));
  const academicRoster = synthesizeApiTeamRoster(academic.team, api);
  assert.equal(academicRoster.team.requireAcceptanceReview, true);

  // 3. General coding + debugging scene
  const general = await orchestrateWithFabel({
    prompt: '排查支付回调报错 bug 并修复代码补充回归测试',
    registry,
    config: { model: 'fable' },
    offline: true,
  });
  assert.equal(general.source, 'heuristic');
  assert.equal(general.scene, 'general');
  assert.equal(general.team.leadModel, 'claude-fable-5-2');
  assert.equal(general.team.leadEffort, 'low');
  assert.ok(general.recommendedSkills.includes('workflow-planning'));
  assert.ok(general.recommendedSkills.includes('systematic-debugging'));
  const generalRoster = synthesizeApiTeamRoster(general.team, api);
  assert.ok(generalRoster.team.members.some(m => m.role === 'writer'));
  assert.ok(generalRoster.team.members.some(m => m.role === 'reviewer'));

  // 4. Constrained availableModels subset only uses online models
  const constrained = await orchestrateWithFabel({
    prompt: '分析日志模块并发瓶颈',
    registry,
    availableModels: new Set(['claude-fable-5-2', 'gpt-6.2-astra']),
    offline: true,
  });
  const usedIds = [
    constrained.team.leadModel,
    ...constrained.team.members.map(m => (typeof m === 'string' ? m : m.model)),
  ];
  assert.ok(usedIds.every(id => id === 'claude-fable-5-2' || id === 'gpt-6.2-astra'));

  // 5. The plan is shown before the work starts: in the language of the message, without names of the machinery
  const english = await orchestrateWithFabel({ prompt: 'Fix the failing payment callback and add a regression test', registry, offline: true });
  assert.match(english.plan.summary, /^\d models work on it, in \d steps\.$/);
  assert.match(general.plan.summary, /^\d 个模型一起做，分 \d 步。$/);
  for (const { plan } of [design, academic, general, english]) assert.doesNotMatch(JSON.stringify(plan), /Fabel|Orchestrat/i);
  assert.doesNotMatch(JSON.stringify(english.plan), /[\u3400-\u9fff]/);
});
