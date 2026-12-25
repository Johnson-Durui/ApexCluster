/**
 * Steps in Claude Code, on the subscription of the person who logged in. It gets no shell. Its own file tools stay
 * inside `cwd`: --restricted sees to that. It cannot be held to the paths of a grant. For a writer the program does that
 * afterwards: after every step the checkpoint lists what changed, and the landing lane turns away what lies outside.
 *
 * Flags and events: https://code.claude.com/docs/en/cli-reference and /agent-sdk/typescript, held against the help text of
 * 2.1.292 (December 2026).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { classifyClaudeFailure, DEFAULT_CLAUDE_OPTIONS, handleClaudeLine, useNativeSchema } from '../../adapters/claude-code.js';
import { modelReported, type CommandOverride } from '../../adapters/types.js';
import { estimateUsageUsd } from '../../chat/api-run-settings.js';
import { schemaToCompactString } from '../../core/strict-json-schema.js';
import { extractJson } from '../../core/validate.js';
import type { ModelSpec } from '../../providers/types.js';
import type { RunnerInfo, StepRequest, StepResult, StepRunner } from '../contracts.js';
import { say } from '../say.js';
import { CLOSED_PATTERNS } from '../tool-files.js';
import { ToolTally } from '../tool-tally.js';
import type { Seat, StepUsage, ToolDigest } from '../types.js';
import { Cli, cliFailure, exitKnown, ownWords, projectPath, runCli, stoppedEarly } from './cli.js';
import { answered, failed, UNSENT } from './common.js';

const FILE_TOOLS = { none: [], read: ['Read', 'Glob', 'Grep'], write: ['Read', 'Glob', 'Grep', 'Edit', 'Write'] } as const;
const WEB_TOOLS = ['WebSearch', 'WebFetch'];
/**
 * As rules of Claude Code; one for Read also blocks Edit and Write. They go on the command line: a file with settings that
 * a version does not accept is ignored without a word. In a checkout for agents node_modules is a link to packages that
 * others use too.
 */
const CLOSED = [...CLOSED_PATTERNS.map(name => `Read(${name})`), 'Edit(node_modules)'];
/** A flagged request ends as a refusal. It must not go on with another model than the seat names. */
const SETTINGS = { switchModelsOnFlag: false };
/** This one would win over --effort. */
const HIDDEN = [...DEFAULT_CLAUDE_OPTIONS.scrubEnvKeys, 'CLAUDE_CODE_EFFORT_LEVEL'];

export class ClaudeCodeRunner implements StepRunner {
  readonly kind = 'claude-code' as const;
  private readonly cli: Cli;

  constructor(private readonly registry: ReadonlyMap<string, ModelSpec>, chosen: readonly string[], command: CommandOverride | null, readonly concurrency: number) {
    this.cli = new Cli('claude', 'Claude Code', [...registry.values()].filter(model => model.provider === 'anthropic'), chosen, command);
  }

  info(): RunnerInfo { return this.cli.info(this.kind, this.concurrency); }
  available(seat: Seat): ReturnType<StepRunner['available']> { return this.cli.available(seat); }

  async run(request: StepRequest): Promise<StepResult> {
    const { language, seat, logDir } = request;
    const command = this.cli.prepare(request);
    if ('status' in command) return command;
    const schema = schemaToCompactString(request.schema);
    const native = useNativeSchema(command, schema, 'auto');
    const files = { system: path.join(logDir, 'system.md'), settings: path.join(logDir, 'settings.json') };
    writeFileSync(files.system, request.system, 'utf8');
    writeFileSync(files.settings, JSON.stringify(SETTINGS), 'utf8');
    const stream = new ClaudeStream(request.cwd);
    const run = await runCli(
      command, [...claudeArgs(request, files), ...(native ? ['--json-schema', schema] : [])],
      native ? request.prompt : `${request.prompt}\n\n${say(language, '只用符合这个 schema 的 JSON 回答：', 'Answer only with JSON for this schema:')}\n${schema}`,
      request, HIDDEN, line => stream.read(line),
    );
    const { end } = stream;
    const base: StepResult = { ...UNSENT, text: stream.text, ...this.bill(stream, seat), exitConfirmed: exitKnown(run), tools: stream.tools() };
    const early = stoppedEarly(run, base, request);
    if (early) return early;
    const misfit = this.cli.misfit(run, language);
    if (misfit) return misfit;
    if (run.exitCode !== 0 || end?.subtype !== 'success' || end.is_error) {
      // The words of the agent are no reason of the program: they must not decide what went wrong, and nobody may read them as its own.
      const own = stream.complaint;
      const failure = end?.api_error_status === 429
        ? { kind: 'rate_limited' as const, message: ownWords(own) || 'HTTP 429' }
        : classifyClaudeFailure({ spawnError: run.spawnError, exitCode: run.exitCode, stderr: run.stderrTail, result: end && { ...end, result: own }, lastRetryError: stream.state.lastRetryError });
      return cliFailure(base, failure, own || run.spawnError || run.stderrTail, language, failure.kind === 'rate_limited' ? stream.pause() : undefined);
    }
    const model = stream.answeredBy();
    if (!model || !modelReported(seat.model, [model])) {
      return failed(base, 'model_mismatch', say(language, `要的是 ${seat.model}，回答的是 ${model ?? '未知型号'}。`, `Asked for ${seat.model}, answered by ${model ?? 'an unknown model'}.`));
    }
    return answered(base, end.structured_output ?? extractJson(base.text), language);
  }

  /** On a subscription the amount is what the same work would have cost at list price. */
  private bill(stream: ClaudeStream, seat: Seat): Pick<StepResult, 'usage' | 'usd' | 'basis'> {
    const usage = stream.usage();
    const usd = stream.end?.total_cost_usd;
    if (typeof usd === 'number') return { usage, usd, basis: 'cli_reported' };
    // Cut off before the bill came: what is known of the requests, which is at most what was used.
    const model = this.registry.get(seat.model);
    return { usage, usd: usage && model ? estimateUsageUsd(model, usage) : null, basis: 'unknown' };
  }
}

export function claudeArgs(request: Pick<StepRequest, 'seat' | 'access' | 'web'>, files: { system: string; settings: string }): string[] {
  const tools = [...FILE_TOOLS[request.access], ...(request.web ? WEB_TOOLS : [])].join(',');
  return [
    '-p', '--output-format', 'stream-json', '--verbose', '--model', request.seat.model, '--effort', request.seat.effort,
    // --safe-mode keeps the login and leaves out hooks, plugins and memory; --bare would leave out the login too.
    '--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence',
    '--tools', tools, ...(tools ? ['--allowedTools', tools] : []),
    '--disallowedTools', ['Bash', 'PowerShell', 'REPL', 'NotebookEdit', ...(request.web ? [] : WEB_TOOLS), 'mcp__*', ...(request.access === 'none' ? [] : CLOSED)].join(','),
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--settings', files.settings,
    // The prompt of Claude Code explains its file tools. A step without files does not need it.
    request.access === 'none' ? '--system-prompt-file' : '--append-system-prompt-file', files.system,
  ];
}

interface ModelUsage { inputTokens?: number; outputTokens?: number; thinkingTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number }
interface ResultEvent {
  subtype?: string; is_error?: boolean; api_error_status?: number | null; result?: unknown; errors?: unknown; structured_output?: unknown;
  total_cost_usd?: number; modelUsage?: Record<string, ModelUsage>;
}
interface Block { type?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean }
interface StreamEvent {
  type?: string; parent_tool_use_id?: string | null;
  message?: { id?: string; model?: string; content?: Block[] | string; usage?: Record<string, unknown> };
  rate_limit_info?: { status?: string; resetsAt?: number };
}

/** Reads the events. The reader of the adapter knows how a call ends; the rest of what a step has to tell is read here. */
export class ClaudeStream {
  readonly state: Parameters<typeof handleClaudeLine>[1] = {
    sessionId: null, initModel: null, cliVersion: null, apiKeySource: null, result: null, lastRetryError: null, lastAssistantText: null,
  };
  private readonly tally = new ToolTally();
  private readonly calls = new Map<string, Pick<ToolDigest, 'op' | 'target'>>();
  /** By message: one reply comes as several events that repeat its usage. */
  private readonly replies = new Map<string, StepUsage>();
  private model: string | null = null;
  private resetsAt: number | null = null;

  constructor(private readonly cwd: string) {}

  get end(): ResultEvent | null { return this.state.result; }

  get text(): string {
    const result = this.end?.result;
    return typeof result === 'string' ? result : this.state.lastAssistantText ?? '';
  }

  /** What the program itself says about a failure. When it reports none, the result is what the agent wrote. */
  get complaint(): string {
    const { is_error: failed, result, errors } = this.end ?? {};
    if (failed && typeof result === 'string') return result;
    return Array.isArray(errors) ? errors.filter(text => typeof text === 'string').join('; ') : '';
  }

  read(line: string): void {
    handleClaudeLine(line, this.state);
    let event: StreamEvent | null;
    try { event = JSON.parse(line) as StreamEvent | null; } catch { return; }
    if (event?.type === 'rate_limit_event') this.limit(event.rate_limit_info);
    const { message } = event ?? {};
    if (!message) return;
    // Helpers that a tool starts report here too. Only the main conversation says which model works for the seat.
    if (event?.type === 'assistant' && !event.parent_tool_use_id) this.reply(message);
    for (const block of Array.isArray(message.content) ? message.content : []) this.block(block);
  }

  /** The bill when it came, otherwise the sum of the replies seen so far. */
  usage(): StepUsage | null {
    const parts = Object.values(this.end?.modelUsage ?? {}).map(part => usageOf(part.inputTokens, part.cacheReadInputTokens, part.cacheCreationInputTokens, part.outputTokens, part.thinkingTokens));
    const known = parts.length ? parts : [...this.replies.values()];
    return known.length ? known.reduce((sum, part) => ({
      input: sum.input + part.input, cachedInput: sum.cachedInput + part.cachedInput, cacheWrite: sum.cacheWrite + part.cacheWrite,
      output: sum.output + part.output, reasoning: sum.reasoning + part.reasoning,
    })) : null;
  }

  /** The model of the last reply. Without one, the model that wrote most: small helper models are on the bill as well. */
  answeredBy(): string | null {
    const billed = Object.entries(this.end?.modelUsage ?? {}).sort((a, b) => (b[1].outputTokens ?? 0) - (a[1].outputTokens ?? 0));
    return (this.model ?? billed[0]?.[0])?.replace(/\[1m\]$/, '') ?? null;
  }

  /** Milliseconds until the limit that stopped the step is lifted, if the program said so. */
  pause(): number | undefined {
    return this.resetsAt === null ? undefined : Math.max(0, this.resetsAt - Date.now());
  }

  /** A call without an answer was cut off, so it does not count as done. */
  tools(): ToolDigest[] {
    for (const { op, target } of this.calls.values()) this.tally.add(op, target, false);
    this.calls.clear();
    return this.tally.list();
  }

  private limit(info: StreamEvent['rate_limit_info']): void {
    const at = info?.resetsAt;
    // The documentation gives no unit. A value this small can only be seconds.
    this.resetsAt = info?.status !== 'rejected' || typeof at !== 'number' ? null : at < 1e12 ? at * 1000 : at;
  }

  private reply({ id, model, usage }: NonNullable<StreamEvent['message']>): void {
    // Messages that the program makes up itself, for example about an error, carry no real model.
    if (model?.startsWith('claude-')) {
      this.model = model;
      this.state.lastRetryError = null; // the service has answered, so whatever it turned away before is over
    }
    if (id && usage) this.replies.set(id, usageOf(usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens, usage.output_tokens));
  }

  private block(block: Block): void {
    if (block.type === 'tool_use' && block.name && block.name !== 'StructuredOutput') {
      this.calls.set(block.id ?? `call ${this.calls.size}`, describe(block.name, block.input ?? {}, this.cwd));
    }
    const call = block.type === 'tool_result' ? this.calls.get(block.tool_use_id ?? '') : undefined;
    if (!call) return;
    this.calls.delete(block.tool_use_id!);
    this.tally.add(call.op, call.target, block.is_error !== true);
  }
}

const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;

/** The program counts fresh, read and written input apart. A step counts them together. */
function usageOf(fresh: unknown, cached: unknown, written: unknown, output: unknown, reasoning?: unknown): StepUsage {
  return {
    input: count(fresh) + count(cached) + count(written), cachedInput: count(cached), cacheWrite: count(written), output: count(output), reasoning: count(reasoning),
  };
}

function describe(tool: string, input: Record<string, unknown>, cwd: string): Pick<ToolDigest, 'op' | 'target'> {
  const word = (key: string) => typeof input[key] === 'string' ? input[key] : '';
  switch (tool) {
    case 'Read': return { op: 'read', target: projectPath(cwd, word('file_path')) };
    case 'Edit':
    case 'Write': return { op: 'write', target: projectPath(cwd, word('file_path')) };
    case 'Glob': return { op: 'list', target: word('pattern') };
    case 'Grep': return { op: 'search', target: word('pattern') };
    default: return { op: 'other', target: `${tool} ${word('query') || word('url')}`.trim() };
  }
}
