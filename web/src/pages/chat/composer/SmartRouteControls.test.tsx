import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BotStatusSnapshot, ChatRoutePreviewResponse, FabelOrchestrateResponse } from '../../../lib/chat-api';
import { buildFabelPreviewRequest, detectLocalScenePreview, detectMentionBot, sceneWords, SmartRouteControls, type SmartRouteControlsProps } from './SmartRouteControls';
import { buildCreateChatPayload } from '../hooks/useChatSend';

const stoppedGrok: BotStatusSnapshot = {
  id: 'grokbot',
  name: 'Grok Bot',
  running: false,
  healthy: false,
  mode: 'stopped',
  endpoint: 'http://127.0.0.1:18782',
  model: 'grok-4.7',
  upstreamConfigured: true,
  upstreamBaseUrl: 'https://api.x.ai/v1',
  updatedAt: '2026-11-30T10:00:00Z',
};

const runningMuse: BotStatusSnapshot = {
  id: 'muse',
  name: 'Muse',
  running: true,
  healthy: true,
  mode: 'local',
  endpoint: 'http://127.0.0.1:18783',
  model: 'muse-spark-1.3',
  upstreamConfigured: true,
  upstreamBaseUrl: 'https://api.meta.ai/v1',
  serviceMode: 'mock',
  updatedAt: '2026-11-30T10:00:00Z',
};

const sampleFabel: FabelOrchestrateResponse = {
  source: 'fabel-llm',
  orchestratorModel: 'claude-fable-5-2',
  orchestratorEffort: 'low',
  scene: 'design',
  subtype: 'web',
  kickoffContext: 'Kickoff',
  team: {
    leadModel: 'claude-opus-5-5',
    delegation: 'proactive',
    members: [{ model: 'gpt-6.2-sol', role: 'writer' }],
  },
  plan: {
    summary: '先构建设计系统与页面原型，再实现响应式组件并完成视觉验收。',
    scene: 'design',
    delegation: 'proactive',
    allowLeadWrite: false,
    requireAcceptanceReview: true,
    lead: { model: 'claude-opus-5-5', label: 'Claude Design', effort: 'high', role: 'lead', responsibility: '整体视觉架构' },
    members: [
      { model: 'gpt-6.2-sol', label: 'Sol 前端实现', effort: 'high', role: 'writer', responsibility: '页面实现与交互' },
      { model: 'gpt-6.2-astra', label: 'Astra 验收', effort: 'high', role: 'reviewer', responsibility: '无障碍与细节验收' },
    ],
    steps: [
      { id: 'step-1', title: '确定视觉与版式规范', owner: 'Claude Design', mode: 'read', dependsOn: [], deliverable: 'design-tokens.md' },
      { id: 'step-2', title: '编写响应式落地页', owner: 'Sol 前端实现', mode: 'edit', dependsOn: ['step-1'], deliverable: 'index.html' },
    ],
    recommendedSkills: ['frontend-design', 'ui-ux-pro-max'],
  },
};

describe('SmartRouteControls local detection helpers', () => {
  it('detects leading @grokbot and @muse mentions case-insensitively', () => {
    expect(detectMentionBot('@grokbot 帮我总结这段日志')).toBe('grokbot');
    expect(detectMentionBot('  @Muse: explain this')).toBe('muse');
    expect(detectMentionBot('请让 @grokbot 稍后检查')).toBeNull();
    expect(detectMentionBot('普通问题')).toBeNull();
  });

  it('classifies art/PPT/web/software prompts to Claude Design and academic prompts to Astra 6.2 Max + Claude Science', () => {
    const ppt = detectLocalScenePreview('帮我做一份融资路演 PPT 演示文稿');
    expect(ppt?.profileId).toBe('claudedesign');
    expect(sceneWords(ppt!)).toBe('看起来是一份演示文稿，会交给 Claude');

    const web = detectLocalScenePreview('设计一个现代感强的产品官网落地页 landing page');
    expect(web?.profileId).toBe('claudedesign');
    expect(web?.subtype).toBe('web');

    const paper = detectLocalScenePreview('请协助撰写一篇 NeurIPS 学术论文的方法章节和消融实验分析');
    expect(paper?.profileId).toBe('academic-astra-science');
    expect(sceneWords(paper!, 'en')).toBe('This looks like a paper, so GPT and Claude will take it');
    expect(sceneWords({ scene: 'general' })).toBeNull();

    // Engineering design / code review should NOT false-trigger design or academic routing.
    expect(detectLocalScenePreview('帮我做后端微服务架构设计和 API 接口设计')).toBeNull();
    expect(detectLocalScenePreview('please do a code review on this pull request')).toBeNull();
  });

  it('builds read-only Fabel preview request without chatId and omits API team payload in CLI driver mode', () => {
    const previewReq = buildFabelPreviewRequest('  设计一个落地页  ', 'ws-1');
    expect(previewReq).toEqual({ prompt: '设计一个落地页', workspaceId: 'ws-1' });
    expect('chatId' in previewReq).toBe(false);

    const cliCreate = buildCreateChatPayload({
      title: '设计落地页',
      workspaceId: 'ws-1',
      trimmedText: '设计落地页',
      useFabel: true,
      activeFabel: sampleFabel,
      driverMode: 'cli',
      mode: 'normal',
      preset: '',
      auto: false,
      useAutoScene: false,
    });
    expect(cliCreate.fabelOrchestrate).toBe(true);
    expect(cliCreate.fabelPlan).toEqual(sampleFabel.plan);
    expect(cliCreate.team).toBeUndefined();

    const apiCreate = buildCreateChatPayload({
      title: '设计落地页',
      workspaceId: 'ws-1',
      trimmedText: '设计落地页',
      useFabel: true,
      activeFabel: sampleFabel,
      driverMode: 'api',
      mode: 'normal',
      preset: '',
      auto: false,
      useAutoScene: false,
    });
    expect(apiCreate.team).toEqual(sampleFabel.team);
  });
});

describe('what is said above the text', () => {
  const show = (patch: Partial<SmartRouteControlsProps>) => renderToStaticMarkup(<SmartRouteControls target="auto" input="" opensChat initialBots={[stoppedGrok, runningMuse]} fabelPreview={null} onFabelPreview={vi.fn()} disableLiveFetch {...patch} />);

  it('says nothing about an ordinary message', () => {
    expect(show({})).toBe('');
    expect(show({ input: '修好登录页的报错' })).toBe('');
  });

  it('names who takes a design or a paper, without code names', () => {
    const design = show({ input: '设计一套软件界面 UI/UX 交互原型和组件规范' });
    expect(design).toContain('会交给 Claude');
    expect(design).not.toMatch(/claudedesign|Astra|自动路由/);
    expect(show({ input: '帮我写一篇学术论文文献综述并整理 LaTeX 三线表' })).toContain('会交给 GPT 和 Claude');
  });

  it('promises nobody in particular when the message does not decide who works on it', () => {
    const input = '设计一套软件界面 UI/UX 交互原型和组件规范';
    // In a chat that has started, or with a team or steps chosen by hand.
    expect(show({ input, opensChat: false })).toBe('');
    // The team for this kind of task cannot work on this computer: the server says who takes it instead.
    const teamNote = '这类任务推荐的分工里，claude-opus-5-5 在这台电脑上不能用，所以由默认的分工来做';
    const initialPreview: ChatRoutePreviewResponse = {
      scene: { matched: true, scene: 'design', classification: { scene: 'design', confidence: 0.9, score: 3, matchedSignals: [], reason: 'design' } } as never,
      guard: { outcome: 'proceed', reason: '' }, recommendedSkills: [], teamNote,
    };
    const html = show({ input, initialPreview });
    expect(html).toContain(teamNote);
    expect(html).not.toContain('会交给 Claude');
  });

  it('offers to start a bot that does not run, and only then', () => {
    const stopped = show({ target: 'grokbot', input: '你好' });
    expect(stopped).toContain('GrokBot 还没启动');
    expect(stopped).toContain('启动 GrokBot');
    const running = show({ target: 'muse', input: '你好' });
    expect(running).toContain('Muse 在运行');
    expect(running).toContain('muse-spark-1.3');
    expect(running).not.toContain('启动 Muse');
    expect(show({ input: '@grokbot 你好' })).toContain('GrokBot 还没启动');
  });

  it('says when a small model will answer', () => {
    const guard: ChatRoutePreviewResponse = {
      scene: { matched: false, scene: 'general', classification: { scene: 'general', confidence: 0.9, score: 0, matchedSignals: [], reason: 'general' } },
      guard: { outcome: 'direct_answer', decision: { reason: '打招呼' } as never }, recommendedSkills: [],
    };
    expect(show({ input: '你好', initialPreview: guard })).toContain('这一句会先由一个小模型直接回答');
  });

  it('shows the plan as a list of who does what', () => {
    expect(show({ target: 'fabel', input: '做一个落地页' })).toContain('现在就看看怎么分');
    const html = show({ target: 'fabel', input: '做一个落地页', fabelPreview: sampleFabel, onLaunchFabelPlan: vi.fn() });
    for (const text of ['分工', 'Claude Design', 'Sol 前端实现', '确定视觉与版式规范', 'design-tokens.md', 'frontend-design', '就这样，开始']) expect(html).toContain(text);
    expect(html).not.toMatch(/Fabel|编排/);
  });
});
