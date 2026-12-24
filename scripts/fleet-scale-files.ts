/** A run with real files: a throwaway repository of RoomDesk, a check that takes its time, and how fast changes land. */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FleetEvent } from '../src/fleet/types.js';

export const CHECK = 'node check.js';
export const roomFile = (room: number): string => `rooms/${room}.json`;
export const roomText = (room: number, open: string): string => `${JSON.stringify({ room, open, close: '18:00', seats: room % 12 + 2 }, null, 2)}\n`;

/** One small file for every room, so that nobody is in the way of anybody else. */
export function makeProject(folder: string, rooms: number, checkMs: number): void {
  cpSync(fileURLToPath(new URL('../demo/roomdesk', import.meta.url)), folder, { recursive: true });
  mkdirSync(path.join(folder, 'rooms'));
  for (let room = 1; room <= rooms; room++) writeFileSync(path.join(folder, roomFile(room)), roomText(room, '08:00'));
  writeFileSync(path.join(folder, 'check.js'), `import { readdirSync, readFileSync } from 'node:fs';
for (const name of readdirSync('rooms')) JSON.parse(readFileSync('rooms/' + name, 'utf8'));
setTimeout(() => console.log('every room can be read'), ${checkMs});
`);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Scale', '-c', 'user.email=scale@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'RoomDesk');
}

export interface Landings {
  made: number; landed: number;
  /** From the first change that was ready to the last one that landed. */
  perMinute: number;
  /** For one change, on average: merged, looked at and written out; then checked, with the receipt and the commit. */
  beforeChecksMs: number; checksMs: number;
  /** How long a change stood in line, on average. */
  waitedMs: number;
}

/** One change at a time goes in, so the times between the events of the lane are the time it needs. */
export function landingsOf(events: readonly FleetEvent[]): Landings {
  const queued = new Map<string, number>();
  const spans: { waited: number; before: number; checks: number }[] = [];
  let free = 0;
  let testing = 0;
  let made = 0;
  for (const event of events) {
    if (event.type !== 'candidate.made' && event.type !== 'candidate.state') continue;
    const { id } = event.data;
    const at = Date.parse(event.at);
    if (event.type === 'candidate.made') {
      made += 1;
      queued.set(id, at); // without a review it stands in line at once
      continue;
    }
    const { state } = event.data;
    if (state === 'testing') testing = at;
    if (state !== 'landed') continue;
    const began = Math.max(free, queued.get(id)!);
    spans.push({ waited: began - queued.get(id)!, before: testing - began, checks: at - testing });
    free = at;
  }
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const minutes = (free - Math.min(...queued.values())) / 60_000;
  return {
    made, landed: spans.length, perMinute: spans.length ? spans.length / minutes : 0,
    beforeChecksMs: mean(spans.map(span => span.before)), checksMs: mean(spans.map(span => span.checks)), waitedMs: mean(spans.map(span => span.waited)),
  };
}
