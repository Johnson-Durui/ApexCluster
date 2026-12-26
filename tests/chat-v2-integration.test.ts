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
import { keepIdleOpen, makeHarness, tempDir } from './helpers.js';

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
  onTurn?: (model: ModelSpec, turn: ScriptedTurn) => ProviderEvent[] | Promise<ProviderEvent[]>;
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
  keepIdleOpen(server);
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
    assert.ok(body.kickoffContext.includes('# Team plan'));

    const sendRes = await s.request(`/api/chats/${body.chat.id}/messages`, 'POST', {
      text: '开始按编排计划执行并输出接口边界说明',
      clientMessageId: 'fabel-run-1',
      confirmCost: true,
    });
    assert.equal(sendRes.status, 202);
    await s.runtime.idle();
    const chatAfter = s.runtime.get(body.chat.id);
    assert.equal(chatAfter.turns[0]?.fabelPlanSummary, body.plan.summary);
    assert.ok(s.calls.some(call => !call.cacheKey.startsWith('fabel-orchestrator-') && call.system.includes('开始前排好的分工')));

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

type V2Server = Awaited<ReturnType<typeof createV2Server>>;
const isGuardCall = (turn: ScriptedTurn) => turn.init.cacheKey.startsWith('small-guard');
const lookedAt = (answer: string | null) => textDone(JSON.stringify({ isTrivial: answer !== null, category: answer === null ? null : 'greeting', answer, reason: 'test' }));

/** A small model that answers when the test lets it, and breaks off like a real connection when it is no longer wanted. */
function slowly(waiting: ((events: ProviderEvent[]) => void)[]) {
  return (_model: ModelSpec, turn: ScriptedTurn) => isGuardCall(turn) ? new Promise<ProviderEvent[]>((resolve, reject) => {
    waiting.push(resolve); turn.signal.addEventListener('abort', () => reject(turn.signal.reason));
  }) : textDone('lead');
}

async function newChat(s: V2Server, guard?: Record<string, unknown>) {
  if (guard) {
    const settings = await (await s.request('/api/chat-settings')).json() as Record<string, unknown> & { smallModelGuard: object };
    assert.equal((await s.request('/api/chat-settings', 'PUT', { ...settings, smallModelGuard: { ...settings.smallModelGuard, ...guard } })).status, 200);
  }
  const { id } = await (await s.request('/api/chats', 'POST', {})).json() as ChatRecord;
  return {
    say: async (text: string) => {
      let timer!: NodeJS.Timeout;
      const response = await Promise.race([s.request(`/api/chats/${id}/messages`, 'POST', { text, clientMessageId: randomUUID(), confirmCost: true }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`"${text}" is held back`)), 5_000); })]).finally(() => clearTimeout(timer));
      assert.equal(response.status, 202);
      return await response.json() as { turn: ChatTurn };
    },
    read: async () => {
      const { chat, messages } = await (await s.request(`/api/chats/${id}`)).json() as { chat: ChatRecord; messages: { role: string; text: string }[] };
      return { chat, said: messages.map(message => `${message.role}: ${message.text}`) };
    },
    cancel: () => s.request(`/api/chats/${id}/cancel`, 'POST', {}),
  };
}

test('nothing is read, answered or cancelled by a small model unless somebody switches it on', async () => {
  let answers = 0;
  const s = await createV2Server({ onTurn: () => textDone(`lead ${++answers}`) });
  try {
    const chat = await newChat(s);
    const texts = ['你好', 'yes', '1', '好的', '继续', '继续', '今天星期几'];
    for (const text of texts) { await chat.say(text); await s.runtime.idle(); }
    const now = await chat.read();
    assert.deepEqual(now.said, texts.flatMap((text, index) => [`user: ${text}`, `assistant: lead ${index + 1}`]));
    assert.ok(now.chat.turns.every(turn => turn.status === 'completed' && !turn.guardOutcome));
    assert.equal(s.calls.length, texts.length, 'one call for one message');
  } finally { await s.close(); }
});

test('switched on, it answers a greeting that opens a chat, after the message is stored and shown', async () => {
  const waiting: ((events: ProviderEvent[]) => void)[] = [];
  const s = await createV2Server({ onTurn: slowly(waiting) });
  try {
    const chat = await newChat(s, { enabled: true });
    const sent = await chat.say('你好');
    assert.equal(sent.turn.status, 'queued');
    assert.deepEqual((await chat.read()).said, ['user: 你好'], 'the message is there while the small model still reads it');
    waiting[0]!(lookedAt('你好！要做什么？')); await s.runtime.idle();
    const greeted = await chat.read();
    assert.deepEqual(greeted.said, ['user: 你好', 'assistant: 你好！要做什么？']);
    assert.deepEqual([greeted.chat.turns[0]!.status, greeted.chat.turns[0]!.guardOutcome, greeted.chat.turns[0]!.guardModel], ['completed', 'direct_answer', 'gpt-6-luna']);
    assert.equal(s.calls.length, 1, 'no lead was started for a greeting');

    for (const text of ['好的', '好的', '你好']) { await chat.say(text); await s.runtime.idle(); }
    const later = await chat.read();
    assert.deepEqual(later.said.slice(2), ['user: 好的', 'assistant: lead', 'user: 好的', 'assistant: lead', 'user: 你好', 'assistant: lead'], 'it never steps into a conversation');
    assert.equal(s.calls.length, 4);
  } finally { await s.close(); }
});

test('the small model gives way to the lead, to a second message and to the stop button', async () => {
  const waiting: ((events: ProviderEvent[]) => void)[] = [];
  const s = await createV2Server({ onTurn: slowly(waiting) });
  try {
    const work = await newChat(s, { enabled: true });
    await work.say('帮我看看今天做什么好'); waiting.shift()!(lookedAt(null)); await s.runtime.idle();
    assert.deepEqual((await work.read()).said.at(-1), 'assistant: lead');

    const quick = await newChat(s);
    await quick.say('在吗'); await quick.say('把标题改短一点'); await s.runtime.idle(2_000);
    const both = await quick.read();
    assert.equal(both.chat.turns.length, 1);
    assert.deepEqual(both.said, ['user: 在吗', 'user: 把标题改短一点', 'assistant: lead'], 'the lead gets both, the late answer is dropped');

    const stopped = await newChat(s);
    await stopped.say('你好'); await stopped.cancel(); await s.runtime.idle(2_000);
    const after = await stopped.read();
    assert.deepEqual(after.said, ['user: 你好']);
    assert.equal(after.chat.turns[0]!.status, 'cancelled');
  } finally { await s.close(); }
});

test('a fixed sentence of the program is not passed off as the answer of a model', async () => {
  const s = await createV2Server({ onTurn: () => textDone('lead') });
  try {
    const chat = await newChat(s, { enabled: true, useLlmWhenAvailable: false });
    const preview = async (prompt: string, chatId?: string) => (await (await s.request('/api/chat-route/preview', 'POST', { prompt, ...(chatId ? { chatId } : {}) })).json() as { guard: { outcome: string } }).guard.outcome;
    assert.equal(await preview('你好'), 'direct_answer');
    await chat.say('你好'); await s.runtime.idle();
    const { chat: record } = await chat.read();
    assert.equal(record.turns[0]!.guardOutcome, 'direct_answer');
    assert.equal(record.turns[0]!.guardModel, undefined);
    assert.match(record.turns[0]!.guardReason ?? '', /没有调用模型/);
    assert.equal(s.calls.length, 0);
    assert.equal(await preview('你好', record.id), 'proceed', 'the preview promises only what will happen');
  } finally { await s.close(); }
});

test('switched on, a subtask is not started twice while the first one is still running', async () => {
  let phase = 0; let delegates = 0; let finish!: () => void;
  const running = new Promise<void>(resolve => { finish = resolve; });
  const s = await createV2Server({ onTurn: async (_model, turn) => {
    if (isGuardCall(turn)) return textDone(JSON.stringify({ duplicate: true, matchedId: (JSON.parse(turn.input.text!) as { candidates: { id: string }[] }).candidates[0]!.id, similarity: 0.95, reason: '同一个目标' }));
    if (!turn.init.system.includes('你是名册席位 `claude`')) { delegates++; await running; return textDone('查到了'); }
    const research = (goal: string) => toolDone(`call-${phase}`, 'agent_submit', { role: 'astra', goal, mode: 'read' });
    if (phase < 2) return research(['调研 Raft 的日志复制', '请调研一下 Raft 的日志复制机制'][phase++]!);
    if (phase++ === 2) { finish(); return toolDone('collect', 'task_collect', { wait: true }); }
    if (phase === 4) return research('调研 Raft 的日志复制');
    return textDone('好了');
  } });
  try {
    const chat = await newChat(s, { enabled: true, trivialFastPathEnabled: false });
    await chat.say('查一下 Raft'); await s.runtime.idle();
    const subtasks = (await chat.read()).chat.tasks.filter(task => task.parentTaskId);
    assert.deepEqual(subtasks.map(task => task.errorCode ?? task.status), ['completed', 'DUPLICATE_CANCELLED', 'completed'], 'once the first has finished, asking again is a decision');
    assert.equal(delegates, 2);
  } finally { await s.close(); }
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
