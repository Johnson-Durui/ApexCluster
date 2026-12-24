/**
 * A limit on heavy work. Hundreds of agents wait for models at no cost, but every test run, build or installation wants
 * the whole computer. All missions share one Gate for that; a lane with a single slot is a Gate too.
 */
export class Gate {
  private free: number;
  private readonly waiting: { enter: () => void; priority: boolean }[] = [];

  constructor(slots: number) {
    if (!Number.isInteger(slots) || slots < 1) throw new RangeError(`A gate needs at least one slot, not ${slots}`);
    this.free = slots;
  }

  /** Runs the work when there is room, in the order of the calls. With `priority` it goes before everything that still waits without. */
  async run<T>(work: () => Promise<T>, priority = false): Promise<T> {
    if (this.free > 0) this.free--;
    else await this.turn(priority);
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next.enter();
      else this.free++;
    }
  }

  private turn(priority: boolean): Promise<void> {
    return new Promise(enter => {
      const behind = priority ? this.waiting.findIndex(item => !item.priority) : -1;
      this.waiting.splice(behind < 0 ? this.waiting.length : behind, 0, { enter, priority });
    });
  }
}
