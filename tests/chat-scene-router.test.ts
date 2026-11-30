import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApiChatBinding } from '../src/chat/api-driver.js';
import { freezeApiRoster, loadRoster, resolveSeat } from '../src/chat/roster.js';
import {
  DEFAULT_SCENE_ROUTING_CONFIG,
  classifyChatScene,
  parseSceneRoutingConfig,
  resolveModelAlias,
  resolveSceneRoute,
  sceneRoutingConfigFromEnv,
  sceneRoutingConfigSchema,
} from '../src/chat/scene-router.js';
import { buildApiTeamConfiguration, chatTeamInputSchema, synthesizeApiTeamRoster } from '../src/chat/team.js';
import { loadModelRegistry, requireModel } from '../src/providers/registry.js';
import { ScriptedProvider } from '../src/providers/scripted.js';

const configDir = fileURLToPath(new URL('../config/', import.meta.url));
const registry = loadModelRegistry(configDir);
const flagshipRoster = loadRoster(path.join(configDir, 'roster.json'), registry);

function makeOfflineApi() {
  return createApiChatBinding(flagshipRoster, registry, null, {
    offline: true,
    providerFor: model => new ScriptedProvider(() => [{ type: 'end', reason: 'stop' }], model.protocol),
  });
}

test('models.registry.json registers Meta Muse models cleanly and preserves alias guards', () => {
  for (const id of ['muse-spark-1.3', 'muse-wonder-1.0', 'muse-ember-1.0'] as const) {
    const spec = registry.get(id);
    assert.ok(spec, `Expected ${id} in models.registry.json`);
    assert.equal(spec.provider, 'meta');
    assert.equal(spec.family, 'meta');
    assert.equal(spec.protocol, 'openai-chat');
    assert.equal(spec.baseUrl, 'https://api.meta.ai/v1');
    assert.equal(spec.apiKeyEnv, 'META_MODEL_API_KEY');
    assert.ok(spec.contextWindow > 0 && spec.maxOutputTokens <= spec.contextWindow);
    assert.ok(spec.pricing && spec.pricing.inputPerMTok >= 0 && spec.pricing.outputPerMTok >= 0);
  }
  for (const bareAlias of ['fable', 'fabel', 'claudedesign', 'astra6.2max', 'claude-science', 'opus']) {
    assert.equal(registry.has(bareAlias), false, `Bare alias ${bareAlias} must not be registered`);
    assert.throws(() => requireModel(registry, bareAlias, 'high'), /not registered/);
  }
});

test('new design, science, and fabel-rapid roster presets validate and freeze cleanly', () => {
  const presets = [
    { file: 'presets/roster.design.json', rootSeat: 'claudedesign', rootModel: 'claude-opus-5-5' },
    { file: 'presets/roster.science.json', rootSeat: 'claude_science', rootModel: 'claude-opus-5-5' },
    { file: 'presets/roster.fabel-rapid.json', rootSeat: 'fabel', rootModel: 'claude-fable-5-2' },
  ] as const;

  for (const preset of presets) {
    const roster = loadRoster(path.join(configDir, preset.file), registry);
    assert.equal(roster.rootSeat, preset.rootSeat);
    assert.equal(resolveSeat(roster, preset.rootSeat)?.binding.model, preset.rootModel);
    const frozen = freezeApiRoster(roster, registry);
    assert.equal(frozen.roster.rootSeat, preset.rootSeat);
    assert.ok(Object.keys(frozen.modelHashes).length >= 4);
  }
});

test('sceneRoutingConfigSchema validates defaults, env overrides, and SSRF-safe base URLs', () => {
  assert.equal(DEFAULT_SCENE_ROUTING_CONFIG.enabled, true);
  assert.equal(DEFAULT_SCENE_ROUTING_CONFIG.claudeDesignModel, 'claude-opus-5-5');
  assert.equal(DEFAULT_SCENE_ROUTING_CONFIG.astraScienceModel, 'gpt-6.2-astra');
  assert.equal(DEFAULT_SCENE_ROUTING_CONFIG.astraScienceEffort, 'max');
  assert.equal(DEFAULT_SCENE_ROUTING_CONFIG.claudeScienceModel, 'claude-opus-5-5');

  const fromEnv = sceneRoutingConfigFromEnv({
    CLAUDEDESIGN_MODEL: 'claude-sonnet-5-5',
    CLAUDEDESIGN_BASE_URL: 'http://127.0.0.1:18888/v1',
    CLAUDE_SCIENCE_MODEL: 'claude-fable-5-2',
    CLAUDE_SCIENCE_BASE_URL: 'https://science-proxy.example.invalid/v1',
  });
  assert.equal(fromEnv.claudeDesignModel, 'claude-sonnet-5-5');
  assert.equal(fromEnv.claudeDesignBaseUrl, 'http://127.0.0.1:18888/v1');
  assert.equal(fromEnv.claudeScienceModel, 'claude-fable-5-2');
  assert.equal(fromEnv.claudeScienceBaseUrl, 'https://science-proxy.example.invalid/v1');

  assert.throws(() => sceneRoutingConfigSchema.parse({ claudeDesignBaseUrl: 'http://example.invalid/v1' }));
  const credUrl = ['https://user:token', 'example.invalid/v1'].join('@');
  assert.throws(() => sceneRoutingConfigSchema.parse({ claudeScienceBaseUrl: credUrl }));
  for (const blockedUrl of [
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.1/v1',
    'https://172.16.0.1/v1',
    'https://192.168.1.1/v1',
    'https://0.0.0.0/v1',
    'https://[fc00::1]/v1',
    'https://[fe80::1]/v1',
    'https://[::]/v1',
    'https://[::ffff:169.254.169.254]/v1',
    'https://example.invalid/v1?token=1',
    'https://example.invalid/v1#frag',
  ]) {
    assert.throws(
      () => sceneRoutingConfigSchema.parse({ claudeDesignBaseUrl: blockedUrl }),
      `Expected SSRF/unsafe URL to be rejected: ${blockedUrl}`,
    );
    assert.throws(
      () => sceneRoutingConfigSchema.parse({ claudeScienceBaseUrl: blockedUrl }),
      `Expected SSRF/unsafe URL to be rejected: ${blockedUrl}`,
    );
  }
  assert.doesNotThrow(() => sceneRoutingConfigSchema.parse({
    claudeDesignBaseUrl: 'http://[::1]:18888/v1',
    claudeScienceBaseUrl: 'https://127.0.0.1:8443/v1',
  }));
  assert.throws(() => parseSceneRoutingConfig({ unknownKey: true }));
});

test('resolveModelAlias resolves all scene/product aliases without mutating registry', () => {
  assert.deepEqual(resolveModelAlias('claudedesign'), {
    alias: 'claudedesign', model: 'claude-opus-5-5', effort: 'max', profileLabel: 'Claude Design',
  });
  assert.deepEqual(resolveModelAlias('astra6.2max'), {
    alias: 'astra6.2max', model: 'gpt-6.2-astra', effort: 'max', profileLabel: 'Astra 6.2 Max',
  });
  assert.deepEqual(resolveModelAlias('astra-6.2-max'), {
    alias: 'astra6.2max', model: 'gpt-6.2-astra', effort: 'max', profileLabel: 'Astra 6.2 Max',
  });
  assert.deepEqual(resolveModelAlias('claude-science'), {
    alias: 'claude-science', model: 'claude-opus-5-5', effort: 'max', profileLabel: 'Claude Science',
  });
  assert.deepEqual(resolveModelAlias('claudescience'), {
    alias: 'claude-science', model: 'claude-opus-5-5', effort: 'max', profileLabel: 'Claude Science',
  });
  assert.deepEqual(resolveModelAlias('fabel'), {
    alias: 'fabel', model: 'claude-fable-5-2', effort: 'low', profileLabel: 'Claude Fable',
  });
  assert.deepEqual(resolveModelAlias('fable'), {
    alias: 'fabel', model: 'claude-fable-5-2', effort: 'low', profileLabel: 'Claude Fable',
  });

  const custom = resolveModelAlias('claudedesign', {
    claudeDesignModel: 'claude-sonnet-5-5',
    claudeDesignBaseUrl: 'http://127.0.0.1:19999/v1',
  });
  assert.equal(custom?.model, 'claude-sonnet-5-5');
  assert.equal(custom?.baseUrl, 'http://127.0.0.1:19999/v1');
  assert.equal(resolveModelAlias('gpt-6.2-sol'), undefined);
  assert.equal(resolveModelAlias('   '), undefined);
});

test('classifyChatScene accurately classifies Chinese & English design, academic, and general prompts', () => {
  const designCases: Array<[string, string]> = [
    ['帮我做一个 12 页产品发布会 PPT 幻灯片，包含配色方案', 'ppt'],
    ['Create a 10-slide pitch deck presentation for our robotics startup', 'ppt'],
    ['帮我设计一个现代感强的 SaaS 官网落地页', 'web'],
    ['Design a responsive landing page in HTML and CSS with a hero section', 'web'],
    ['给这款效率 App 画一套软件界面原型 wireframe 和设计系统', 'software'],
    ['Design a complete UI/UX design system and interactive prototype in Figma', 'software'],
    ['帮我设计一张科技大会海报和品牌 logo 视觉风格', 'visual'],
    ['Create a brand identity visual design and poster illustration', 'visual'],
    ['帮我做一份毕业论文答辩 PPT 演示文稿', 'ppt'],
  ];
  for (const [prompt, expectedSubtype] of designCases) {
    const res = classifyChatScene(prompt);
    assert.equal(res.scene, 'design', `Expected design for: ${prompt}`);
    assert.equal(res.subtype, expectedSubtype, `Expected subtype ${expectedSubtype} for: ${prompt}`);
    assert.ok(res.confidence >= 0.7);
  }

  const academicCases: Array<[string, string]> = [
    ['帮我写一篇 NeurIPS 学术论文的方法章节和英文摘要', 'paper'],
    ['Help me draft a Nature research paper manuscript and ablation study', 'paper'],
    ['请撰写关于多智能体协作的 SCI 文献综述', 'literature'],
    ['Conduct a systematic literature review and PRISMA synthesis on diffusion models', 'literature'],
    ['请模拟 ICML 审稿人对这篇投稿做同行评审并写出审稿意见', 'review'],
    ['Write rigorous peer review comments and a rebuttal strategy for this submission', 'review'],
    ['对两组对照组实验数据做实验统计分析，计算 ANOVA、p 值和效应量', 'stats'],
    ['Perform statistical analysis with hypothesis testing, ANOVA, and confidence intervals', 'stats'],
    ['把这篇毕业论文转成 IEEE 双栏 LaTeX 模板并整理 BibTeX 文献库', 'latex'],
    ['Format this manuscript in LaTeX with BibTeX references for IEEEtran', 'latex'],
  ];
  for (const [prompt, expectedSubtype] of academicCases) {
    const res = classifyChatScene(prompt);
    assert.equal(res.scene, 'academic', `Expected academic for: ${prompt}`);
    assert.equal(res.subtype, expectedSubtype, `Expected subtype ${expectedSubtype} for: ${prompt}`);
    assert.ok(res.confidence >= 0.7);
  }

  const generalCases = [
    '修复 TypeScript 里的空指针 bug 并补充单元测试',
    '给后端 web server 增加 webhook 和 HTML escape 工具函数',
    '请对这个 PR 做 code review，检查 Java abstract class 和设计模式',
    '帮我做高并发微服务架构设计和数据库设计',
    '今天晚上吃什么比较好？',
    '',
  ];
  for (const prompt of generalCases) {
    const res = classifyChatScene(prompt);
    assert.equal(res.scene, 'general', `Expected general for: ${prompt}`);
  }

  const forced = classifyChatScene('整理这份汇报 PPT 大纲', { forcedScene: 'design' });
  assert.equal(forced.scene, 'design');
  assert.equal(forced.subtype, 'ppt');
});

test('resolveSceneRoute synthesizes design & academic teams compatible with team.ts and buildApiTeamConfiguration', () => {
  const api = makeOfflineApi();
  const teamConfig = buildApiTeamConfiguration(api);
  const availableIds = new Set(teamConfig.options.filter(o => o.available).map(o => o.id));

  // 1. Design (PPT)
  const pptRoute = resolveSceneRoute('帮我制作一套年度总结 PPT 幻灯片', registry);
  assert.equal(pptRoute.matched, true);
  assert.equal(pptRoute.scene, 'design');
  assert.equal(pptRoute.subtype, 'ppt');
  assert.equal(pptRoute.profileId, 'claudedesign');
  assert.equal(pptRoute.displayName, 'Claude Design');
  assert.equal(pptRoute.alias, 'claudedesign');
  assert.equal(pptRoute.recommendedSkills[0], 'ppt-master');
  assert.ok(pptRoute.recommendedSkills.includes('frontend-slides'));
  assert.ok(pptRoute.promptAddendum.includes('Claude Design'));
  assert.ok(availableIds.has(pptRoute.team.leadModel));
  const pptSynthesized = synthesizeApiTeamRoster(chatTeamInputSchema.parse(pptRoute.team), api);
  assert.equal(pptSynthesized.team.lead.model, 'claude-opus-5-5');
  assert.equal(pptSynthesized.team.lead.label, 'Claude Design');

  // 2. Academic (paper -> Claude Science leads, Astra 6.2 Max reviews)
  const paperRoute = resolveSceneRoute('帮我撰写一篇 CVPR 学术论文和实验部分', registry);
  assert.equal(paperRoute.matched, true);
  assert.equal(paperRoute.scene, 'academic');
  assert.equal(paperRoute.subtype, 'paper');
  assert.equal(paperRoute.profileId, 'academic-astra-science');
  assert.equal(paperRoute.displayName, 'Astra 6.2 Max + Claude Science');
  assert.deepEqual(paperRoute.aliases, ['astra6.2max', 'claude-science']);
  assert.equal(paperRoute.recommendedSkills[0], 'scientific-writing');
  assert.ok(paperRoute.promptAddendum.includes('Astra 6.2 Max'));
  const paperSynthesized = synthesizeApiTeamRoster(paperRoute.team, api);
  assert.equal(paperSynthesized.team.lead.model, 'claude-opus-5-5');
  assert.equal(paperSynthesized.team.members[0]?.model, 'gpt-6.2-astra');
  assert.equal(paperSynthesized.team.members[0]?.effort, 'max');
  assert.equal(paperSynthesized.team.members[0]?.role, 'reviewer');
  assert.notEqual(paperSynthesized.team.lead.provider, paperSynthesized.team.members[0]?.provider);
  assert.equal(paperSynthesized.team.requireAcceptanceReview, true);

  // 3. Academic (stats -> Astra 6.2 Max leads, Claude Science reviews)
  const statsRoute = resolveSceneRoute('请对这组实验数据做方差分析 ANOVA 与统计显著性检验', registry);
  assert.equal(statsRoute.matched, true);
  assert.equal(statsRoute.scene, 'academic');
  assert.equal(statsRoute.subtype, 'stats');
  assert.equal(statsRoute.recommendedSkills[0], 'statistical-analysis');
  const statsSynthesized = synthesizeApiTeamRoster(statsRoute.team, api);
  assert.equal(statsSynthesized.team.lead.model, 'gpt-6.2-astra');
  assert.equal(statsSynthesized.team.lead.effort, 'max');
  assert.equal(statsSynthesized.team.members[0]?.model, 'claude-opus-5-5');
  assert.equal(statsSynthesized.team.requireAcceptanceReview, true);

  // 4. General & disabled
  const generalRoute = resolveSceneRoute('修复数据库迁移脚本里的事务锁超时', registry);
  assert.equal(generalRoute.matched, false);
  assert.equal(generalRoute.scene, 'general');

  const disabledRoute = resolveSceneRoute('帮我设计一个产品落地页', registry, { enabled: false });
  assert.equal(disabledRoute.matched, false);
  assert.equal(disabledRoute.scene, 'general');

  // 5. Fail-closed on unregistered model
  assert.throws(
    () => resolveSceneRoute('帮我做一套官网落地页设计', registry, { claudeDesignModel: 'nonexistent-design-1' }),
    /not registered/,
  );
});
