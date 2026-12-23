import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BotStatusSnapshot, BuiltinSkillCatalogItem, ChatSettings } from '../../../lib/chat-api';
import { BotsDeploySection, updateBotSetting } from './BotsDeploySection';
import {
  BuiltinSkillsBrowser,
  filterBuiltinSkills,
  isBuiltinSkillEnabled,
  toggleBuiltinSkillConfig,
} from './BuiltinSkillsBrowser';
import {
  RoutingGuardSection,
  updateFabelOrchestrator,
  updateSceneRouting,
  updateSmallModelGuard,
} from './RoutingGuardSection';
import { countSettingsChanges, effectiveSmallModelGuard, resolveSettingsDraft, settingsHash } from './settingsDraft';

const baseSettings = (): ChatSettings => ({
  version: 1,
  skills: [{ id: 'local_custom', root: 'D:\\Skills', enabled: true }],
  mcp: [],
  media: {},
  documentWorker: { enabled: true, url: 'http://127.0.0.1:18781' },
});

const botSnapshots: BotStatusSnapshot[] = [
  {
    id: 'grokbot',
    name: 'Grok Bot',
    running: true,
    healthy: true,
    mode: 'local',
    endpoint: 'http://127.0.0.1:18782',
    model: 'grok-4.7',
    upstreamConfigured: true,
    upstreamBaseUrl: 'https://api.x.ai/v1',
    serviceMode: 'upstream',
    pid: 4321,
    updatedAt: '2026-11-30T10:00:00Z',
  },
  {
    id: 'muse',
    name: 'Muse',
    running: false,
    healthy: false,
    mode: 'stopped',
    endpoint: 'http://127.0.0.1:18783',
    model: 'muse-spark-1.3',
    upstreamConfigured: false,
    upstreamBaseUrl: 'https://api.meta.ai/v1',
    updatedAt: '2026-11-30T10:00:00Z',
  },
];

const catalogFixture: BuiltinSkillCatalogItem[] = [
  {
    id: 'frontend-design',
    name: 'frontend-design',
    title: 'Frontend Design',
    titleZh: '前端与网页视觉设计',
    category: 'design',
    scenes: ['design'],
    tags: ['webpage', 'ui', 'html'],
    sourceRepo: 'anthropics/skills',
    sourceUrl: 'https://github.com/anthropics/skills/tree/main/skills/frontend-design',
    license: 'Apache-2.0',
    description: 'Design distinctive web apps and landing pages.',
    enabledByDefault: true,
    enabled: true,
  },
  {
    id: 'scientific-writing',
    name: 'scientific-writing',
    title: 'Scientific Writing',
    titleZh: '学术论文与科研写作',
    category: 'academic',
    scenes: ['academic'],
    tags: ['paper', 'imrad', 'thesis'],
    sourceRepo: 'K-Dense-AI/scientific-agent-skills',
    sourceUrl: 'https://github.com/K-Dense-AI/scientific-agent-skills/tree/main/skills/scientific-writing',
    license: 'MIT',
    description: 'Draft rigorous, evidence-traceable academic papers.',
    enabledByDefault: true,
    enabled: true,
  },
  {
    id: 'workflow-planning',
    name: 'workflow-planning',
    title: 'Workflow Planning',
    titleZh: '多智能体工作流规划',
    category: 'orchestration',
    scenes: ['fabel', 'general'],
    tags: ['fabel', 'plan'],
    sourceRepo: 'obra/superpowers',
    sourceUrl: 'https://github.com/obra/superpowers',
    license: 'MIT',
    description: 'Rapid requirement decomposition and workflow steps.',
    enabledByDefault: true,
    enabled: true,
  },
  {
    id: 'systematic-debugging',
    name: 'systematic-debugging',
    title: 'Systematic Debugging',
    titleZh: '系统化根因排错',
    category: 'engineering',
    scenes: ['general'],
    tags: ['debug', 'root-cause'],
    sourceRepo: 'obra/superpowers',
    sourceUrl: 'https://github.com/obra/superpowers',
    license: 'MIT',
    description: 'Four-phase root-cause debugging.',
    enabledByDefault: true,
    enabled: true,
  },
  {
    id: 'source-research',
    name: 'source-research',
    title: 'Source Research',
    titleZh: '来源核验研究',
    category: 'research',
    scenes: ['general', 'academic'],
    tags: ['citation', 'research'],
    sourceRepo: 'Johnson-Durui/ApexCluster',
    sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster/tree/main/src/chat/skills/source-research',
    license: 'MIT',
    description: 'Collect verifiable citations.',
    enabledByDefault: true,
    enabled: true,
  },
  {
    id: 'document-delivery',
    name: 'document-delivery',
    title: 'Document Delivery',
    titleZh: '多格式文档交付',
    category: 'delivery',
    scenes: ['general', 'design'],
    tags: ['docx', 'pptx', 'pdf'],
    sourceRepo: 'Johnson-Durui/ApexCluster',
    sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster/tree/main/src/chat/skills/document-delivery',
    license: 'MIT',
    description: 'Deliver office documents and archives.',
    enabledByDefault: true,
    enabled: true,
  },
];

describe('BotsDeploySection', () => {
  it('renders dedicated GrokBot and Muse cards with live status, API readiness, deploy/stop buttons, and quick test box', () => {
    const html = renderToStaticMarkup(
      <BotsDeploySection settings={baseSettings()} onChange={vi.fn()} initialBots={botSnapshots} disableLiveFetch />,
    );
    expect(html).toContain('id="env-bots"');
    expect(html).toContain('GrokBot');
    expect(html).toContain('Muse');
    expect(html).toContain('运行中');
    expect(html).toContain('未部署');
    expect(html).toContain('XAI_API_KEY');
    expect(html).toContain('密钥已就绪');
    expect(html).toContain('META_MODEL_API_KEY');
    expect(html).toContain('未检测到密钥');
    expect(html).toContain('grok-4.7');
    expect(html).toContain('muse-spark-1.3');
    expect(html).toContain('https://api.x.ai/v1');
    expect(html).toContain('https://api.meta.ai/v1');
    expect(html).toContain('一键部署');
    expect(html).toContain('停止');
    expect(html).toContain('发送测试');
  });

  it('enables the 停止 button whenever snap.running is true even when snap.healthy is false', () => {
    const unhealthyRunning: BotStatusSnapshot = {
      ...botSnapshots[0]!,
      running: true,
      healthy: false,
      lastError: 'health probe timed out',
    };
    const html = renderToStaticMarkup(
      <BotsDeploySection settings={baseSettings()} onChange={vi.fn()} initialBots={[unhealthyRunning, botSnapshots[1]!]} disableLiveFetch />,
    );
    expect(html).toContain('运行中（异常）');
    expect(html).toContain('health probe timed out');
    // The GrokBot stop button must NOT be disabled while running=true & healthy=false, whereas stopped Muse stop button IS disabled.
    const stopButtons = [...html.matchAll(/<button[^>]*class="button compact danger"[^>]*>停止<\/button>/g)].map(match => match[0]);
    expect(stopButtons).toHaveLength(2);
    expect(stopButtons[0]).not.toContain('disabled=""');
    expect(stopButtons[1]).toContain('disabled=""');
  });

  it('updates a single bot without clobbering the sibling bot or existing settings fields', () => {
    const original = baseSettings();
    const updated = updateBotSetting(original, 'grokbot', { port: 19900, mode: 'docker', mockMode: true });
    expect(updated.bots?.grokbot.port).toBe(19900);
    expect(updated.bots?.grokbot.mode).toBe('docker');
    expect(updated.bots?.grokbot.mockMode).toBe(true);
    expect(updated.bots?.muse.port).toBe(18783);
    expect(updated.skills).toEqual(original.skills);
    expect(updated.documentWorker).toEqual(original.documentWorker);
  });
});

describe('RoutingGuardSection', () => {
  it('says in plain words who does the work, and that the small model is off until somebody wants it', () => {
    const html = renderToStaticMarkup(
      <RoutingGuardSection settings={baseSettings()} onChange={vi.fn()} />,
    );
    expect(html).toContain('id="env-routing"');
    expect(html).toContain('按任务类型选分工');
    expect(html).toContain('claudedesign');
    expect(html).toContain('astra6.2max');
    expect(html).toContain('claude-science');
    expect(html).toContain('分工计划');
    expect(html).toContain('claude-fable-5-2');
    expect(html).toContain('小模型先看一眼');
    expect(html).toContain('会多调用一次便宜的小模型');
    expect(html).toContain('gpt-6-luna');
    expect(html).toContain('claude-haiku-5-5');
    // No question is taken away any more, so there is nothing to switch.
    expect(html).not.toMatch(/Fabel|守卫|自动取消/);
    expect(html).toContain('你的消息不会被取消');
    expect(html).toContain('同样的子任务还在做时，不再派第二份');
    expect(effectiveSmallModelGuard({ ...baseSettings(), smallModelGuard: undefined }).enabled).toBe(false);
  });

  it('persists edits cleanly across sceneRouting, fabelOrchestrator, and smallModelGuard without clobbering siblings', () => {
    const s0 = baseSettings();
    const s1 = updateSceneRouting(s0, { claudeDesignModel: 'claude-sonnet-5-5', claudeDesignBaseUrl: 'https://design.example/v1' });
    const s2 = updateFabelOrchestrator(s1, { effort: 'medium', fallbackToHeuristic: true });
    const s3 = updateSmallModelGuard(s2, { model: 'claude-haiku-5-5', dedupThreshold: 0.88, dedupCheckSubtasks: false });

    expect(s3.sceneRouting?.claudeDesignModel).toBe('claude-sonnet-5-5');
    expect(s3.sceneRouting?.claudeDesignBaseUrl).toBe('https://design.example/v1');
    expect(s3.fabelOrchestrator?.effort).toBe('medium');
    expect(s3.fabelOrchestrator?.fallbackToHeuristic).toBe(true);
    expect(s3.smallModelGuard?.model).toBe('claude-haiku-5-5');
    expect(s3.smallModelGuard?.dedupThreshold).toBe(0.88);
    expect(s3.smallModelGuard?.dedupCheckSubtasks).toBe(false);
    expect(s3.skills).toEqual(s0.skills);
    expect(countSettingsChanges(s0, s3)).toBe(3);

    // Clearing optional base URL removes empty string cleanly.
    const s4 = updateSceneRouting(s3, { claudeDesignBaseUrl: '   ' });
    expect(s4.sceneRouting?.claudeDesignBaseUrl).toBeUndefined();
  });
});

describe('BuiltinSkillsBrowser & settingsDraft persistence', () => {
  it('filters built-in skills by category and search query and toggles disabledIds deterministically', () => {
    expect(filterBuiltinSkills(catalogFixture, 'all', '')).toHaveLength(6);
    expect(filterBuiltinSkills(catalogFixture, 'academic', '').map(s => s.id)).toEqual(['scientific-writing']);
    expect(filterBuiltinSkills(catalogFixture, 'all', 'apache-2.0').map(s => s.id)).toEqual(['frontend-design']);
    expect(filterBuiltinSkills(catalogFixture, 'all', '论文').map(s => s.id)).toEqual(['scientific-writing']);

    const initial = { enabled: true, disabledIds: [] };
    const disabled = toggleBuiltinSkillConfig(initial, 'frontend-design', false);
    expect(disabled.disabledIds).toEqual(['frontend-design']);
    expect(isBuiltinSkillEnabled(catalogFixture[0]!, disabled)).toBe(false);
    expect(isBuiltinSkillEnabled(catalogFixture[1]!, disabled)).toBe(true);

    const reenabled = toggleBuiltinSkillConfig(disabled, 'frontend-design', true);
    expect(reenabled.disabledIds).toEqual([]);
  });

  it('renders categories, GitHub repo links, MIT/Apache-2.0 license badges, scene tags, and expandable SKILL.md viewer', () => {
    const html = renderToStaticMarkup(
      <BuiltinSkillsBrowser
        settings={baseSettings()}
        onChange={vi.fn()}
        initialSkills={catalogFixture}
        initialExpandedId="frontend-design"
        initialContents={{ 'frontend-design': '---\nname: frontend-design\n---\n# Frontend Design Guide' }}
        disableLiveFetch
      />,
    );
    expect(html).toContain('内置开源 Skill 目录（6 项）');
    expect(html).toContain('设计视觉');
    expect(html).toContain('学术科研');
    expect(html).toContain('工作流编排');
    expect(html).toContain('工程调试');
    expect(html).toContain('来源研究');
    expect(html).toContain('文档交付');
    expect(html).toContain('Apache-2.0');
    expect(html).toContain('MIT');
    expect(html).toContain('anthropics/skills');
    expect(html).toContain('Claude Design');
    expect(html).toContain('收起 SKILL.md');
    expect(html).toContain('# Frontend Design Guide');
  });

  it('round-trips Wave 2 settings blocks through settingsDraft change counting and resolution', () => {
    const loaded: ChatSettings = {
      ...baseSettings(),
      builtinSkills: { enabled: true, disabledIds: ['canvas-design'] },
    };
    const sameOrderDiff: ChatSettings = {
      ...baseSettings(),
      builtinSkills: { enabled: true, disabledIds: ['canvas-design'] },
    };
    expect(countSettingsChanges(loaded, sameOrderDiff)).toBe(0);

    const edited: ChatSettings = {
      ...loaded,
      builtinSkills: { enabled: true, disabledIds: ['canvas-design', 'ppt-master'] },
    };
    expect(countSettingsChanges(loaded, edited)).toBe(1);
    expect(resolveSettingsDraft({ hash: settingsHash(loaded), settings: edited }, loaded)).toEqual({
      kind: 'restore',
      settings: edited,
    });
  });
});
