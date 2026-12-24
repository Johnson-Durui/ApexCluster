/**
 * What the runners for command line programs share. They use the login of the person who installed them. The programs
 * bring their own tools for files and work in `cwd`; nothing here can hold them to the paths of a grant.
 */
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { resolveCommand, runProcess, scrubEnv, type ResolvedCommand, type RunProcessResult } from '../../adapters/process.js';
import type { CommandOverride } from '../../adapters/types.js';
import type { FailureKind } from '../../core/types.js';
import type { ModelSpec } from '../../providers/types.js';
import type { ModelChoice, RunnerInfo, StepFailure, StepRequest, StepResult } from '../contracts.js';
import { say } from '../say.js';
import { within } from '../tool-files.js';
import type { Language, Seat } from '../types.js';
import { cancelled, failed, modelChoices, timedOut, UNSENT } from './common.js';

/** What both programs accept. They lower any other effort without a word. */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The versions whose help texts the options of the runners were held against. */
const WRITTEN_FOR = { claude: '2.1.292', codex: '0.167' };
/** How both programs turn away an option, a choice, a feature or a setting that they do not know. */
const UNKNOWN_OPTION = /unknown option|unexpected argument|argument '.*' is invalid|invalid value '|unknown feature flag|unknown configuration field|unknown variant/i;

/** One installed program: where it is and which registered models it can be asked for. */
export class Cli {
  constructor(
    private readonly name: 'claude' | 'codex',
    private readonly title: string,
    private readonly models: readonly ModelSpec[],
    private readonly chosen: readonly string[],
    private readonly override: CommandOverride | null,
  ) {}

  /** Looks for the file and starts nothing. Whether somebody is logged in shows with the first step. */
  command(): ResolvedCommand | null {
    return resolveCommand(this.name, { override: this.override });
  }

  info(kind: 'claude-code' | 'codex', concurrency: number): RunnerInfo {
    const models: ModelChoice[] = modelChoices(this.models, this.chosen, EFFORTS);
    const reason = this.command() ? models.length ? undefined : `型号列表里没有 ${this.title} 的型号` : this.missing('zh');
    return { kind, ok: !reason, ...(reason ? { reason } : {}), paidBy: 'subscription', models, concurrency };
  }

  available(seat: Seat): { ok: boolean; reason?: string } {
    const model = this.models.find(item => item.id === seat.model);
    if (!model) return { ok: false, reason: `${this.title} 没有型号 ${seat.model}` };
    if (!EFFORTS.includes(seat.effort) || !model.efforts.includes(seat.effort)) return { ok: false, reason: `${seat.model} 不支持强度 ${seat.effort}` };
    return this.command() ? { ok: true } : { ok: false, reason: this.missing('zh') };
  }

  /** The command, with the folder for its files made, or the reason why the step cannot start. */
  prepare(request: StepRequest): ResolvedCommand | StepResult {
    const { language } = request;
    // runProcess would start the program first and stop it then.
    if (request.signal.aborted) return cancelled(UNSENT, language);
    const seat = this.available(request.seat);
    const command = this.command();
    if (!command) return failed(UNSENT, 'not_installed', this.missing(language));
    if (!seat.ok) return failed(UNSENT, 'model_unavailable', seat.reason ?? '');
    mkdirSync(request.logDir, { recursive: true });
    // Windows reports a missing working folder as a missing program.
    if (!existsSync(request.cwd)) return failed(UNSENT, 'process_error', say(language, '这一步的工作文件夹不存在。', 'The folder of this step does not exist.'));
    return command;
  }

  /**
   * The result when the program does not know an option, or null. Another version is installed, so nothing was sent, and
   * every other agent would fail in the same way: it counts as not installed, which stops the runner at the first one.
   */
  misfit(run: RunProcessResult, language: Language): StepResult | null {
    // Once there are events the program has understood everything, and the words may be about the work.
    const line = run.exitCode === 0 || run.stdoutTail.trim() ? undefined : run.stderrTail.split('\n').find(text => UNKNOWN_OPTION.test(text));
    if (line === undefined) return null;
    const version = WRITTEN_FOR[this.name];
    return failed({ ...UNSENT, exitConfirmed: exitKnown(run) }, 'not_installed', say(
      language,
      `这台电脑上的 ${this.title} 不认识集群用到的一个参数，版本可能太旧或太新（集群按 ${version} 写成）。请更新 ${this.title} 或本工作台。原话：${line.trim().slice(0, 300)}`,
      `The ${this.title} on this computer does not know an option that the fleet uses. It may be too old or too new: the fleet was written for ${version}. Update ${this.title} or this workbench. Its words: ${line.trim().slice(0, 300)}`,
    ));
  }

  private missing(language: Language): string {
    return say(language, `这台电脑上没有找到 ${this.title}`, `${this.title} was not found on this computer`);
  }
}

/** Runs the program with the prompt on stdin. Its own temp files go to the log folder and not to the system's. */
export function runCli(command: ResolvedCommand, args: string[], stdin: string, request: StepRequest, hidden: string[], onLine: (line: string) => void): Promise<RunProcessResult> {
  const { cwd, logDir, timeoutMs, signal } = request;
  return runProcess(command, args, {
    cwd, timeoutMs, signal, stdinText: stdin, onStdoutLine: onLine,
    env: scrubEnv({ ...process.env, NO_COLOR: '1', TEMP: logDir, TMP: logDir, TMPDIR: logDir }, hidden).env,
    stdoutLogPath: path.join(logDir, 'events.jsonl'), stderrLogPath: path.join(logDir, 'stderr.log'),
  });
}

/** The result of a step that was stopped from outside, or null when the program ended by itself. */
export function stoppedEarly(run: RunProcessResult, base: StepResult, request: StepRequest): StepResult | null {
  if (run.cancelled) return cancelled(base, request.language);
  return run.timedOut ? timedOut(base, request) : null;
}

/** False when a process of the step may still be working in its folder. */
export const exitKnown = (run: RunProcessResult): boolean =>
  !run.terminationWarning && !(run.spawnError && run.pid !== null && run.exitCode === null && run.signal === null);

/** The adapters word a failure in Chinese. In English missions the kind and the program's own words have to do. */
export function cliFailure(base: StepResult, failure: { kind: FailureKind; message: string }, own: string, language: Language, retryAfterMs?: number): StepResult {
  const kind = stepFailure(failure.kind);
  const message = say(language, failure.message, `${WORDS[kind] ?? 'The step failed'}: ${own.trim().slice(0, 300) || 'the program gave no reason'}`);
  return failed(base, kind, message, retryAfterMs);
}

function stepFailure(kind: FailureKind): StepFailure {
  if (kind === 'not_logged_in') return 'auth_failed';
  if (kind === 'effort_unsupported') return 'model_unavailable';
  return kind === 'snapshot_mismatch' ? 'unknown' : kind;
}

const WORDS: Partial<Record<StepFailure, string>> = {
  auth_failed: 'Not logged in, or the login has expired', not_installed: 'The program was not found', rate_limited: 'The usage limit was reached',
  model_unavailable: 'The model or effort is not available on this account', refusal: 'The model refused the request',
  invalid_output: 'The result does not have the asked form',
};

/** The name of a file as the project knows it. What lies outside the folder keeps its full name. */
export function projectPath(cwd: string, file: string): string {
  return within(cwd, path.resolve(cwd, file)) ?? file.replaceAll('\\', '/');
}
