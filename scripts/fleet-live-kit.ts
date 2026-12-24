/** What the parts of fleet-live.ts share: where they work, what they may still use, and how they say what came out. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FleetOptions } from '../src/fleet/assemble.js';
import type { StepRequest, StepResult, StepRunner } from '../src/fleet/contracts.js';
import { say } from '../src/fleet/say.js';
import type { AgentRole, Language, RunnerKind, Seat } from '../src/fleet/types.js';

/** What one small step uses at most, as far as anybody can say. Without this much left it is not started. */
export const SMALL_STEP = 80_000;
const STEP_MS = 5 * 60_000;

export interface Live {
  language: Language;
  /** Everything of this run lies below it. */
  folder: string;
  workbench: FleetOptions['workbench'];
  /** The folder of models.registry.json. */
  models: string;
  runners: ReadonlyMap<RunnerKind, StepRunner>;
  purse: Purse;
  results: Results;
  signal: AbortSignal;
}

/** The tokens of the whole run. A program that is at work cannot be held to them, so it is asked before each start. */
export class Purse {
  used = 0;
  usd = 0;

  constructor(private readonly most: number) {}

  get left(): number { return Math.max(0, this.most - this.used); }

  pay(tokens: number, usd: number | null): void {
    this.used += tokens;
    this.usd += usd ?? 0;
  }
}

/** One line for everything that was looked at. */
export class Results {
  failed = 0;

  constructor(private readonly language: Language, private readonly print: (line: string) => void) {}

  part(zh: string, en: string): void { this.print(`\n${say(this.language, zh, en)}`); }
  /** `seen`: what was there instead. Only shown when it is not as it should be. */
  check(ok: boolean, zh: string, en: string, seen = ''): boolean {
    if (!ok) this.failed += 1;
    this.line(ok ? say(this.language, '通过', 'ok') : say(this.language, '没通过', 'FAILED'), say(this.language, zh, en) + (ok || !seen ? '' : `: ${seen}`));
    return ok;
  }
  /** Neither good nor bad, but a person should know it. */
  note(zh: string, en: string): void { this.line(say(this.language, '说明', 'note'), say(this.language, zh, en)); }

  private line(mark: string, text: string): void { this.print(`  ${mark.padEnd(this.language === 'zh' ? 5 : 8)}${text}`); }
}

/** A git repository with these files in one commit. Nothing in it belongs to anybody. */
export function throwaway(folder: string, files: { [name: string]: string }): string {
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(folder, name), text);
  git(folder, 'init', '--quiet', '--initial-branch=main');
  git(folder, 'config', 'core.autocrlf', 'false');
  git(folder, 'add', '--all');
  git(folder, 'commit', '--quiet', '--no-verify', '-m', 'RoomDesk');
  return folder;
}

export function git(folder: string, ...args: string[]): string {
  const own = ['-c', 'user.name=RoomDesk', '-c', 'user.email=roomdesk@localhost', '-c', 'commit.gpgsign=false'];
  return execFileSync('git', [...own, ...args], { cwd: folder, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
}

/** Whether the next thing may begin. If not, the results say why. */
export function mayBegin({ results, signal }: Live, title: string, tokens: number, least = SMALL_STEP): boolean {
  if (tokens >= least && !signal.aborted) return true;
  return results.check(false, `${title}：没有开始，${signal.aborted ? '你停止了它' : '剩下的 token 不够'}`, `${title}: not started, ${signal.aborted ? 'you stopped it' : 'not enough tokens left'}`);
}

/** One step outside of a mission. Null when it was not started or came to nothing, which then stands in the results. */
export async function ask(
  live: Live, name: string, seat: Seat, role: AgentRole,
  order: Pick<StepRequest, 'agentId' | 'system' | 'prompt' | 'schema' | 'access'> & { cwd?: string },
): Promise<{ result: StepResult; logDir: string } | null> {
  const { language, folder, runners, purse, results, signal } = live;
  const title = `${seat.model}, ${name}`;
  if (!mayBegin(live, title, purse.left)) return null;
  const logDir = path.join(folder, 'steps', `${seat.runner}-${name}`);
  mkdirSync(logDir, { recursive: true });
  const result = await runners.get(seat.runner)!.run({
    missionId: 'live', stepId: name, role, language, seat, web: false, cwd: logDir, logDir, timeoutMs: STEP_MS, maxOutputTokens: 8_000, signal,
    tools: [], callTool: async () => ({ text: '', isError: true }), mayspend: () => true, ...order,
  });
  const { usage, usd, basis, failure } = result;
  // Nobody said what it used. Then it counts as much as it was allowed to use.
  purse.pay(usage ? usage.input + usage.output : basis === 'unknown' ? SMALL_STEP : 0, usd);
  const ok = results.check(result.status === 'ok', `${title}：有结果`, `${title}: came to a result`, `${failure?.kind} ${failure?.message}`);
  return ok ? { result, logDir } : null;
}
