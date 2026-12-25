/**
 * Steps on an API key, through the same drivers as the chats. One step is one window: the model may call host tools as
 * often as it needs to and ends by handing in the result through a tool of its own, because no provider in the registry
 * is asked for a schema. There is no local process, so the end of a step is always known.
 */
import { z } from 'zod/v4';
import { estimateUsageUsd, reserveUsageUsd } from '../../chat/api-run-settings.js';
import { ModelThrottle } from '../../chat/model-throttle.js';
import type { ApiChatBinding, ResolvedSeat } from '../../chat/roster.js';
import type { ChatDriver, DriverInput, ToolReply } from '../../chat/types.js';
import { contextPolicy, type ContextPolicy } from '../../chat/window.js';
import { extractJson } from '../../core/validate.js';
import { requireModel } from '../../providers/registry.js';
import type { ModelSpec, ProviderUsage } from '../../providers/types.js';
import type { RunnerInfo, StepFailure, StepRequest, StepResult, StepRunner } from '../contracts.js';
import { say } from '../say.js';
import type { Language, Seat, StepUsage } from '../types.js';
import { answered, cancelled, Deadline, failed, modelChoices, timedOut, UNSENT } from './common.js';

const SUBMIT = 'step_submit';
/**
 * A prompt of the fleet has up to 72 KB, and pages of files come on top. Soft and hard are equal, because at the soft
 * limit the driver tells the model to use note tools that only chats have; `room` below says it in the fleet's words.
 */
const WINDOW: ContextPolicy = { ...contextPolicy(undefined, 'fleet', true), softTokens: 240_000, hardTokens: 240_000, initialMaxTokens: 80_000 };
/** From this part of the window on, every tool answer reminds the model to hand in before its work is lost. */
const FULL = 0.6;
/** A longer pause than this belongs to the engine: it gives the place to others and comes back later. */
const LONGEST_PAUSE_MS = 60_000;

export class ApiRunner implements StepRunner {
  readonly kind = 'api' as const;
  /** One for all missions, so that a limit that one agent runs into slows down everybody on that model. */
  private readonly throttle = new ModelThrottle();

  constructor(private readonly binding: ApiChatBinding, readonly concurrency: number) {}

  info(): RunnerInfo {
    const models = [...this.binding.registry.values()];
    const working = models.filter(model => this.driver({ model: model.id, effort: model.efforts[0]! }).capability.available);
    const chosen = this.binding.roster.seats.map(seat => seat.bindings.default.model);
    const reason = working.length ? undefined : models[0] ? this.driver({ model: models[0].id, effort: models[0].efforts[0]! }).capability.reason : '型号列表是空的';
    return {
      kind: this.kind, ok: working.length > 0, ...(reason ? { reason: `没有可用的 API 型号：${reason}` } : {}),
      paidBy: 'api-key', models: modelChoices(working, chosen), concurrency: this.concurrency,
    };
  }

  available(seat: Seat): ReturnType<StepRunner['available']> {
    const { available, reason } = this.driver(seat).capability;
    // Every maker has a key of its own, so what one seat lacks may be there for the others.
    return available ? { ok: true } : { ok: false, reason, missing: this.info().ok ? 'model' : 'runner' };
  }

  tryAgain(): void { this.throttle.tryAgain(); }

  async run(request: StepRequest): Promise<StepResult> {
    const { language } = request;
    const driver = this.driver(request.seat, request.maxOutputTokens);
    if (!driver.capability.available) return failed(UNSENT, 'model_unavailable', driver.capability.reason ?? '');
    const model = requireModel(this.binding.registry, request.seat.model, request.seat.effort);
    const meter = new Meter(model, request, this.binding.modelCheckStatus?.(model) === 'simulated');
    const deadline = new Deadline(request);
    const handIn = new HandIn(request.schema, language);
    const fullAt = (driver.capability.contextHard ?? WINDOW.hardTokens) * FULL;
    const stopped = (): StepResult => {
      const base = meter.account(true);
      if (deadline.reason === 'cancelled') return cancelled(base, language);
      // Time that went by in the queue of a limited model says nothing about the agent.
      const pause = meter.open ? 0 : this.pause(model);
      return pause > 0 ? failed(base, 'rate_limited', limited(language, model.id), pause) : timedOut(base, request);
    };
    try {
      const reply = await driver.invoke({
        ...identity(request), systemPrompt: request.system, prompt: request.prompt, signal: deadline.signal,
        tools: [...request.tools, { name: SUBMIT, description: say(language, '交出这一步的结果。只调用一次，放在最后。', 'Hand in the result of this step. Call it once, at the very end.'), inputSchema: request.schema }],
        onText: () => {},
        requestHooks: this.hooks(model, deadline, meter),
        reserveApiRequest: (_model, input, output) => meter.reserve(input, output),
        startApiRequest: () => meter.start(),
        settleApiRequest: (_model, usage) => meter.settle(usage),
        callTool: async (name, args) => {
          if (name === SUBMIT) return handIn.take(args);
          const answer = await request.callTool(name, args);
          return meter.context < fullAt ? answer : { ...answer, text: `${answer.text}\n\n${room(language)}` };
        },
      });
      if (reply.finishReason === 'cancelled') return { ...stopped(), text: reply.text };
      const base = { ...meter.account(false), text: reply.text };
      if (reply.finishReason === 'budget_pause') {
        return { ...failed(base, 'budget', say(language, '预算不够再发一次请求。', 'The budget does not cover another request.')), status: 'budget_pause' };
      }
      if (reply.finishReason === 'refusal') return failed(base, 'refusal', say(language, `${model.id} 拒绝了这个请求。`, `${model.id} refused the request.`));
      if (reply.finishReason !== 'completed') {
        return failed(base, 'invalid_output', say(language, `回答没有写完（${reply.finishReason}）。`, `The answer was not finished (${reply.finishReason}).`));
      }
      return answered(base, handIn.result ?? extractJson(reply.text), language);
    } catch (error) {
      if (deadline.signal.aborted) return stopped();
      const { status, message, retryAfterMs } = error as Error & { status?: number; retryAfterMs?: number };
      // A request that was answered with an error costs nothing. One that broke off may have been worked on.
      const base = meter.account(status === undefined);
      return status === 429 ? failed(base, 'rate_limited', limited(language, model.id), retryAfterMs) : failed(base, failureOf(status), message);
    } finally {
      deadline.clear();
    }
  }

  private driver(seat: Pick<Seat, 'model' | 'effort'>, maxOutputTokens = WINDOW.maxOutputTokens): ChatDriver {
    const resolved: ResolvedSeat = {
      id: 'fleet', kind: 'worker', promptFile: 'worker.md', strengths: '', binding: { model: seat.model, effort: seat.effort, delegation: 'none' },
      can: { askUser: false, delegateSeats: [], writeMain: false, writeIsolated: false, integrate: false, acceptance: false, exec: false },
    };
    return this.binding.resolveDriver(resolved, undefined, { ...WINDOW, maxOutputTokens });
  }

  private hooks(model: ModelSpec, deadline: Deadline, meter: Meter): DriverInput['requestHooks'] {
    const hooks = this.throttle.hooks(model.id, null);
    const leaveWhenLong = () => { if (this.pause(model) > LONGEST_PAUSE_MS) deadline.end('limit'); };
    return {
      ...hooks,
      beforeAttempt: signal => {
        leaveWhenLong();
        // The line at a model is the program's own. With many agents on one model it can take longer than a whole step may.
        deadline.hold();
        return Promise.resolve(hooks.beforeAttempt!(signal)).finally(() => deadline.goOn());
      },
      onRateLimit: pause => {
        hooks.onRateLimit!(pause);
        meter.open = false;
        leaveWhenLong();
      },
    };
  }

  /** How long the provider still wants to be left alone with this model. */
  private pause(model: ModelSpec): number {
    return (this.throttle.metrics(model.id)?.cooldownUntil ?? 0) - Date.now();
  }
}

/** Counts what the requests of one step use, and asks before each of them whether the budget still covers it. */
class Meter {
  /** Tokens in the window after the last answer. */
  context = 0;
  /** A request is on its way. Turned down for a rate limit, it is not: that costs nothing. */
  open = false;
  private readonly used: StepUsage = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 };
  private usd: number | null = 0;
  private answers = 0;
  private setAside: number | null = 0;

  constructor(private readonly model: ModelSpec, private readonly request: StepRequest, private readonly simulated: boolean) {}

  reserve(input: number, output: number): boolean {
    // The driver counts one token for every new byte. Three bytes are close to the truth in English and in Chinese.
    const expected = this.context + Math.ceil((input - this.context) / 3);
    this.setAside = reserveUsageUsd(this.model, expected, output);
    return this.request.mayspend(this.used.input + this.used.output + expected + output, plus(this.usd, this.setAside));
  }

  /** Called again when the request is repeated after an error. */
  start(): void { this.open = true; }

  settle(usage: Omit<ProviderUsage, 'type'> | undefined): void {
    if (!usage) return;
    this.open = false;
    this.answers += 1;
    this.context = usage.input + usage.output;
    this.used.input += usage.input;
    this.used.cachedInput += usage.cachedInput;
    this.used.cacheWrite += usage.cacheWrite ?? 0;
    this.used.output += usage.output;
    this.used.reasoning += usage.reasoning ?? 0;
    this.usd = plus(this.usd, estimateUsageUsd(this.model, usage));
  }

  /** `cutOff`: a request without an answer may still be billed. Nobody says how much, so what was set aside for it counts. */
  account(cutOff: boolean): StepResult {
    const lost = cutOff && this.open;
    const usd = lost ? plus(this.usd, this.setAside) : this.usd;
    const basis = this.simulated ? 'simulated' : lost || usd === null ? 'unknown' : 'registry_estimate';
    return { ...UNSENT, usage: this.answers ? { ...this.used } : null, usd, basis };
  }
}

/** So many mistakes of a result are named one by one. */
const PROBLEMS = 20;

/** Takes the result. The model gets one chance to correct it, which is cheaper than a new step. */
class HandIn {
  result: unknown;
  private corrected = false;
  /** Of the request and not of a step: the reader hands in something else. */
  private readonly schema: z.ZodType;

  constructor(schema: StepRequest['schema'], private readonly language: Language) {
    this.schema = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  }

  take(args: unknown): ToolReply {
    const checked = this.schema.safeParse(args);
    if (checked.success || this.corrected) {
      this.result = args;
      return { text: 'ok', stop: 'completed' };
    }
    this.corrected = true;
    const { issues } = checked.error;
    const more = issues.length - PROBLEMS;
    const problems = [
      ...issues.slice(0, PROBLEMS).map(issue => `${issue.path.join('.') || SUBMIT}: ${issue.message}`),
      ...(more > 0 ? [say(this.language, `另外还有 ${more} 处不对，多半是同样的问题，请整份检查一遍`, `${more} more places are wrong, most likely in the same way. Check the whole result`)] : []),
    ].join('\n');
    return { text: `${say(this.language, '结果的格式不对，请改正后再交一次：', 'The result has the wrong shape. Correct it and hand it in again:')}\n${problems}`, isError: true };
  }
}

/** The records that the driver of the chats wants to have around a call. Only the ids are used. */
function identity(request: StepRequest): Pick<DriverInput, 'chatId' | 'task' | 'invocation' | 'directory'> {
  const now = new Date().toISOString();
  return {
    chatId: request.missionId, directory: request.cwd,
    task: {
      id: request.agentId, turnId: request.missionId, role: 'fleet', goal: '', status: 'running', createdAt: now, updatedAt: now,
      segment: 0, invocationIds: [], noProgressSegments: 0, mode: 'read',
    },
    invocation: {
      id: request.stepId, taskId: request.agentId, segment: 0, status: 'running', startedAt: now, toolCount: 0,
      promptVersion: 'fleet', inputEstimate: 0, contextWindow: null, contextUsed: null,
    },
  };
}

const plus = (sum: number | null, more: number | null) => sum === null || more === null ? null : sum + more;

function failureOf(status: number | undefined): StepFailure {
  // 402: the account has no money left.
  if (status === 401 || status === 402 || status === 403) return 'auth_failed';
  return status === 404 ? 'model_unavailable' : 'unknown';
}

const limited = (language: Language, model: string) =>
  say(language, `${model} 到了用量或速率限制。`, `${model} has reached its usage or rate limit.`);

const room = (language: Language) => say(language,
  `这一步的窗口快满了。现在就用 ${SUBMIT} 交出结果；没做完的写进 notes，next 写 continue。`,
  `The window of this step is nearly full. Hand in now with ${SUBMIT}; put what is left into notes and set next to continue.`);
