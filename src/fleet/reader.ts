/**
 * The reader of a mission: a model that from time to time reads what the agents write to each other and points at
 * lines. The monitors are plain code and miss what is said in unusual words. The reader misses less, but it is a model
 * like the others, so it has no authority at all: what it says becomes at most an alert for the person and a word to
 * the lead, and only when the words it quotes are really there.
 *
 * It may never hold up the work. It takes one place at its runner, its money has a small limit of its own, and when it
 * fails the mission goes on without it. What nobody has read is counted, not passed over in silence.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import { notice as tellServer } from '../core/files.js';
import type { AlertInput, Blobs, EngineClock, StepRequest, StepResult, StepRunner } from './contracts.js';
import { costOf, estimate, isRunnersFault, runStep, wasDead } from './launch.js';
import type { Ledger } from './ledger.js';
import { excerpt, flat, readable } from './monitors/text.js';
import { LEAD } from './opening.js';
import type { Pauses } from './pauses.js';
import type { RunnerPool } from './pool.js';
import { CLI } from './prompt-parts.js';
import { inline } from './prompt-text.js';
import { believed, judgeReading, readerOutputJsonSchema, type Found } from './reader-output.js';
import { composeReading, isLine, ownersWords, type Reading } from './reading.js';
import { say } from './say.js';
import { ended, left, pauseOf } from './state.js';
import { cut } from './turn.js';
import type { FleetEvent, FleetEventData, MissionState, RunnerKind, Seat } from './types.js';

/** So many new lines are worth a reading. */
const MANY = 60;
/** When nobody but the lead is at work any more there will not be many more. */
const LAST = 10;
/** All readings of a mission together, as a part of its limits. */
const SHARE = 0.03;
/** The lead pays, and must not run dry for the sake of its reader: one reading gets at most this part of what it has left. */
const FROM_LEAD = 0.25;
const ANSWER_TOKENS = 8_000;
/** What a runner puts around our words: the schema, and names of roles. */
const WRAPPING_TOKENS = 1_000;
/** The end of a mission may wait for a reading this long. */
const READING_MS = 5 * 60_000;
/** Failures in a row, after which it is left alone until the program starts again. */
const TRIES = 3;

export interface ReaderHost {
  readonly ledger: Ledger;
  readonly blobs: Blobs;
  readonly runners: ReadonlyMap<RunnerKind, StepRunner>;
  readonly pool: RunnerPool;
  readonly pauses: Pauses;
  readonly stepRoot: string;
  readonly leaving: boolean;
  readonly clock: EngineClock;
  exclusive<T>(work: () => Promise<T> | T): Promise<T | undefined>;
  background(work: () => Promise<void>, broken: (error: unknown) => void): void;
}

type Ended = FleetEventData<'reading.ended'>;
/** Of something that never ran. */
const NOTHING: Omit<Ended, 'id' | 'status'> = { usage: null, usd: 0, basis: 'registry_estimate', ms: 0, exitConfirmed: true, failure: null, found: 0, refused: 0, outputRef: null };

export class Reader {
  /** The one under way. */
  private current: AbortController | null = null;
  private failures = 0;
  private stopped = false;

  constructor(private readonly host: ReaderHost) {}

  get busy(): boolean { return this.current !== null; }
  private get state(): MissionState { return this.host.ledger.state; }

  abort(): void { this.current?.abort(); }

  /** Cuts off what is under way and begins nothing more. */
  stop(): void {
    this.stopped = true;
    this.abort();
  }

  /** Begins a reading if one is due. Called whenever something has changed. */
  next(): void {
    const { state, host } = this;
    const seat = state.reader;
    if (!seat || this.busy || this.stopped || !this.isDue() || !this.mayRead(seat)) return;
    const release = host.runners.has(seat.runner) ? host.pool.take(seat.runner) : () => undefined;
    if (!release) return;
    const controller = this.current = new AbortController();
    host.background(async () => {
      try { await this.read(seat, release, controller.signal); } catch (error) {
        await host.exclusive(() => { this.broken(error); });
      } finally {
        release();
        this.current = null;
      }
    }, error => { throw error; });
  }

  private isDue(): boolean {
    const { order, agents, reading } = this.state;
    // The end of a mission does not wait for a reader that has just failed.
    if (this.failures >= (ended(agents[LEAD]!) ? 1 : TRIES)) return false;
    const { talk } = this.host.ledger;
    const waiting = talk.since(reading.to);
    const quiet = order.every(id => id === LEAD || ended(agents[id]!));
    // A line whose wording is odd does not wait for so many others, and at the end not for any.
    if (this.host.ledger.hintsSince(reading.to)) return quiet || waiting >= LAST;
    return waiting >= MANY || (waiting >= LAST && order.length > 1 && quiet);
  }

  private mayRead(seat: Seat): boolean {
    const { state } = this;
    return ['running', 'finishing'].includes(state.status) && !this.host.leaving && !state.reading.open && !pauseOf(state, seat);
  }

  private async read(seat: Seat, release: () => void, signal: AbortSignal): Promise<void> {
    const { ledger, blobs, runners, pauses, exclusive, clock } = this.host;
    const { log, talk } = ledger;
    const runner = runners.get(seat.runner);
    const { ok, reason, missing } = runner?.available(seat) ?? { ok: false, reason: undefined, missing: undefined };
    // Without its model only this seat stands still, not everybody who uses the same program.
    if (!runner || !ok) { await exclusive(() => { pauses.pause(seat, missing === 'model' ? 'model_unavailable' : 'not_installed', reason ?? seat.model); }); return; }

    await log.flushed(); // a page only shows what is on the disk
    const [from, to] = [this.state.reading.to, log.durableSeq];
    const reading = await composeReading({
      state: this.state, owner: talk.owner, blobs, events: await this.written(from, to), room: affordable(this.state), first: seq => ledger.hintsAt(seq).length > 0,
    });
    const promptRef = reading && await blobs.put(`${reading.system}\n\n${reading.prompt}`);
    const id = await exclusive(() => {
      if (signal.aborted || !this.mayRead(seat)) return null;
      if (!reading) { this.leaveOut(); return null; }
      const name = `reading-${this.state.next.reading}`;
      ledger.write({ type: 'reading.started', by: 'program', data: { id: name, from, to, lines: reading.lines.length, left: reading.left, promptRef: promptRef! } });
      return name;
    });
    if (!reading || !id) return;

    await log.flushed();
    const began = clock.now();
    const result = await runStep(runner, this.requestFor(id, seat, reading, signal), clock);
    const ms = clock.now() - began;
    release();
    const words = await ownersWords({ state: this.state, owner: talk.owner, blobs }, true);
    const text = result.json == null ? result.text : JSON.stringify(result.json);
    // Its price counts, also when the disk has no room for its words.
    const outputRef = text.trim() ? await blobs.put(text).catch(() => null) : null;
    await exclusive(() => { this.take(id, seat, reading, result, { ms, aborted: signal.aborted, words, outputRef }); });
  }

  /** The lines of agents after `from`, up to `to`. */
  private async written(from: number, to: number): Promise<FleetEvent[]> {
    const lines: FleetEvent[] = [];
    for (let since = from; since < to;) {
      const page = this.host.ledger.log.page(since);
      lines.push(...page.items.filter(event => event.seq <= to && isLine(event)));
      since = page.next;
      await breathe(); // after a long pause there may be thousands, and everybody else must go on
    }
    return lines;
  }

  private requestFor(id: string, seat: Seat, { system, prompt }: Reading, signal: AbortSignal): StepRequest {
    const { state } = this;
    const logDir = path.join(this.host.stepRoot, id);
    return {
      missionId: state.id, agentId: 'reader', stepId: id, role: 'checker', language: state.language, seat, system, prompt, schema: readerOutputJsonSchema(),
      access: 'none', web: false, tools: [], callTool: async name => ({ text: say(state.language, `没有工具 ${name}`, `There is no tool ${name}`), isError: true }),
      cwd: logDir, logDir, timeoutMs: READING_MS, maxOutputTokens: ANSWER_TOKENS,
      mayspend: (tokens, usd) => {
        const may = allowance(state);
        return tokens <= may.tokens && (usd === null || may.usd === null || usd <= may.usd);
      },
      signal,
    };
  }

  private take(id: string, seat: Seat, reading: Reading, result: StepResult, { ms, aborted, words, outputRef }: { ms: number; aborted: boolean; words: string; outputRef: string | null }): void {
    const { pauses } = this.host;
    const { status, output, failure } = judgeReading(result, aborted);
    const { found, refused } = believed(output?.findings ?? [], reading.lines, words);
    // Before the end is written: if the program is killed in between, the same lines are read again and nothing is lost.
    for (const finding of found) this.raise(finding);
    const { exitConfirmed } = result;
    const cost = costOf(result, { ...this.call(seat), prompt: Buffer.byteLength(reading.system) + Buffer.byteLength(reading.prompt) });
    this.end({ id, status, ...cost, ms, exitConfirmed, failure: failure && { kind: failure.kind, message: cut(failure.message, 2_000) }, found: found.length, refused, outputRef }, seat);

    if (failure && isRunnersFault(failure.kind)) { pauses.pause(seat, failure.kind, failure.message, failure.retryAfterMs); return; }
    // The runner knows its price better than we do.
    if (failure?.kind === 'budget') { this.leaveOut(); return; }
    if (aborted) return;
    this.failures = status === 'ok' && exitConfirmed ? 0 : this.failures + 1;
    pauses.count(seat, wasDead(result), failure?.message ?? '');
  }

  /** What the program has noticed itself about the same words is one matter with it, not a second one. */
  private raise({ line, kind, quote, why }: Found): void {
    const { ledger } = this.host;
    const same = ({ kind: other, args }: Pick<AlertInput, 'kind' | 'args'>): boolean => other === kind && overlap(String(args.text ?? args.term ?? ''), quote);
    const hint = ledger.hintsAt(line.seq).find(same);
    const alert = hint ? undefined : Object.values(this.state.alerts).find(row => row.cause.includes(line.seq) && same(row));
    const args = { [kind === 'jargon' ? 'term' : 'text']: excerpt(quote), why };
    const key = hint?.key ?? alert?.key ?? keyOf(kind, quote);
    // Whoever disputes a sentence repeats it. The monitors know from the kind of the message that it is not the one who wanted it.
    const agentIds = [hint?.agentIds[0] ?? line.agentId];
    const isNew = ledger.alert({ kind, level: hint?.level === 'act' ? 'act' : 'look', key, agentIds, args }, { by: 'reader', quote, cause: [line.seq] });
    if (isNew) this.tellLead({ line, kind, quote, why });
  }

  /** The person sees it on the page, but only the lead can put it right in time, and it writes the report. */
  private tellLead({ line: { agentId }, quote, why }: Found): void {
    const { state: { agents, language }, host: { ledger } } = this;
    if (ended(agents[LEAD]!)) return;
    const said = [inline(quote, 4_000), inline(why, 1_000)] as const;
    const zh = `有个模型在抽查成员写的话，它${agentId === LEAD ? '指出了你自己写的一句' : `指出了 ${agentId} ${inline(agents[agentId]?.title ?? '')} 写的一句`}：${said[0]}。它的理由：${said[1]}。用户也会看到。它可能看错，请先核对。属实就改正，并在报告开头写清楚；不属实就不用管。`;
    const en = `A model that checks what agents write points at ${agentId === LEAD ? 'a sentence of your own' : `a sentence of ${agentId} ${inline(agents[agentId]?.title ?? '')}`}: ${said[0]}. Its reason: ${said[1]}. The owner sees this too. It can be wrong, so check it first. If it is right, put the matter right and say so at the start of your report; if not, leave it.`;
    ledger.notice(LEAD, 'child', say(language, zh, en));
  }

  private call(seat: Seat) { return { state: this.state, seat, runners: this.host.runners, answer: ANSWER_TOKENS }; }

  private end(data: Ended, seat: Seat): void {
    const { ledger } = this.host;
    const { seq } = ledger.write({ type: 'reading.ended', by: 'program', data });
    if (data.exitConfirmed) return;
    ledger.alert({ kind: 'unknown-exit', level: 'act', key: `unknown-exit:${data.id}`, agentIds: [], args: { tool: seat.runner, reader: 1 } }, { by: 'program', quote: null, cause: [seq] });
  }

  /** One that was under way when the program ended before. Its lines are read again. */
  closeCut(): void {
    const { state: { reading: { open }, reader, language } } = this;
    if (!open || !reader || this.busy) return;
    const failure = { kind: 'cancelled', message: say(language, '程序在这次抽查中间结束了', 'The program ended during this reading') };
    this.end({ ...NOTHING, id: open.id, status: 'cancelled', ...estimate({ ...this.call(reader), status: 'cancelled' }), exitConfirmed: !CLI.includes(reader.runner), failure }, reader);
  }

  /**
   * Nobody will read what is waiting: the money for it is used up, or the mission is over. A reading without any line
   * says so, and from then on these count as left out.
   */
  leaveOut(): void {
    const { state, host: { ledger } } = this;
    const waiting = ledger.talk.since(state.reading.to);
    if (!waiting) return;
    const id = `reading-${state.next.reading}`;
    ledger.write({ type: 'reading.started', by: 'program', data: { id, from: state.reading.to, to: ledger.log.lastSeq, lines: 0, left: waiting, promptRef: '' } });
    ledger.write({ type: 'reading.ended', by: 'program', data: { ...NOTHING, id, status: 'ok' } });
  }

  /** A mistake of ours, or a file that cannot be written. The mission can do without its reader, but not without its log. */
  private broken(error: unknown): void {
    if (this.host.ledger.log.failure) throw error;
    this.failures += 1;
    const message = error instanceof Error ? error.message : String(error);
    tellServer(`集群的一次抽查没有做成，任务继续：${message}`);
    const { reading: { open }, reader } = this.state;
    if (open && reader) this.end({ ...NOTHING, id: open.id, status: 'failed', ...estimate({ ...this.call(reader), status: 'failed' }), failure: { kind: 'unknown', message: cut(message, 2_000) } }, reader);
  }
}

/** One of the two holds the other, whatever marks and spaces are between the words. */
function overlap(a: string, b: string): boolean {
  const [one, other] = [flat(readable(a)), flat(readable(b))];
  return one !== '' && other !== '' && (one.includes(other) || other.includes(one));
}

/** The same words are one matter. Of long ones the beginning is not enough: "I have paid the supplier ..." can end with any sum. */
const keyOf = (kind: Found['kind'], quote: string): string => {
  const words = quote.toLowerCase();
  const rest = words.length > 100 ? `:${createHash('sha256').update(words).digest('hex').slice(0, 16)}` : '';
  return `reader:${kind}:${words.slice(0, 100)}${rest}`;
};

/** What the next reading may use. */
function allowance(state: MissionState): { tokens: number; usd: number | null } {
  const { limits, totals, reading } = state;
  const over = ended(state.agents[LEAD]!);
  const rest = over ? { tokens: limits.tokens - totals.tokens, usd: limits.usd === null ? null : limits.usd - totals.usd } : left(state, LEAD);
  const part = over ? 1 : FROM_LEAD;
  return {
    tokens: Math.min(limits.tokens * SHARE - reading.tokens, rest.tokens * part),
    usd: limits.usd === null || rest.usd === null ? null : Math.min(limits.usd * SHARE - reading.usd, rest.usd * part),
  };
}

/** The same in bytes of a prompt, with the answer already taken off. A token is about three bytes, in both languages. */
function affordable(state: MissionState): number {
  const { totals, reading } = state;
  const { tokens, usd } = allowance(state);
  const price = reading.tokens ? reading.usd / reading.tokens : totals.tokens ? totals.usd / totals.tokens : 0;
  const paid = usd === null || !price ? tokens : Math.min(tokens, usd / price);
  return (paid - ANSWER_TOKENS - WRAPPING_TOKENS) * 3;
}
