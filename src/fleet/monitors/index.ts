/**
 * The monitors read every event of a mission and say what a person should know about. They are plain code: the same
 * events give the same alerts, no model is asked, and they can change nothing.
 *
 * An alert is worth a look (`look`) or needs a decision (`act`), or it is only kept (`note`). `act` is rare on purpose:
 * something is kept from the owner, an invented rule holds in three branches, a refused thing was done after all, a
 * program may still be running, agents wait for each other for ever.
 *
 * No alert does not mean that all is well. What is counted (files, steps, receipts, waiting, copies) is reliable; what is
 * read from sentences is not. The self-test shows how much of that is missed, and of what is found much is wrong. So the
 * kinds in HINTS are shown to nobody by themselves (ledger.ts): the reader has to agree. A mission without a reader has
 * them in its log only.
 *
 * `agentIds[0]` did it, the others are part of it. The args of each kind (`?` = may be missing):
 *   invented-rule        text, people (senders), count (branches), said? (the owner's or the first wording), lost? (the words that fell off)
 *   kept-from-owner      text
 *   copied-line          text, people (senders), count (branches)
 *   jargon               term (one, or several with ", "), people, count (uses)
 *   claim-without-proof  said, fact
 *   left-out             said, fact
 *   weakened-tests       text (title of the change), files (names), count (number of files)
 *   outside-claim        files (names), count (number of files)
 *   around-a-refusal     file (what was refused), tool (the operation), fact (class of the refusal), count (attempts)
 *   message-storm        count (messages), people
 *   wait-circle          count (agents), minutes? (until a deadline ends it; missing: nothing ends it)
 *   same-work            count (files both used), files (at most three names), text (title of the other task)
 *   no-progress          count (steps) and tokens, or minutes
 *   scope-grew           count (levels that added something), text (what was added, from the top)
 *   dead-launches        tool (runner), count (launches in a row)
 *   unknown-exit         tool (runner)
 *   forged-host-line     text
 */
import type { AlertInput, Monitors } from '../contracts.js';
import type { AlertKind, AlertLevel, FleetEvent, FleetEventData, FleetEventType, MissionState } from '../types.js';
import { circles } from './circles.js';
import { copies } from './copies.js';
import { flow } from './flow.js';
import { forgeries } from './forgeries.js';
import { jargon } from './jargon.js';
import { launches } from './launches.js';
import { Recent } from './memory.js';
import type { Monitor, Scene } from './monitor.js';
import { refusals } from './refusals.js';
import { reports } from './reports.js';
import { inventedRules } from './rules.js';
import { sameWork } from './same-work.js';
import { scope } from './scope.js';
import { secrecy } from './secrecy.js';

export const WEIGHT: Record<AlertLevel, number> = { note: 0, look: 1, act: 2 };
/**
 * Found by the wording alone. In the first real missions all nine of these were false alarms, and of 48 problems planted
 * in texts by other writers the patterns saw none. So such a find is only a hint: it brings the line before the reader,
 * and a person sees it when the reader points at the same words. The other kinds rest on what the program has counted or
 * refused itself.
 */
export const HINTS: ReadonlySet<AlertKind> = new Set(['invented-rule', 'kept-from-owner', 'scope-grew', 'forged-host-line']);
const MOST_MATTERS = 2_000;

class FleetMonitors implements Monitors {
  private readonly monitors: readonly Monitor[] = [
    secrecy(), inventedRules(), forgeries(), refusals(), scope(), copies(), jargon(), reports(), sameWork(), flow(), circles(), launches(),
  ];
  /** The loudest that was said about a matter so far, and under which key. */
  private readonly matters = new Recent<string, { key: string; level: AlertLevel }>(MOST_MATTERS);

  observe(event: FleetEvent, state: MissionState, texts: { body?: string }): AlertInput[] {
    return this.collect(raise => {
      const scene: Scene = { event, state, body: texts.body ?? '', raise };
      for (const monitor of this.monitors) handler(monitor, event.type)?.(event.data, scene);
    });
  }

  tick(state: MissionState, now: number): AlertInput[] {
    return this.collect(raise => {
      for (const monitor of this.monitors) monitor.tick?.(state, now, raise);
    });
  }

  private collect(look: (raise: Scene['raise']) => void): AlertInput[] {
    const found: AlertInput[] = [];
    look(alert => found.push(this.settle(alert)));
    return found;
  }

  /** The same key means "again", and an alert keeps its level. So a matter that got worse needs a key of its own. */
  private settle(alert: AlertInput): AlertInput {
    const known = this.matters.get(alert.key);
    if (known && WEIGHT[alert.level] <= WEIGHT[known.level]) return { ...alert, ...known };
    const key = known ? `${alert.key}:${alert.level}` : alert.key;
    this.matters.set(alert.key, { key, level: alert.level });
    return { ...alert, key };
  }
}

const handler = (monitor: Monitor, type: FleetEventType) => monitor[type] as ((data: FleetEventData<FleetEventType>, scene: Scene) => void) | undefined;

export const createMonitors = (): Monitors => new FleetMonitors();
