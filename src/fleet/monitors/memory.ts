/** What a monitor remembers. A mission can have a hundred thousand events, so nothing here grows without end. */
export class Recent<K, V> {
  private readonly items = new Map<K, V>();

  constructor(private readonly most: number) {}

  /** Asking for something keeps it: only what nobody asks for any more is forgotten. */
  get(key: K): V | undefined {
    const value = this.items.get(key);
    if (value !== undefined) this.set(key, value);
    return value;
  }

  set(key: K, value: V): V {
    this.items.delete(key);
    this.items.set(key, value);
    if (this.items.size > this.most) this.items.delete(this.items.keys().next().value!);
    return value;
  }

  getOr(key: K, make: () => V): V {
    return this.get(key) ?? this.set(key, make());
  }

  delete(key: K): void {
    this.items.delete(key);
  }

  entries(): IterableIterator<[K, V]> {
    return this.items.entries();
  }

  values(): IterableIterator<V> {
    return this.items.values();
  }

  get size(): number {
    return this.items.size;
  }
}

/** Adds to a set until it is full. The monitors only ask whether there are enough, not for all of them. */
export function note<T>(set: Set<T>, item: T, most: number): void {
  if (set.size < most) set.add(item);
}
