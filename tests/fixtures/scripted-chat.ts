import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { ProjectOutputStore } from '../../src/artifacts/project-output.js';
import { createApiChatBinding } from '../../src/chat/api-driver.js';
import { createProductionChatRuntime } from '../../src/chat/bootstrap.js';
import { fillSeats } from '../../src/chat/default-team.js';
import { WorkspaceGateway } from '../../src/chat/gateway.js';
import { createChatHttp, NativeDirectorySelector } from '../../src/chat/http.js';
import { loadRoster } from '../../src/chat/roster.js';
import type { CommandRunner } from '../../src/chat/runner-contract.js';
import { ChatStore } from '../../src/chat/store.js';
import type { AgentTask, ChatDriver, ChatRecord, ChatRole, DriverInput, ExecutionReviewOutcome } from '../../src/chat/types.js';
import { WorkspaceRegistry } from '../../src/chat/workspace.js';
import { loadModelRegistry } from '../../src/providers/registry.js';
import { ScriptedProvider, type ProviderScript, type ScriptedTurn } from '../../src/providers/scripted.js';
import type { ProviderEvent } from '../../src/providers/types.js';
import { createApp } from '../../src/server/app.js';
import { keepIdleOpen, makeHarness, tempDir } from '../helpers.js';

const models = loadModelRegistry('config');
const roster = loadRoster('config/roster.json', models);
const usage: ProviderEvent = { type: 'usage', input: 100, cachedInput: 0, output: 20 };

export type Call = [name: string, args: unknown];
export const say = (text: string): ProviderEvent[] => [{ type: 'text', delta: text }, usage, { type: 'end', reason: 'stop' }];
export const use = (...calls: Call[]): ProviderEvent[] => [
  usage, ...calls.map(([name, args], index) => ({ type: 'tool_call' as const, callId: `call-${index}`, name, args })),
  { type: 'end', reason: 'tool_calls' },
];

/** What came back for one call. data is the text read as JSON, where it is JSON. */
export interface Reply { text: string; isError: boolean; data: any }
/** The request a model is answering right now, with its instructions: after a wait these are new. */
export interface Scene { turn: ScriptedTurn }
/**
 * A model as a conversation. It yields calls and gets their results; a yielded or returned string is what it says to end.
 * A wait closes its window, so the results after a wait are empty and the news is in scene.turn.init.system.
 */
export type Play<Result = string | void> = Generator<Call | Call[] | string, Result, Reply[]>;

/** Gives every task its own run of the part written for its model. */
export function cast(parts: Record<string, (scene: Scene) => Play>): ProviderScript {
  const running = new Map<string, { scene: Scene; play: Play }>();
  return turn => {
    const model = turn.init.model.id;
    let current = running.get(turn.init.cacheKey);
    const first = !current;
    if (!current) {
      const part = parts[model];
      assert.ok(part, `nobody plays ${model}`);
      const scene = { turn };
      current = { scene, play: part(scene) };
      running.set(turn.init.cacheKey, current);
    }
    current.scene.turn = turn;
    const step = first ? current.play.next() : current.play.next((turn.input.toolResults ?? []).map(item => {
      let data: unknown;
      try { data = JSON.parse(item.text); } catch { /* Not every answer is JSON. */ }
      return { text: item.text, isError: item.isError === true, data };
    }));
    if (step.done && step.value === undefined) throw new Error(`${model} was asked again after its part had ended`);
    if (typeof step.value === 'string') return say(step.value);
    return use(...(Array.isArray(step.value![0]) ? step.value as Call[] : [step.value as Call]));
  };
}

/** Reads a stored result page by page. */
export function* readWhole(ref: string): Play<string> {
  let text = '';
  for (let offset: number | null = 0; offset !== null;) {
    const [page]: Reply[] = yield ['result_read', { ref, offset }];
    const head = /^\[程序分页 offset=\d+ next=(\d+|null)\]\n/.exec(page!.text);
    assert.ok(head, page!.text);
    text += page!.text.slice(head[0].length);
    offset = head[1] === 'null' ? null : Number(head[1]);
  }
  return text;
}

/** An independent check as the rules ask for it: read everything, write a report, give a verdict. */
export function* checkWork(outcome: ExecutionReviewOutcome, before?: () => Play<void>): Play {
  if (before) yield* before();
  const [overview] = yield ['execution_read', {}];
  const { contractHash, evidenceHash, viewRef, workStepIds } = overview!.data as { contractHash: string; evidenceHash: string; viewRef: string; workStepIds: string[] };
  const view = JSON.parse(yield* readWhole(viewRef)) as { requiredRefs: { ref: string; kind: string }[] };
  for (const ref of new Set(view.requiredRefs.filter(item => !item.kind.endsWith('file')).map(item => item.ref))) yield* readWhole(ref);
  const [report] = yield ['artifact_publish', { name: 'check.md', text: `结论：${outcome}`, kind: 'report' }];
  const [verdict] = yield ['execution_submit_review', {
    contractHash, evidenceHash, outcome, reportArtifactId: report!.data.id, stepVerdicts: workStepIds.map(stepId => ({ stepId, outcome })),
  }];
  if (!verdict!.data.accepted) yield ['task_fail', { reason: verdict!.text.slice(0, 1_000) }];
  yield ['task_complete', { result: `检查结论：${outcome}` }];
}

/** Sends the work to another seat, waits, reads the report and adopts it. */
export function* askForCheck(role: string, scene: Scene, ...alongside: Call[]): Play<void> {
  const [sent] = yield [['agent_submit', { role, mode: 'verify', purpose: 'execution_review', goal: '独立检查这次改动' }], ...alongside];
  assert.ok(Array.isArray(sent!.data), sent!.text);
  const taskId = sent!.data[0].taskId as string;
  yield ['task_collect', { taskIds: [taskId], wait: true }];
  assert.equal(scene.turn.turn, 1);
  const [collected] = yield ['task_collect', { taskIds: [taskId] }];
  yield ['task_disposition', { taskId, disposition: 'adopted' }];
  const [overview] = yield ['execution_read', {}];
  const report = overview!.data.attempt?.reportRef as string | undefined;
  assert.ok(report, collected!.text);
  yield* readWhole(report);
}

/** One model that writes the code itself, with nobody else in the team. */
export const builder = { leadModel: 'gpt-6.2-sol', delegation: 'none', members: [], allowLeadWrite: true };
/** The same model with somebody who can check its work. */
export const builderAndChecker = { leadModel: 'gpt-6.2-sol', delegation: 'explicit', members: [{ model: 'gpt-6.2-astra', role: 'reviewer' }], allowLeadWrite: true };

export interface BenchParts { registry: WorkspaceRegistry; workspaceId: string; project: string }
export interface BenchOptions {
  setup?: (parts: BenchParts) => void;
  runner?: CommandRunner;
  /** Models nobody can reach, as if their key were missing. */
  offline?: string[];
  /** Take the shipped team as the server does at its start: with models that can be reached. */
  fillSeats?: boolean;
}

/** A real project folder, the real file tools and a lead or builder whose model or command-line agent follows a script. */
export function bench(t: TestContext, agent: ProviderScript | { cli: (input: DriverInput) => Promise<void> }, options: BenchOptions = {}) {
  const base = tempDir('dmw-scripted-chat-');
  const project = path.join(base, 'project');
  mkdirSync(path.join(project, 'src'), { recursive: true });
  writeFileSync(path.join(project, 'README.md'), '# Demo\n');
  writeFileSync(path.join(project, '.env'), 'TOKEN=never-shown\n');
  writeFileSync(path.join(project, 'src', 'index.ts'), 'export const answer = 41;\n');
  const registry = new WorkspaceRegistry(path.join(base, 'work'));
  const workspaceId = registry.grantLocalDirectory(project).id;
  options.setup?.({ registry, workspaceId, project });
  const store = new ChatStore(base);
  const common = { store, workspace: new WorkspaceGateway(registry, options.runner), projectOutputs: new ProjectOutputStore(registry), handoffMs: 5 };
  const team = (script: ProviderScript) => {
    const api = createApiChatBinding(roster, models, null, { offline: true, providerFor: model => {
      if (options.offline?.includes(model.id)) throw new Error('no key for this model');
      return new ScriptedProvider(script, model.protocol);
    } });
    return options.fillSeats ? fillSeats(api) : api;
  };
  const runtime = createProductionChatRuntime(typeof agent === 'function'
    ? { ...common, drivers: {}, api: team(agent) }
    : { ...common, drivers: Object.fromEntries((['claude', 'astra', 'sol', 'grok'] as const).map(role => [role, {
      capability: { role, available: true, isolationVerified: true },
      invoke: async input => { await agent.cli(input); return { text: '', exitConfirmed: true }; },
    } satisfies ChatDriver])) as Record<ChatRole, ChatDriver> });
  t.after(() => runtime.shutdown());
  const read = (file: string) => readFileSync(path.join(project, file), 'utf8');
  return { base, project, registry, workspaceId, store, runtime, read };
}

/** Puts the bench behind the real HTTP server and talks to it like the page does. */
export async function serve(t: TestContext, fx: ReturnType<typeof bench>) {
  const { config, orch, bus } = makeHarness(); const token = randomUUID();
  let handler: ReturnType<typeof createApp>;
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  keepIdleOpen(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address() as { port: number };
  handler = createApp({ config: { ...config, port }, orchestrator: orch, bus, token, staticDir: path.join(fx.base, 'static'),
    chatHttp: createChatHttp({ runtime: fx.runtime, registry: fx.registry, picker: new NativeDirectorySelector(fx.registry), bridgeToken: randomUUID(), port, dataRoot: fx.base }) });
  return async <Result>(route: string, body?: unknown): Promise<Result> => {
    const answer = await fetch(`http://127.0.0.1:${port}${route}`, body === undefined ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json', 'x-workbench-token': token }, body: JSON.stringify(body) });
    assert.ok(answer.ok, `${route}: ${answer.status} ${answer.ok ? '' : await answer.text()}`);
    return await answer.json() as Result;
  };
}

export async function ask(fx: ReturnType<typeof bench>, team?: unknown): Promise<{ chat: ChatRecord; lead: AgentTask; answer?: string }> {
  const chat = fx.runtime.create({ workspaceId: fx.workspaceId, ...(team ? { team } : {}) });
  fx.runtime.send(chat.id, { text: '看看这个项目', clientMessageId: 'first' });
  await fx.runtime.idle();
  const now = fx.runtime.get(chat.id);
  return { chat: now, lead: now.tasks[0]!, answer: fx.store.messages(chat.id).items.filter(message => message.role === 'assistant').at(-1)?.text };
}
