/** What a run costs the program itself: how long it was busy without a break, memory, processor, and the files it leaves. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const EVERY_MS = 5;
/** From here on a person who moves the page can feel it. */
export const LONG_MS = 100;

export interface Load {
  wallMs: number; cpuMs: number;
  /** The longest time in which nothing else could run. The timer itself is part of it: up to 16 ms on Windows. */
  longestMs: number;
  /** How often that was more than 100 ms, and more than 50. */
  over100: number; over50: number;
  /** Highest values that were seen. */
  heapMB: number; rssMB: number;
}

/** Starts to watch this process. The answer ends it. */
export function gauge(): () => Load {
  const began = performance.now();
  const cpu = process.cpuUsage();
  const load: Load = { wallMs: 0, cpuMs: 0, longestMs: 0, over100: 0, over50: 0, heapMB: 0, rssMB: 0 };
  let last = began;
  let ticks = 0;
  const look = () => {
    const now = performance.now();
    const gap = now - last;
    last = now;
    load.longestMs = Math.max(load.longestMs, gap);
    if (gap > LONG_MS) load.over100 += 1;
    if (gap > LONG_MS / 2) load.over50 += 1;
    if (ticks++ % 20) return;
    const { heapUsed, rss } = process.memoryUsage();
    load.heapMB = Math.max(load.heapMB, heapUsed / 2 ** 20);
    load.rssMB = Math.max(load.rssMB, rss / 2 ** 20);
  };
  const timer = setInterval(look, EVERY_MS);
  return () => {
    clearInterval(timer);
    look();
    const { user, system } = process.cpuUsage(cpu);
    return { ...load, wallMs: performance.now() - began, cpuMs: (user + system) / 1000 };
  };
}

export async function timed<T>(work: () => Promise<T> | T): Promise<{ ms: number; value: T }> {
  const began = performance.now();
  const value = await work();
  return { ms: performance.now() - began, value };
}

export interface Disk { files: number; MB: number; largestEvent: { type: string; bytes: number } }

/** Everything below the folder of a mission. */
export function diskOf(folder: string): Disk {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
  let largest = '';
  for (const file of files.filter(name => name.endsWith('.jsonl'))) {
    for (const line of readFileSync(file, 'utf8').split('\n')) if (line.length > largest.length) largest = line;
  }
  return {
    files: files.length, MB: files.reduce((sum, file) => sum + statSync(file).size, 0) / 2 ** 20,
    largestEvent: { type: (JSON.parse(largest || '{"type":"none"}') as { type: string }).type, bytes: Buffer.byteLength(largest) },
  };
}
