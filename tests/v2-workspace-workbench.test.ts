import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createChatHttp, NativeDirectorySelector } from '../src/chat/http.js';
import { getDefaultBuiltinSkillsDir } from '../src/chat/extensions/index.js';
import { formatSharedMemoryContext } from '../src/chat/memory.js';
import { parsePosixListeners, parseWindowsNetstat } from '../src/chat/ports.js';
import { ChatRuntime } from '../src/chat/runtime.js';
import { ChatStore } from '../src/chat/store.js';
import { parseOsc7501Chunks, TerminalManager } from '../src/chat/terminal.js';
import type { ChatDriver, ChatRole } from '../src/chat/types.js';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { createApp } from '../src/server/app.js';
import { keepIdleOpen, makeHarness, tempDir } from './helpers.js';

function git(cwd: string, args: readonly string[]): void {
  const res = spawnSync('git', ['-c', 'user.name=tester', '-c', 'user.email=tester@local', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
}

async function setupServer() {
  const root = tempDir('apex-v2-http-');
  const legacy = makeHarness();
  const registry = new WorkspaceRegistry(path.join(root, 'work'));
  const picker = new NativeDirectorySelector(registry);
  const terminals = new TerminalManager(registry, root);
  const drivers = Object.fromEntries(
    (['claude', 'astra', 'sol', 'grok'] as ChatRole[]).map((role) => [
      role,
      {
        capability: { role, available: true, isolationVerified: true, model: `${role}-test` },
        invoke: async () => ({ text: 'ok', exitConfirmed: true }),
      },
    ]),
  ) as Record<ChatRole, ChatDriver>;
  const runtime = new ChatRuntime({
    store: new ChatStore(root),
    drivers,
    builtinSkillsDir: getDefaultBuiltinSkillsDir(),
    requireCostConfirmation: false,
    workspace: {
      definitions: [],
      assertWorkspace: (id, version) => registry.assert(id, version),
      call: async () => { throw new Error('unused'); },
    },
  });

  let handler: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>;
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  keepIdleOpen(server);
  const port = (server.address() as { port: number }).port;
  legacy.config.port = port;
  const token = randomUUID();
  handler = createApp({
    config: legacy.config,
    orchestrator: legacy.orch,
    bus: legacy.bus,
    token,
    staticDir: path.join(root, 'static'),
    chatHttp: createChatHttp({
      runtime,
      registry,
      picker,
      terminals,
      bridgeToken: randomUUID(),
      port,
      dataRoot: root,
    }),
  });
  const base = `http://127.0.0.1:${port}`;
  const request = (url: string, method = 'GET', body?: unknown, extraHeaders: Record<string, string> = {}) =>
    fetch(`${base}${url}`, {
      method,
      headers: {
        ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-workbench-token': token } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  return {
    root,
    base,
    token,
    registry,
    terminals,
    runtime,
    request,
    close: async () => {
      await terminals.dispose();
      await runtime.shutdown();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function makeTempGitRepo(parentRoot: string, name = 'sample-repo'): string {
  const repoDir = path.join(parentRoot, name);
  mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }, null, 2));
  writeFileSync(path.join(repoDir, 'src', 'index.ts'), 'export const greet = () => "hello";\n');
  writeFileSync(path.join(repoDir, '.env'), 'SECRET_VAL=do-not-expose\n');
  writeFileSync(
    path.join(repoDir, 'orca.yaml'),
    'setup: npm ci\nscripts:\n  dev: npm run dev\n  test: npm test\ninclude:\n  - config.local.txt\nsharedDirectories:\n  - .cache\ndefaultTabs:\n  - terminal\n  - diff\n',
  );
  writeFileSync(path.join(repoDir, 'config.local.txt'), 'local-setting=1\n');
  writeFileSync(path.join(repoDir, 'AGENTS.md'), '# Sample Agents Guide\n');
  mkdirSync(path.join(repoDir, '.devcontainer'), { recursive: true });
  writeFileSync(path.join(repoDir, '.devcontainer', 'devcontainer.json'), JSON.stringify({ postCreateCommand: 'npm ci' }));
  git(repoDir, ['init']);
  git(repoDir, ['add', 'package.json', 'src/index.ts', 'orca.yaml', 'AGENTS.md', '.devcontainer/devcontainer.json']);
  git(repoDir, ['commit', '-m', 'initial commit']);
  return repoDir;
}

test('V2 browser folder browse/grant, config detection, and git worktree lifecycle', async () => {
  const s = await setupServer();
  try {
    const repoDir = makeTempGitRepo(s.root);
    // Reject mutating grant without workbench token
    const noToken = await s.request('/api/workspaces/grant', 'POST', { path: repoDir }, { 'x-workbench-token': '' });
    assert.equal(noToken.status, 403);

    // A typing error in the path is answered in words, not with the error of the system
    const typo = await s.request('/api/workspaces/grant', 'POST', { path: path.join(s.root, 'smaple-repo') });
    assert.match(await typo.text(), /没有这个文件夹：/);

    // Browse parent folder and see git/package/orca.yaml badges
    const browseRes = await s.request(`/api/workspaces/browse?dir=${encodeURIComponent(s.root)}`);
    assert.equal(browseRes.status, 200);
    const browse = await browseRes.json() as { currentDir: string; roots: string[]; entries: Array<{ name: string; isGit: boolean; hasPackageJson: boolean; detectedConfig?: string }> };
    assert.ok(browse.roots.length >= 1);
    const found = browse.entries.find((e) => e.name === 'sample-repo');
    assert.ok(found);
    assert.equal(found.isGit, true);
    assert.equal(found.hasPackageJson, true);
    assert.equal(found.detectedConfig, 'orca.yaml');

    // Grant workspace from browser picker
    const grantRes = await s.request('/api/workspaces/grant', 'POST', { path: repoDir, label: 'Sample Repo' });
    assert.equal(grantRes.status, 200);
    const { workspace } = await grantRes.json() as { workspace: { id: string; path: string; label: string } };
    assert.ok(workspace.id.startsWith('w-'));
    assert.equal(workspace.label, 'Sample Repo');

    // Detect orca.yaml, AGENTS.md, devcontainer.json
    const detectRes = await s.request(`/api/workspace-config/detect?workspaceId=${encodeURIComponent(workspace.id)}`);
    assert.equal(detectRes.status, 200);
    const detected = (await detectRes.json() as { detected: Array<{ kind: string; scripts: Record<string, string>; include: string[] }> }).detected;
    const orcaCfg = detected.find((d) => d.kind === 'orca.yaml');
    assert.ok(orcaCfg);
    assert.equal(orcaCfg.scripts.setup, 'npm ci');
    assert.equal(orcaCfg.scripts.dev, 'npm run dev');
    assert.deepEqual(orcaCfg.include, ['config.local.txt']);
    assert.ok(detected.some((d) => d.kind === 'agents.md'));
    assert.ok(detected.some((d) => d.kind === 'devcontainer'));

    // List initial worktrees
    const list1 = await (await s.request(`/api/workspaces/${workspace.id}/worktrees`)).json() as { supported: boolean; worktrees: Array<{ id: string; isMain: boolean }> };
    assert.equal(list1.supported, true);
    assert.equal(list1.worktrees.length, 1);
    assert.equal(list1.worktrees[0]!.isMain, true);

    // Create isolated worktree + verify include file copied & workspace auto-authorized
    const createRes = await s.request(`/api/workspaces/${workspace.id}/worktrees`, 'POST', { name: 'feat-ui', branch: 'feat/ui-upgrade' });
    assert.equal(createRes.status, 201);
    const created = await createRes.json() as { worktree: { id: string; path: string; branch: string; isMain: boolean; workspaceId?: string }; setupImported: string[] };
    assert.equal(created.worktree.branch, 'feat/ui-upgrade');
    assert.equal(created.worktree.isMain, false);
    assert.deepEqual(created.setupImported, ['config.local.txt']);
    assert.equal(existsSync(path.join(created.worktree.path, 'config.local.txt')), true);
    assert.ok(created.worktree.workspaceId);

    // Refuse removing main worktree
    const delMain = await s.request(`/api/workspaces/${workspace.id}/worktrees/main`, 'DELETE', {});
    assert.equal(delMain.status, 400);

    // Remove created non-main worktree
    const delRes = await s.request(`/api/workspaces/${workspace.id}/worktrees/${created.worktree.id}`, 'DELETE', { force: true });
    assert.equal(delRes.status, 200);
    const list2 = await (await s.request(`/api/workspaces/${workspace.id}/worktrees`)).json() as { worktrees: unknown[] };
    assert.equal(list2.worktrees.length, 1);
  } finally {
    await s.close();
  }
});

test('V2 git status, diff parsing, safe file explorer, and review-notes dispatch', async () => {
  const s = await setupServer();
  try {
    const repoDir = makeTempGitRepo(s.root, 'diff-repo');
    writeFileSync(path.join(repoDir, 'src', 'index.ts'), 'export const greet = (n: string) => `hi ${n}`;\nexport const v = 2;\n');
    writeFileSync(path.join(repoDir, 'src', 'new-file.ts'), 'export const added = true;\n');

    const { workspace } = await (await s.request('/api/workspaces/grant', 'POST', { path: repoDir })).json() as { workspace: { id: string } };

    // Git status
    const statusRes = await s.request(`/api/workspaces/${workspace.id}/git/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json() as { isGitRepo: boolean; totalAdded: number; files: Array<{ path: string; status: string }> };
    assert.equal(status.isGitRepo, true);
    assert.ok(status.totalAdded >= 2);
    assert.ok(status.files.some((f) => f.path === 'src/index.ts' && f.status === 'M'));
    assert.ok(status.files.some((f) => f.path === 'src/new-file.ts' && f.status === '?'));
    assert.equal(status.files.some((f) => f.path === '.env'), false);

    // Git diff (modified + untracked)
    const diffRes = await s.request(`/api/workspaces/${workspace.id}/git/diff`);
    assert.equal(diffRes.status, 200);
    const diff = await diffRes.json() as { files: Array<{ path: string; language: string; hunks: Array<{ lines: Array<{ type: string; content: string }> }> }> };
    const mod = diff.files.find((f) => f.path === 'src/index.ts');
    assert.ok(mod);
    assert.equal(mod.language, 'typescript');
    assert.ok(mod.hunks.some((h) => h.lines.some((l) => l.type === 'add' && l.content.includes('export const v = 2'))));
    assert.ok(diff.files.some((f) => f.path === 'src/new-file.ts'));
    assert.equal(diff.files.some((f) => f.path === '.env'), false);

    // Safe directory listing & file read (blocks .env and traversal)
    const filesRes = await s.request(`/api/workspaces/${workspace.id}/files?dir=src`);
    assert.equal(filesRes.status, 200);
    const listed = await filesRes.json() as { entries: Array<{ name: string; path: string }> };
    assert.ok(listed.entries.some((e) => e.path === 'src/index.ts'));

    const readOk = await s.request(`/api/workspaces/${workspace.id}/files/read?path=src/index.ts`);
    assert.equal(readOk.status, 200);
    const readData = await readOk.json() as { content: string; language: string; truncated: boolean };
    assert.equal(readData.language, 'typescript');
    assert.equal(readData.truncated, false);
    assert.ok(readData.content.includes('export const v = 2'));

    assert.equal((await s.request(`/api/workspaces/${workspace.id}/files/read?path=.env`)).status, 400);
    assert.equal((await s.request(`/api/workspaces/${workspace.id}/files/read?path=../escape.txt`)).status, 400);

    // Review-notes dispatch
    const dispatchRes = await s.request(`/api/workspaces/${workspace.id}/review-notes/dispatch`, 'POST', {
      mode: 'critique',
      targetLab: 'anthropic',
      notes: [{ file: 'src/index.ts', startLine: 1, endLine: 2, comment: 'Check empty name edge case', codeSnippet: 'export const greet = (n: string) => `hi ${n}`;' }],
    });
    assert.equal(dispatchRes.status, 200);
    const dispatched = await dispatchRes.json() as { prompt: string; targetLab: string; noteCount: number };
    assert.equal(dispatched.noteCount, 1);
    assert.equal(dispatched.targetLab, 'anthropic');
    assert.ok(dispatched.prompt.includes('Cross-Lab Code Critique'));
    assert.ok(dispatched.prompt.includes('src/index.ts:1-2'));

    // Non-git directory gracefully returns isGitRepo: false
    const nonGit = path.join(s.root, 'plain-dir');
    mkdirSync(nonGit, { recursive: true });
    const { workspace: plainWs } = await (await s.request('/api/workspaces/grant', 'POST', { path: nonGit })).json() as { workspace: { id: string } };
    const plainStatus = await (await s.request(`/api/workspaces/${plainWs.id}/git/status`)).json() as { isGitRepo: boolean };
    assert.equal(plainStatus.isGitRepo, false);
    const plainDiff = await (await s.request(`/api/workspaces/${plainWs.id}/git/diff`)).json() as { files: unknown[] };
    assert.deepEqual(plainDiff.files, []);
  } finally {
    await s.close();
  }
});

test('V2 port discovery parsers and endpoint shape', async () => {
  const winParsed = parseWindowsNetstat([
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       4321',
    '  TCP    0.0.0.0:18782          0.0.0.0:0              LISTENING       9999',
    '  TCP    127.0.0.1:5170         0.0.0.0:0              ESTABLISHED     1111',
  ].join('\r\n'));
  assert.equal(winParsed.get(5173), 4321);
  assert.equal(winParsed.get(18782), 9999);
  assert.equal(winParsed.has(5170), false);

  const posixParsed = parsePosixListeners('LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=777,fd=19))');
  assert.equal(posixParsed.get(3000), 777);

  const s = await setupServer();
  try {
    const res = await s.request('/api/workspaces/ports');
    assert.equal(res.status, 200);
    const data = await res.json() as { ports: Array<{ port: number; url: string; kind: string }> };
    assert.ok(Array.isArray(data.ports));
  } finally {
    await s.close();
  }
});

test('V2 interactive terminal lifecycle, OSC 7501 parsing, SSE streaming, and env scrubbing', { timeout: 90_000 }, async () => {
  const parsed = parseOsc7501Chunks('hello \x1b]7501;working;running unit tests\x07world\x1b]7501;{"state":"needs-you","message":"confirm deploy"}\x1b\\!');
  assert.equal(parsed.cleanText, 'hello world!');
  assert.equal(parsed.statuses.length, 2);
  assert.equal(parsed.statuses[0]!.state, 'working');
  assert.equal(parsed.statuses[0]!.message, 'running unit tests');
  assert.equal(parsed.statuses[1]!.state, 'needs-you');
  assert.equal(parsed.statuses[1]!.message, 'confirm deploy');

  const s = await setupServer();
  const prevSecret = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'secret-test-value-never-leak';
  try {
    const createRes = await s.request('/api/terminals', 'POST', { label: 'Unit Term' });
    assert.equal(createRes.status, 201);
    const { terminal } = await createRes.json() as { terminal: { id: string; status: string } };
    assert.equal(terminal.status, 'running');

    // Verify listing
    const listRes = await (await s.request('/api/terminals')).json() as { terminals: Array<{ id: string }> };
    assert.ok(listRes.terminals.some((t) => t.id === terminal.id));

    // Send echo + check API key is scrubbed
    const marker = `APEX_TERM_OK_${randomUUID().slice(0, 6)}`;
    const cmd = process.platform === 'win32'
      ? `[Console]::WriteLine("${marker} KEY=$($env:OPENAI_API_KEY)")\r\n`
      : `echo "${marker} KEY=$OPENAI_API_KEY"\n`;
    const inputRes = await s.request(`/api/terminals/${terminal.id}/input`, 'POST', { data: cmd });
    assert.equal(inputRes.status, 200);

    // Poll snapshot up to 60s for output (Windows PowerShell cold startup on CI runners)
    let output = '';
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const snap = await (await s.request(`/api/terminals/${terminal.id}/snapshot`)).json() as { output: string };
      output = snap.output;
      if (output.includes(marker)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(output.includes(marker), `expected marker in terminal output, got: ${output}`);
    assert.equal(output.includes('secret-test-value-never-leak'), false);

    // Verify SSE stream opens and emits initial snapshot event
    const ac = new AbortController();
    const sseRes = await fetch(`${s.base}/api/terminals/${terminal.id}/stream`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const first = await reader.read();
    const chunkText = Buffer.from(first.value ?? []).toString('utf8');
    ac.abort();
    assert.ok(chunkText.includes('event: snapshot'));

    // Stop and delete terminal
    const stopRes = await s.request(`/api/terminals/${terminal.id}/stop`, 'POST', {});
    assert.equal(stopRes.status, 200);
    const delRes = await s.request(`/api/terminals/${terminal.id}`, 'DELETE', {});
    assert.equal(delRes.status, 200);
    const afterList = await (await s.request('/api/terminals')).json() as { terminals: unknown[] };
    assert.equal(afterList.terminals.length, 0);
  } finally {
    if (prevSecret === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevSecret;
    await s.close();
  }
});

test('V2 shared SOUL/MEMORY persistence, Session Vault search, and 6-Lab telemetry HUD', async () => {
  const s = await setupServer();
  try {
    // Memory GET empty -> PUT -> GET -> context formatter
    const mem0 = await (await s.request('/api/memory')).json() as { scope: string; soul: string; memory: string; updatedAt: string | null };
    assert.equal(mem0.scope, 'global');
    assert.equal(mem0.updatedAt, null);

    const saveRes = await s.request('/api/memory', 'PUT', {
      soul: 'Be concise, evidence-driven, and verify builds.',
      memory: 'Project uses Vite 7 + React 19 + Node 24.',
    });
    assert.equal(saveRes.status, 200);
    const mem1 = await (await s.request('/api/memory')).json() as { soul: string; memory: string; updatedAt: string | null };
    assert.ok(mem1.updatedAt);
    assert.equal(mem1.soul, 'Be concise, evidence-driven, and verify builds.');
    const formatted = formatSharedMemoryContext(s.root);
    assert.ok(formatted?.includes('SOUL.md'));
    assert.ok(formatted?.includes('Vite 7'));

    // Create a chat with a searchable title & message
    const chat = s.runtime.create({ title: 'Quantum Scheduler Refactor' });
    s.runtime.store.appendMessage(chat, { role: 'user', text: 'Optimize worktree diff latency under 40ms' });

    // Vault search finds chat, message, and built-in skills
    const qChat = await (await s.request('/api/vault/search?q=Quantum')).json() as { results: Array<{ kind: string; chatId?: string }> };
    assert.ok(qChat.results.some((r) => r.kind === 'chat' && r.chatId === chat.id));

    const qMsg = await (await s.request('/api/vault/search?q=worktree%20diff%20latency')).json() as { results: Array<{ kind: string; chatId?: string }> };
    assert.ok(qMsg.results.some((r) => r.kind === 'message' && r.chatId === chat.id));

    const qSkill = await (await s.request('/api/vault/search?q=frontend-design')).json() as { results: Array<{ kind: string; id: string }> };
    assert.ok(qSkill.results.some((r) => r.kind === 'skill' && r.id === 'frontend-design'));

    // Telemetry summary returns all 6 frontier labs + attention + totals
    const telRes = await s.request('/api/telemetry/summary');
    assert.equal(telRes.status, 200);
    const tel = await telRes.json() as {
      labs: Array<{ id: string; ready: boolean; mode: string }>;
      attention: { needsYou: number; working: number; unread: number; completed: number };
      totals: { chats: number; activeTasks: number; tokens: number; estimatedUsd: number };
    };
    assert.equal(tel.labs.length, 6);
    assert.deepEqual(tel.labs.map((l) => l.id), ['anthropic', 'openai', 'google', 'xai', 'deepseek', 'meta']);
    assert.equal(tel.totals.chats, 1);
  } finally {
    await s.close();
  }
});
