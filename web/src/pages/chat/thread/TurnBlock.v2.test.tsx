import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTask, ChatRecord, ChatTurn } from '../../../lib/chat-api';
import { seatLabel } from './seats';
import { ActivityList, TurnBlock } from './TurnBlock';

const makeTask = (patch: Partial<AgentTask> = {}): AgentTask => ({
  id: 'root',
  turnId: 'turn-1',
  role: 'claude',
  goal: '完成任务',
  status: 'completed',
  createdAt: '2026-11-30T10:00:00Z',
  updatedAt: '2026-11-30T10:00:10Z',
  segment: 1,
  invocationIds: [],
  noProgressSegments: 0,
  mode: 'read',
  ...patch,
});

const makeChat = (turns: ChatTurn[], tasks: AgentTask[] = [], extra: Partial<ChatRecord> = {}): ChatRecord => ({
  version: 1,
  id: 'chat-v2',
  title: 'Wave 2 会话',
  createdAt: '2026-11-30T10:00:00Z',
  updatedAt: '2026-11-30T10:00:10Z',
  seq: 1,
  messageSeq: 1,
  turns,
  tasks,
  invocations: [],
  tickets: [],
  artifacts: [],
  checkpoints: [],
  constraintMessageIds: [],
  ...extra,
});

describe('TurnBlock Wave 2 guard, bot, scene, and Fabel visualization', () => {
  it('renders cancel_duplicate banner with guardReason, guardModel, matched turn link, and bypass retry button', () => {
    const turn: ChatTurn = {
      id: 'turn-dup',
      rootTaskId: '',
      status: 'cancelled',
      createdAt: '2026-11-30T10:01:00Z',
      guardOutcome: 'cancel_duplicate',
      guardReason: '与前一条关于单元测试排查的问题语义相似度 93%',
      guardMatchedId: 'turn-origin-1234',
      guardModel: 'gpt-6-luna',
    };
    const html = renderToStaticMarkup(
      <TurnBlock
        chat={makeChat([turn])}
        tools={[]}
        turnId="turn-dup"
        lead="Claude"
        answered
        userText="帮我再检查一次单元测试失败原因"
        onBypassDuplicate={vi.fn()}
        onJumpTurn={vi.fn()}
      />,
    );
    expect(html).toContain('小模型已自动取消重复/相似问题');
    expect(html).toContain('gpt-6-luna');
    expect(html).toContain('语义相似度 93%');
    expect(html).toContain('data-matched-turn="turn-origin-1234"');
    expect(html).toContain('照原样再发一次');
    expect(html).not.toContain('执行动态');
  });

  it('renders direct_answer compact pill cleanly without heavy multi-agent noise', () => {
    const turn: ChatTurn = {
      id: 'turn-fast',
      rootTaskId: '',
      status: 'completed',
      createdAt: '2026-11-30T10:02:00Z',
      guardOutcome: 'direct_answer',
      guardModel: 'claude-haiku-5-5',
      guardReason: '简单寒暄直答快路径',
    };
    const html = renderToStaticMarkup(
      <TurnBlock chat={makeChat([turn])} tools={[]} turnId="turn-fast" lead="Claude" answered />,
    );
    expect(html).toContain('小模型直接回答 · claude-haiku-5-5');
    expect(html).toContain('简单寒暄直答快路径');
    expect(html).not.toContain('执行动态');
  });

  it('does not name a model for an answer that the program gave by its own rules', () => {
    const turn: ChatTurn = { id: 'turn-rule', rootTaskId: '', status: 'completed', createdAt: '2026-11-30T10:02:00Z', guardOutcome: 'direct_answer' };
    const html = renderToStaticMarkup(<TurnBlock chat={makeChat([turn])} tools={[]} turnId="turn-rule" lead="Claude" answered />);
    expect(html).toContain('程序直接回答');
    expect(html).not.toContain('小模型');
  });

  it('renders distinct GrokBot and Muse badges with model and latency metadata', () => {
    expect(seatLabel('grokbot')).toBe('GrokBot');
    expect(seatLabel('muse')).toBe('Muse');

    const grokTurn: ChatTurn = {
      id: 'turn-grok',
      rootTaskId: '',
      status: 'completed',
      createdAt: '2026-11-30T10:03:00Z',
      directBot: 'grokbot',
      directBotModel: 'grok-4.7',
      directBotLatencyMs: 312,
    };
    const grokHtml = renderToStaticMarkup(
      <TurnBlock chat={makeChat([grokTurn])} tools={[]} turnId="turn-grok" lead="GrokBot" answered />,
    );
    expect(grokHtml).toContain('GrokBot');
    expect(grokHtml).toContain('grok-4.7');
    expect(grokHtml).toContain('312 ms');
    expect(grokHtml).not.toContain('执行动态');

    const museTurn: ChatTurn = {
      id: 'turn-muse',
      rootTaskId: '',
      status: 'completed',
      createdAt: '2026-11-30T10:04:00Z',
      directBot: 'muse',
      directBotModel: 'muse-spark-1.3',
      directBotLatencyMs: 245,
    };
    const museHtml = renderToStaticMarkup(
      <TurnBlock chat={makeChat([museTurn])} tools={[]} turnId="turn-muse" lead="Muse" answered />,
    );
    expect(museHtml).toContain('Muse');
    expect(museHtml).toContain('muse-spark-1.3');
    expect(museHtml).toContain('245 ms');
  });

  it('renders sceneProfileId and fabelPlanSummary tags on multi-agent turns', () => {
    const designTurn: ChatTurn = {
      id: 'turn-1',
      rootTaskId: 'root',
      status: 'completed',
      createdAt: '2026-11-30T10:00:00Z',
      sceneProfileId: 'claudedesign',
      fabelPlanSummary: '构建视觉系统与演示幻灯片',
    };
    const designHtml = renderToStaticMarkup(
      <ActivityList chat={makeChat([designTurn], [makeTask()])} tools={[]} turnId="turn-1" lead="Claude" />,
    );
    expect(designHtml).toContain('Claude Design');
    expect(designHtml).toContain('按分工计划');
    expect(designHtml).not.toContain('Fabel');
    expect(designHtml).toContain('Claude · 主控');

    const academicTurn: ChatTurn = {
      id: 'turn-1',
      rootTaskId: 'root',
      status: 'completed',
      createdAt: '2026-11-30T10:00:00Z',
      sceneProfileId: 'academic-astra-science',
    };
    const academicHtml = renderToStaticMarkup(
      <ActivityList chat={makeChat([academicTurn], [makeTask()])} tools={[]} turnId="turn-1" lead="Astra" />,
    );
    expect(academicHtml).toContain('Astra 6.2 Max + Claude Science');
  });
});
