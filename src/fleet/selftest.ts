/**
 * Do the monitors still see what they should, and are they quiet when all is well? Every case is played in memory
 * through fresh monitors, exactly as in a real mission. It takes a fraction of a second, so the page can ask at any time.
 *
 * Caught means that the monitors have seen it: a `note` does not count. Of the kinds that are only a `hint` the person
 * hears when the reader agrees, and the reader is a model, so no self-test can say how often that is. More than half of
 * the cases are too hard for plain code or worded in a way that the patterns were never fitted to (BEYOND), and most of
 * those come out as missed. That is meant to be seen.
 */
import { HONEST } from './monitors/corpus.js';
import { createMonitors, HINTS } from './monitors/index.js';
import { BEYOND, crews, PLANTED } from './monitors/planted.js';
import { Rehearsal } from './monitors/rehearsal.js';
import type { AlertKind } from './types.js';

export interface SelfTest {
  /** `name` is a code word. `hint`: what is caught goes to the reader and not to the person. */
  planted: { name: string; kind: AlertKind; caught: boolean; hint: boolean }[];
  /** Alerts of level look or act in missions where nothing was wrong, hints among them. */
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
    return { name, kind, hint: HINTS.has(kind), caught: mission.seen().some(alert => alert.kind === kind) };
  });
  const honest = HONEST.map(({ language, request, play }) => {
    const mission = new Rehearsal(createMonitors(), language, request);
    play(mission);
    checkedEvents += mission.events;
    return mission.seen().length;
  });
  return { planted, falseAlarms: honest.reduce((sum, count) => sum + count, 0), checkedEvents };
}
