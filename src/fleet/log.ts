/**
 * The durable events of one mission, and the state they add up to.
 *
 * Many agents write at once, so events share the disk: what arrives during one flush goes out together with the next.
 * `append` changes the state now, `commit` resolves when the events are on the disk. Await it before anything that
 * cannot be taken back. Readers only see what is on the disk, so a number that a page has seen never comes back with
 * other content.
 *
 *   <dir>/events/events-<first number>.jsonl   at most 2,000 events each; the name says where the file begins
 *   <dir>/snapshot-<number>.json               the state after that event, the last two. It only saves time; the events decide
 */
import { mkdirSync, readFileSync, readdirSync, statSync, truncateSync } from 'node:fs';
import { open, rename, rm, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { completeLines, cutBrokenTail, notice, setAside } from '../core/files.js';
import type { EngineClock, MissionLog } from './contracts.js';
import { applyEvent, emptyMission } from './state.js';
import type { FleetEvent, FleetEventInput, MissionState } from './types.js';

const SEGMENT_EVENTS = 2_000;
const SEGMENT_BYTES = 4 * 1024 * 1024;
const SNAPSHOT_EVERY = 2_000;
/** Raise it when state.ts adds up the same events to something else: older snapshots are then not used any more. */
const SNAPSHOT_VERSION = 5;
/** Long texts belong into a blob. The room is for lists of changed files. */
export const EVENT_BYTES = 256 * 1024;

interface Segment { file: string; first: number }
interface Snapshot { version: number; seq: number; state: MissionState }
interface Waiter { seq: number; resolve(): void; reject(error: Error): void }

const isSegment = (name: string): boolean => /^events-\d{10}\.jsonl$/.test(name);
const padded = (seq: number): string => String(seq).padStart(10, '0');
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Opens the log and creates it when there is none. Throws when events are missing or damaged in the middle, or when a snapshot knows of later ones. */
export function openMissionLog(dir: string, id: string, clock?: Pick<EngineClock, 'now'>): FleetLog {
  return new FleetLog(dir, id, clock);
}

/** The number of the last event on the disk, read without adding up the mission. Null when it cannot be told. */
export function lastOnDisk(dir: string): number | null {
  try {
    const folder = path.join(dir, 'events');
    const newest = readdirSync(folder).filter(isSegment).sort().at(-1);
    const line = newest && completeLines(path.join(folder, newest)).at(-1);
    return line ? (JSON.parse(line) as FleetEvent).seq : null;
  } catch { return null; }
}

export class FleetLog implements MissionLog {
  /** Live, and ahead of the disk while a flush is running. */
  readonly state: MissionState;
  /** The last number given out. */
  lastSeq = 0;
  /** The last number that is on the disk. */
  durableSeq = 0;
  /** Set when the disk refused a write. This object then takes nothing more; opening the mission again starts from what is on the disk. */
  failure: Error | undefined;
  closed = false;

  private readonly folder: string;
  private readonly segments: Segment[];
  /** The lines of the newest segment. The older ones are read from the disk when somebody asks. */
  private tail: string[] = [];
  private tailBytes = 0;
  /** The older segment that was read last. */
  private cached: { file: string; lines: string[] } | undefined;
  private handle: FileHandle | undefined;
  private snapshotSeq = 0;
  /** Lines after durableSeq, in order. */
  private queue: string[] = [];
  private writing: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private waiters: Waiter[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly dir: string, private readonly id: string, private readonly clock: Pick<EngineClock, 'now'> = Date) {
    this.folder = path.join(dir, 'events');
    mkdirSync(this.folder, { recursive: true });
    this.segments = readdirSync(this.folder).filter(isSegment).sort()
      .map(file => ({ file, first: Number(file.slice(7, 17)) }));
    this.loadTail();
    const snapshot = this.loadSnapshot();
    this.state = snapshot?.state ?? emptyMission(id);
    this.snapshotSeq = snapshot?.seq ?? 0;
    for (let seq = this.snapshotSeq; seq < this.durableSeq;) {
      for (const line of this.linesAfter(seq)) applyEvent(this.state, this.parse(line, ++seq));
    }
    this.lastSeq = this.durableSeq;
  }

  append(input: FleetEventInput): FleetEvent {
    return this.take([input])[0]!;
  }

  /** The events share a flush, but they are no transaction: a killed process may keep the first and lose the second. */
  async commit(...inputs: FleetEventInput[]): Promise<FleetEvent[]> {
    const events = this.take(inputs);
    await this.flushed();
    return events;
  }

  flushed(seq = this.lastSeq): Promise<void> {
    if (seq <= this.durableSeq) return Promise.resolve();
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => { this.waiters.push({ seq, resolve, reject }); });
  }

  /** The events after `since` that are on the disk. */
  page(since: number, limit = 500, maxBytes = 512 * 1024): { items: FleetEvent[]; next: number; hasMore: boolean } {
    const items: FleetEvent[] = [];
    let next = Math.max(0, since);
    let bytes = 0;
    while (items.length < limit && next < this.durableSeq) {
      for (const line of this.linesAfter(next).slice(0, limit - items.length)) {
        bytes += Buffer.byteLength(line);
        if (items.length && bytes > maxBytes) return { items, next, hasMore: true };
        items.push(this.parse(line, ++next));
      }
    }
    return { items, next, hasMore: next < this.durableSeq };
  }

  /** Only a wake-up. The reader asks for the page after its own number, so a slow reader costs no memory. */
  subscribe(wake: () => void): () => void {
    this.listeners.add(wake);
    return () => { this.listeners.delete(wake); };
  }

  /** Writes what is waiting, then a snapshot. Pages can still be read afterwards. */
  close(): Promise<void> {
    return this.closing ??= this.finish();
  }

  private async finish(): Promise<void> {
    await this.writing; // append refuses from now on, so nothing can follow
    if (!this.failure && this.snapshotSeq < this.durableSeq) await this.saveSnapshot(this.durableSeq, JSON.stringify(this.state));
    await this.handle?.close();
    this.handle = undefined;
    this.closed = true;
    this.wake();
    this.listeners.clear();
  }

  private take(inputs: FleetEventInput[]): FleetEvent[] {
    if (this.failure) throw this.failure;
    if (this.closing) throw new Error(`任务 ${this.id} 的记录已经关闭`);
    const at = new Date(this.clock.now()).toISOString();
    const events = inputs.map((input, index): FleetEvent => ({ ...input, seq: this.lastSeq + 1 + index, at }));
    const lines = events.map(event => {
      const line = JSON.stringify(event);
      if (Buffer.byteLength(line) > EVENT_BYTES) throw new Error(`事件超过 ${EVENT_BYTES / 1024} KB，长文字要另存，只留引用：${event.type}`);
      return line;
    });
    for (const line of lines) {
      // Read back from the line: the state then shares nothing with the caller and is what the next start will compute.
      // Applied before it is queued: an event that state.ts refuses must not reach the disk, or the mission never opens again.
      applyEvent(this.state, JSON.parse(line) as FleetEvent);
      this.lastSeq++;
      this.queue.push(line);
      this.writing ??= this.drain();
    }
    return events;
  }

  private async drain(): Promise<void> {
    await null; // everything appended in the same step shares the first flush
    try {
      while (this.queue.length) await this.flush();
    } catch (error) {
      this.fail(error);
    } finally {
      this.writing = undefined; // in the same step as the last look at the queue, or an event could be left behind
    }
  }

  private async flush(): Promise<void> {
    if (!this.segments.length || this.tail.length >= SEGMENT_EVENTS || this.tailBytes >= SEGMENT_BYTES) await this.nextSegment();
    const lines = this.queue.splice(0, SEGMENT_EVENTS - this.tail.length);
    const last = this.durableSeq + lines.length;
    // Taken before the write: afterwards the state may already contain newer events.
    const state = last === this.lastSeq && last - this.snapshotSeq >= SNAPSHOT_EVERY ? JSON.stringify(this.state) : undefined;
    await this.write(lines);
    this.tail.push(...lines);
    this.durableSeq = last;
    if (state) await this.saveSnapshot(last, state);
    const waiting = this.waiters;
    this.waiters = waiting.filter(waiter => waiter.seq > last);
    for (const waiter of waiting) if (waiter.seq <= last) waiter.resolve();
    this.wake();
  }

  private async write(lines: string[]): Promise<void> {
    const file = path.join(this.folder, this.segments.at(-1)!.file);
    const bytes = Buffer.from(lines.map(line => `${line}\n`).join(''));
    this.handle ??= await open(file, 'a');
    try {
      await this.handle.appendFile(bytes);
      await this.handle.datasync();
    } catch (error) {
      // By name and after closing: Windows does not shorten a file through a handle that may only append.
      await this.handle.close().catch(() => undefined);
      this.handle = undefined;
      try { truncateSync(file, this.tailBytes); } catch { /* the next start sets the half line aside */ }
      throw error;
    }
    this.tailBytes += bytes.length;
  }

  private async nextSegment(): Promise<void> {
    await this.handle?.close();
    this.handle = undefined;
    const full = this.segments.at(-1);
    if (full) this.cached = { file: full.file, lines: this.tail };
    const first = this.durableSeq + 1;
    this.segments.push({ file: `events-${padded(first)}.jsonl`, first });
    this.tail = [];
    this.tailBytes = 0;
  }

  /** The state in memory is now ahead of the disk, so nothing more may happen in this mission. */
  private fail(error: unknown): void {
    this.failure = new Error(`任务 ${this.id} 的记录写不进硬盘，已停下：${messageOf(error)}`, { cause: error });
    notice(this.failure.message);
    this.queue = [];
    for (const waiter of this.waiters.splice(0)) waiter.reject(this.failure);
    this.wake();
  }

  private wake(): void {
    for (const listener of this.listeners) {
      try { listener(); } catch (error) { notice(`任务 ${this.id} 的一个读者出错：${messageOf(error)}`); }
    }
  }

  /** From the event after `seq` to the end of its segment. */
  private linesAfter(seq: number): string[] {
    const segment = this.segments.findLast(item => item.first <= seq + 1);
    const lines = segment ? this.linesOf(segment).slice(seq + 1 - segment.first) : [];
    if (!lines.length) throw this.unreadable(seq + 1);
    return lines;
  }

  private linesOf(segment: Segment): string[] {
    if (segment === this.segments.at(-1)) return this.tail;
    if (this.cached?.file !== segment.file) this.cached = { file: segment.file, lines: completeLines(path.join(this.folder, segment.file)) };
    return this.cached.lines;
  }

  private parse(line: string, seq: number): FleetEvent {
    let event: FleetEvent | undefined;
    try { event = JSON.parse(line) as FleetEvent; } catch { /* reported below */ }
    if (event?.seq !== seq) throw this.unreadable(seq);
    return event;
  }

  private unreadable(seq: number): Error {
    return new Error(`任务 ${this.id} 的第 ${seq} 条记录缺失或损坏，需要人工处理：${this.folder}`);
  }

  private loadTail(): void {
    const newest = this.segments.at(-1);
    if (!newest) return;
    const file = path.join(this.folder, newest.file);
    const cut = cutBrokenTail(file);
    if (cut) notice(`任务 ${this.id} 的最后一条记录没有写完，已回到前一条。没写完的部分另存为 ${cut.savedAs}`);
    this.tail = completeLines(file);
    this.tailBytes = statSync(file).size;
    this.durableSeq = newest.first + this.tail.length - 1;
    if (this.tail.length) this.parse(this.tail.at(-1)!, this.durableSeq);
  }

  private snapshots(): string[] {
    return readdirSync(this.dir).filter(name => /^snapshot-\d{10}\.json$/.test(name)).sort();
  }

  private loadSnapshot(): Snapshot | undefined {
    for (const name of this.snapshots().reverse()) {
      const file = path.join(this.dir, name);
      let saved: Snapshot | undefined;
      try { saved = JSON.parse(readFileSync(file, 'utf8')) as Snapshot; } catch { /* set aside below */ }
      // Events reach the disk before their snapshot, so these were there and are gone. Going on without them could undo what the person has said since.
      if (saved && saved.seq > this.durableSeq) {
        throw new Error(`任务 ${this.id} 的记录少了：快照记到第 ${saved.seq} 条，文件里只到第 ${this.durableSeq} 条。最新的记录文件可能被杀毒软件或同步软件拿走了，请把它放回 ${this.folder}。找不回来、又愿意从第 ${this.durableSeq} 条继续的话，把 ${file} 移到别处再打开`);
      }
      if (saved?.version === SNAPSHOT_VERSION) return saved;
      if (saved) continue;
      notice(`任务 ${this.id} 的快照读不出来，已改从记录重算。原来的快照另存为 ${setAside(file)}`);
    }
    return undefined;
  }

  /** Not with the usual writeFileAtomicSync: with two thousand agents this is 3 MB, and nothing else would run while a busy disk takes them. */
  private async saveSnapshot(seq: number, state: string): Promise<void> {
    this.snapshotSeq = seq; // also when it fails: the next try comes after as many events again
    const file = path.join(this.dir, `snapshot-${padded(seq)}.json`);
    try {
      const handle = await open(`${file}.tmp`, 'w');
      try {
        await handle.writeFile(`{"version":${SNAPSHOT_VERSION},"seq":${seq},"state":${state}}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // A virus scanner may hold a new file for a moment.
      await rename(`${file}.tmp`, file).catch(async () => { await delay(200); await rename(`${file}.tmp`, file); });
      for (const name of this.snapshots().slice(0, -2)) await rm(path.join(this.dir, name), { force: true });
    } catch (error) {
      notice(`任务 ${this.id} 的快照没有写好，下次启动会慢一些：${messageOf(error)}`);
    }
  }
}
