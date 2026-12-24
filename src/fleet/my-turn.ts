/**
 * For work that holds up everything else for some milliseconds and cannot be done in the background: starting a program,
 * giving a file its name (both 5 to 15 ms on Windows). When a dozen agents or missions want that at the same moment, there
 * is a turn of the event loop between any two of them, so that a page and the other missions do not wait for all twelve.
 */
const waiting: (() => void)[] = [];
let free = true;

/** Runs the work now when nobody else was before it in this turn, otherwise as soon as it is next. */
export function inTurn(work: () => void): void {
  if (!free) { waiting.push(work); return; }
  free = false;
  setImmediate(next);
  work();
}

export const myTurn = (): Promise<void> => new Promise(resolve => { inTurn(resolve); });

function next(): void {
  free = true;
  const work = waiting.shift();
  if (work) inTurn(work);
}
