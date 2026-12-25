import type { ServerResponse } from 'node:http';
import { SECURITY_HEADERS } from '../server/security.js';
import type { MissionLog } from './contracts.js';

/** Many events are one frame: the page draws once for all of them. */
const FRAME_MS = 100;
const FRAME_EVENTS = 200;
const FRAME_BYTES = 256 * 1024;
/** Further behind than this, loading the state again is quicker than following every step. */
const RESET_LAG = 4_000;
const PING_MS = 15_000;
const STUCK_MS = 60_000;

/** `closed`: the log was closed and may be opened again as another object; the page then has to connect again. */
type Source = Pick<MissionLog, 'durableSeq' | 'failure' | 'page' | 'subscribe'> & { readonly closed?: boolean };

/**
 * Follows one mission from the event after `since`. The log itself is the buffer: a page that reads slowly is not
 * written to until it has caught up, and one that is far behind, or ahead of the disk, is told to load the state again.
 */
export function streamFleet(res: ServerResponse, log: Source, since: number): void {
  let cursor = since;
  let next: NodeJS.Timeout | undefined;
  /** Since when the page has not taken what was written. */
  let blockedAt: number | undefined;
  let over = false;

  const frame = (name: string, data: unknown) => {
    if (!res.write(`id: ${cursor}\nevent: ${name}\ndata: ${JSON.stringify(data)}\n\n`)) blockedAt = Date.now();
  };
  const stop = () => {
    over = true;
    clearTimeout(next);
    unsubscribe();
  };
  const end = (reason?: string) => {
    if (reason) frame('fleet_failed', { reason });
    stop();
    // A window that is asleep does not take the end either, and the mission would stay in use because of it.
    blockedAt ??= Date.now();
    res.end();
  };
  const send = () => {
    while (!over && blockedAt === undefined && cursor !== log.durableSeq) {
      if (cursor > log.durableSeq || log.durableSeq - cursor > RESET_LAG) {
        cursor = log.durableSeq;
        frame('fleet_reset', { seq: cursor });
      } else {
        const page = log.page(cursor, FRAME_EVENTS, FRAME_BYTES);
        cursor = page.next;
        frame('fleet_events', { events: page.items });
      }
    }
    if (over || blockedAt !== undefined) return;
    if (log.failure) end(log.failure.message);
    else if (log.closed) end();
  };
  const pump = () => {
    next = undefined;
    // The headers are out, so a part of the log that cannot be read is told here and not by the HTTP layer.
    try { send(); } catch (error) { end(error instanceof Error ? error.message : String(error)); }
  };

  const unsubscribe = log.subscribe(() => { if (blockedAt === undefined) next ??= setTimeout(pump, FRAME_MS); });
  const ping = setInterval(() => {
    if (blockedAt === undefined) res.write(': ping\n\n');
    else if (Date.now() - blockedAt > STUCK_MS) res.destroy();
  }, PING_MS);
  res.on('drain', () => { if (over) return; blockedAt = undefined; pump(); });
  // The response, not the request: a request whose body was read has already emitted its own 'close'.
  res.once('close', () => { stop(); clearInterval(ping); });

  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  // Node holds the headers back until the first byte of the body; without this line EventSource stays "connecting".
  res.write(': open\n\n');
  pump();
}
