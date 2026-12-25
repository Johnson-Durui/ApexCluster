/**
 * Steps in Codex, on the ChatGPT login of the person who installed it. It has a shell, inside its own sandbox: the
 * sandbox limits what commands may change and keeps them off the network, but they can read outside `cwd`. It cannot be
 * held to the paths of a grant. For a writer the program does that afterwards: after every step the checkpoint lists what
 * changed, and the landing lane turns away what lies outside. What its commands print is no proof of anything either:
 * checks count only when the lane has run them.
 *
 * Settings: https://learn.chatgpt.com/docs/config-file/config-reference, options held against the help text of 0.167
 * (December 2026).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { classifyCodexFailure, DEFAULT_CODEX_OPTIONS, handleCodexLine, newCodexState } from '../../adapters/codex.js';
import type { CommandOverride } from '../../adapters/types.js';
import { estimateUsageUsd } from '../../chat/api-run-settings.js';
import { CODEX_DISABLED_FEATURES } from '../../chat/codex-policy.js';
import { schemaToCompactString } from '../../core/strict-json-schema.js';
import { extractJson } from '../../core/validate.js';
import type { ModelSpec } from '../../providers/types.js';
import type { RunnerInfo, StepRequest, StepResult, StepRunner } from '../contracts.js';
import { ToolTally } from '../tool-tally.js';
import type { Seat, ToolDigest } from '../types.js';
import { Cli, cliFailure, exitKnown, projectPath, runCli, stoppedEarly } from './cli.js';
import { answered, UNSENT } from './common.js';

export class CodexRunner implements StepRunner {
  readonly kind = 'codex' as const;
  private readonly cli: Cli;

  constructor(private readonly registry: ReadonlyMap<string, ModelSpec>, chosen: readonly string[], command: CommandOverride | null, readonly concurrency: number) {
    this.cli = new Cli('codex', 'Codex', [...registry.values()].filter(model => model.provider === 'openai'), chosen, command);
  }

  info(): RunnerInfo { return this.cli.info(this.kind, this.concurrency); }
  available(seat: Seat): ReturnType<StepRunner['available']> { return this.cli.available(seat); }

  async run(request: StepRequest): Promise<StepResult> {
    const { language, seat, logDir } = request;
    const command = this.cli.prepare(request);
    if ('status' in command) return command;
    const schemaFile = path.join(logDir, 'schema.json');
    writeFileSync(schemaFile, schemaToCompactString(request.schema), 'utf8');
    const state = newCodexState();
    const tally = new ToolTally();
    // The system text goes in front of the prompt. As a setting it would have to fit on a command line, which can be short on Windows.
    const run = await runCli(command, codexArgs(request, schemaFile), `${request.system}\n\n${request.prompt}`, request, DEFAULT_CODEX_OPTIONS.scrubEnvKeys, line => {
      handleCodexLine(line, state);
      for (const { op, target, ok } of touched(line, request.cwd)) tally.add(op, target, ok);
    });
    const usage = state.usage && {
      input: state.usage.input_tokens ?? 0, cachedInput: state.usage.cached_input_tokens ?? 0, cacheWrite: state.usage.cache_write_input_tokens ?? 0,
      output: state.usage.output_tokens ?? 0, reasoning: state.usage.reasoning_output_tokens ?? 0,
    };
    const model = this.registry.get(seat.model);
    // Codex names no price. On a subscription this is what the same work would have cost at list price.
    const usd = usage && model ? estimateUsageUsd(model, usage) : null;
    const base: StepResult = {
      ...UNSENT, text: state.lastAgentMessage ?? '', usage, usd, basis: usd === null ? 'unknown' : 'registry_estimate',
      exitConfirmed: exitKnown(run), tools: tally.list(),
    };
    const early = stoppedEarly(run, base, request);
    if (early) return early;
    const misfit = this.cli.misfit(run, language);
    if (misfit) return misfit;
    if (run.exitCode !== 0 || state.turnFailed) {
      const failure = classifyCodexFailure({ spawnError: run.spawnError, exitCode: run.exitCode, stderr: run.stderrTail, turnFailed: state.turnFailed, errors: state.errors });
      return cliFailure(base, failure, state.turnFailed ?? state.errors.at(-1) ?? run.spawnError ?? run.stderrTail, language);
    }
    // The events do not say which model answered, so unlike with Claude Code there is nothing to compare.
    return answered(base, extractJson(base.text), language);
  }
}

export function codexArgs(request: Pick<StepRequest, 'seat' | 'access' | 'web'>, schemaFile: string, platform = process.platform): string[] {
  const set = (key: string, value: string) => ['-c', `${key}=${value}`];
  return [
    // Strict: a version that does not know one of the settings below has to say so instead of leaving a limit out.
    'exec', '--json', '--strict-config', '-m', request.seat.model, ...set('model_reasoning_effort', request.seat.effort),
    '--sandbox', request.access === 'write' ? 'workspace-write' : 'read-only',
    ...set('sandbox_workspace_write.network_access', 'false'),
    // Left alone, Codex searches an index of the web.
    ...set('web_search', request.web ? 'live' : 'disabled'),
    // On by default, whatever the user has set: the services connected to the account, and agents of its own that nobody counts.
    ...CODEX_DISABLED_FEATURES.flatMap(name => ['--disable', name]), '--enable', 'skip_host_skill_discovery',
    // The choice of a sandbox stands in the settings that are left out below, and without one Codex may not write on Windows.
    // The first needs a recent Windows. Without that the second is taken, which needs no administrator but is weaker: it
    // keeps commands off the network only by what it sets in their environment.
    ...(platform === 'win32' ? ['--enable', 'prefer_mxc', ...set('windows.sandbox', 'unelevated')] : []),
    // Its commands get no variables that look like keys.
    ...set('shell_environment_policy.ignore_default_excludes', 'false'),
    // The settings of the user may add servers, rules and rights that nobody gave this agent.
    '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check', '--color', 'never',
    '--output-schema', schemaFile, '-',
  ];
}

interface Item { type?: string; status?: string; command?: string; exit_code?: number | null; query?: string; changes?: { path?: string; kind?: string }[] }

/** What one finished item touched. Files that a command reads do not show, so there are no `read` rows. */
function touched(line: string, cwd: string): Omit<ToolDigest, 'times'>[] {
  let event: { type?: string; item?: Item } | null;
  try { event = JSON.parse(line) as typeof event; } catch { return []; }
  const item = event?.type === 'item.completed' ? event.item : undefined;
  switch (item?.type) {
    case 'file_change': return (item.changes ?? []).map(change => ({
      op: change.kind === 'delete' ? 'delete' : 'write', target: projectPath(cwd, change.path ?? ''), ok: item.status !== 'failed',
    }));
    case 'command_execution': return [{ op: 'other', target: item.command ?? '', ok: item.exit_code === 0 }];
    case 'web_search': return [{ op: 'other', target: `web ${item.query ?? ''}`.trim(), ok: true }];
    default: return [];
  }
}
