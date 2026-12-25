/**
 * Pauses: a limit is reached, nobody is logged in, or a program does not work at all. No agent pays for that. A pause
 * reaches as far as its reason and no further: a command line program has one account for all its models, but every
 * vendor behind the API has a key and a limit of its own, and a model that is missing says nothing about the others.
 */
import type { StepFailure } from './contracts.js';
import type { Ledger } from './ledger.js';
import { say } from './say.js';
import { cut } from './turn.js';
import { pauseKey } from './state.js';
import type { PauseRow, RunnerKind, Seat } from './types.js';
import { openTickets } from './waits.js';

/** When nobody says how long a limit lasts. */
const UNKNOWN_MS = 15 * 60_000;
/** A service may say "at once" with every refusal. Without a shortest pause the mission would ask it again without end. */
const SHORTEST_MS = 5_000;
const LONGEST_MS = 8 * 24 * 3_600_000;
const SAME_MS = 60_000;
export const DEAD_LAUNCHES = 4;
const NAMES: Record<RunnerKind, string> = { 'claude-code': 'Claude Code', codex: 'Codex', api: 'API', scripted: 'scripted' };
type Reason = StepFailure | 'dead-launches';
const REASONS: Partial<Record<Reason, [string, string]>> = {
  rate_limited: ['那边暂时限量了', 'it takes no more requests for now'], auth_failed: ['没有登录，或者登录已经失效', 'nobody is logged in, or the login has expired'],
  not_installed: ['没有装好，或者版本不合适', 'it is not installed, or its version does not fit'], model_unavailable: ['选的模型现在用不了', 'the chosen model cannot be used now'],
  'dead-launches': ['连着几次启动都什么也没有做', 'it started several times in a row and did nothing'],
};
/** Time does not heal these; a person has to do something. */
const NEEDS_PERSON: readonly string[] = ['auth_failed', 'not_installed', 'dead-launches'] satisfies Reason[];

export class Pauses {
  /** Launches in a row that did nothing, by the key of the pause that would come of it. */
  private readonly dead = new Map<string, number>();

  constructor(private readonly ledger: Ledger, private readonly now: () => number) {}

  pause(seat: Seat, reason: Reason, message: string, retryAfterMs?: number): void {
    const { state } = this.ledger;
    const reach = reachOf(seat, reason);
    const key = pauseKey(reach);
    const until = NEEDS_PERSON.includes(reason) ? null : new Date(this.now() + pauseFor(retryAfterMs)).toISOString();
    const before = state.pauses[key];
    // Steps that were under way fail one after the other for the same reason. The longest pause holds.
    if (before && (before.until === null || (until !== null && until <= before.until))) return;
    this.ledger.write({ type: 'runner.paused', by: 'program', data: { key, ...reach, until, reason } });
    const asked = openTickets(state).filter(ticket => ticket.kind === 'runner' && ticket.about === key);
    // Steps that fail together for one reason name the same moment nearly to the second. That is no news for the person.
    const isSame = before?.reason === reason && before.until !== null && until !== null && Date.parse(until) - Date.parse(before.until) < SAME_MS;
    if (asked.length && isSame) return;
    // The question that is open names the shorter pause or the other reason, and the person would go by it.
    for (const { id } of asked) this.ledger.write({ type: 'ticket.answered', by: 'program', data: { id, answer: say(state.language, '停得更久了，见新的一条', 'the pause has become longer, see the new question'), by: 'nobody' } });
    const why = say(state.language, ...REASONS[reason] ?? [reason, reason]);
    const name = [NAMES[seat.runner], reach.model ?? reach.family].filter(Boolean).join(' · ');
    const lines = [
      say(state.language, `${name} 暂停了：${why}。`, `${name} is paused: ${why}.`),
      message.trim() && say(state.language, `它说：${cut(message, 600)}`, `It says: ${cut(message, 600)}`),
      // Whether it is tried again by itself also depends on how the mission stands, and that changes while the question is open. The page says it.
      until === null && say(state.language, '处理好之后请按「现在就试」。', 'Press “Try now” when that is solved.'),
    ];
    this.ledger.write({
      type: 'ticket.opened', by: 'program', data: {
        id: `t${state.next.ticket}`, kind: 'runner', agentId: null, about: key, options: ['resume'], ifNoAnswer: null, until, blocking: false,
        question: lines.filter(Boolean).join('\n'),
      },
    });
  }

  resume(key: string, by: 'owner' | 'program'): void {
    this.dead.delete(key);
    const { state } = this.ledger;
    if (!Object.hasOwn(state.pauses, key)) return;
    this.ledger.write({ type: 'runner.resumed', by, data: { key } });
    for (const ticket of openTickets(state)) {
      if (ticket.kind !== 'runner' || ticket.about !== key) continue;
      this.ledger.write({ type: 'ticket.answered', by, data: { id: ticket.id, answer: 'resume', by: by === 'owner' ? 'owner' : 'default' } });
    }
  }

  /** Ends the pauses whose time is over. */
  passTime(): void {
    for (const [key, { until }] of Object.entries(this.ledger.state.pauses)) {
      if (until !== null && Date.parse(until) <= this.now()) this.resume(key, 'program');
    }
  }

  /** Counts launches that left nothing at all. Several in a row are not bad luck. */
  count(seat: Seat, wasDead: boolean, message: string): void {
    const key = pauseKey(reachOf(seat, 'dead-launches'));
    const inRow = wasDead ? (this.dead.get(key) ?? 0) + 1 : 0;
    this.dead.set(key, inRow);
    if (inRow >= DEAD_LAUNCHES) this.pause(seat, 'dead-launches', message);
  }
}

/** Who else would fail for the same reason. */
function reachOf({ runner, family, model }: Seat, reason: Reason): Pick<PauseRow, 'runner' | 'family' | 'model'> {
  if (reason === 'model_unavailable') return { runner, family, model };
  return { runner, family: runner === 'api' ? family : null, model: null };
}

/** The number comes from outside, so it can be anything. */
function pauseFor(retryAfterMs: number | undefined): number {
  return retryAfterMs !== undefined && Number.isFinite(retryAfterMs) ? Math.min(LONGEST_MS, Math.max(SHORTEST_MS, retryAfterMs)) : UNKNOWN_MS;
}
