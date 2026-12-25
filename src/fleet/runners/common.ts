/** What all runners share: how a step ends without an answer, what stops it early, and how their models are listed. */
import type { ModelSpec } from '../../providers/types.js';
import type { ModelChoice, StepFailure, StepRequest, StepResult } from '../contracts.js';
import { say } from '../say.js';
import type { Language } from '../types.js';

/** A step of which nothing was sent, so that nothing was used. */
export const UNSENT: StepResult = {
  status: 'failed', text: '', json: null, usage: null, usd: 0, basis: 'registry_estimate', failure: null, exitConfirmed: true, tools: [],
};

export function failed(base: StepResult, kind: StepFailure, message: string, retryAfterMs?: number): StepResult {
  return { ...base, status: 'failed', failure: { kind, message, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) } };
}

export function cancelled(base: StepResult, language: Language): StepResult {
  return { ...failed(base, 'cancelled', say(language, '这一步被停止了。', 'The step was stopped.')), status: 'cancelled' };
}

export function timedOut(base: StepResult, { language, timeoutMs }: StepRequest): StepResult {
  const seconds = Math.round(timeoutMs / 1000);
  return { ...failed(base, 'timeout', say(language, `${seconds} 秒内没有结果。`, `No result within ${seconds} seconds.`)), status: 'timed_out' };
}

export function answered(base: StepResult, json: unknown, language: Language): StepResult {
  return json == null
    ? failed(base, 'invalid_output', say(language, '回答里没有可以读取的结果。', 'The answer holds no readable result.'))
    : { ...base, status: 'ok', json, failure: null };
}

/** Stops a step for the first reason that comes up. */
export class Deadline {
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  /** What is left of the time, counted from `since` while the clock runs. */
  private left: number;
  private since = 0;
  private why: 'cancelled' | 'timeout' | 'limit' | null = null;

  constructor(private readonly request: StepRequest) {
    this.left = request.timeoutMs;
    this.goOn();
    request.signal.addEventListener('abort', this.cancel, { once: true });
    if (request.signal.aborted) this.cancel();
  }

  get signal(): AbortSignal { return this.controller.signal; }
  get reason() { return this.why; }

  /** limit: the provider wants a longer pause than a step can wait for. */
  end(reason: 'cancelled' | 'timeout' | 'limit'): void {
    this.why ??= reason;
    this.controller.abort();
  }

  /** Waiting for a turn that this program gives out is not the agent's time. */
  hold(): void {
    clearTimeout(this.timer);
    this.left -= Date.now() - this.since;
  }

  goOn(): void {
    if (this.signal.aborted) return;
    this.since = Date.now();
    this.timer = setTimeout(() => this.end('timeout'), Math.max(0, this.left));
  }

  clear(): void {
    clearTimeout(this.timer);
    this.request.signal.removeEventListener('abort', this.cancel);
  }

  private readonly cancel = () => this.end('cancelled');
}

/**
 * The first model of a runner is the one to start with. Models that this installation has already chosen for its other
 * work come first, in that order; the others follow by price, the only measure of class in the registry.
 */
export function modelChoices(models: readonly ModelSpec[], chosen: readonly string[], efforts?: readonly string[]): ModelChoice[] {
  const rank = (model: ModelSpec) => chosen.includes(model.id) ? chosen.indexOf(model.id) : chosen.length;
  const price = (model: ModelSpec) => model.pricing?.outputPerMTok ?? 0;
  return [...models].sort((a, b) => rank(a) - rank(b) || price(b) - price(a)).map(model => {
    const usable = efforts ? model.efforts.filter(effort => efforts.includes(effort)) : model.efforts;
    return {
      id: model.id, family: model.family, efforts: usable, defaultEffort: usable.includes('high') ? 'high' : usable.at(-1) ?? '',
      inputPerMillion: model.pricing?.inputPerMTok ?? null, outputPerMillion: model.pricing?.outputPerMTok ?? null,
    };
  });
}
