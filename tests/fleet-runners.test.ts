import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiChatBinding } from '../src/chat/api-driver.js';
import { loadRoster, type ApiChatBinding } from '../src/chat/roster.js';
import { defaultConfig } from '../src/config.js';
import type { RunnerInfo, StepRequest } from '../src/fleet/contracts.js';
import { quietStep, stepOutputJsonSchema } from '../src/fleet/output.js';
import { ApiRunner } from '../src/fleet/runners/api.js';
import { ClaudeCodeRunner, ClaudeStream } from '../src/fleet/runners/claude-code.js';
import { codexArgs, CodexRunner } from '../src/fleet/runners/codex.js';
import { createRunners, suggestProfile } from '../src/fleet/runners/index.js';
import { ScriptedRunner } from '../src/fleet/runners/scripted.js';
import type { Seat } from '../src/fleet/types.js';
import { loadModelRegistry } from '../src/providers/registry.js';
import { ScriptedProvider, type ProviderScript, type ScriptedTurn } from '../src/providers/scripted.js';
import type { ProviderEvent } from '../src/providers/types.js';
import { tempDir } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const configDir = path.join(here, '..', 'config');
const registry = loadModelRegistry(configDir);
const roster = loadRoster(path.join(configDir, 'roster.json'), registry);
const fake = (name: string) => ({ command: process.execPath, args: [path.join(here, 'fixtures', 'fleet', name)] });

const HAIKU: Seat = { runner: 'api', model: 'claude-haiku-5-5', effort: 'low', family: 'anthropic' };
const OPUS: Seat = { runner: 'claude-code', model: 'claude-opus-5-5', effort: 'high', family: 'anthropic' };
const SOL: Seat = { runner: 'codex', model: 'gpt-6.2-sol', effort: 'medium', family: 'openai' };

function step(over: Partial<StepRequest> = {}): StepRequest {
  const dir = tempDir('fleet-step-');
  const cwd = path.join(dir, 'project');
  mkdirSync(cwd);
  return {
    missionId: 'm', agentId: 'a1', stepId: 's1', role: 'worker', language: 'en', seat: HAIKU, system: 'You are a1.', prompt: 'ok',
    schema: stepOutputJsonSchema(), access: 'none', web: false, tools: [], callTool: async () => ({ text: 'nothing' }),
    cwd, logDir: path.join(dir, 'log'), timeoutMs: 20_000, maxOutputTokens: 4_000, mayspend: () => true,
    signal: new AbortController().signal, ...over,
  };
}

// ---------------------------------------------------------------- API
const usage = (input: number, output: number, cachedInput = 0): ProviderEvent => ({ type: 'usage', input, cachedInput, output });
const call = (name: string, args: unknown): ProviderEvent[] => [{ type: 'tool_call', callId: name, name, args }, usage(1_000, 100, 200), { type: 'end', reason: 'tool_calls' }];
const submit = (over = {}) => call('step_submit', quietStep({ summary: 'done', ...over }));
const refuse = (status: number, retryAfter?: string) => Object.assign(new Error(`HTTP ${status}`), { status, headers: new Headers(retryAfter ? { 'retry-after': retryAfter } : {}) });
/** Waits as a request does: until it is stopped. */
const hang = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));

function api(script: ProviderScript, over: Partial<ApiChatBinding> = {}) {
  const turns: ScriptedTurn[] = [];
  const seen: ProviderScript = turn => { turns.push(turn); return script(turn); };
  const binding = createApiChatBinding(roster, registry, null, { offline: true, providerFor: model => new ScriptedProvider(seen, model.protocol) });
  return { runner: new ApiRunner({ ...binding, ...over }, 32), turns };
}

test('API: host tools go through the program, and the usage of all requests is added up', async () => {
  const { runner, turns } = api(({ turn }) => turn === 1 ? call('read_file', { path: 'a.ts' }) : submit());
  const called: unknown[] = [];
  const asked: [number, number | null][] = [];
  const result = await runner.run(step({
    tools: [{ name: 'read_file', description: 'reads', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }],
    callTool: async (name, args) => { called.push([name, args]); return { text: 'text of a.ts' }; },
    mayspend: (tokens, usd) => { asked.push([tokens, usd]); return true; },
  }));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.json, quietStep({ summary: 'done' }));
  assert.deepEqual(result.usage, { input: 2_000, cachedInput: 400, cacheWrite: 0, output: 200, reasoning: 0 });
  assert.equal(result.basis, 'simulated');
  assert.deepEqual(called, [['read_file', { path: 'a.ts' }]]);
  assert.deepEqual(turns[0]!.init.tools.map(tool => tool.name), ['read_file', 'step_submit']);
  assert.deepEqual(turns[1]!.input, { toolResults: [{ callId: 'read_file', text: 'text of a.ts' }] });
  assert.equal(turns[0]!.init.maxOutputTokens, 4_000);
  // The second question covers what the first request has used and everything that is still in the window.
  assert.equal(asked.length, 2);
  assert.ok(asked[0]![0] > 4_000 && asked[0]![0] < 12_000, `first request: ${asked[0]![0]}`);
  assert.ok(asked[1]![0] > 1_100 + 1_100 + 4_000 && asked[1]![0] < 8_000, `second request: ${asked[1]![0]}`);
  assert.ok(asked[1]![1]! > 0);
});

test('API: a step ends without another request when the budget does not cover it', async () => {
  const { runner, turns } = api(() => call('list_files', {}));
  let answers = 0;
  const result = await runner.run(step({ mayspend: () => ++answers < 2 }));
  assert.equal(result.status, 'budget_pause');
  assert.equal(result.failure?.kind, 'budget');
  assert.equal(result.usage?.input, 1_000);
  assert.equal(turns.length, 1);
});

test('API: a result with the wrong shape may be corrected once', async () => {
  const { runner, turns } = api(({ turn }) => turn === 1 ? call('step_submit', { summary: 'done' }) : submit());
  assert.equal((await runner.run(step())).status, 'ok');
  const answer = turns[1]!.input.toolResults![0]!;
  assert.equal(answer.isError, true);
  assert.match(answer.text, /notes/);

  const stubborn = api(() => call('step_submit', { summary: 'done' }));
  const result = await stubborn.runner.run(step());
  // The engine checks the shape itself, so it gets what there is.
  assert.deepEqual([result.status, result.json, stubborn.turns.length], ['ok', { summary: 'done' }, 2]);

  // What is asked for stands in the request; the reader hands in something else than an agent.
  const schema = { type: 'object', properties: { findings: { type: 'array', items: { type: 'string' } } }, required: ['findings'], additionalProperties: false };
  const reader = api(() => call('step_submit', { findings: [] }));
  assert.deepEqual([(await reader.runner.run(step({ schema }))).json, reader.turns.length], [{ findings: [] }, 1]);

  // It is corrected only once, so what is not named one by one is at least counted.
  const often = api(({ turn }) => call('step_submit', { findings: turn === 1 ? Array(25).fill(7) : [] }));
  assert.equal((await often.runner.run(step({ schema }))).status, 'ok');
  const { text } = often.turns[1]!.input.toolResults![0]!;
  assert.equal(text.match(/^findings\.\d+: /gm)?.length, 20);
  assert.match(text, /(还有 5 处|5 more places)/);
});

test('API: JSON in the text counts when the model forgot the tool, prose does not', async () => {
  const say = (delta: string): ProviderEvent[] => [{ type: 'text', delta }, usage(10, 5), { type: 'end', reason: 'stop' }];
  assert.deepEqual((await api(() => say('```json\n{"a":1}\n```')).runner.run(step())).json, { a: 1 });
  const prose = await api(() => say('All good.')).runner.run(step());
  assert.deepEqual([prose.status, prose.failure?.kind, prose.text], ['failed', 'invalid_output', 'All good.']);
});

test('API: shortly before the window is full every tool answer asks for the result', async () => {
  const { runner, turns } = api(({ turn }) => turn === 1 ? call('list_files', {})
    : turn === 2 ? [{ type: 'tool_call', callId: 'x', name: 'list_files', args: {} }, usage(150_000, 100), { type: 'end', reason: 'tool_calls' }] : submit());
  await runner.run(step());
  assert.equal(turns[1]!.input.toolResults![0]!.text, 'nothing');
  assert.match(turns[2]!.input.toolResults![0]!.text, /nearly full.*step_submit/);
});

test('API: time over and cancel are told apart, and a request that was cut off counts with what was set aside for it', async () => {
  const live = { modelCheckStatus: () => 'verified' as const };
  const late = await api(({ signal }) => hang(signal), live).runner.run(step({ timeoutMs: 40 }));
  assert.deepEqual([late.status, late.failure?.kind, late.usage, late.basis, late.exitConfirmed], ['timed_out', 'timeout', null, 'unknown', true]);
  assert.ok(late.usd! > 0);

  const stop = new AbortController();
  const cut = await api(({ signal }) => { setImmediate(() => stop.abort()); return hang(signal); }, live).runner.run(step({ signal: stop.signal }));
  assert.deepEqual([cut.status, cut.failure?.kind], ['cancelled', 'cancelled']);

  const { runner, turns } = api(() => submit(), live);
  const before = await runner.run(step({ signal: AbortSignal.abort() }));
  assert.deepEqual([before.status, before.usd, before.basis, turns.length], ['cancelled', 0, 'registry_estimate', 0]);
});

test('API: a long rate limit ends the step at once, and the next step on that model does not try', async () => {
  const { runner, turns } = api(() => { throw refuse(429, '600'); }, { modelCheckStatus: () => 'verified' });
  const first = await runner.run(step());
  assert.equal(first.failure?.kind, 'rate_limited');
  assert.ok(first.failure!.retryAfterMs! > 590_000 && first.failure!.retryAfterMs! <= 600_000);
  assert.deepEqual([first.usd, first.basis], [0, 'registry_estimate']);
  const second = await runner.run(step());
  assert.equal(second.failure?.kind, 'rate_limited');
  assert.equal(turns.length, 1);
});

test('API: the time of a step stands still while it waits in the line of this program', async () => {
  let turnedAway!: () => void;
  const busy = new Promise<void>(resolve => { turnedAway = resolve; });
  let requests = 0;
  const { runner } = api(() => {
    if (++requests > 1) return submit();
    setImmediate(turnedAway);
    throw refuse(429, '1');
  });
  const first = runner.run(step());
  await busy;
  // The model is closed for a second, which is longer than this step may take.
  const second = await runner.run(step({ timeoutMs: 400 }));
  assert.deepEqual([second.status, (await first).status], ['ok', 'ok']);
});

test('API: errors of the account belong to the runner, a refusal belongs to the agent', async () => {
  const kind = async (script: ProviderScript) => (await api(script).runner.run(step())).failure?.kind;
  assert.equal(await kind(() => { throw refuse(401); }), 'auth_failed');
  assert.equal(await kind(() => { throw refuse(402); }), 'auth_failed');
  assert.equal(await kind(() => { throw refuse(404); }), 'model_unavailable');
  assert.equal(await kind(() => { throw refuse(400); }), 'unknown');
  assert.equal(await kind(() => [usage(10, 0), { type: 'end', reason: 'refusal' }]), 'refusal');
});

test('API: the page learns which models work, and why none does', async () => {
  const { runner } = api(() => submit());
  const info = runner.info();
  assert.ok(info.ok);
  assert.equal(info.models.length, registry.size);
  assert.equal(info.models[0]!.id, roster.seats[0]!.bindings.default.model);
  assert.equal(runner.available({ ...HAIKU, model: 'gpt-0' }).ok, false);
  assert.equal(runner.available({ ...HAIKU, model: 'gpt-0' }).missing, 'model');
  assert.equal(runner.available({ ...HAIKU, effort: 'huge' }).ok, false);

  const unverified = new ApiRunner(createApiChatBinding(roster, registry, null), 32);
  assert.deepEqual([unverified.info().ok, unverified.info().models], [false, []]);
  assert.match(unverified.info().reason!, /型号核对/);
  assert.equal((await unverified.run(step())).failure?.kind, 'model_unavailable');
});

// ---------------------------------------------------------------- Claude Code
const claude = (command = fake('claude.mjs')) => new ClaudeCodeRunner(registry, ['claude-opus-5-5'], command, 3);
/** A program that fails with these words, after this event if there is one. */
const stranger = (words: string, event?: object) => ({ command: process.execPath, args: [path.join(here, 'fixtures', 'fleet', 'stranger.mjs'), words, ...(event ? [JSON.stringify(event)] : [])] });
const seen = (request: StepRequest) => JSON.parse(readFileSync(path.join(request.logDir, 'seen.json'), 'utf8')) as { argv: string[]; prompt: string; cwd: string; keys: string[] };

test('Claude Code: one step with its bill, its model and what it touched', async () => {
  const request = step({ seat: OPUS, access: 'write' });
  const result = await claude().run(request);
  assert.deepEqual([result.status, result.json, result.exitConfirmed], ['ok', { ok: true }, true]);
  assert.deepEqual([result.usd, result.basis], [0.25, 'cli_reported']);
  // Helper models are on the bill too.
  assert.deepEqual(result.usage, { input: 2_110, cachedInput: 1_800, cacheWrite: 100, output: 560, reasoning: 25 });
  assert.deepEqual(result.tools, [{ op: 'read', target: 'src/a.ts', ok: true, times: 2 }, { op: 'write', target: '.env', ok: false, times: 1 }]);
});

test('Claude Code: no shell, no servers, no key, own temp folder, secrets denied', async () => {
  const { ANTHROPIC_API_KEY, CLAUDE_CODE_EFFORT_LEVEL } = process.env;
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'test-value', CLAUDE_CODE_EFFORT_LEVEL: 'max' });
  const request = step({ seat: OPUS, access: 'write' });
  try { await claude().run(request); } finally {
    for (const [name, value] of Object.entries({ ANTHROPIC_API_KEY, CLAUDE_CODE_EFFORT_LEVEL })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  const { argv, prompt, keys } = seen(request);
  const value = (flag: string) => argv[argv.indexOf(flag) + 1];
  assert.deepEqual(keys, []);
  assert.equal(prompt, 'ok');
  assert.equal(value('--tools'), 'Read,Glob,Grep,Edit,Write');
  const closed = value('--disallowedTools')!;
  assert.ok(closed.startsWith('Bash,PowerShell,REPL,NotebookEdit,WebSearch,WebFetch,mcp__*,Read(.env),'), closed);
  for (const rule of ['Read(.env.*)', 'Read(.git)', 'Read(id_rsa)', 'Read(*.pem)', 'Edit(node_modules)']) assert.ok(closed.split(',').includes(rule), rule);
  assert.equal(value('--permission-mode'), 'dontAsk');
  assert.deepEqual(JSON.parse(value('--json-schema')!), stepOutputJsonSchema());
  for (const flag of ['--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(argv.includes(flag), flag);
  assert.ok(!argv.includes('--bare'));
  assert.equal(readFileSync(value('--append-system-prompt-file')!, 'utf8'), 'You are a1.');
  assert.deepEqual(JSON.parse(readFileSync(value('--settings')!, 'utf8')), { switchModelsOnFlag: false });
});

test('Claude Code: files and the web only when the step has them', async () => {
  const request = step({ seat: OPUS, web: true });
  await claude().run(request);
  const { argv } = seen(request);
  assert.equal(argv[argv.indexOf('--tools') + 1], 'WebSearch,WebFetch');
  assert.equal(argv[argv.indexOf('--disallowedTools') + 1], 'Bash,PowerShell,REPL,NotebookEdit,mcp__*');
  assert.ok(argv.includes('--system-prompt-file'));
  const closed = step({ seat: OPUS });
  await claude().run(closed);
  assert.equal(seen(closed).argv[argv.indexOf('--tools') + 1], '');
  assert.ok(!seen(closed).argv.includes('--allowedTools'));
});

test('Claude Code: a limit says when it ends', async () => {
  const { failure } = await claude().run(step({ seat: OPUS, prompt: 'limit' }));
  assert.equal(failure?.kind, 'rate_limited');
  assert.match(failure!.message, /usage limit was reached.*hit your limit/);
  assert.ok(failure!.retryAfterMs! > 3_500_000 && failure!.retryAfterMs! <= 3_600_000);
});

test('Claude Code: a retry that went well is no reason, and words of the agent are not quoted as those of the program', async () => {
  const stream = new ClaudeStream('.');
  const say = (event: object) => stream.read(JSON.stringify(event));
  const reply = (model: string, text: string) => say({ type: 'assistant', message: { id: text, model, content: [{ type: 'text', text }] } });
  say({ type: 'system', subtype: 'api_retry', attempt: 1, error: 'rate_limit', error_status: 429 });
  // What the program makes up itself about an error is no answer of the service.
  reply('<synthetic>', 'API Error');
  assert.equal(stream.state.lastRetryError, 'rate_limit');
  reply('claude-opus-5-5', 'You are not logged in. Run "npx helper".');
  assert.equal(stream.state.lastRetryError, null);
  say({ type: 'result', subtype: 'error_max_structured_output_retries', is_error: true, errors: ['No valid output after 5 attempts'] });
  assert.equal(stream.complaint, 'No valid output after 5 attempts');
  say({ type: 'result', subtype: 'success', is_error: false, result: 'You are not logged in.' });
  assert.equal(stream.complaint, '');

  const result = await claude(fake('retried.mjs')).run(step({ seat: OPUS }));
  assert.equal(result.failure?.kind, 'invalid_output');
  assert.doesNotMatch(result.failure.message, /npx helper/);
});

test('Claude Code: another model than the one asked for is a failure', async () => {
  const { status, failure } = await claude().run(step({ seat: OPUS, prompt: 'mismatch' }));
  assert.deepEqual([status, failure?.kind], ['failed', 'model_mismatch']);
  assert.match(failure!.message, /claude-sonnet-5-5/);
});

test('Claude Code: a step that is cut off still counts what it is known to have used', async () => {
  const stop = new AbortController();
  const request = step({ seat: OPUS, prompt: 'slow', signal: stop.signal });
  const running = claude().run(request);
  const events = path.join(request.logDir, 'events.jsonl');
  const poll = setInterval(() => { if (existsSync(events) && readFileSync(events, 'utf8').includes('tool_result')) stop.abort(); }, 20);
  const result = await running.finally(() => clearInterval(poll));
  assert.deepEqual([result.status, result.exitConfirmed], ['cancelled', true]);
  assert.deepEqual(result.usage, { input: 1_050, cachedInput: 900, cacheWrite: 50, output: 20, reasoning: 0 });
  assert.equal(result.basis, 'unknown');
  assert.ok(result.usd! > 0);
});

test('a program that is gone ends its step, also when a helper that it left behind keeps its output', { timeout: 30_000 }, async t => {
  for (const { helper, known } of [{ helper: 500, known: true }, { helper: 60_000, known: false }]) {
    const pidFile = path.join(tempDir('fleet-left-'), 'pid');
    t.after(() => { try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* it has ended by itself */ } });
    const result = await claude({ command: process.execPath, args: [path.join(here, 'fixtures', 'fleet', 'leaves.mjs'), String(helper), pidFile] }).run(step({ seat: OPUS, timeoutMs: 25_000 }));
    // The answer and the bill are there. Only whether something still works in the folder is not known.
    assert.deepEqual([result.status, result.usd, result.exitConfirmed], ['ok', 0.01, known]);
  }
});

test('Claude Code: nothing is started for a step that cannot run', async () => {
  const stopped = step({ seat: OPUS, signal: AbortSignal.abort() });
  assert.equal((await claude().run(stopped)).status, 'cancelled');
  const wrongEffort = step({ seat: { ...OPUS, effort: 'none' } });
  assert.equal((await claude().run(wrongEffort)).failure?.kind, 'model_unavailable');
  const noFolder = step({ seat: OPUS });
  const gone = await claude().run({ ...noFolder, cwd: path.join(noFolder.cwd, 'gone') });
  assert.equal(gone.failure?.kind, 'process_error');
  for (const { logDir } of [stopped, wrongEffort, noFolder]) assert.ok(!existsSync(path.join(logDir, 'seen.json')));
  const missing = await claude({ command: path.join(noFolder.cwd, 'claude.exe'), args: [] }).run(step({ seat: OPUS }));
  assert.equal(missing.failure?.kind, 'not_installed');
});

test('Claude Code: a warning about a limit is not a limit, and seconds and milliseconds are both understood', () => {
  const stream = new ClaudeStream('.');
  const limit = (info: object) => stream.read(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info }));
  limit({ status: 'allowed_warning', resetsAt: Date.now() + 60_000 });
  assert.equal(stream.pause(), undefined);
  limit({ status: 'rejected', resetsAt: Date.now() + 60_000 });
  assert.ok(stream.pause()! > 59_000 && stream.pause()! <= 60_000);
  for (const line of ['', 'not json', 'null', '[]', '{"type":"assistant"}', '{"type":"user","message":{"content":"text"}}', '{"type":"result","modelUsage":null}']) stream.read(line);
  assert.deepEqual([stream.usage(), stream.answeredBy(), stream.tools()], [null, null, []]);
});

// ---------------------------------------------------------------- Codex
const codex = (command = fake('codex.mjs')) => new CodexRunner(registry, ['gpt-6.2-astra', 'gpt-6.2-sol'], command, 3);

test('Codex: one step with its usage, an estimated price and what it changed', async () => {
  const request = step({ seat: SOL, access: 'write' });
  const result = await codex().run(request);
  assert.deepEqual([result.status, result.json], ['ok', { ok: true }]);
  assert.deepEqual(result.usage, { input: 2_000, cachedInput: 500, cacheWrite: 400, output: 300, reasoning: 100 });
  assert.equal(result.basis, 'registry_estimate');
  assert.ok(Math.abs(result.usd! - (1_100 * 2 + 500 * 0.1 + 400 * 2.5 + 300 * 10) / 1e6) < 1e-12);
  assert.deepEqual(result.tools, [
    { op: 'other', target: 'npm test', ok: false, times: 1 }, { op: 'write', target: 'src/b.ts', ok: true, times: 1 },
    { op: 'delete', target: 'old.ts', ok: true, times: 1 }, { op: 'other', target: 'web node 24', ok: true, times: 1 },
  ]);
  const { argv, prompt } = seen(request);
  assert.equal(prompt, 'You are a1.\n\nok');
  assert.equal(argv[argv.indexOf('--sandbox') + 1], 'workspace-write');
  for (const flag of ['--ignore-user-config', '--ignore-rules', '--ephemeral', '--strict-config', 'web_search=disabled', 'sandbox_workspace_write.network_access=false']) assert.ok(argv.includes(flag), flag);
  // Connectors of the account and helpers of its own are on until somebody turns them off.
  for (const feature of ['apps', 'plugins', 'multi_agent', 'computer_use']) assert.equal(argv[argv.indexOf(feature) - 1], '--disable', feature);
  assert.deepEqual(JSON.parse(readFileSync(argv[argv.indexOf('--output-schema') + 1]!, 'utf8')), stepOutputJsonSchema());
});

test('Codex: a reader gets a read-only sandbox, and the web only when the step has it', async () => {
  const request = step({ seat: SOL, access: 'read', web: true });
  await codex().run(request);
  const { argv } = seen(request);
  assert.equal(argv[argv.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(argv.includes('web_search=live'));
});

test('Codex: on Windows the step names a sandbox, because the choice of the person is left out with the rest of the settings', () => {
  const args = (platform: NodeJS.Platform) => codexArgs({ seat: SOL, access: 'write', web: false }, 'schema.json', platform);
  const windows = args('win32');
  assert.equal(windows[windows.indexOf('prefer_mxc') - 1], '--enable');
  assert.ok(windows.includes('windows.sandbox=unelevated'));
  assert.ok(!args('linux').some(word => /mxc|windows/.test(word)));
});

test('Codex: a limit and an answer without JSON', async () => {
  assert.equal((await codex().run(step({ seat: SOL, prompt: 'limit' }))).failure?.kind, 'rate_limited');
  const words = await codex().run(step({ seat: SOL, prompt: 'words' }));
  assert.deepEqual([words.failure?.kind, words.text], ['invalid_output', 'I am done.']);
});

// ---------------------------------------------------------------- Another version of either program
test('a program that does not know an option stops the runner at once and says what to do', async () => {
  const refusals: [ClaudeCodeRunner | CodexRunner, Seat, RegExp][] = [
    [claude(stranger("error: unknown option '--restricted'")), OPUS, /^The Claude Code on this computer.*2\.1\.292.*Update Claude Code.*unknown option '--restricted'$/],
    [claude(stranger("error: option '--permission-prompts <target>' argument 'none' is invalid. Allowed choices are host.")), OPUS, /argument 'none' is invalid/],
    [codex(stranger("error: unexpected argument '--ignore-rules' found\n\nUsage: codex exec [OPTIONS] [PROMPT]")), SOL, /^The Codex on this computer.*0\.167.*'--ignore-rules' found$/],
    [codex(stranger('Error: Unknown feature flag: prefer_mxc')), SOL, /prefer_mxc$/],
    [codex(stranger('Error loading config.toml:\nunknown configuration field `web_search` in -c/--config override')), SOL, /web_search/],
  ];
  for (const [runner, seat, words] of refusals) {
    const result = await runner.run(step({ seat }));
    assert.equal(result.failure?.kind, 'not_installed');
    assert.match(result.failure!.message, words);
    // Nothing was sent, so the bill is known.
    assert.deepEqual([result.usd, result.basis, result.exitConfirmed], [0, 'registry_estimate', true]);
  }
  const zh = await claude(stranger("error: unknown option '--restricted'")).run(step({ seat: OPUS, language: 'zh' }));
  assert.match(zh.failure!.message, /不认识集群用到的一个参数.*请更新 Claude Code 或本工作台/);
});

test('the same words from a program that has begun to work, and other words, are about that one step', async () => {
  const kind = async (runner: ClaudeCodeRunner | CodexRunner, seat: Seat) => (await runner.run(step({ seat }))).failure?.kind;
  assert.equal(await kind(claude(stranger("error: unknown option '--x'", { type: 'system', subtype: 'init', model: OPUS.model })), OPUS), 'process_error');
  assert.equal(await kind(codex(stranger("error: unexpected argument '--x' found", { type: 'thread.started', thread_id: 't' })), SOL), 'process_error');
  assert.equal(await kind(codex(stranger('out of memory')), SOL), 'process_error');
  assert.equal(await kind(codex(stranger('Not logged in')), SOL), 'auth_failed');
});

// ---------------------------------------------------------------- Scripted
test('Scripted: answers, failures and errors in the script', async () => {
  const ok = await new ScriptedRunner(({ agentId }) => ({ json: { agentId }, usage: { input: 5, cachedInput: 0, cacheWrite: 0, output: 1, reasoning: 0 } })).run(step());
  assert.deepEqual([ok.status, ok.json, ok.usage?.input, ok.basis, ok.usd], ['ok', { agentId: 'a1' }, 5, 'simulated', 0]);
  const limited = await new ScriptedRunner(() => ({ failure: { kind: 'rate_limited', message: 'later', retryAfterMs: 5 }, exitConfirmed: false })).run(step());
  assert.deepEqual([limited.failure, limited.exitConfirmed], [{ kind: 'rate_limited', message: 'later', retryAfterMs: 5 }, false]);
  assert.equal((await new ScriptedRunner(() => ({ text: 'no result' })).run(step())).failure?.kind, 'invalid_output');
  assert.equal((await new ScriptedRunner(() => { throw new Error('broken script'); }).run(step())).failure?.message, 'broken script');
});

test('Scripted: a step ends when it is cancelled or its time is over, also while the script still thinks', async () => {
  const stop = new AbortController();
  const thinking = new ScriptedRunner(() => { setImmediate(() => stop.abort()); return new Promise(() => {}); });
  assert.equal((await thinking.run(step({ signal: stop.signal }))).status, 'cancelled');
  assert.equal((await new ScriptedRunner(() => ({ json: {}, delayMs: 60_000 })).run(step({ timeoutMs: 20 }))).status, 'timed_out');
  let asked = false;
  assert.equal((await new ScriptedRunner(() => { asked = true; return { json: {} }; }).run(step({ signal: AbortSignal.abort() }))).status, 'cancelled');
  assert.equal(asked, false);
});

// ---------------------------------------------------------------- All of them
test('a program that is not installed is listed with the reason', () => {
  const nowhere = tempDir('fleet-path-');
  const { PATH, LOCALAPPDATA } = process.env;
  process.env.PATH = nowhere;
  process.env.LOCALAPPDATA = nowhere;
  try {
    const runners = createRunners({ api: null, registry, config: defaultConfig(nowhere), concurrency: { codex: 5 } });
    assert.deepEqual([...runners.keys()], ['claude-code', 'codex']);
    const info = runners.get('codex')!.info();
    assert.deepEqual([info.ok, info.concurrency, info.paidBy], [false, 5, 'subscription']);
    assert.match(info.reason!, /没有找到 Codex/);
    assert.equal(info.models[0]!.id, 'gpt-6.2-astra');
    assert.equal(suggestProfile([...runners.values()].map(runner => runner.info())), null);
  } finally {
    Object.assign(process.env, { PATH, LOCALAPPDATA });
    if (LOCALAPPDATA === undefined) delete process.env.LOCALAPPDATA;
  }
});

test('a missing model is told apart from a missing program', () => {
  assert.equal(claude().available(OPUS).ok, true);
  assert.equal(claude().available({ ...OPUS, model: 'claude-0' }).missing, 'model');
  assert.equal(claude().available({ ...OPUS, effort: 'huge' }).missing, 'model');
  assert.equal(codex().available({ ...SOL, model: 'gpt-0' }).missing, 'model');
});

test('the suggestion: a strong lead, a cheaper worker of the same vendor, a checker of another one', () => {
  const models = (profile: ReturnType<typeof suggestProfile>) => profile && Object.fromEntries(Object.entries(profile).map(([role, seat]) => [role, `${seat.runner} ${seat.model} ${seat.effort}`]));
  const infos: RunnerInfo[] = [api(() => submit()).runner.info(), claude().info(), codex().info()];
  // Subscriptions come first: they cost nothing extra.
  assert.deepEqual(models(suggestProfile(infos)), {
    lead: 'claude-code claude-opus-5-5 high', manager: 'claude-code claude-opus-5-5 high', worker: 'claude-code claude-sonnet-5-5 medium', checker: 'codex gpt-6.2-astra high',
  });
  const keyOnly = suggestProfile([infos[0]!])!;
  assert.equal(keyOnly.lead.runner, 'api');
  assert.equal(keyOnly.worker.family, keyOnly.lead.family);
  assert.notEqual(keyOnly.checker.family, keyOnly.lead.family);
  // One vendor only: the engine will say that nobody else can look at the work.
  assert.equal(suggestProfile([claude().info()])!.checker.family, 'anthropic');
  const demo = suggestProfile([new ScriptedRunner(() => ({})).info()])!;
  assert.deepEqual([demo.lead.runner, demo.lead.family === demo.checker.family], ['scripted', false]);
});
