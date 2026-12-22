import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { createApiChatBinding } from '../../src/chat/api-driver.js';
import { WorkspaceGateway } from '../../src/chat/gateway.js';
import { loadRoster } from '../../src/chat/roster.js';
import { ChatRuntime } from '../../src/chat/runtime.js';
import { ChatStore } from '../../src/chat/store.js';
import type { AgentTask, ChatDriver, ChatRecord, ChatRole, DriverInput } from '../../src/chat/types.js';
import { WorkspaceRegistry } from '../../src/chat/workspace.js';
import { loadModelRegistry } from '../../src/providers/registry.js';
import { ScriptedProvider, type ProviderScript } from '../../src/providers/scripted.js';
import type { ProviderEvent } from '../../src/providers/types.js';
import { tempDir } from '../helpers.js';

const models = loadModelRegistry('config');
const roster = loadRoster('config/roster.json', models);
const usage: ProviderEvent = { type: 'usage', input: 100, cachedInput: 0, output: 20 };

export type Call = [name: string, args: unknown];
export const say = (text: string): ProviderEvent[] => [{ type: 'text', delta: text }, usage, { type: 'end', reason: 'stop' }];
export const use = (...calls: Call[]): ProviderEvent[] => [
  usage, ...calls.map(([name, args], index) => ({ type: 'tool_call' as const, callId: `call-${index}`, name, args })),
  { type: 'end', reason: 'tool_calls' },
];

/** One model that writes the code itself, with nobody else in the team. */
export const builder = { leadModel: 'gpt-6.2-sol', delegation: 'none', members: [], allowLeadWrite: true };

export interface BenchParts { registry: WorkspaceRegistry; workspaceId: string; project: string }

/** A real project folder, the real file tools and a lead or builder whose model or command-line agent follows a script. */
export function bench(t: TestContext, agent: ProviderScript | { cli: (input: DriverInput) => Promise<void> }, setup?: (parts: BenchParts) => void) {
  const base = tempDir('dmw-scripted-chat-');
  const project = path.join(base, 'project');
  mkdirSync(path.join(project, 'src'), { recursive: true });
  writeFileSync(path.join(project, 'README.md'), '# Demo\n');
  writeFileSync(path.join(project, '.env'), 'TOKEN=never-shown\n');
  writeFileSync(path.join(project, 'src', 'index.ts'), 'export const answer = 41;\n');
  const registry = new WorkspaceRegistry(path.join(base, 'work'));
  const workspaceId = registry.grantLocalDirectory(project).id;
  setup?.({ registry, workspaceId, project });
  const store = new ChatStore(base);
  const workspace = new WorkspaceGateway(registry);
  const runtime = new ChatRuntime(typeof agent === 'function'
    ? { store, drivers: {}, workspace, handoffMs: 5, api: createApiChatBinding(roster, models, null, { offline: true, providerFor: model => new ScriptedProvider(agent, model.protocol) }) }
    : { store, workspace, handoffMs: 5, drivers: Object.fromEntries((['claude', 'astra', 'sol', 'grok'] as const).map(role => [role, {
      capability: { role, available: true, isolationVerified: true },
      invoke: async input => { await agent.cli(input); return { text: '', exitConfirmed: true }; },
    } satisfies ChatDriver])) as Record<ChatRole, ChatDriver> });
  t.after(() => runtime.shutdown());
  const read = (file: string) => readFileSync(path.join(project, file), 'utf8');
  return { base, project, registry, workspaceId, store, runtime, read };
}

export async function ask(fx: ReturnType<typeof bench>, team?: unknown): Promise<{ chat: ChatRecord; lead: AgentTask }> {
  const chat = fx.runtime.create({ workspaceId: fx.workspaceId, ...(team ? { team } : {}) });
  fx.runtime.send(chat.id, { text: '看看这个项目', clientMessageId: 'first' });
  await fx.runtime.idle();
  return { chat: fx.runtime.get(chat.id), lead: fx.runtime.get(chat.id).tasks[0]! };
}
