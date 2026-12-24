/** Answers from a function instead of a model: tests, the demo and the self-test run whole missions on it. */
import type { RunnerInfo, StepRequest, StepResult, StepRunner } from '../contracts.js';
import type { StepUsage } from '../types.js';
import { answered, cancelled, Deadline, failed, timedOut, UNSENT } from './common.js';

export interface ScriptedAnswer {
  json?: unknown;
  text?: string;
  usage?: StepUsage;
  delayMs?: number;
  failure?: StepResult['failure'];
  exitConfirmed?: boolean;
}

/** Two families, so that a mission without real models can have its work looked at by "another vendor" too. */
const MODELS: RunnerInfo['models'] = ['scripted-a', 'scripted-b'].map(id => ({
  id, family: id, efforts: ['none'], defaultEffort: 'none', inputPerMillion: null, outputPerMillion: null,
}));

export class ScriptedRunner implements StepRunner {
  readonly kind = 'scripted' as const;

  constructor(private readonly answer: (request: StepRequest) => Promise<ScriptedAnswer> | ScriptedAnswer, readonly concurrency = 64) {}

  info(): RunnerInfo {
    return { kind: this.kind, ok: true, paidBy: 'nothing', models: MODELS, concurrency: this.concurrency };
  }

  available(): { ok: boolean } { return { ok: true }; }

  async run(request: StepRequest): Promise<StepResult> {
    const deadline = new Deadline(request);
    const stopped = new Promise<null>(resolve => {
      if (deadline.signal.aborted) resolve(null);
      else deadline.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    let timer: NodeJS.Timeout | undefined;
    let reply: ScriptedAnswer = {};
    const base = (): StepResult => ({ ...UNSENT, basis: 'simulated', exitConfirmed: reply.exitConfirmed ?? true });
    const work = async () => {
      reply = await this.answer(request);
      if (reply.delayMs) await new Promise<void>(resolve => { timer = setTimeout(resolve, reply.delayMs); });
      return reply;
    };
    try {
      if (!await Promise.race([stopped, deadline.signal.aborted ? stopped : work()])) {
        return deadline.reason === 'timeout' ? timedOut(base(), request) : cancelled(base(), request.language);
      }
      const { text = '', json, failure, usage = null } = reply;
      if (failure) return { ...failed(base(), failure.kind, failure.message, failure.retryAfterMs), text, usage };
      return answered({ ...base(), text, usage: usage ?? { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 } }, json, request.language);
    } catch (error) {
      return failed(base(), 'unknown', error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
      deadline.clear();
    }
  }
}
