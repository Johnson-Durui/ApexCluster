import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createApiChatBinding } from '../src/chat/api-driver.js';
import { bootstrapChats } from '../src/chat/bootstrap.js';
import { BotDeployManager, type BotStatusSnapshot } from '../src/chat/bots/index.js';
import { DocumentProvider, CourseCapabilities } from '../src/chat/document-provider.js';
import { ExtensionHost, getDefaultBuiltinSkillsDir } from '../src/chat/extensions/index.js';
import { createChatHttp, NativeDirectorySelector } from '../src/chat/http.js';
import { loadRoster } from '../src/chat/roster.js';
import { ChatRuntime } from '../src/chat/runtime.js';
import { SessionFiles } from '../src/chat/session-files.js';
import { ChatStore } from '../src/chat/store.js';
import type { ChatRecord, ChatTurn } from '../src/chat/types.js';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { loadConfig } from '../src/config.js';
import { loadModelRegistry } from '../src/providers/registry.js';
import { ScriptedProvider, type ScriptedTurn } from '../src/providers/scripted.js';
import type { ModelSpec, ProviderEvent } from '../src/providers/types.js';
import { createApp } from '../src/server/app.js';
import { makeHarness, tempDir } from './helpers.js';

function textDone(text: string): ProviderEvent[] {
  return [
    { type: 'text', delta: text },
    { type: 'usage', input: 120, cachedInput: 0, output: 40 },
    { type: 'end', reason: 'stop' },
  ];
}

function toolDone(callId: string, name: string, args: unknown): ProviderEvent[] {
  return [
    { type: 'tool_call', callId, name, args },
    { type: 'usage', input: 120, cachedInput: 0, output: 40 },
    { type: 'end', reason: 'tool_calls' },
  ];
}

async function createV2Server(options: {
  onTurn?: (model: ModelSpec, turn: ScriptedTurn) => ProviderEvent[];
  withCapabilities?: boolean;
} = {}) {
  const root = tempDir('dmw-chat-v2-');
  const legacy = makeHarness();
  const registry = new WorkspaceRegistry(path.join(root, 'work'));
  const picker = new NativeDirectorySelector(registry);
  const models = loadModelRegistry('config');
  const roster = loadRoster('config/roster.json', models);
  const calls: Array<{ model: string; system: string; prompt: string; cacheKey: string }> = [];

  const providerFor = (model: ModelSpec) => new ScriptedProvider(turn => {
    calls.push({ model: model.id, system: turn.init.system, prompt: turn.input.text ?? '', cacheKey: turn.init.cacheKey });
    if (options.onTurn) return options.onTurn(model, turn);
    return textDone(`handled-by:${model.id}`);
  }, model.protocol, [model.id]);

  const api = createApiChatBinding(roster, models, null, { offline: true, providerFor });
  const store = new ChatStore(root);
  const files = new SessionFiles(store);
  const builtinSkillsDir = getDefaultBuiltinSkillsDir();
  const bots = new BotDeployManager({
    pidDir: path.join(root, 'bots'),
    dockerDetector: async () => false,
  });

  let capabilities: CourseCapabilities | undefined;
  if (options.withCapabilities !== false) {
    let extensions!: ExtensionHost;
    const docs = new DocumentProvider(files, () => extensions.settings().documentWorker);
    extensions = new ExtensionHost({
      configFile: path.join(root, 'config', 'chat-services.json'),
      readFile: (chat, fileId) => files.read(chat, fileId),
      listFiles: chat => files.list(chat),
      builtinSkillsDir,
      onConfigured: updated => {
        bots.updateConfig('grokbot', updated.bots.grokbot);
        bots.updateConfig('muse', updated.bots.muse);
      },
    });
    capabilities = new CourseCapabilities(docs, extensions);
  }

  const runtime = new ChatRuntime({
    store,
    drivers: {},
    api,
    capabilities,
    bots,
    builtinSkillsDir,
    resolveModelProvider: model => providerFor(model),
    requireCostConfirmation: true,
    workspace: {
      definitions: [],
      assertWorkspace: (id, version) => registry.assert(id, version),
      call: async () => { throw new Error('unused'); },
    },
  });

  let handler: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>;
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  legacy.config.port = port;
  const bridgeToken = randomUUID();
  const token = randomUUID();
  handler = createApp({
    config: legacy.config,
    orchestrator: legacy.orch,
    bus: legacy.bus,
    token,
    staticDir: path.join(root, 'static'),
    chatHttp: createChatHttp({ runtime, registry, picker, bridgeToken, port, dataRoot: root }),
  });

  const base = `http://127.0.0.1:${port}`;
  const request = (url: string, method = 'GET', value?: unknown) =>
    fetch(`${base}${url}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-workbench-token': token },
      ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
    });

  return {
    root,
    runtime,
    bots,
    calls,
    request,
    close: async () => {
      await runtime.shutdown();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('auto scene routing routes design (PPT/web/UI) to claudedesign and academic paper to astra6.2max + claude-science', async () => {
  const s = await createV2Server();
  try {
    const designPreviewRes = await s.request('/api/chat-route/preview', 'POST', {
      prompt: '请帮我设计一套产品发布会 PPT 幻灯片，同时给出官网落地页视觉设计方案',
    });
    assert.equal(designPreviewRes.status, 200);
    const designPreview = await designPreviewRes.json() as {
      scene: { matched: boolean; scene: string; profileId: string; displayName: string; recommendedSkills: string[] };
      guard: { outcome: string };
      recommendedSkills: string[];
      recommendedSkillDetails: Array<{ id: string }>;
    };
    assert.equal(designPreview.scene.matched, true);
    assert.equal(designPreview.scene.scene, 'design');
    assert.equal(designPreview.scene.profileId, 'claudedesign');
    assert.equal(designPreview.guard.outcome, 'proceed');
    assert.ok(designPreview.recommendedSkills.includes('ppt-master'));
    assert.ok(designPreview.recommendedSkillDetails.some(skill => skill.id === 'ppt-master'));

    const academicPreviewRes = await s.request('/api/chat-route/preview', 'POST', {
      prompt: '撰写一篇 NeurIPS 学术论文，包含文献综述、LaTeX 排版与实验统计显著性检验',
    });
    assert.equal(academicPreviewRes.status, 200);
    const academicPreview = await academicPreviewRes.json() as {
      scene: { matched: boolean; scene: string; profileId: string; aliases: string[]; displayName: string };
      recommendedSkills: string[];
    };
    assert.equal(academicPreview.scene.matched, true);
    assert.equal(academicPreview.scene.scene, 'academic');
    assert.equal(academicPreview.scene.profileId, 'academic-astra-science');
    assert.deepEqual(academicPreview.scene.aliases, ['astra6.2max', 'claude-science']);
    assert.ok(academicPreview.recommendedSkills.includes('scientific-writing'));

    const designChatRes = await s.request('/api/chats', 'POST', {
      title: 'PPT 视觉设计',
      autoScenePrompt: '帮我制作一份企业融资路演 PPT 幻灯片与交互原型',
      autoSceneRoute: true,
    });
    assert.equal(designChatRes.status, 201);
    const designChat = await designChatRes.json() as ChatRecord;
    assert.equal(designChat.sceneProfile?.profileId, 'claudedesign');
    assert.equal(designChat.team?.lead.label, 'Claude Design');

    const sendDesign = await s.request(`/api/chats/${designChat.id}/messages`, 'POST', {
      text: '请输出 10 页路演 PPT 大纲与配色规范',
      clientMessageId: 'design-m1',
      confirmCost: true,
    });
    assert.equal(sendDesign.status, 202);
    await s.runtime.idle();
    const updatedDesign = s.runtime.get(designChat.id);
    assert.equal(updatedDesign.turns[0]?.sceneProfileId, 'claudedesign');
    assert.ok(s.calls.some(call => call.system.includes('Claude Design') && call.system.includes('ppt-master')));

    const academicChatRes = await s.request('/api/chats', 'POST', {
      title: '学术论文写作',
      autoScenePrompt: '撰写 IEEE 期刊学术论文并执行统计显著性分析',
      autoSceneRoute: true,
    });
    assert.equal(academicChatRes.status, 201);
    const academicChat = await academicChatRes.json() as ChatRecord;
    assert.equal(academicChat.sceneProfile?.profileId, 'academic-astra-science');
    assert.equal(academicChat.team?.requireAcceptanceReview, true);
    const allAcademicModels = [academicChat.team?.lead.model, ...(academicChat.team?.members.map(m => m.model) ?? [])];
    assert.ok(allAcademicModels.includes('gpt-6.2-astra'));
    assert.ok(allAcademicModels.includes('claude-opus-5-5'));

    // First-turn lazy autoSceneRoute on a blank chat
    const lazyChatRes = await s.request('/api/chats', 'POST', { title: '首轮自动路由测试' });
    assert.equal(lazyChatRes.status, 201);
    const lazyChat = await lazyChatRes.json() as ChatRecord;
    assert.equal(lazyChat.sceneProfile, undefined);
    const lazySend = await s.request(`/api/chats/${lazyChat.id}/messages`, 'POST', {
      text: '帮我为移动 App 做 UI 设计、视觉设计系统和暗黑模式高保真原型',
      clientMessageId: 'lazy-scene-1',
      confirmCost: true,
      autoSceneRoute: true,
    });
    assert.equal(lazySend.status, 202);
    await s.runtime.idle();
    const afterLazy = s.runtime.get(lazyChat.id);
    assert.equal(afterLazy.sceneProfile?.profileId, 'claudedesign');
    assert.equal(afterLazy.turns[0]?.sceneProfileId, 'claudedesign');
  } finally {
    await s.close();
  }
});

test('Fabel rapid workflow orchestration supports live ScriptedProvider LLM planning, chat creation, and execution', async () => {
  const fabelJson = JSON.stringify({
    summary: 'Fabel orchestrated backend API refactoring with independent review.',
    scene: 'general',
    delegation: 'proactive',
    allowLeadWrite: false,
    requireAcceptanceReview: true,
    lead: { model: 'claude-fable-5-2', label: 'Fabel Lead', effort: 'low', role: 'lead', responsibility: 'Coordinate refactoring plan' },
    members: [
      { model: 'gpt-6.2-sol', label: 'Sol Builder', effort: 'high', role: 'writer', responsibility: 'Implement changes' },
      { model: 'gpt-6.2-astra', label: 'Astra Reviewer', effort: 'high', role: 'reviewer', responsibility: 'Verify acceptance criteria' },
    ],
    steps: [
      { id: 'step-1', title: 'Scope interfaces', owner: 'Fabel Lead', mode: 'read', dependsOn: [], deliverable: 'Interface spec' },
      { id: 'step-2', title: 'Implement module', owner: 'Sol Builder', mode: 'edit', dependsOn: ['step-1'], deliverable: 'Updated code' },
      { id: 'step-3', title: 'Verify tests', owner: 'Astra Reviewer', mode: 'verify', dependsOn: ['step-2'], deliverable: 'Pass report' },
    ],
    recommendedSkills: ['workflow-planning', 'systematic-debugging'],
  });

  const s = await createV2Server({
    onTurn: (model, turn) => {
      if (turn.init.cacheKey.startsWith('fabel-orchestrator-')) return textDone(fabelJson);
      return textDone(`executed:${model.id}`);
    },
  });
  try {
    const res = await s.request('/api/fabel/orchestrate', 'POST', {
      prompt: '重构支付网关的重试队列并补充自动化集成测试',
      createChat: true,
    });
    assert.equal(res.status, 201);
    const body = await res.json() as {
      source: string;
      scene: string;
      orchestratorModel: string;
      plan: { summary: string; steps: unknown[] };
      team: { leadModel: string; members: Array<{ model: string; role: string }> };
      kickoffContext: string;
      chat: ChatRecord;
    };
    assert.equal(body.source, 'fabel-llm');
    assert.equal(body.scene, 'general');
    assert.equal(body.orchestratorModel, 'claude-fable-5-2');
    assert.equal(body.plan.steps.length, 3);
    assert.equal(body.chat.fabelPlan?.summary, body.plan.summary);
    assert.equal(body.chat.team?.lead.model, 'claude-fable-5-2');
    assert.ok(body.kickoffContext.includes('Fabel Rapid Workflow Plan'));

    const sendRes = await s.request(`/api/chats/${body.chat.id}/messages`, 'POST', {
      text: '开始按编排计划执行并输出接口边界说明',
      clientMessageId: 'fabel-run-1',
      confirmCost: true,
    });
    assert.equal(sendRes.status, 202);
    await s.runtime.idle();
    const chatAfter = s.runtime.get(body.chat.id);
    assert.equal(chatAfter.turns[0]?.fabelPlanSummary, body.plan.summary);
    assert.ok(s.calls.some(call => !call.cacheKey.startsWith('fabel-orchestrator-') && call.system.includes('Fabel 快速工作流编排计划')));

    // Read-only preview with chatId must NOT mutate existing chat unless applyToChat=true (defect 3b)
    const untouched = await (await s.request('/api/chats', 'POST', { title: '只读预览目标' })).json() as ChatRecord;
    const offlinePreview = await s.request('/api/fabel/orchestrate', 'POST', {
      prompt: '设计并实现一个实时数据大屏网页与组件库',
      chatId: untouched.id,
      offline: true,
    });
    assert.equal(offlinePreview.status, 200);
    const offlineBody = await offlinePreview.json() as { source: string; scene: string; plan: unknown; team: unknown };
    assert.equal(offlineBody.source, 'heuristic');
    assert.equal(offlineBody.scene, 'design');
    assert.equal(s.runtime.get(untouched.id).fabelPlan, undefined, 'preview must not mutate target chat on disk');
    assert.equal(s.runtime.get(untouched.id).fabelKickoffContext, undefined);

    // Launching a previewed Fabel plan via POST /api/chats with fabelPlan + team + autoScenePrompt
    // must synthesize fabelKickoffContext + sceneProfile and inject ordered steps into buildContext (defect 3c)
    const launchedRes = await s.request('/api/chats', 'POST', {
      title: 'Fabel 预览启动',
      autoScenePrompt: '设计并实现一个产品官网落地页网页设计方案',
      fabelOrchestrate: true,
      fabelPlan: offlineBody.plan,
      team: offlineBody.team,
    });
    assert.equal(launchedRes.status, 201);
    const launchedChat = await launchedRes.json() as ChatRecord;
    assert.equal(launchedChat.sceneProfile?.profileId, 'claudedesign');
    assert.ok(launchedChat.fabelKickoffContext?.includes('## Ordered Workflow Steps'));
    assert.ok(launchedChat.fabelKickoffContext?.includes('step-1'));
    const callsBeforeLaunch = s.calls.length;
    const launchSend = await s.request(`/api/chats/${launchedChat.id}/messages`, 'POST', {
      text: '按预览的编排步骤输出官网视觉方案',
      clientMessageId: 'fabel-launch-1',
      confirmCost: true,
    });
    assert.equal(launchSend.status, 202);
    await s.runtime.idle();
    const launchCall = s.calls.slice(callsBeforeLaunch).find(call => !call.cacheKey.startsWith('fabel-orchestrator-'));
    assert.ok(launchCall?.system.includes('Ordered Workflow Steps'), 'launched chat system prompt must retain Fabel steps');
    assert.ok(launchCall?.system.includes('Claude Design'), 'launched chat system prompt must retain scene profile');

    // Direct POST /api/chats with fabelOrchestrate=true + autoScenePrompt
    const fabelChatRes = await s.request('/api/chats', 'POST', {
      title: 'Fabel 一键创建',
      autoScenePrompt: '搭建自动化回归测试流水线并接入失败告警',
      fabelOrchestrate: true,
    });
    assert.equal(fabelChatRes.status, 201);
    const fabelChat = await fabelChatRes.json() as ChatRecord;
    assert.equal(fabelChat.fabelPlan?.summary, body.plan.summary);
    assert.equal(fabelChat.team?.lead.model, 'claude-fable-5-2');
  } finally {
    await s.close();
  }
});

test('GrokBot and Muse one-click deploy and direct chat work via bot API and @grokbot / @muse chat messages', async () => {
  const s = await createV2Server();
  try {
    const initialRes = await s.request('/api/bots');
    assert.equal(initialRes.status, 200);
    const initial = await initialRes.json() as { bots: BotStatusSnapshot[] };
    assert.equal(initial.bots.length, 2);

    const deployGrok = await s.request('/api/bots/grokbot/deploy', 'POST', { mode: 'local', port: 0, mockMode: true });
    assert.equal(deployGrok.status, 200);
    const grokDeployed = (await deployGrok.json() as { bot: BotStatusSnapshot }).bot;
    assert.equal(grokDeployed.running, true);
    assert.equal(grokDeployed.healthy, true);
    assert.equal(grokDeployed.serviceMode, 'mock');

    const deployMuse = await s.request('/api/bots/muse/deploy', 'POST', { mode: 'local', port: 0, mockMode: true });
    assert.equal(deployMuse.status, 200);
    const museDeployed = (await deployMuse.json() as { bot: BotStatusSnapshot }).bot;
    assert.equal(museDeployed.running, true);
    assert.equal(museDeployed.healthy, true);

    const chatRes = await s.request('/api/chats', 'POST', { title: 'Bot 直连会话', directBot: 'grokbot' });
    assert.equal(chatRes.status, 201);
    const chat = await chatRes.json() as ChatRecord;

    const directBotRes = await s.request('/api/bots/grokbot/chat', 'POST', {
      message: 'Ping from bot endpoint',
      chatId: chat.id,
    });
    assert.equal(directBotRes.status, 200);
    const directBotBody = await directBotRes.json() as { result: { botId: string; content: string }; turn: ChatTurn };
    assert.equal(directBotBody.result.botId, 'grokbot');
    assert.match(directBotBody.result.content, /Ping from bot endpoint/);
    assert.equal(directBotBody.turn.directBot, 'grokbot');

    const mentionRes = await s.request(`/api/chats/${chat.id}/messages`, 'POST', {
      text: '@grokbot，给我列出三条架构优化建议',
      directBot: 'grokbot',
      clientMessageId: 'bot-msg-1',
      confirmCost: true,
    });
    assert.equal(mentionRes.status, 202);
    const mentionBody = await mentionRes.json() as { turn: ChatTurn; assistantMessage: { text: string } };
    assert.equal(mentionBody.turn.directBot, 'grokbot');
    assert.match(mentionBody.assistantMessage.text, /三条架构优化建议/);
    assert.doesNotMatch(mentionBody.assistantMessage.text, /@grokbot/i, 'matching @grokbot prefix must be stripped even when directBot is set');

    const bareMentionRes = await s.request(`/api/chats/${chat.id}/messages`, 'POST', {
      text: '@grokbot',
      directBot: 'grokbot',
      clientMessageId: 'bot-msg-bare',
      confirmCost: true,
    });
    assert.equal(bareMentionRes.status, 400, 'bare @grokbot without prompt text must return 400');

    const museMsgRes = await s.request(`/api/chats/${chat.id}/messages`, 'POST', {
      text: '帮我整理今天的日程安排',
      directBot: 'muse',
      clientMessageId: 'bot-msg-2',
      confirmCost: true,
    });
    assert.equal(museMsgRes.status, 202);
    const museBody = await museMsgRes.json() as { turn: ChatTurn; assistantMessage: { text: string } };
    assert.equal(museBody.turn.directBot, 'muse');
    assert.match(museBody.assistantMessage.text, /日程安排/);
    assert.equal(s.calls.length, 0, 'direct bot messages must not invoke heavy model seats');

    const stopGrok = await s.request('/api/bots/grokbot/stop', 'POST', {});
    assert.equal(stopGrok.status, 200);
    assert.equal((await stopGrok.json() as { bot: BotStatusSnapshot }).bot.running, false);

    const stopMuse = await s.request('/api/bots/muse/stop', 'POST', {});
    assert.equal(stopMuse.status, 200);
    assert.equal((await stopMuse.json() as { bot: BotStatusSnapshot }).bot.running, false);
  } finally {
    await s.close();
  }
});

test('small-model guard handles trivial fast-path, duplicate question auto-cancel, bypass flag, and subtask deduplication', async () => {
  let rootRuns = 0;
  let delegateRuns = 0;
  let subtaskPhase = 0;
  const s = await createV2Server({
    onTurn: (model, turn) => {
      if (turn.init.cacheKey === 'small-guard-trivial') {
        const promptText = turn.input.text ?? '';
        const trivial = promptText.trim() === '你好' || /^User message:\s*你好\s*$/m.test(promptText);
        return textDone(JSON.stringify(trivial
          ? { isTrivial: true, category: 'greeting', answer: '你好！小模型已直接回复，无需启动重型多 Agent。', reason: 'simple greeting' }
          : { isTrivial: false, category: 'substantive', answer: null, reason: 'requires multi-agent workflow' }));
      }
      if (turn.init.cacheKey === 'small-guard-dedup-question') {
        const parsed = JSON.parse(turn.input.text ?? '{}') as { incoming?: string; candidates?: Array<{ id: string; text: string }> };
        const matched = (parsed.candidates ?? []).find(c => c.text.includes('两阶段提交') && (parsed.incoming ?? '').includes('两阶段提交'));
        return textDone(JSON.stringify(matched
          ? { duplicate: true, matchedId: matched.id, similarity: 0.94, reason: '与已有问题语义重复' }
          : { duplicate: false, matchedId: null, similarity: 0.12, reason: '主题不重复' }));
      }
      if (turn.init.cacheKey === 'small-guard-dedup-subtask') {
        const parsed = JSON.parse(turn.input.text ?? '{}') as { incoming?: string; candidates?: Array<{ id: string; text: string }> };
        const matched = (parsed.candidates ?? []).find(c => c.text.includes('Raft') && (parsed.incoming ?? '').includes('Raft'));
        return textDone(JSON.stringify(matched
          ? { duplicate: true, matchedId: matched.id, similarity: 0.95, reason: '重复的子任务调研目标' }
          : { duplicate: false, matchedId: null, similarity: 0.1, reason: '不同子任务' }));
      }
      if (turn.init.system.includes('你是名册席位 `claude`')) {
        if (turn.input.text?.includes('触发重复子任务') && subtaskPhase === 0) {
          subtaskPhase = 1;
          return toolDone('sub-1', 'agent_submit', { role: 'astra', goal: '调研 Raft 共识算法的日志复制机制', mode: 'read' });
        }
        if (subtaskPhase === 1) {
          subtaskPhase = 2;
          return toolDone('sub-2', 'agent_submit', { role: 'astra', goal: '请调研一下 Raft 共识算法的日志复制机制', mode: 'read' });
        }
        if (subtaskPhase === 2) {
          subtaskPhase = 3;
          return toolDone('sub-3', 'task_collect', { wait: true });
        }
        if (subtaskPhase === 3) {
          subtaskPhase = 4;
          return textDone('子任务去重验证完成');
        }
        rootRuns++;
        return textDone(`heavy-answer-${rootRuns}:${model.id}`);
      }
      delegateRuns++;
      return textDone(`delegate-answer-${delegateRuns}`);
    },
  });
  try {
    const chat = await (await s.request('/api/chats', 'POST', { title: '小模型守卫测试' })).json() as ChatRecord;

    // 1. Trivial topic fast-path
    const trivialRes = await s.request(`/api/chats/${chat.id}/messages`, 'POST', {
      text: '你好',
      clientMessageId: 'guard-trivial-1',
      confirmCost: true,
    });
    assert.equal(trivialRes.status, 202);
    const trivialBody = await trivialRes.json() as { turn: ChatTurn; assistantMessage: { text: string } };
    assert.equal(trivialBody.turn.guardOutcome, 'direct_answer');
    assert.equal(trivialBody.turn.status, 'completed');
    assert.match(trivialBody.assistantMessage.text, /小模型已直接回复/);
    assert.equal(rootRuns, 0);

    // 2. First substantive question executes heavy multi-agent root
    const q1Res = await s.request(`/api/chats/${chat.id}/messages`, 'POST', {
      text: '请深入分析分布式数据库两阶段提交和三阶段提交协议的故障恢复差异',
      clientMessageId: 'guard-q1',
      confirmCost: true,
    });
    assert.equal(q1Res.status, 202);
    await s.runtime.idle();
    assert.equal(rootRuns, 1);
    const q1TurnId = s.runtime.get(chat.id).turns.at(-1)?.id;

    // 3. Duplicate/similar question is auto-cancelled without invoking root
    const q2Res = await s.request(`/api/chats/${chat.id}/messages`, 'POST', {
      text: '请深入分析一下分布式数据库两阶段提交和三阶段提交协议的故障恢复差异？',
      clientMessageId: 'guard-q2',
      confirmCost: true,
    });
    assert.equal(q2Res.status, 202);
    const q2Body = await q2Res.json() as { turn: ChatTurn; assistantMessage: { text: string } };
    assert.equal(q2Body.turn.guardOutcome, 'cancel_duplicate');
    assert.equal(q2Body.turn.status, 'cancelled');
    assert.equal(q2Body.turn.guardMatchedId, q1TurnId);
    assert.match(q2Body.assistantMessage.text, /自动取消重复/);
    assert.equal(rootRuns, 1);

    // 4. bypassSmallModelGuard=true forces execution
    const q3Res = await s.request(`/api/chats/${chat.id}/messages`, 'POST', {
      text: '请深入分析分布式数据库两阶段提交和三阶段提交协议的故障恢复差异',
      clientMessageId: 'guard-q3',
      confirmCost: true,
      bypassSmallModelGuard: true,
    });
    assert.equal(q3Res.status, 202);
    await s.runtime.idle();
    assert.equal(rootRuns, 2);

    // 5. Subtask deduplication inside multi-agent delegation
    const subChat = await (await s.request('/api/chats', 'POST', { title: '子任务去重' })).json() as ChatRecord;
    const subRes = await s.request(`/api/chats/${subChat.id}/messages`, 'POST', {
      text: '触发重复子任务：验证委派期间的相同子任务自动取消机制',
      clientMessageId: 'guard-sub-1',
      confirmCost: true,
    });
    assert.equal(subRes.status, 202);
    await s.runtime.idle();
    const afterSub = s.runtime.get(subChat.id);
    const cancelledSub = afterSub.tasks.find(item => item.parentTaskId && item.errorCode === 'DUPLICATE_CANCELLED');
    assert.ok(cancelledSub, 'duplicate delegated subtask must be auto-cancelled');
    assert.equal(cancelledSub.status, 'cancelled');
    assert.equal(delegateRuns, 1, 'only the first unique delegated subtask should execute');
  } finally {
    await s.close();
  }
});

test('built-in skills catalog, ExtensionHost bootstrap auto-exposure, and GET/PUT /api/chat-settings persist all new blocks', async () => {
  const s = await createV2Server();
  try {
    const catalogRes = await s.request('/api/skills/catalog');
    assert.equal(catalogRes.status, 200);
    const catalog = await catalogRes.json() as {
      version: number;
      enabled: boolean;
      skills: Array<{ id: string; enabled: boolean; root?: string; license: string }>;
      categories: string[];
    };
    assert.equal(catalog.version, 1);
    assert.equal(catalog.enabled, true);
    assert.equal(catalog.skills.length, 14);
    assert.ok(catalog.skills.every(skill => skill.enabled && skill.root === undefined), 'public catalog must not leak host paths');

    const detailRes = await s.request('/api/skills/catalog/ppt-master');
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json() as { skill: { id: string }; content: string; enabled: boolean };
    assert.equal(detail.skill.id, 'ppt-master');
    assert.equal(detail.enabled, true);
    assert.match(detail.content, /^---\r?\nname:\s*ppt-master/m);

    assert.equal((await s.request('/api/skills/catalog/not-a-real-skill')).status, 404);

    // GET & PUT /api/chat-settings persistence for all 5 feature config blocks
    const getSettingsRes = await s.request('/api/chat-settings');
    assert.equal(getSettingsRes.status, 200);
    const currentSettings = await getSettingsRes.json() as Record<string, unknown>;
    assert.ok(currentSettings.sceneRouting);
    assert.ok(currentSettings.fabelOrchestrator);
    assert.ok(currentSettings.smallModelGuard);
    assert.ok(currentSettings.bots);
    assert.ok(currentSettings.builtinSkills);

    const putRes = await s.request('/api/chat-settings', 'PUT', {
      ...currentSettings,
      sceneRouting: {
        enabled: true,
        claudeDesignModel: 'claude-sonnet-5-5',
        astraScienceModel: 'gpt-6.2-astra',
        astraScienceEffort: 'max',
        claudeScienceModel: 'claude-opus-5-5',
      },
      fabelOrchestrator: {
        enabled: true,
        model: 'claude-fable-5-2',
        effort: 'medium',
        maxOutputTokens: 2048,
        timeoutMs: 25_000,
        fallbackToHeuristic: true,
      },
      smallModelGuard: {
        enabled: true,
        model: 'claude-haiku-5-5',
        dedupEnabled: true,
        dedupThreshold: 0.85,
        dedupWindowMs: 300_000,
        dedupCheckSubtasks: true,
        trivialFastPathEnabled: true,
        maxTrivialChars: 100,
        useLlmWhenAvailable: true,
        heuristicFallback: true,
      },
      bots: {
        grokbot: { port: 18792, mockMode: true },
        muse: { port: 18793, mockMode: true },
      },
      builtinSkills: {
        enabled: true,
        disabledIds: ['ppt-master'],
      },
    });
    assert.equal(putRes.status, 200);
    const saved = await putRes.json() as {
      sceneRouting: { claudeDesignModel: string };
      smallModelGuard: { model: string; dedupThreshold: number };
      bots: { grokbot: { port: number; mockMode: boolean }; muse: { port: number } };
      builtinSkills: { disabledIds: string[] };
    };
    assert.equal(saved.sceneRouting.claudeDesignModel, 'claude-sonnet-5-5');
    assert.equal(saved.smallModelGuard.model, 'claude-haiku-5-5');
    assert.equal(saved.bots.grokbot.port, 18792);
    assert.equal(saved.bots.grokbot.mockMode, true);
    assert.deepEqual(saved.builtinSkills.disabledIds, ['ppt-master']);
    assert.equal(s.bots.getConfig('grokbot').port, 18792, 'BotDeployManager config must sync on settings save');

    const updatedCatalog = await (await s.request('/api/skills/catalog')).json() as {
      skills: Array<{ id: string; enabled: boolean }>;
    };
    assert.equal(updatedCatalog.skills.find(item => item.id === 'ppt-master')?.enabled, false);
    assert.equal(updatedCatalog.skills.find(item => item.id === 'frontend-design')?.enabled, true);

    // Reject SSRF upstream URL in settings
    const badRes = await s.request('/api/chat-settings', 'PUT', {
      ...currentSettings,
      bots: { grokbot: { upstreamBaseUrl: 'http://10.0.0.5/v1' } },
    });
    assert.equal(badRes.status, 400);

    // Verify bootstrapChats() auto-exposes the 14 built-in skills AND seeds fresh defaults from .env overrides (defect 3d)
    const bootRoot = tempDir('dmw-boot-skills-');
    const envKeys = [
      'CLAUDEDESIGN_MODEL',
      'CLAUDE_SCIENCE_MODEL',
      'FABEL_ORCHESTRATOR_MODEL',
      'FABEL_ORCHESTRATOR_EFFORT',
      'SMALL_MODEL_GUARD_ENABLED',
      'SMALL_MODEL_GUARD_MODEL',
      'GROKBOT_PORT',
      'GROKBOT_MODEL',
      'MUSE_PORT',
      'MUSE_MODEL',
    ] as const;
    const savedEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    try {
      mkdirSync(path.join(bootRoot, 'config'), { recursive: true });
      writeFileSync(path.join(bootRoot, '.env'), [
        'CLAUDEDESIGN_MODEL=claude-sonnet-5-5',
        'CLAUDE_SCIENCE_MODEL=claude-opus-5-5',
        'FABEL_ORCHESTRATOR_MODEL=claude-fable-5-2',
        'FABEL_ORCHESTRATOR_EFFORT=medium',
        'SMALL_MODEL_GUARD_ENABLED=false',
        'SMALL_MODEL_GUARD_MODEL=claude-haiku-5-5',
        'GROKBOT_PORT=18882',
        'GROKBOT_MODEL=grok-4.7',
        'MUSE_PORT=18883',
        'MUSE_MODEL=muse-spark-1.3',
      ].join('\n') + '\n', 'utf8');
      const boot = bootstrapChats(loadConfig(path.resolve('config/workbench.config.example.json'), process.cwd()), 'boot-token', bootRoot);
      assert.ok(boot.runtime);
      const services = await boot.runtime.serviceCapabilities();
      const builtinSvc = services.find(item => item.id === 'skills:builtin');
      assert.equal(builtinSvc?.state, 'ready');
      assert.match(builtinSvc?.reason ?? '', /14\/14/);
      assert.equal(boot.runtime.builtinSkillsCatalog().skills.length, 14);
      const bootSettings = boot.runtime.serviceSettings() as {
        sceneRouting: { claudeDesignModel: string };
        fabelOrchestrator: { effort: string };
        smallModelGuard: { enabled: boolean; model: string };
        bots: { grokbot: { port: number }; muse: { port: number } };
      };
      assert.equal(bootSettings.sceneRouting.claudeDesignModel, 'claude-sonnet-5-5');
      assert.equal(bootSettings.fabelOrchestrator.effort, 'medium');
      assert.equal(bootSettings.smallModelGuard.enabled, false);
      assert.equal(bootSettings.smallModelGuard.model, 'claude-haiku-5-5');
      assert.equal(bootSettings.bots.grokbot.port, 18882);
      assert.equal(bootSettings.bots.muse.port, 18883);
      assert.equal(boot.bots?.getConfig('grokbot').port, 18882);
      assert.equal(boot.bots?.getConfig('muse').port, 18883);
      await boot.runtime.shutdown();
    } finally {
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
      rmSync(bootRoot, { recursive: true, force: true });
    }
  } finally {
    await s.close();
  }
});
