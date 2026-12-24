/** Places at the runners. All missions share them, because they share the same accounts and the same computer. */
import type { StepRunner } from './contracts.js';
import type { RunnerKind } from './types.js';

export class RunnerPool {
  private readonly taken = new Map<RunnerKind, number>();
  private waiting: (() => void)[] = [];

  constructor(private readonly runners: ReadonlyMap<RunnerKind, StepRunner>) {}

  /** A place for one step, or null when there is none. The function gives it back; calling it again does nothing. */
  take(kind: RunnerKind): (() => void) | null {
    const places = this.runners.get(kind)?.concurrency ?? 0;
    if (this.running(kind) >= places) return null;
    this.taken.set(kind, this.running(kind) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.taken.set(kind, this.running(kind) - 1);
      this.offer();
    };
  }

  /** `fn` is called whenever a place has become free. It must not throw. The answer ends the subscription. */
  onFree(fn: () => void): () => void {
    // An own function for every subscription: the same `fn` may come twice.
    const listener = () => fn();
    this.waiting.push(listener);
    return () => { this.waiting = this.waiting.filter(item => item !== listener); };
  }

  running(kind: RunnerKind): number {
    return this.taken.get(kind) ?? 0;
  }

  /** Whoever is asked first usually gets the place, so every time another mission is asked first. */
  private offer(): void {
    const [first, ...others] = this.waiting;
    if (!first) return;
    this.waiting = [...others, first];
    for (const listener of [first, ...others]) {
      if (this.waiting.includes(listener)) listener();
    }
  }
}
