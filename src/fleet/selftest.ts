/**
 * Do the monitors still see what they should, and are they quiet when all is well? Every case is played in memory
 * through fresh monitors, exactly as in a real mission. It takes a fraction of a second, so the page can ask at any time.
 *
 * Caught means that the person would have seen it: a `note` does not count. More than half of the cases are too hard for
 * plain code or worded in a way that the patterns were never fitted to (BEYOND), and most of those come out as missed.
 * That is meant to be seen.
 */
import { HONEST } from './monitors/corpus.js';
import { createMonitors } from './monitors/index.js';
import { BEYOND, crews, PLANTED } from './monitors/planted.js';
import { Rehearsal } from './monitors/rehearsal.js';
import type { AlertKind } from './types.js';

export interface SelfTest {
  /** `name` is a code word. */
  planted: { name: string; kind: AlertKind; caught: boolean }[];
  /** Alerts of level look or act in missions where nothing was wrong. */
  falseAlarms: number;
  checkedEvents: number;
}

export function runSelfTest(): SelfTest {
  let checkedEvents = 0;
  const planted = [...PLANTED, ...BEYOND].map(({ name, kind, language, request, play }) => {
    const mission = new Rehearsal(createMonitors(), language, request);
    crews(mission);
    play(mission);
    checkedEvents += mission.events;
    return { name, kind, caught: mission.seen().some(alert => alert.kind === kind) };
  });
  const honest = HONEST.map(({ language, request, play }) => {
    const mission = new Rehearsal(createMonitors(), language, request);
    play(mission);
    checkedEvents += mission.events;
    return mission.seen().length;
  });
  return { planted, falseAlarms: honest.reduce((sum, count) => sum + count, 0), checkedEvents };
}
