// The workbench around the chats in the online demo: which model a message would go to, bots, skills, folders, changes,
// commands, notes and search. Files, changes and test output are the real ones of the example product (scenario/change.ts);
// the skills are the real catalogue. What would start a program or a network call answers that the demo does not do it.
import catalog from '../../../src/chat/skills/catalog.json';
import type {
  BotId, BotsStatusResponse, BotStatusSnapshot, BuiltinSkillCatalogItem, BuiltinSkillDetailResponse, BuiltinSkillsCatalogResponse,
  ChatRoutePreviewRequest, ChatRoutePreviewResponse, FabelOrchestrateRequest, FabelOrchestrateResponse, VideoMediaStatusResponse, VideoProviderRuntimeStatus,
} from '../../src/lib/chat-api';
import type {
  BrowseLocalFoldersResponse, CreateTerminalBody, CreateWorktreeBody, DetectWorkspaceConfigResponse, GitStatusResponse, TerminalSessionSummary,
  TerminalStreamEvent, VaultSearchResultItem, WorktreeEntry,
} from '../../src/lib/v2-api';
import { ADDED, CHANGES, DELETED, FILES } from '../scenario/change';
import { TEST_REPORT } from '../scenario/content';
import { DEMO_WORKSPACE_ID, DEMO_WORKSPACE_PATH } from '../scenario/system-data';
import { listDemoChats } from './chats';
import { fail, json, route, stream, type MockRequest } from './router';
import { addDemoWorkspace, getDemoSettings, removeDemoWorkspaceById } from './system';

const NOT_HERE = '在线演示不会在你的电脑上启动程序。装到自己的电脑上就可以用。';
const english = () => { try { return localStorage.getItem('apex.locale') === 'en'; } catch { return false; } };
const SKILLS = catalog.skills as Omit<BuiltinSkillCatalogItem, 'enabled'>[];

// ---------------------------------------------------------------- bots and video: not running here

const bot = (id: BotId, name: string, model: string, port: number, upstreamBaseUrl: string): BotStatusSnapshot =>
  ({ id, name, model, upstreamBaseUrl, endpoint: `http://127.0.0.1:${port}`, running: false, healthy: false, mode: 'stopped', upstreamConfigured: false, updatedAt: new Date().toISOString() });
const BOTS = [bot('grokbot', 'GrokBot', 'grok-4.7', 18782, 'https://api.x.ai/v1'), bot('muse', 'Muse', 'muse-creative-v2', 18783, 'https://api.meta.ai/v1')];
const video = (provider: VideoProviderRuntimeStatus['provider']): VideoProviderRuntimeStatus => ({ provider, ready: false, running: false, detail: '在线演示不生成视频' });

// ---------------------------------------------------------------- folders

const folder = (name: string, isGit = true, hasPackageJson = true) => ({ name, path: `D:\\Projects\\${name}`, isGit, hasPackageJson });
const ROOTS = ['D:\\Projects', 'D:\\'];
const FOLDERS: Record<string, BrowseLocalFoldersResponse> = {
  'D:\\Projects': { currentDir: 'D:\\Projects', parentDir: 'D:\\', roots: ROOTS, entries: [folder('roomdesk'), folder('blog'), folder('recipes'), folder('notes', false, false)] },
  'D:\\': { currentDir: 'D:\\', parentDir: null, roots: ROOTS, entries: [{ name: 'Projects', path: 'D:\\Projects', isGit: false, hasPackageJson: false }] },
};
let copies = 1;
const worktrees: WorktreeEntry[] = [{ id: 'wt-main', path: DEMO_WORKSPACE_PATH, branch: 'main', head: '4ba4e2a', isMain: true, dirtyCount: CHANGES.length, added: ADDED, deleted: DELETED }];

// ---------------------------------------------------------------- commands

interface Terminal extends TerminalSessionSummary { output: string; listeners: Set<(event: TerminalStreamEvent) => void> }
const terminals = new Map<string, Terminal>();
const PROMPT = '\x1b[36mroomdesk\x1b[0m $ ';
let opened = 0;

function openTerminal(body: CreateTerminalBody = {}): Terminal {
  const id = `term-demo-${++opened}`;
  const hello = english()
    ? 'The demo runs no commands. These answers were recorded in the example project:'
    : '在线演示不运行命令。下面这几条的结果，是事先在示例项目里录好的：';
  const terminal: Terminal = {
    id, label: body.label || 'roomdesk', cwd: body.cwd || DEMO_WORKSPACE_PATH, workspaceId: body.workspaceId || DEMO_WORKSPACE_ID, status: 'running', exitCode: null,
    oscState: 'idle', createdAt: new Date().toISOString(), output: `\x1b[90m${hello}\x1b[0m\nnpm test · git status · git diff --stat · ls · cat README.md\n\n${PROMPT}`, listeners: new Set(),
  };
  terminals.set(id, terminal);
  if (body.initialCommand?.trim()) run(terminal, body.initialCommand);
  return terminal;
}

function emit(terminal: Terminal, event: TerminalStreamEvent): void {
  if (event.type === 'chunk' && event.data) terminal.output = (terminal.output + event.data).slice(-128_000);
  if (event.oscState) terminal.oscState = event.oscState;
  if (event.status) terminal.status = event.status;
  if (event.exitCode !== undefined) terminal.exitCode = event.exitCode;
  for (const listener of terminal.listeners) listener(event);
}

const paint = (text: string) => text.replace(/✔/g, '\x1b[32m✔\x1b[0m').replace(/✖/g, '\x1b[31m✖\x1b[0m');
const stat = () => CHANGES.map(file => ` ${file.path.padEnd(30)} | ${String(file.added + file.deleted).padStart(2)} \x1b[32m${'+'.repeat(file.added)}\x1b[31m${'-'.repeat(file.deleted)}\x1b[0m`);
function answer(command: string): string {
  if (/^npm (run )?test\b|^node --test/.test(command)) return `> roomdesk@1.0.0 test\n> node --test "tests/*-test.mjs"\n\n${paint(TEST_REPORT.replace(/\r\n/g, '\n').replace(/^\$[^\n]*\n/, '')).trimEnd()}`;
  if (/^git status/.test(command)) return ['On branch main', 'Changes not staged for commit:', ...CHANGES.map(file => `  \x1b[31mmodified:   ${file.path}\x1b[0m`)].join('\n');
  if (/^git diff --stat/.test(command)) return [...stat(), ` ${CHANGES.length} files changed, ${ADDED} insertions(+), ${DELETED} deletions(-)`].join('\n');
  if (/^git worktree/.test(command)) return worktrees.map(item => `${item.path}  ${item.head} [${item.branch}]`).join('\n');
  if (/^(ls|dir)\b/.test(command)) return [...new Set(Object.keys(FILES).map(path => path.includes('/') ? `\x1b[34m${path.split('/')[0]}/\x1b[0m` : path))].join('  ');
  const shown = /^cat (.+)$/.exec(command)?.[1].trim();
  if (shown && FILES[shown]) return FILES[shown].content.trimEnd();
  return `\x1b[90m${english() ? 'The demo has no recorded answer to this.' : '这一条没有录过。'}\x1b[0m`;
}

function run(terminal: Terminal, typed: string): void {
  const command = typed.trim();
  emit(terminal, { type: 'chunk', data: `${command}\n` });
  emit(terminal, { type: 'osc', oscState: 'working' });
  setTimeout(() => {
    emit(terminal, { type: 'chunk', data: `${answer(command)}\n${PROMPT}` });
    emit(terminal, { type: 'osc', oscState: 'idle' });
  }, 220);
}
openTerminal();

const shown = ({ listeners: _listeners, output: _output, ...summary }: Terminal): TerminalSessionSummary => summary;
const terminalOf = (req: MockRequest) => terminals.get(req.params.id ?? '');

// ---------------------------------------------------------------- notes for every model

const START = new Date().toISOString();
const notes = new Map<string, { soul: string; memory: string; updatedAt: string }>([
  ['global', { soul: '- 回答要短\n- 先写测试，再改代码\n', memory: '', updatedAt: START }],
  [DEMO_WORKSPACE_ID, { soul: '', memory: '- 测试命令是 npm test\n- 时段是半开区间：10:00 结束和 10:00 开始不算冲突\n- 不加第三方依赖\n', updatedAt: START }],
]);

// ---------------------------------------------------------------- who would work on a message

function routePreview(req: MockRequest): Response {
  const prompt = String((req.body as Partial<ChatRoutePreviewRequest> | undefined)?.prompt ?? '').toLowerCase();
  const design = /ui|design|css|ppt|slide|原型|视觉|设计|美化|界面/.test(prompt), paper = /paper|latex|citation|论文|文献|统计|综述/.test(prompt);
  const scene = design ? 'design' as const : paper ? 'academic' as const : 'general' as const;
  const skills = SKILLS.filter(skill => skill.scenes.includes(scene) && skill.category === (design ? 'design' : paper ? 'academic' : 'engineering')).slice(0, 2).map(skill => skill.id);
  const reason = design ? '说到了界面或版面' : paper ? '说到了论文或统计' : '一般的工程任务';
  return json({
    scene: {
      matched: design || paper, scene, displayName: design ? '界面和版面' : paper ? '论文和统计' : '一般任务', aliases: [], recommendedSkills: skills,
      profileId: design ? 'claudedesign' : paper ? 'astra-claude-science' : 'flagship-6lab',
      classification: { scene, confidence: design || paper ? 0.92 : 0.78, score: design || paper ? 0.92 : 0.78, matchedSignals: [], reason },
    },
    guard: { outcome: 'proceed', reason: '直接交给模型' }, recommendedSkills: skills,
  } satisfies ChatRoutePreviewResponse);
}

function teamPlan(req: MockRequest): Response {
  const prompt = String((req.body as Partial<FabelOrchestrateRequest> | undefined)?.prompt ?? '').trim();
  const lead = { model: 'claude-fable-5-2', label: 'Claude', effort: 'max' as const, role: 'lead' as const, responsibility: '把任务拆开，最后汇总' };
  const members = [
    { model: 'gpt-6.2-sol', label: 'Sol', effort: 'max' as const, role: 'writer' as const, responsibility: '写代码和测试' },
    { model: 'claude-opus-5-5', label: 'Opus', effort: 'max' as const, role: 'reviewer' as const, responsibility: '看另一家写的代码' },
  ];
  return json({
    source: 'heuristic', scene: 'general', orchestratorModel: lead.model, orchestratorEffort: 'max', recommendedSkills: ['workflow-planning'], kickoffContext: prompt,
    team: { leadModel: lead.model, leadLabel: lead.label, leadEffort: 'max', delegation: 'proactive', allowLeadWrite: false, requireAcceptanceReview: true, members: members.map(({ responsibility: _r, ...member }) => member) },
    plan: {
      summary: '先看清楚要改什么，再写，最后由另一家来看。这份分工是事先写好的示例。', scene: 'general', delegation: 'proactive', allowLeadWrite: false, requireAcceptanceReview: true, lead, members,
      steps: [
        { id: 'step-1', title: '看项目，定下怎么改', owner: 'Claude', mode: 'read', dependsOn: [], deliverable: '方案' },
        { id: 'step-2', title: '写代码和测试', owner: 'Sol', mode: 'edit', dependsOn: ['step-1'], deliverable: '改动和测试结果' },
        { id: 'step-3', title: '另一家看改动', owner: 'Opus', mode: 'verify', dependsOn: ['step-2'], deliverable: '接受或退回' },
      ],
      recommendedSkills: ['workflow-planning'],
    },
  } satisfies FabelOrchestrateResponse);
}

function search(req: MockRequest): Response {
  const words = (req.query.get('q') || '').trim().toLowerCase(), results: VaultSearchResultItem[] = [];
  for (const { record, messages } of listDemoChats()) {
    const said = messages.find(message => message.text.toLowerCase().includes(words));
    if (words && said) results.push({ kind: 'message', id: said.id, chatId: record.id, title: record.title, snippet: said.text.slice(0, 160), updatedAt: said.createdAt });
    else if (record.title.toLowerCase().includes(words)) results.push({ kind: 'chat', id: record.id, chatId: record.id, title: record.title, snippet: messages[0]?.text.slice(0, 160) ?? '', updatedAt: record.updatedAt });
  }
  for (const skill of SKILLS) if (`${skill.id} ${skill.title} ${skill.titleZh} ${skill.description} ${skill.tags.join(' ')}`.toLowerCase().includes(words)) {
    results.push({ kind: 'skill', id: skill.id, title: english() ? skill.title : skill.titleZh, snippet: skill.description });
  }
  return json({ results: results.slice(0, 24) });
}

export function install(): void {
  route('POST', '/api/chat-route/preview', routePreview);
  route('POST', '/api/fabel/orchestrate', teamPlan);
  route('GET', '/api/vault/search', search);

  route('GET', '/api/bots', () => json({ bots: BOTS, config: getDemoSettings().bots! } satisfies BotsStatusResponse));
  for (const action of ['deploy', 'stop', 'chat']) route('POST', `/api/bots/:id/${action}`, () => fail(409, NOT_HERE));
  route('GET', '/api/media/video/status', () => json({
    enabled: false, activeProvider: getDemoSettings().media?.video?.provider ?? 'builtin-ffmpeg',
    providers: { 'builtin-ffmpeg': video('builtin-ffmpeg'), minimax: video('minimax'), seedance: video('seedance'), flow: video('flow') },
  } satisfies VideoMediaStatusResponse));
  for (const action of ['start', 'stop']) route('POST', `/api/media/video/minimax/${action}`, () => fail(409, NOT_HERE));

  const isOn = (id: string) => !(getDemoSettings().builtinSkills?.disabledIds ?? []).includes(id);
  route('GET', '/api/skills/catalog', () => json({ version: 1, categories: [...new Set(SKILLS.map(skill => skill.category))], skills: SKILLS.map(skill => ({ ...skill, enabled: isOn(skill.id) })) } satisfies BuiltinSkillsCatalogResponse));
  route('GET', '/api/skills/catalog/:id', req => {
    const skill = SKILLS.find(item => item.id === req.params.id);
    if (!skill) return fail(404, '没有这个技能');
    return json({ skill: { ...skill, enabled: isOn(skill.id) }, enabled: isOn(skill.id), content: `# ${skill.titleZh}\n\n${skill.description}\n\n全文：https://github.com/Johnson-Durui/ApexCluster/blob/main/src/chat/skills/${skill.id}/SKILL.md` } satisfies BuiltinSkillDetailResponse);
  });

  // folders and copies of them
  route('GET', '/api/workspaces/browse', req => json(FOLDERS[req.query.get('dir') || 'D:\\Projects'] ?? FOLDERS['D:\\Projects']));
  route('POST', '/api/workspaces/grant', req => {
    const body = (req.body ?? {}) as { path?: string; label?: string }, path = String(body.path ?? '').trim().replace(/[\\/]+$/, '');
    if (!path) return fail(400, '没有写是哪个文件夹');
    const name = body.label?.trim() || path.split(/[\\/]/).pop() || 'project';
    const made = addDemoWorkspace({ id: `w-${name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 24) || 'project'}`, path, name, version: 1, active: true, grantedAt: new Date().toISOString() });
    return json({ workspace: { id: made.id, path: made.path, label: made.name } }, 201);
  });
  // The finished product of the example, not a port: a page may not look at what runs on the visitor's computer.
  route('GET', '/api/workspaces/ports', () => json({ ports: [{ port: 8123, url: new URL('demo-project/index.html', document.baseURI).href, pid: 41002, label: 'RoomDesk', kind: 'web' }] }));
  route('GET', '/api/workspaces/:id/worktrees', () => json({ supported: true, branch: 'main', rootPath: DEMO_WORKSPACE_PATH, worktrees }));
  route('POST', '/api/workspaces/:id/worktrees', req => {
    const body = (req.body ?? {}) as Partial<CreateWorktreeBody>, name = String(body.name ?? '').trim();
    if (!name) return fail(400, '给副本起个名字');
    const slug = name.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || 'copy';
    const copy: WorktreeEntry = { id: `wt-${slug}-${copies++}`, path: `D:\\Projects\\.apex-worktrees\\roomdesk\\${slug}`, branch: body.branch?.trim() || `apex/${slug}`, head: '4ba4e2a', isMain: false, dirtyCount: 0, added: 0, deleted: 0 };
    worktrees.push(copy);
    addDemoWorkspace({ id: `w-${copy.id}`, path: copy.path, name: `roomdesk · ${slug}`, version: 1, active: true, grantedAt: new Date().toISOString() });
    return json({ worktree: copy, setupImported: [] }, 201);
  });
  route('DELETE', '/api/workspaces/:id/worktrees/:copy', req => {
    const at = worktrees.findIndex(item => item.id === req.params.copy);
    if (at < 0) return fail(404, '没有这份副本');
    if (worktrees[at].isMain) return fail(400, '本来的文件夹不能从这里删');
    worktrees.splice(at, 1);
    removeDemoWorkspaceById(`w-${req.params.copy}`);
    return json({ removed: true });
  });
  route('GET', '/api/workspace-config/detect', () => json({ detected: [] } satisfies DetectWorkspaceConfigResponse));

  // what changed
  route('GET', '/api/workspaces/:id/git/status', req => json((req.params.id === DEMO_WORKSPACE_ID
    ? { isGitRepo: true, branch: 'main', ahead: 0, behind: 0, totalAdded: ADDED, totalDeleted: DELETED, files: CHANGES.map(({ path, status, added, deleted }) => ({ path, status: status as 'M', staged: false, added, deleted })) }
    : { isGitRepo: true, branch: 'main', ahead: 0, behind: 0, totalAdded: 0, totalDeleted: 0, files: [] }) satisfies GitStatusResponse));
  route('GET', '/api/workspaces/:id/git/diff', req => { const path = req.query.get('path'); return json({ files: req.params.id === DEMO_WORKSPACE_ID ? CHANGES.filter(file => !path || file.path === path) : [] }); });
  route('GET', '/api/workspaces/:id/files', req => {
    const dir = (req.query.get('dir') || '').replace(/^\/+|\/+$/g, ''), inside = dir ? `${dir}/` : '';
    const paths = Object.keys(FILES).filter(path => path.startsWith(inside)).map(path => path.slice(inside.length));
    const dirs = [...new Set(paths.filter(path => path.includes('/')).map(path => path.split('/')[0]))];
    return json({ dir, entries: [...dirs.map(name => ({ name, path: inside + name, type: 'dir' })), ...paths.filter(path => !path.includes('/')).map(name => ({ name, path: inside + name, type: 'file', size: new Blob([FILES[inside + name].content]).size }))] });
  });
  route('GET', '/api/workspaces/:id/files/read', req => {
    const path = req.query.get('path') || '', found = FILES[path];
    return found ? json({ path, content: found.content, truncated: false, language: found.language }) : fail(404, `没有这个文件：${path}`);
  });

  // commands
  route('GET', '/api/terminals', () => json({ terminals: [...terminals.values()].map(shown) }));
  route('POST', '/api/terminals', req => { const made = shown(openTerminal((req.body ?? {}) as CreateTerminalBody)); return json({ terminal: made, ...made }, 201); });
  route('GET', '/api/terminals/:id/snapshot', req => { const found = terminalOf(req); return found ? json({ ...shown(found), output: found.output }) : fail(404, '这个终端已经关了'); });
  route('POST', '/api/terminals/:id/input', req => {
    const found = terminalOf(req), data = String((req.body as { data?: string } | undefined)?.data ?? '');
    if (!found) return fail(404, '这个终端已经关了');
    if (data === '\x03') emit(found, { type: 'chunk', data: `^C\n${PROMPT}` });
    else if (data.trim()) run(found, data);
    return json({ ok: true });
  });
  route('POST', '/api/terminals/:id/stop', req => {
    const found = terminalOf(req);
    if (!found) return fail(404, '这个终端已经关了');
    emit(found, { type: 'exit', status: 'exited', exitCode: 0, oscState: 'idle' });
    return json({ stopped: true, ok: true });
  });
  route('DELETE', '/api/terminals/:id', req => { terminalOf(req)?.listeners.clear(); terminals.delete(req.params.id ?? ''); return json({ deleted: true, removed: true, ok: true }); });
  stream('/api/terminals/:id/stream', ctx => {
    const found = terminals.get(ctx.params.id ?? '');
    if (!found) { ctx.emit('exit', { type: 'exit', status: 'exited', exitCode: 0 }); ctx.close(); return; }
    ctx.emit('snapshot', { type: 'snapshot', data: found.output, oscState: found.oscState, status: found.status });
    const listener = (event: TerminalStreamEvent) => ctx.emit(event.type, event);
    found.listeners.add(listener);
    return () => { found.listeners.delete(listener); };
  });

  // notes for every model
  route('GET', '/api/memory', req => { const scope = req.query.get('workspaceId') || 'global'; return json({ scope, ...(notes.get(scope) ?? { soul: '', memory: '', updatedAt: null }) }); });
  route('PUT', '/api/memory', req => {
    const body = (req.body ?? {}) as { workspaceId?: string; soul?: string; memory?: string }, updatedAt = new Date().toISOString();
    notes.set(body.workspaceId?.trim() || 'global', { soul: String(body.soul ?? ''), memory: String(body.memory ?? ''), updatedAt });
    return json({ saved: true, updatedAt });
  });

  route('GET', '/api/telemetry/summary', () => {
    const chats = listDemoChats().map(({ record }) => record), running = new Set(['running', 'queued', 'waiting_children']);
    const at = (test: (status: string) => boolean) => chats.filter(chat => chat.tasks.some(task => test(task.status)));
    const waiting = at(status => status === 'waiting_user'), working = at(status => running.has(status)).filter(chat => !waiting.includes(chat));
    const lab = (id: string, name: string, models: string[], ready = true) => ({ id, name, provider: id, ready, mode: ready ? 'api' : 'offline', models });
    return json({
      labs: [
        lab('anthropic', 'Anthropic', ['claude-fable-5-2', 'claude-opus-5-5']), lab('openai', 'OpenAI', ['gpt-6.2-astra', 'gpt-6.2-sol']), lab('google', 'Google', ['gemini-4-carbon']),
        lab('xai', 'xAI', ['grok-4.7']), lab('deepseek', 'DeepSeek', ['deepseek-v4-pro']), lab('meta', 'Meta', ['muse-creative-v2'], false),
      ],
      attention: { needsYou: waiting.length, working: working.length, unread: 0, completed: chats.length - waiting.length - working.length },
      totals: {
        chats: chats.length, activeTasks: chats.flatMap(chat => chat.tasks).filter(task => running.has(task.status)).length,
        tokens: chats.reduce((sum, chat) => sum + (chat.apiUsage?.tokens ?? 0), 0), estimatedUsd: Number(chats.reduce((sum, chat) => sum + (chat.apiUsage?.usd ?? 0), 0).toFixed(4)),
      },
    });
  });
}
