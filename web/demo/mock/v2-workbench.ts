// Interactive v1.1.0 + Media + v2.0 Workbench Mocks for the GitHub Pages Online Demo.
// Gives visitors full interactive access to 6-Lab routing previews, Fabel DAG orchestration, GrokBot/Muse bots,
// 14 built-in skills, Git worktrees, multi-file diffs + line-note dispatch, local folder browsing, dev ports,
// ANSI + OSC 7501 streaming terminals, editable SOUL.md/MEMORY.md, orca.yaml detection, Vault search & 6-Lab telemetry.
import type {
  BotChatResponse,
  BotId,
  BotsStatusResponse,
  BotStatusSnapshot,
  BuiltinSkillCatalogItem,
  BuiltinSkillCategory,
  BuiltinSkillDetailResponse,
  BuiltinSkillsCatalogResponse,
  ChatRoutePreviewRequest,
  ChatRoutePreviewResponse,
  FabelOrchestrateRequest,
  FabelOrchestrateResponse,
  VideoMediaStatusResponse,
  VideoProviderRuntimeStatus,
} from '../../src/lib/chat-api';
import type {
  BrowseLocalFoldersResponse,
  CreateTerminalBody,
  CreateWorktreeBody,
  DetectWorkspaceConfigResponse,
  DispatchReviewNotesBody,
  GitDiffFile,
  GitStatusResponse,
  TerminalOscState,
  TerminalSessionSummary,
  TerminalStreamEvent,
  VaultSearchResultItem,
  WorktreeEntry,
} from '../../src/lib/v2-api';
import { DEMO_WORKSPACE_ID, DEMO_WORKSPACE_PATH } from '../scenario/system-data';
import { listDemoChats } from './chats';
import { fail, json, route, stream, type MockRequest } from './router';
import { addDemoWorkspace, getDemoSettings, getDemoWorkspaces, removeDemoWorkspaceById } from './system';

// ---------------------------------------------------------------- Built-in 14 Skills Catalog

const SKILL_CATEGORIES: BuiltinSkillCategory[] = ['design', 'academic', 'orchestration', 'engineering', 'research', 'delivery'];

const BUILTIN_SKILLS: BuiltinSkillCatalogItem[] = [
  { id: 'frontend-design-os', name: 'frontend-design-os', title: 'Frontend Design OS', titleZh: '前端视觉与交互设计系统', category: 'design', scenes: ['design', 'general'], tags: ['ui', 'css', 'a11y'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Quiet monochrome chrome, dual-theme contrast discipline, responsive split panes & design tokens.', enabledByDefault: true, enabled: true },
  { id: 'interactive-prototype', name: 'interactive-prototype', title: 'Interactive Prototype', titleZh: '交互原型与预览验证', category: 'design', scenes: ['design'], tags: ['prototype', 'preview', 'ux'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Rapidly builds runnable HTML/React prototypes with live viewport verification.', enabledByDefault: true, enabled: true },
  { id: 'slide-deck-architect', name: 'slide-deck-architect', title: 'Slide Deck Architect', titleZh: '演示文稿与视觉叙事', category: 'design', scenes: ['design'], tags: ['ppt', 'visual', 'story'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Crafts executive presentation decks with clear visual rhythm and data callouts.', enabledByDefault: true, enabled: true },
  { id: 'fabel-dag-planner', name: 'fabel-dag-planner', title: 'Fabel DAG Planner', titleZh: 'Fabel 多阶段 DAG 编排', category: 'orchestration', scenes: ['fabel', 'general'], tags: ['dag', 'multi-lab', 'planner'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Decomposes complex engineering missions into dependency-ordered Architect/Builder/Verifier stages.', enabledByDefault: true, enabled: true },
  { id: 'cross-lab-review', name: 'cross-lab-review', title: 'Cross-Lab Adversarial Review', titleZh: '跨厂商对抗互审', category: 'orchestration', scenes: ['fabel', 'general'], tags: ['audit', 'diff', 'consensus'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Routes implementation diffs to an independent frontier lab for defect & security verification.', enabledByDefault: true, enabled: true },
  { id: 'worktree-isolation', name: 'worktree-isolation', title: 'Git Worktree Isolation', titleZh: 'Git Worktree 并行隔离开发', category: 'engineering', scenes: ['general'], tags: ['git', 'worktree', 'branch'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Creates isolated worktrees per parallel mission with shared cache directories and clean PR diffs.', enabledByDefault: true, enabled: true },
  { id: 'typescript-strict-audit', name: 'typescript-strict-audit', title: 'TypeScript Strict Audit', titleZh: 'TypeScript 严苛类型与契约审计', category: 'engineering', scenes: ['general'], tags: ['typescript', 'contracts', 'tests'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Validates API schemas, strict type boundaries, and deterministic unit/integration tests.', enabledByDefault: true, enabled: true },
  { id: 'security-boundary-check', name: 'security-boundary-check', title: 'Security Boundary Check', titleZh: '安全边界与密钥防泄漏检查', category: 'engineering', scenes: ['general'], tags: ['security', 'csrf', 'sandbox'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Audits CSRF tokens, path traversal containment, CSP/XSS safety, and secret redaction.', enabledByDefault: true, enabled: true },
  { id: 'academic-paper-writer', name: 'academic-paper-writer', title: 'Academic Paper Writer', titleZh: '学术论文结构与论证撰写', category: 'academic', scenes: ['academic'], tags: ['paper', 'latex', 'citations'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Structures rigorous methodology, ablation tables, and verifiable citation outlines.', enabledByDefault: true, enabled: true },
  { id: 'literature-synthesis', name: 'literature-synthesis', title: 'Literature Synthesis', titleZh: '多源文献综合与对比', category: 'academic', scenes: ['academic'], tags: ['literature', 'survey', 'matrix'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Cross-checks findings across papers and builds structured evidence comparison matrices.', enabledByDefault: true, enabled: true },
  { id: 'statistical-validation', name: 'statistical-validation', title: 'Statistical Validation', titleZh: '统计检验与实验复核', category: 'academic', scenes: ['academic'], tags: ['stats', 'metrics', 'rigor'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Audits confidence intervals, effect sizes, sample bias, and reproducible evaluation protocols.', enabledByDefault: true, enabled: true },
  { id: 'competitive-teardown', name: 'competitive-teardown', title: 'Competitive Teardown', titleZh: '竞品架构深度拆解', category: 'research', scenes: ['general'], tags: ['research', 'architecture', 'benchmark'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Produces grounded code-level architectural teardowns and leapfrog engineering plans.', enabledByDefault: true, enabled: true },
  { id: 'release-readiness', name: 'release-readiness', title: 'Release Readiness Gate', titleZh: '发布验收与交付清单', category: 'delivery', scenes: ['fabel', 'general'], tags: ['release', 'qa', 'changelog'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Runs final build, smoke verification, changelog synthesis, and zero-regression checks.', enabledByDefault: true, enabled: true },
  { id: 'orca-migration-helper', name: 'orca-migration-helper', title: 'Orca & Cursor Migration', titleZh: 'orca.yaml / .cursorrules 一键迁移', category: 'delivery', scenes: ['general'], tags: ['orca', 'cursor', 'migration'], sourceRepo: 'ApexCluster/skills', sourceUrl: 'https://github.com/Johnson-Durui/ApexCluster', license: 'MIT', description: 'Detects and imports scripts, sharedDirectories, and include rules from orca.yaml or devcontainer.json.', enabledByDefault: true, enabled: true },
];

// ---------------------------------------------------------------- Stateful Bots & Video Engines

const botStates: Record<BotId, BotStatusSnapshot> = {
  grokbot: {
    id: 'grokbot', name: 'GrokBot', running: true, healthy: true, mode: 'local',
    endpoint: 'http://127.0.0.1:18782', model: 'grok-4.7', upstreamConfigured: true,
    upstreamBaseUrl: 'https://api.x.ai/v1', serviceMode: 'mock', pid: 41820, uptimeSec: 3420,
    updatedAt: new Date().toISOString(),
  },
  muse: {
    id: 'muse', name: 'Muse', running: true, healthy: true, mode: 'local',
    endpoint: 'http://127.0.0.1:18783', model: 'muse-creative-v2', upstreamConfigured: true,
    upstreamBaseUrl: 'https://api.meta.ai/v1', serviceMode: 'mock', pid: 41824, uptimeSec: 3418,
    updatedAt: new Date().toISOString(),
  },
};

const videoProviders: Record<'builtin-ffmpeg' | 'minimax' | 'seedance' | 'flow', VideoProviderRuntimeStatus> = {
  'builtin-ffmpeg': { provider: 'builtin-ffmpeg', ready: true, running: true, managedByWorkbench: true, binaryPath: 'ffmpeg', detail: '在线演示 · 内置 FFmpeg 合成管线就绪' },
  minimax: { provider: 'minimax', ready: true, running: false, managedByWorkbench: true, endpoint: 'http://127.0.0.1:18785', installDirExists: true, queueRunning: 0, queuePending: 0, detail: '在线演示 · MiniMax 本地服务待启动' },
  seedance: { provider: 'seedance', ready: true, running: true, endpoint: 'http://127.0.0.1:18786', detail: '在线演示 · Seedance MCP/HTTP 桥接就绪' },
  flow: { provider: 'flow', ready: true, running: true, endpoint: 'http://127.0.0.1:18787', detail: '在线演示 · Flow 引擎就绪' },
};

// ---------------------------------------------------------------- Stateful Worktrees, Files & Diffs

let worktreeSeq = 3;
const worktrees: WorktreeEntry[] = [
  { id: 'wt-main', path: DEMO_WORKSPACE_PATH, branch: 'main', head: '4ba4e2a', isMain: true, dirtyCount: 4, added: 48, deleted: 12 },
  { id: 'wt-dark-observatory', path: 'D:\\Projects\\.apex-worktrees\\roomdesk\\dark-observatory', branch: 'apex/dark-observatory', head: '9c31f0e', isMain: false, dirtyCount: 2, added: 31, deleted: 7 },
  { id: 'wt-fabel-router', path: 'D:\\Projects\\.apex-worktrees\\roomdesk\\fabel-router', branch: 'apex/fabel-router', head: '7f12b84', isMain: false, dirtyCount: 1, added: 17, deleted: 5 },
];

const DEMO_DIFF_FILES: GitDiffFile[] = [
  {
    path: 'src/roomdesk-core.mjs',
    status: 'M',
    added: 24,
    deleted: 6,
    language: 'javascript',
    hunks: [
      {
        header: '@@ -42,14 +42,26 @@ export function detectBookingConflict(bookings, candidate) {',
        oldStart: 42,
        newStart: 42,
        lines: [
          { type: 'context', oldLine: 42, newLine: 42, content: 'export function detectBookingConflict(bookings, candidate) {' },
          { type: 'context', oldLine: 43, newLine: 43, content: '  const start = parseMinute(candidate.start);' },
          { type: 'context', oldLine: 44, newLine: 44, content: '  const end = parseMinute(candidate.end);' },
          { type: 'del', oldLine: 45, newLine: null, content: '  if (end <= start) return { conflict: true, reason: "invalid-range" };' },
          { type: 'add', oldLine: null, newLine: 45, content: '  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {' },
          { type: 'add', oldLine: null, newLine: 46, content: '    return { conflict: true, reason: "invalid-time-range", code: "E_TIME_RANGE" };' },
          { type: 'add', oldLine: null, newLine: 47, content: '  }' },
          { type: 'context', oldLine: 46, newLine: 48, content: '  for (const existing of bookings) {' },
          { type: 'context', oldLine: 47, newLine: 49, content: '    if (existing.roomId !== candidate.roomId || existing.date !== candidate.date) continue;' },
          { type: 'del', oldLine: 48, newLine: null, content: '    if (start < parseMinute(existing.end) && end > parseMinute(existing.start)) return { conflict: true, with: existing.id };' },
          { type: 'add', oldLine: null, newLine: 50, content: '    const overlap = start < parseMinute(existing.end) && end > parseMinute(existing.start);' },
          { type: 'add', oldLine: null, newLine: 51, content: '    if (overlap && existing.id !== candidate.id) {' },
          { type: 'add', oldLine: null, newLine: 52, content: '      return { conflict: true, reason: "slot-overlap", with: existing.id, holder: existing.organizer };' },
          { type: 'add', oldLine: null, newLine: 53, content: '    }' },
          { type: 'context', oldLine: 49, newLine: 54, content: '  }' },
          { type: 'context', oldLine: 50, newLine: 55, content: '  return { conflict: false };' },
          { type: 'context', oldLine: 51, newLine: 56, content: '}' },
        ],
      },
    ],
  },
  {
    path: 'src/styles.css',
    status: 'M',
    added: 14,
    deleted: 4,
    language: 'css',
    hunks: [
      {
        header: '@@ -12,10 +12,18 @@ :root {',
        oldStart: 12,
        newStart: 12,
        lines: [
          { type: 'context', oldLine: 12, newLine: 12, content: ':root {' },
          { type: 'del', oldLine: 13, newLine: null, content: '  --bg: #ffffff;' },
          { type: 'del', oldLine: 14, newLine: null, content: '  --ink: #222222;' },
          { type: 'add', oldLine: null, newLine: 13, content: '  --bg: #0d1017;' },
          { type: 'add', oldLine: null, newLine: 14, content: '  --surface: #161b26;' },
          { type: 'add', oldLine: null, newLine: 15, content: '  --ink: #edf1f8;' },
          { type: 'add', oldLine: null, newLine: 16, content: '  --accent: #53c5e6;' },
          { type: 'context', oldLine: 15, newLine: 17, content: '  --radius: 8px;' },
          { type: 'context', oldLine: 16, newLine: 18, content: '}' },
        ],
      },
    ],
  },
  {
    path: 'apex.yaml',
    status: 'A',
    added: 10,
    deleted: 0,
    language: 'yaml',
    hunks: [
      {
        header: '@@ -0,0 +1,10 @@',
        oldStart: 0,
        newStart: 1,
        lines: [
          { type: 'add', oldLine: null, newLine: 1, content: 'version: 2' },
          { type: 'add', oldLine: null, newLine: 2, content: 'scripts:' },
          { type: 'add', oldLine: null, newLine: 3, content: '  dev: "npm run dev"' },
          { type: 'add', oldLine: null, newLine: 4, content: '  test: "node --test tests/roomdesk-core-test.mjs"' },
          { type: 'add', oldLine: null, newLine: 5, content: '  build: "npm run build"' },
          { type: 'add', oldLine: null, newLine: 6, content: 'worktree:' },
          { type: 'add', oldLine: null, newLine: 7, content: '  sharedDirectories: ["node_modules", ".cache"]' },
          { type: 'add', oldLine: null, newLine: 8, content: '  include: [".env.example"]' },
          { type: 'add', oldLine: null, newLine: 9, content: 'routing:' },
          { type: 'add', oldLine: null, newLine: 10, content: '  preset: "6-lab-flagship"' },
        ],
      },
    ],
  },
  {
    path: 'tests/roomdesk-core-test.mjs',
    status: 'M',
    added: 6,
    deleted: 2,
    language: 'javascript',
    hunks: [
      {
        header: '@@ -88,6 +88,10 @@ test("rejects overlapping bookings in same room", () => {',
        oldStart: 88,
        newStart: 88,
        lines: [
          { type: 'context', oldLine: 88, newLine: 88, content: 'test("rejects overlapping bookings in same room", () => {' },
          { type: 'del', oldLine: 89, newLine: null, content: '  assert.equal(res.conflict, true);' },
          { type: 'add', oldLine: null, newLine: 89, content: '  assert.equal(res.conflict, true);' },
          { type: 'add', oldLine: null, newLine: 90, content: '  assert.equal(res.reason, "slot-overlap");' },
          { type: 'add', oldLine: null, newLine: 91, content: '  assert.ok(res.with);' },
          { type: 'context', oldLine: 90, newLine: 92, content: '});' },
        ],
      },
    ],
  },
];

const DEMO_FILES_CONTENT: Record<string, { language: string; content: string }> = {
  'apex.yaml': {
    language: 'yaml',
    content: [
      'version: 2',
      'scripts:',
      '  dev: "npm run dev"',
      '  test: "node --test tests/roomdesk-core-test.mjs"',
      '  build: "npm run build"',
      'worktree:',
      '  sharedDirectories:',
      '    - node_modules',
      '    - .cache',
      '  include:',
      '    - .env.example',
      'routing:',
      '  preset: "6-lab-flagship"',
      '  fabelOrchestrator: true',
    ].join('\n'),
  },
  'orca.yaml': {
    language: 'yaml',
    content: [
      'scripts:',
      '  setup: "npm ci"',
      '  dev: "npm run dev"',
      'worktree:',
      '  sharedDirectories: ["node_modules"]',
      '  include: [".env.example"]',
    ].join('\n'),
  },
  'package.json': {
    language: 'json',
    content: JSON.stringify({
      name: 'roomdesk-demo',
      version: '2.0.0',
      type: 'module',
      scripts: { dev: 'vite --port 5173', test: 'node --test tests/roomdesk-core-test.mjs', build: 'vite build' },
    }, null, 2),
  },
  'README.md': {
    language: 'markdown',
    content: '# RoomDesk\n\nMeeting-room scheduling web app built & cross-reviewed by ApexCluster 6-Lab Fabel pipeline.\n\n- Zero double-booking invariant\n- Offline-friendly ICS export\n- Accessible dark/light themes\n',
  },
  'src/roomdesk-core.mjs': {
    language: 'javascript',
    content: '// RoomDesk core scheduling engine (demo preview)\nexport function parseMinute(hhmm) {\n  const [h, m] = String(hhmm).split(":").map(Number);\n  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : Number.NaN;\n}\n\nexport function detectBookingConflict(bookings, candidate) {\n  const start = parseMinute(candidate.start);\n  const end = parseMinute(candidate.end);\n  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {\n    return { conflict: true, reason: "invalid-time-range", code: "E_TIME_RANGE" };\n  }\n  for (const existing of bookings) {\n    if (existing.roomId !== candidate.roomId || existing.date !== candidate.date) continue;\n    const overlap = start < parseMinute(existing.end) && end > parseMinute(existing.start);\n    if (overlap && existing.id !== candidate.id) {\n      return { conflict: true, reason: "slot-overlap", with: existing.id, holder: existing.organizer };\n    }\n  }\n  return { conflict: false };\n}\n',
  },
  'src/styles.css': {
    language: 'css',
    content: ':root {\n  --bg: #0d1017;\n  --surface: #161b26;\n  --ink: #edf1f8;\n  --accent: #53c5e6;\n  --radius: 8px;\n}\nbody {\n  margin: 0;\n  background: var(--bg);\n  color: var(--ink);\n}\n',
  },
  'tests/roomdesk-core-test.mjs': {
    language: 'javascript',
    content: 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { detectBookingConflict } from "../src/roomdesk-core.mjs";\n\ntest("rejects overlapping bookings in same room", () => {\n  const res = detectBookingConflict(\n    [{ id: "b1", roomId: "r-cedar", date: "2026-12-10", start: "10:00", end: "11:00", organizer: "Alice" }],\n    { id: "b2", roomId: "r-cedar", date: "2026-12-10", start: "10:30", end: "11:30" },\n  );\n  assert.equal(res.conflict, true);\n  assert.equal(res.reason, "slot-overlap");\n});\n',
  },
};

// ---------------------------------------------------------------- Stateful Interactive Terminals

interface DemoTerminal extends TerminalSessionSummary {
  output: string;
  listeners: Set<(ev: TerminalStreamEvent) => void>;
}

let termSeq = 1;
const terminals = new Map<string, DemoTerminal>();

function createDemoTerminal(body: CreateTerminalBody = {}): DemoTerminal {
  const id = `term-demo-${termSeq++}`;
  const cwd = body.cwd || DEMO_WORKSPACE_PATH;
  const label = body.label || `Shell #${termSeq - 1}`;
  const banner = [
    `\x1b[36mApexCluster v2.0 Workspace Terminal\x1b[0m \x1b[90m(Interactive Online Demo · OSC 7501 Enabled)\x1b[0m`,
    `\x1b[90mcwd: ${cwd}\x1b[0m`,
    `\x1b[32m✓\x1b[0m Detected \x1b[1mapex.yaml\x1b[0m & \x1b[1morca.yaml\x1b[0m · Try: \x1b[33mgit status\x1b[0m, \x1b[33mnpm test\x1b[0m, \x1b[33mgit worktree list\x1b[0m, \x1b[33mapex status\x1b[0m, \x1b[33mhelp\x1b[0m`,
    '',
    `\x1b[36mroomdesk\x1b[0m \x1b[90m(main)\x1b[0m $ `,
  ].join('\n');

  const term: DemoTerminal = {
    id,
    label,
    cwd,
    workspaceId: body.workspaceId || DEMO_WORKSPACE_ID,
    status: 'running',
    exitCode: null,
    oscState: 'idle',
    oscMessage: 'Ready',
    createdAt: new Date().toISOString(),
    output: banner,
    listeners: new Set(),
  };
  terminals.set(id, term);
  if (body.initialCommand?.trim()) {
    runTerminalCommand(term, body.initialCommand.trim());
  }
  return term;
}

function emitTerminal(term: DemoTerminal, ev: TerminalStreamEvent): void {
  if (ev.type === 'chunk' && ev.data) {
    term.output = (term.output + ev.data).slice(-128_000);
  }
  if (ev.oscState) term.oscState = ev.oscState;
  if (ev.oscMessage !== undefined) term.oscMessage = ev.oscMessage;
  if (ev.status) term.status = ev.status;
  if (ev.exitCode !== undefined) term.exitCode = ev.exitCode;
  for (const listener of term.listeners) {
    try { listener(ev); } catch { /* ignore listener errors */ }
  }
}

function simulatedCommandOutput(cmd: string): { lines: string[]; oscWorking: string; oscDone?: TerminalOscState } {
  const clean = cmd.trim();
  if (!clean) return { lines: [], oscWorking: 'Idle' };
  if (clean === 'help') {
    return {
      oscWorking: 'Printing command catalog…',
      lines: [
        '\x1b[1mAvailable Interactive Demo Commands:\x1b[0m',
        '  \x1b[36mgit status\x1b[0m         Show modified files & branch state',
        '  \x1b[36mgit worktree list\x1b[0m  List active isolated Git worktrees',
        '  \x1b[36mnpm test\x1b[0m           Run RoomDesk unit & invariant suite',
        '  \x1b[36mapex status\x1b[0m        Inspect 6-Lab routing & Fabel health',
        '  \x1b[36mls\x1b[0m                 List files in current workspace',
        '  \x1b[36mcat apex.yaml\x1b[0m      Print declarative workspace manifest',
      ],
    };
  }
  if (clean.startsWith('git status')) {
    return {
      oscWorking: 'Scanning git working tree…',
      lines: [
        'On branch \x1b[36mmain\x1b[0m',
        'Changes not staged for commit:',
        '  \x1b[33mmodified:   src/roomdesk-core.mjs\x1b[0m  (\x1b[32m+24\x1b[0m \x1b[31m-6\x1b[0m)',
        '  \x1b[33mmodified:   src/styles.css\x1b[0m         (\x1b[32m+14\x1b[0m \x1b[31m-4\x1b[0m)',
        '  \x1b[33mmodified:   tests/roomdesk-core-test.mjs\x1b[0m (\x1b[32m+6\x1b[0m \x1b[31m-2\x1b[0m)',
        'Untracked files:',
        '  \x1b[32mnew file:   apex.yaml\x1b[0m              (\x1b[32m+10\x1b[0m)',
      ],
    };
  }
  if (clean.startsWith('git worktree')) {
    return {
      oscWorking: 'Listing Git worktrees…',
      lines: worktrees.map(wt => `${wt.path.padEnd(54)} \x1b[33m${wt.head}\x1b[0m [\x1b[36m${wt.branch}\x1b[0m]`),
    };
  }
  if (clean.includes('test')) {
    return {
      oscWorking: 'Running RoomDesk test suite…',
      lines: [
        '\x1b[36m>\x1b[0m node --test tests/roomdesk-core-test.mjs',
        '  \x1b[32m✔\x1b[0m parses valid HH:MM boundaries (1.4ms)',
        '  \x1b[32m✔\x1b[0m rejects overlapping bookings in same room (2.1ms)',
        '  \x1b[32m✔\x1b[0m permits adjacent back-to-back bookings (0.9ms)',
        '  \x1b[32m✔\x1b[0m exports RFC-5545 compliant ICS payload (3.2ms)',
        '\x1b[32mℹ pass 4 · fail 0 · skipped 0 · duration 18.6ms\x1b[0m',
      ],
    };
  }
  if (clean.startsWith('apex')) {
    return {
      oscWorking: 'Querying 6-Lab telemetry…',
      lines: [
        '\x1b[1mApexCluster v2.0 — 6-Lab Command OS (Online Demo)\x1b[0m',
        '  \x1b[32m●\x1b[0m Anthropic   claude-fable-5-2, claude-opus-5-5  [READY]',
        '  \x1b[32m●\x1b[0m OpenAI      gpt-6.2-astra, gpt-6.2-sol         [READY]',
        '  \x1b[32m●\x1b[0m Google      gemini-4-carbon, gemini-4-hydrogen [READY]',
        '  \x1b[32m●\x1b[0m xAI         grok-4.7 · GrokBot (:18782)        [READY]',
        '  \x1b[32m●\x1b[0m DeepSeek    deepseek-v4-pro                    [READY]',
        '  \x1b[32m●\x1b[0m Meta Muse   muse-creative-v2 (:18783)          [READY]',
      ],
    };
  }
  if (clean === 'ls' || clean === 'dir') {
    return {
      oscWorking: 'Listing workspace entries…',
      lines: ['\x1b[34msrc/\x1b[0m  \x1b[34mtests/\x1b[0m  apex.yaml  orca.yaml  package.json  README.md'],
    };
  }
  if (clean.startsWith('cat ')) {
    const file = clean.slice(4).trim();
    const found = DEMO_FILES_CONTENT[file];
    return {
      oscWorking: `Reading ${file}…`,
      lines: found ? found.content.split('\n') : [`\x1b[31mcat: ${file}: No such file in demo workspace\x1b[0m`],
    };
  }
  return {
    oscWorking: `Executing ${clean}…`,
    lines: [`\x1b[90m[demo shell]\x1b[0m Ran "${clean}" — type \x1b[33mhelp\x1b[0m for rich interactive demo commands.`],
  };
}

function runTerminalCommand(term: DemoTerminal, raw: string): void {
  const command = raw.replace(/\r?\n$/, '');
  emitTerminal(term, { type: 'chunk', data: `${command}\n` });
  const sim = simulatedCommandOutput(command);
  emitTerminal(term, { type: 'osc', oscState: 'working', oscMessage: sim.oscWorking });
  setTimeout(() => {
    const out = sim.lines.length ? `${sim.lines.join('\n')}\n` : '';
    emitTerminal(term, { type: 'chunk', data: `${out}\x1b[36mroomdesk\x1b[0m \x1b[90m(main)\x1b[0m $ ` });
    emitTerminal(term, { type: 'osc', oscState: sim.oscDone ?? 'idle', oscMessage: 'Ready' });
  }, 160);
}

// Seed one default terminal ready on first open
createDemoTerminal({ label: 'roomdesk-dev', workspaceId: DEMO_WORKSPACE_ID, cwd: DEMO_WORKSPACE_PATH });

// ---------------------------------------------------------------- Stateful Shared Markdown Memory

const memoryStore = new Map<string, { soul: string; memory: string; updatedAt: string }>([
  ['global', {
    soul: [
      '# ApexCluster Cross-Lab Soul (`SOUL.md`)',
      '',
      '- **Engineering Craft:** Prefer concise, modular code (<400 LOC/module) with strict TypeScript contracts and deterministic tests.',
      '- **Cross-Lab Verification:** Never trust a single lab on critical changes — let Architect, Builder, and Independent Verifier cross-check diffs.',
      '- **Visual Discipline:** Quiet monochrome chrome; reserve color strictly for attention triage, git diffs, and 6-Lab identity dots.',
    ].join('\n'),
    memory: [
      '# Shared Cross-Lab Memory (`MEMORY.md`)',
      '',
      '## RoomDesk Architecture Decisions',
      '- Booking conflict checks enforce strict `[start, end)` half-open intervals (`src/roomdesk-core.mjs`).',
      '- Porcelain Light is the default flagship theme (`data-theme="light"`); Obsidian Dark is available via 1-click toggle, both clearing WCAG >= 4.5:1 across all seats.',
      '- Migrated `orca.yaml` setup scripts into `apex.yaml` with `node_modules` shared across Git worktrees.',
    ].join('\n'),
    updatedAt: new Date().toISOString(),
  }],
  [DEMO_WORKSPACE_ID, {
    soul: [
      '# RoomDesk Project Persona (`SOUL.md`)',
      '',
      '- **Zero Double-Booking:** Every scheduling mutation must pass `detectBookingConflict()` before persisting.',
      '- **No External Runtime Bloat:** Keep core booking logic dependency-free ES modules (`src/roomdesk-core.mjs`).',
    ].join('\n'),
    memory: [
      '# RoomDesk Working Memory (`MEMORY.md`)',
      '',
      '- **Active Worktrees:** `main`, `apex/dark-observatory`, `apex/fabel-router`.',
      '- **Known Edge Case:** Editing an existing booking must exclude its own `candidate.id` during overlap checks (fixed in current diff).',
      '- **Preview Port:** `http://127.0.0.1:5173` (Vite dev preview).',
    ].join('\n'),
    updatedAt: new Date().toISOString(),
  }],
]);

// ---------------------------------------------------------------- Simulated Directory Browser

const SIMULATED_DIRS: Record<string, BrowseLocalFoldersResponse> = {
  'D:\\Projects': {
    currentDir: 'D:\\Projects',
    parentDir: 'D:\\',
    roots: ['D:\\Projects', 'E:\\Workspaces'],
    entries: [
      { name: 'roomdesk', path: DEMO_WORKSPACE_PATH, isGit: true, hasPackageJson: true, detectedConfig: 'apex.yaml' },
      { name: 'apex-cluster', path: 'D:\\Projects\\apex-cluster', isGit: true, hasPackageJson: true, detectedConfig: 'apex.yaml' },
      { name: 'fabel-engine', path: 'D:\\Projects\\fabel-engine', isGit: true, hasPackageJson: true, detectedConfig: 'orca.yaml' },
      { name: 'muse-studio', path: 'D:\\Projects\\muse-studio', isGit: true, hasPackageJson: true, detectedConfig: '.cursorrules' },
    ],
  },
  'D:\\': {
    currentDir: 'D:\\',
    parentDir: null,
    roots: ['D:\\Projects', 'E:\\Workspaces'],
    entries: [
      { name: 'Projects', path: 'D:\\Projects', isGit: false, hasPackageJson: false },
    ],
  },
  'E:\\Workspaces': {
    currentDir: 'E:\\Workspaces',
    parentDir: null,
    roots: ['D:\\Projects', 'E:\\Workspaces'],
    entries: [
      { name: 'research-papers', path: 'E:\\Workspaces\\research-papers', isGit: true, hasPackageJson: false, detectedConfig: 'AGENTS.md' },
      { name: 'design-tokens-kit', path: 'E:\\Workspaces\\design-tokens-kit', isGit: true, hasPackageJson: true, detectedConfig: 'orca.yaml' },
    ],
  },
};

// ---------------------------------------------------------------- Route Registration

function routePreview(req: MockRequest): Response {
  const body = (req.body ?? {}) as Partial<ChatRoutePreviewRequest>;
  const prompt = String(body.prompt ?? '').trim();
  const lower = prompt.toLowerCase();
  const isDesign = /ui|design|css|ppt|slide|原型|视觉|设计|美化|界面/.test(lower);
  const isAcademic = /paper|latex|citation|论文|文献|统计|实验|综述/.test(lower);
  const scene = isDesign ? 'design' : isAcademic ? 'academic' : 'general';
  const resp: ChatRoutePreviewResponse = {
    scene: {
      matched: isDesign || isAcademic,
      scene,
      ...(isDesign ? { subtype: 'web', profileId: 'claudedesign', displayName: 'Claude Design + Muse 视觉工坊', aliases: ['claudedesign', 'muse'] }
        : isAcademic ? { subtype: 'paper', profileId: 'astra-claude-science', displayName: 'Astra 6.2 Max + Claude Science 学术双核', aliases: ['astra6.2max', 'claude-science'] }
          : { profileId: 'flagship-6lab', displayName: '6-Lab Flagship 多厂商协作路由', aliases: ['fabel', 'flagship'] }),
      recommendedSkills: isDesign ? ['frontend-design-os', 'interactive-prototype'] : isAcademic ? ['academic-paper-writer', 'literature-synthesis'] : ['fabel-dag-planner', 'cross-lab-review'],
      classification: {
        scene,
        confidence: isDesign || isAcademic ? 0.92 : 0.78,
        score: isDesign || isAcademic ? 0.92 : 0.78,
        matchedSignals: isDesign ? ['design', 'ui'] : isAcademic ? ['academic', 'paper'] : ['engineering'],
        reason: isDesign
          ? '检测到 UI/视觉设计意图，自动路由至 Claude Design + Muse 协作组合（在线演示模拟）。'
          : isAcademic
            ? '检测到学术/研究意图，自动路由至 Astra 6.2 Max + Claude Science（在线演示模拟）。'
            : '通用全栈工程任务，使用 6-Lab Flagship 协同编排（在线演示模拟）。',
      },
    },
    guard: { outcome: 'proceed', reason: '通过小模型守卫检查（非重复、非寒暄）' },
    recommendedSkills: isDesign ? ['frontend-design-os', 'interactive-prototype'] : isAcademic ? ['academic-paper-writer', 'literature-synthesis'] : ['fabel-dag-planner', 'cross-lab-review'],
  };
  return json(resp);
}

function fabelOrchestrate(req: MockRequest): Response {
  const body = (req.body ?? {}) as Partial<FabelOrchestrateRequest>;
  const prompt = String(body.prompt ?? 'RoomDesk 多实验室升级任务').trim();
  const resp: FabelOrchestrateResponse = {
    source: 'heuristic',
    scene: 'general',
    orchestratorModel: 'claude-fable-5-2',
    orchestratorEffort: 'max',
    recommendedSkills: ['fabel-dag-planner', 'worktree-isolation', 'cross-lab-review'],
    kickoffContext: `[Fabel Demo Plan] Mission: ${prompt}`,
    team: {
      leadModel: 'claude-fable-5-2',
      leadLabel: 'Claude Fable (Architect)',
      leadEffort: 'max',
      delegation: 'proactive',
      allowLeadWrite: false,
      requireAcceptanceReview: true,
      members: [
        { model: 'gpt-6.2-sol', label: 'Sol (Builder)', effort: 'max', role: 'writer' },
        { model: 'claude-opus-5-5', label: 'Opus (Verifier)', effort: 'max', role: 'reviewer' },
        { model: 'gemini-4-carbon', label: 'Carbon (Context)', effort: 'high', role: 'collaborator' },
      ],
    },
    plan: {
      summary: `Fabel 已为「${prompt.slice(0, 48)}」生成 3 阶段跨厂商 DAG（在线演示模拟）`,
      scene: 'general',
      delegation: 'proactive',
      allowLeadWrite: false,
      requireAcceptanceReview: true,
      lead: { model: 'claude-fable-5-2', label: 'Claude Fable', effort: 'max', role: 'lead', responsibility: '需求拆解、架构决策与最终验收汇总' },
      members: [
        { model: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', effort: 'max', role: 'writer', responsibility: '在独立 Git Worktree 中实现代码与单元测试' },
        { model: 'claude-opus-5-5', label: 'Claude Opus 5.5', effort: 'max', role: 'reviewer', responsibility: '跨厂商独立安全审计与 Diff 逐行复核' },
        { model: 'gemini-4-carbon', label: 'Gemini 4 Carbon', effort: 'high', role: 'collaborator', responsibility: '大上下文仓库扫描与依赖影响分析' },
      ],
      steps: [
        { id: 'step-1', title: '仓库上下文扫描与方案定稿', owner: 'Claude Fable + Gemini Carbon', mode: 'read', dependsOn: [], deliverable: 'architecture-brief.md' },
        { id: 'step-2', title: 'Worktree 隔离编码与单测验证', owner: 'GPT-6.2 Sol', mode: 'edit', dependsOn: ['step-1'], deliverable: 'git diff + test report' },
        { id: 'step-3', title: '跨 Lab 对抗互审与交付 Gate', owner: 'Claude Opus 5.5', mode: 'verify', dependsOn: ['step-2'], deliverable: 'acceptance-signoff.md' },
      ],
      recommendedSkills: ['fabel-dag-planner', 'worktree-isolation', 'cross-lab-review'],
    },
  };
  return json(resp);
}

export function install(): void {
  // ---------------- v1.1.0 Routing, Fabel, Bots, Skills, Video ----------------
  route('POST', '/api/chat-route/preview', routePreview);
  route('POST', '/api/fabel/orchestrate', fabelOrchestrate);

  route('GET', '/api/bots', () => {
    const botsConfig = getDemoSettings().bots!;
    const resp: BotsStatusResponse = { bots: [botStates.grokbot, botStates.muse], config: botsConfig };
    return json(resp);
  });

  route('POST', '/api/bots/:id/deploy', req => {
    const id = req.params.id as BotId;
    if (id !== 'grokbot' && id !== 'muse') return fail(404, '未知的 Bot');
    botStates[id] = { ...botStates[id], running: true, healthy: true, mode: 'local', serviceMode: 'mock', updatedAt: new Date().toISOString() };
    return json({ bot: botStates[id] });
  });

  route('POST', '/api/bots/:id/stop', req => {
    const id = req.params.id as BotId;
    if (id !== 'grokbot' && id !== 'muse') return fail(404, '未知的 Bot');
    botStates[id] = { ...botStates[id], running: false, healthy: false, mode: 'stopped', updatedAt: new Date().toISOString() };
    return json({ bot: botStates[id] });
  });

  route('POST', '/api/bots/:id/chat', req => {
    const id = req.params.id as BotId;
    if (id !== 'grokbot' && id !== 'muse') return fail(404, '未知的 Bot');
    const body = (req.body ?? {}) as { message?: string; sessionId?: string };
    const msg = String(body.message ?? '').trim();
    const content = id === 'grokbot'
      ? `[GrokBot 在线演示模拟] 已收到排查指令「${msg || '状态检查'}」：\n1. 当前 RoomDesk 仓库存在 4 个变更文件（+54 / -12）。\n2. 建议优先在 Diff Review 面板对 \`src/roomdesk-core.mjs\` 第 45-53 行添加边界单测批注。`
      : `[Muse 在线演示模拟] 收到视觉创意建议「${msg || '设计评审'}」：\n- 推荐保持瓷白明亮 (#eef1f5 / #fbfbf9) 静默边框 + 1px 发丝线白卡，状态色仅用于注意力和 Diff 增量。\n- 可在 Live Preview 面板切换 390px 移动端视口并直接发送 Design Note。`;
    const resp: BotChatResponse = {
      result: {
        botId: id,
        model: botStates[id].model,
        content,
        sessionId: body.sessionId || `demo-${id}-session`,
        latencyMs: 142,
        mode: 'mock',
        endpoint: botStates[id].endpoint,
      },
    };
    return json(resp);
  });

  route('GET', '/api/skills/catalog', () => {
    const disabled = new Set(getDemoSettings().builtinSkills?.disabledIds ?? []);
    const resp: BuiltinSkillsCatalogResponse = {
      version: 1,
      categories: SKILL_CATEGORIES,
      skills: BUILTIN_SKILLS.map(s => ({ ...s, enabled: !disabled.has(s.id) })),
    };
    return json(resp);
  });

  route('GET', '/api/skills/catalog/:id', req => {
    const found = BUILTIN_SKILLS.find(s => s.id === req.params.id);
    if (!found) return fail(404, '未找到对应的内置 Skill');
    const disabled = new Set(getDemoSettings().builtinSkills?.disabledIds ?? []);
    const enabled = !disabled.has(found.id);
    const resp: BuiltinSkillDetailResponse = {
      skill: { ...found, enabled },
      enabled,
      content: `# ${found.title} (${found.titleZh})\n\n- **Category:** \`${found.category}\`\n- **Scenes:** ${found.scenes.join(', ')}\n- **Tags:** ${found.tags.join(', ')}\n\n## Overview\n\n${found.description}\n\n## Recommended Workflow\n\n1. Invoke via \`Ctrl/⌘+K\` or Composer skill picker.\n2. Pair with **Fabel DAG** or **Cross-Lab Critique** for verified output.\n`,
    };
    return json(resp);
  });

  route('GET', '/api/media/video/status', () => {
    const resp: VideoMediaStatusResponse = {
      enabled: true,
      activeProvider: getDemoSettings().media?.video?.provider ?? 'builtin-ffmpeg',
      providers: { ...videoProviders },
    };
    return json(resp);
  });

  route('POST', '/api/media/video/minimax/start', () => {
    videoProviders.minimax = { ...videoProviders.minimax, running: true, ready: true, pid: 49201, detail: '在线演示 · MiniMax 本地服务已模拟启动' };
    return json({ ok: true, status: videoProviders.minimax });
  });

  route('POST', '/api/media/video/minimax/stop', () => {
    videoProviders.minimax = { ...videoProviders.minimax, running: false, pid: undefined, detail: '在线演示 · MiniMax 本地服务已停止' };
    return json({ ok: true, status: videoProviders.minimax });
  });

  // ---------------- v2.0 Workspaces, Worktrees, Diff, Files, Ports ----------------

  route('GET', '/api/workspaces/browse', req => {
    const dir = req.query.get('dir') || 'D:\\Projects';
    const found = SIMULATED_DIRS[dir] ?? SIMULATED_DIRS['D:\\Projects'];
    return json(found);
  });

  route('POST', '/api/workspaces/grant', req => {
    const body = (req.body ?? {}) as { path?: string; label?: string };
    const cleanPath = String(body.path ?? '').trim();
    if (!cleanPath) return fail(400, '缺少目录路径');
    const parts = cleanPath.replace(/[\\/]+$/, '').split(/[\\/]/);
    const name = body.label?.trim() || parts[parts.length - 1] || 'workspace';
    const slug = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 24) || 'ws';
    const created = addDemoWorkspace({
      id: `w-${slug}`,
      path: cleanPath,
      name,
      version: 1,
      active: true,
      grantedAt: new Date().toISOString(),
    });
    return json({ workspace: { id: created.id, path: created.path, label: created.name } }, 201);
  });

  route('GET', '/api/workspaces/ports', () => json({
    ports: [
      { port: 5173, url: 'http://127.0.0.1:5173', pid: 41002, label: 'RoomDesk Preview (Vite)', kind: 'web' },
      { port: 5170, url: 'http://127.0.0.1:5170', pid: 40980, label: 'ApexCluster API', kind: 'api' },
      { port: 18782, url: 'http://127.0.0.1:18782', pid: 41820, label: 'GrokBot (xAI)', kind: 'bot' },
      { port: 18783, url: 'http://127.0.0.1:18783', pid: 41824, label: 'Muse (Creative)', kind: 'bot' },
      { port: 18781, url: 'http://127.0.0.1:18781', pid: 41790, label: 'Document Worker', kind: 'worker' },
    ],
  }));

  route('GET', '/api/workspaces/:id/worktrees', () => json({
    supported: true,
    branch: 'main',
    rootPath: DEMO_WORKSPACE_PATH,
    worktrees: worktrees.map(wt => ({ ...wt })),
  }));

  route('POST', '/api/workspaces/:id/worktrees', req => {
    const body = (req.body ?? {}) as Partial<CreateWorktreeBody>;
    const rawName = String(body.name ?? '').trim();
    if (!rawName) return fail(400, '请输入 Worktree 名称');
    const slug = rawName.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || `wt-${worktreeSeq}`;
    const branch = body.branch?.trim() || `apex/${slug}`;
    const wt: WorktreeEntry = {
      id: `wt-${slug}-${worktreeSeq++}`,
      path: `D:\\Projects\\.apex-worktrees\\roomdesk\\${slug}`,
      branch,
      head: '4ba4e2a',
      isMain: false,
      dirtyCount: 0,
      added: 0,
      deleted: 0,
    };
    worktrees.push(wt);
    addDemoWorkspace({
      id: `w-${wt.id}`,
      path: wt.path,
      name: `roomdesk · ${slug}`,
      version: 1,
      active: true,
      grantedAt: new Date().toISOString(),
    });
    return json({ worktree: wt, setupImported: ['apex.yaml', '.env.example'] }, 201);
  });

  route('DELETE', '/api/workspaces/:id/worktrees/:wtId', req => {
    const wtId = req.params.wtId ?? '';
    const idx = worktrees.findIndex(item => item.id === wtId);
    if (idx < 0) return fail(404, 'Worktree 不存在');
    if (worktrees[idx].isMain) return fail(400, '不能删除主仓 Worktree');
    worktrees.splice(idx, 1);
    removeDemoWorkspaceById(`w-${wtId}`);
    return json({ removed: true });
  });

  route('GET', '/api/workspaces/:id/git/status', () => {
    const resp: GitStatusResponse = {
      isGitRepo: true,
      branch: 'main',
      ahead: 2,
      behind: 0,
      totalAdded: 54,
      totalDeleted: 12,
      files: [
        { path: 'src/roomdesk-core.mjs', status: 'M', staged: false, added: 24, deleted: 6 },
        { path: 'src/styles.css', status: 'M', staged: false, added: 14, deleted: 4 },
        { path: 'apex.yaml', status: '?', staged: false, added: 10, deleted: 0 },
        { path: 'tests/roomdesk-core-test.mjs', status: 'M', staged: true, added: 6, deleted: 2 },
      ],
    };
    return json(resp);
  });

  route('GET', '/api/workspaces/:id/git/diff', req => {
    const targetPath = req.query.get('path');
    const files = targetPath ? DEMO_DIFF_FILES.filter(f => f.path === targetPath) : DEMO_DIFF_FILES;
    return json({ files });
  });

  route('GET', '/api/workspaces/:id/files', req => {
    const dir = (req.query.get('dir') || '').replace(/^\/+|\/+$/g, '');
    if (dir === 'src') {
      return json({
        dir: 'src',
        entries: [
          { name: 'roomdesk-core.mjs', path: 'src/roomdesk-core.mjs', type: 'file', size: 684 },
          { name: 'styles.css', path: 'src/styles.css', type: 'file', size: 224 },
        ],
      });
    }
    if (dir === 'tests') {
      return json({
        dir: 'tests',
        entries: [
          { name: 'roomdesk-core-test.mjs', path: 'tests/roomdesk-core-test.mjs', type: 'file', size: 412 },
        ],
      });
    }
    return json({
      dir: '',
      entries: [
        { name: 'src', path: 'src', type: 'dir' },
        { name: 'tests', path: 'tests', type: 'dir' },
        { name: 'apex.yaml', path: 'apex.yaml', type: 'file', size: 268 },
        { name: 'orca.yaml', path: 'orca.yaml', type: 'file', size: 136 },
        { name: 'package.json', path: 'package.json', type: 'file', size: 215 },
        { name: 'README.md', path: 'README.md', type: 'file', size: 192 },
      ],
    });
  });

  route('GET', '/api/workspaces/:id/files/read', req => {
    const filePath = req.query.get('path') || '';
    const found = DEMO_FILES_CONTENT[filePath];
    if (!found) return fail(404, `演示工作区未找到文件：${filePath}`);
    return json({ path: filePath, content: found.content, truncated: false, language: found.language });
  });

  route('POST', '/api/workspaces/:id/review-notes/dispatch', req => {
    const body = (req.body ?? {}) as Partial<DispatchReviewNotesBody>;
    const notes = Array.isArray(body.notes) ? body.notes : [];
    const mode = body.mode === 'critique' ? 'critique' : 'active';
    const header = mode === 'critique'
      ? `请以跨厂商独立评审视角（${body.targetLab || 'Opus / Astra'}）审查以下 ${notes.length} 条 Diff 批注并给出修复建议：`
      : `请根据以下 ${notes.length} 条行内代码批注直接修复工作区代码：`;
    const lines = notes.map((n, i) => `${i + 1}. \`${n.file}\` (L${n.startLine}${n.endLine !== n.startLine ? `-L${n.endLine}` : ''}): ${n.comment}${n.codeSnippet ? `\n\`\`\`\n${n.codeSnippet}\n\`\`\`` : ''}`);
    return json({
      prompt: [header, '', ...lines].join('\n'),
      ...(body.targetLab ? { targetLab: body.targetLab } : {}),
      noteCount: notes.length,
    });
  });

  // ---------------- v2.0 Interactive Terminals + SSE Stream ----------------

  route('GET', '/api/terminals', () => json({
    terminals: [...terminals.values()].map(({ listeners: _l, output: _o, ...summary }) => summary),
  }));

  route('POST', '/api/terminals', req => {
    const body = (req.body ?? {}) as CreateTerminalBody;
    const term = createDemoTerminal(body);
    const { listeners: _l, output: _o, ...summary } = term;
    return json({ terminal: summary, ...summary }, 201);
  });

  route('GET', '/api/terminals/:id/snapshot', req => {
    const term = terminals.get(req.params.id ?? '');
    if (!term) return fail(404, '终端会话不存在');
    return json({
      id: term.id,
      label: term.label,
      cwd: term.cwd,
      status: term.status,
      exitCode: term.exitCode,
      oscState: term.oscState,
      oscMessage: term.oscMessage,
      output: term.output,
    });
  });

  route('POST', '/api/terminals/:id/input', req => {
    const term = terminals.get(req.params.id ?? '');
    if (!term) return fail(404, '终端会话不存在');
    const body = (req.body ?? {}) as { data?: string };
    const data = String(body.data ?? '');
    if (data === '\x03') {
      emitTerminal(term, { type: 'chunk', data: '^C\n\x1b[36mroomdesk\x1b[0m \x1b[90m(main)\x1b[0m $ ' });
      emitTerminal(term, { type: 'osc', oscState: 'idle', oscMessage: 'Interrupted' });
    } else if (data.trim()) {
      runTerminalCommand(term, data);
    }
    return json({ ok: true });
  });

  route('POST', '/api/terminals/:id/stop', req => {
    const term = terminals.get(req.params.id ?? '');
    if (!term) return fail(404, '终端会话不存在');
    emitTerminal(term, { type: 'exit', status: 'exited', exitCode: 0, oscState: 'idle', oscMessage: 'Exited (0)' });
    return json({ stopped: true, ok: true });
  });

  route('DELETE', '/api/terminals/:id', req => {
    const id = req.params.id ?? '';
    const term = terminals.get(id);
    if (term) {
      term.listeners.clear();
      terminals.delete(id);
    }
    return json({ deleted: true, removed: true, ok: true });
  });

  stream('/api/terminals/:id/stream', ctx => {
    const term = terminals.get(ctx.params.id ?? '');
    if (!term) {
      ctx.emit('exit', { type: 'exit', status: 'exited', exitCode: 0 });
      ctx.close();
      return;
    }
    ctx.emit('snapshot', {
      type: 'snapshot',
      data: term.output,
      oscState: term.oscState,
      oscMessage: term.oscMessage,
      status: term.status,
    });
    const listener = (ev: TerminalStreamEvent) => ctx.emit(ev.type, ev);
    term.listeners.add(listener);
    return () => { term.listeners.delete(listener); };
  });

  // ---------------- v2.0 Shared Memory, Config Detector, Vault Search & 6-Lab Telemetry ----------------

  route('GET', '/api/memory', req => {
    const wsId = req.query.get('workspaceId') || '';
    const scope = wsId || 'global';
    const entry = memoryStore.get(scope) ?? memoryStore.get('global')!;
    return json({ scope, soul: entry.soul, memory: entry.memory, updatedAt: entry.updatedAt });
  });

  route('PUT', '/api/memory', req => {
    const body = (req.body ?? {}) as { workspaceId?: string; soul?: string; memory?: string };
    const scope = body.workspaceId?.trim() || 'global';
    const updatedAt = new Date().toISOString();
    memoryStore.set(scope, {
      soul: String(body.soul ?? ''),
      memory: String(body.memory ?? ''),
      updatedAt,
    });
    return json({ saved: true, updatedAt });
  });

  route('GET', '/api/workspace-config/detect', () => {
    const resp: DetectWorkspaceConfigResponse = {
      detected: [
        {
          kind: 'apex.yaml',
          path: `${DEMO_WORKSPACE_PATH}\\apex.yaml`,
          scripts: { dev: 'npm run dev', test: 'node --test tests/roomdesk-core-test.mjs', build: 'npm run build' },
          sharedDirectories: ['node_modules', '.cache'],
          include: ['.env.example'],
          defaultTabs: ['observatory', 'diff', 'terminal'],
          summary: 'ApexCluster v2.0 declarative workspace config',
        },
        {
          kind: 'orca.yaml',
          path: `${DEMO_WORKSPACE_PATH}\\orca.yaml`,
          scripts: { setup: 'npm ci', dev: 'npm run dev' },
          sharedDirectories: ['node_modules'],
          include: ['.env.example'],
          summary: 'Compatible Orca setup config ready for 1-click import',
        },
      ],
    };
    return json(resp);
  });

  route('GET', '/api/vault/search', req => {
    const q = (req.query.get('q') || '').trim().toLowerCase();
    const results: VaultSearchResultItem[] = [];
    for (const chat of listDemoChats()) {
      const titleMatch = !q || chat.record.title.toLowerCase().includes(q);
      if (titleMatch) {
        results.push({
          kind: 'chat',
          id: chat.record.id,
          chatId: chat.record.id,
          title: chat.record.title,
          snippet: `共 ${chat.messages.length} 条消息 · ${chat.record.tasks.length} 个协作任务`,
          updatedAt: chat.record.updatedAt,
        });
      }
      if (q) {
        for (const msg of chat.messages) {
          if (msg.text.toLowerCase().includes(q)) {
            results.push({
              kind: 'message',
              id: msg.id,
              chatId: chat.record.id,
              title: chat.record.title,
              snippet: msg.text.slice(0, 120),
              updatedAt: msg.createdAt,
            });
            break;
          }
        }
      }
    }
    for (const skill of BUILTIN_SKILLS) {
      const hay = `${skill.id} ${skill.title} ${skill.titleZh} ${skill.description} ${skill.tags.join(' ')}`.toLowerCase();
      if (!q || hay.includes(q)) {
        results.push({
          kind: 'skill',
          id: skill.id,
          title: `${skill.titleZh} (${skill.id})`,
          snippet: skill.description,
        });
      }
    }
    return json({ results: results.slice(0, 24) });
  });

  route('GET', '/api/telemetry/summary', () => {
    const allChats = listDemoChats();
    let needsYou = 0;
    let working = 0;
    let completed = 0;
    let activeTasks = 0;
    let tokens = 0;
    let estimatedUsd = 0;
    for (const c of allChats) {
      const statuses = c.record.tasks.map(t => t.status);
      if (statuses.includes('waiting_user')) needsYou += 1;
      else if (statuses.some(s => s === 'running' || s === 'queued' || s === 'waiting_children')) working += 1;
      else completed += 1;
      activeTasks += c.record.tasks.filter(t => t.status === 'running' || t.status === 'queued' || t.status === 'waiting_children').length;
      if (c.record.apiUsage) {
        tokens += c.record.apiUsage.tokens;
        estimatedUsd += c.record.apiUsage.usd;
      }
    }
    const wsCount = getDemoWorkspaces().length;
    return json({
      labs: [
        { id: 'anthropic', name: 'Anthropic', provider: 'anthropic', ready: true, mode: 'api', models: ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5'] },
        { id: 'openai', name: 'OpenAI', provider: 'openai', ready: true, mode: 'api', models: ['gpt-6.2-astra', 'gpt-6.2-sol'] },
        { id: 'google', name: 'Google', provider: 'google', ready: true, mode: 'api', models: ['gemini-4-carbon', 'gemini-4-hydrogen'] },
        { id: 'xai', name: 'xAI', provider: 'xai', ready: botStates.grokbot.running, mode: botStates.grokbot.running ? 'api' : 'offline', models: ['grok-4.7', 'grokbot'] },
        { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', ready: true, mode: 'api', models: ['deepseek-v4-pro', 'deepseek-flash'] },
        { id: 'meta', name: 'Meta / Muse', provider: 'meta', ready: botStates.muse.running, mode: botStates.muse.running ? 'cli' : 'offline', models: ['muse-creative-v2'] },
      ],
      attention: { needsYou, working, unread: Math.max(0, wsCount - 1), completed },
      totals: { chats: allChats.length, activeTasks, tokens: tokens || 184200, estimatedUsd: Number((estimatedUsd || 0.42).toFixed(4)) },
    });
  });
}
