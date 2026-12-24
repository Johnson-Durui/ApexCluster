import type { ToolDigest } from './types.js';

/** The digests of a step become part of one event of the log, and an event has a largest size. */
const MAX_ROWS = 400;
const MAX_TARGET = 160;

/** What a step touched. The same operation on the same target is one row with a number. */
export class ToolTally {
  private readonly rows = new Map<string, ToolDigest>();

  add(op: ToolDigest['op'], target: string, ok: boolean): void {
    const short = target.length > MAX_TARGET ? `${target.slice(0, MAX_TARGET - 1)}…` : target;
    const key = (name: string) => `${op} ${ok} ${name}`;
    const name = this.rows.has(key(short)) || this.rows.size < MAX_ROWS ? short : '…';
    const row = this.rows.get(key(name)) ?? { op, target: name, ok, times: 0 };
    row.times += 1;
    this.rows.set(key(name), row);
  }

  list(): ToolDigest[] {
    return [...this.rows.values()].map(row => ({ ...row }));
  }
}
