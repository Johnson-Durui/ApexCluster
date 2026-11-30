import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BotStatusSnapshot, ChatRoutePreviewResponse, FabelOrchestrateResponse } from '../../../lib/chat-api';
import { buildFabelPreviewRequest, detectLocalScenePreview, detectMentionBot, SmartRouteControls } from './SmartRouteControls';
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
    expect(ppt?.badgeText).toBe('自动路由: Claude Design (claudedesign)');

    const web = detectLocalScenePreview('设计一个现代感强的产品官网落地页 landing page');
    expect(web?.profileId).toBe('claudedesign');
    expect(web?.subtype).toBe('web');

    const paper = detectLocalScenePreview('请协助撰写一篇 NeurIPS 学术论文的方法章节和消融实验分析');
    expect(paper?.profileId).toBe('academic-astra-science');
    expect(paper?.badgeText).toBe('自动路由: Astra 6.2 Max + Claude Science');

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

describe('SmartRouteControls rendering', () => {
  it('renders all 4 direct targets, live bot health status, and scene preview badges', () => {
    const designHtml = renderToStaticMarkup(
      <SmartRouteControls
        target="auto"
        onTarget={vi.fn()}
        input="设计一套软件界面 UI/UX 交互原型和组件规范"
        initialBots={[stoppedGrok, runningMuse]}
        fabelPreview={null}
        onFabelPreview={vi.fn()}
        disableLiveFetch
      />,
    );
    expect(designHtml).toContain('智能路由');
    expect(designHtml).toContain('Fabel 快速编排');
    expect(designHtml).toContain('@GrokBot');
    expect(designHtml).toContain('@Muse');
    expect(designHtml).toContain('自动路由: Claude Design (claudedesign)');
    expect(designHtml).toContain('Fabel 编排预览');

    const academicHtml = renderToStaticMarkup(
      <SmartRouteControls
        target="auto"
        onTarget={vi.fn()}
        input="帮我写一篇学术论文文献综述并整理 LaTeX 三线表"
        initialBots={[stoppedGrok, runningMuse]}
        fabelPreview={null}
        onFabelPreview={vi.fn()}
        disableLiveFetch
      />,
    );
    expect(academicHtml).toContain('自动路由: Astra 6.2 Max + Claude Science');
  });

  it('shows inline one-click Deploy button when @GrokBot is stopped and hides it when @Muse is running', () => {
    const stoppedHtml = renderToStaticMarkup(
      <SmartRouteControls
        target="grokbot"
        onTarget={vi.fn()}
        input="你好"
        initialBots={[stoppedGrok, runningMuse]}
        fabelPreview={null}
        onFabelPreview={vi.fn()}
        disableLiveFetch
      />,
    );
    expect(stoppedHtml).toContain('GrokBot · 未部署');
    expect(stoppedHtml).toContain('一键部署 GrokBot');

    const runningHtml = renderToStaticMarkup(
      <SmartRouteControls
        target="muse"
        onTarget={vi.fn()}
        input="你好"
        initialBots={[stoppedGrok, runningMuse]}
        fabelPreview={null}
        onFabelPreview={vi.fn()}
        disableLiveFetch
      />,
    );
    expect(runningHtml).toContain('Muse · 运行中');
    expect(runningHtml).toContain('muse-spark-1.3');
    expect(runningHtml).not.toContain('一键部署 Muse');
  });

  it('renders the interactive Fabel workflow plan preview card and guard preview badge', () => {
    const guardPreview: ChatRoutePreviewResponse = {
      scene: { matched: false, scene: 'general', classification: { scene: 'general', confidence: 0.9, score: 0, matchedSignals: [], reason: 'general' } },
      guard: {
        outcome: 'cancel_duplicate',
        decision: { isDuplicate: true, action: 'cancel', similarity: 0.94, matchedId: 'turn-1', reason: '与上一轮提问高度重复', decidedBy: 'small-model', modelUsed: 'gpt-6-luna' },
      },
      recommendedSkills: [],
    };
    const html = renderToStaticMarkup(
      <SmartRouteControls
        target="auto"
        onTarget={vi.fn()}
        input="帮我检查构建错误"
        initialBots={[stoppedGrok, runningMuse]}
        initialPreview={guardPreview}
        fabelPreview={sampleFabel}
        onFabelPreview={vi.fn()}
        onLaunchFabelPlan={vi.fn()}
        disableLiveFetch
      />,
    );
    expect(html).toContain('小模型预检: 疑似重复问题');
    expect(html).toContain('Fabel 工作流编排');
    expect(html).toContain('claude-fable-5-2');
    expect(html).toContain('Claude Design');
    expect(html).toContain('Sol 前端实现');
    expect(html).toContain('step-1');
    expect(html).toContain('确定视觉与版式规范');
    expect(html).toContain('frontend-design');
    expect(html).toContain('一键启动编排');
  });
});
