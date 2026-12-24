/** Long texts of a mission (prompts, briefs, reports), named by their content: <dir>/<first two letters>/<sha256>. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { HttpError, notFound } from '../orchestrator/errors.js';
import type { Blobs } from './contracts.js';

const REF = /^[0-9a-f]{64}$/;
const hashOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const sizeOf = (file: string): Promise<number | undefined> => stat(file).then(found => found.size, () => undefined);

export function openBlobs(dir: string): Blobs {
  const fileOf = (ref: string) => path.join(dir, ref.slice(0, 2), ref);
  /** Hundreds of agents are given the same text at the same moment; it is written once. */
  const writing = new Map<string, Promise<void>>();

  return {
    async put(text) {
      const bytes = Buffer.from(text);
      const ref = hashOf(bytes);
      let written = writing.get(ref);
      if (!written) {
        written = store(fileOf(ref), bytes).finally(() => { writing.delete(ref); });
        writing.set(ref, written);
      }
      await written;
      return ref;
    },
    async get(ref) {
      if (!REF.test(ref)) throw notFound('没有这段文字');
      const bytes = await readFile(fileOf(ref)).catch((error: NodeJS.ErrnoException) => {
        throw error.code === 'ENOENT' ? notFound('没有这段文字') : error;
      });
      if (hashOf(bytes) !== ref) throw new HttpError(500, `这段文字在硬盘上损坏了：${ref}`);
      return bytes.toString('utf8');
    },
  };
}

/** The bytes are on the disk before the name exists. Not the helper of core/files.ts: that one holds up every other agent while it flushes. */
async function store(file: string, bytes: Buffer): Promise<void> {
  if (await sizeOf(file) === bytes.length) return;
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    const handle = await open(temp, 'wx');
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await settle(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** On Windows a virus scanner or an indexer may hold a new file for a moment. */
async function settle(temp: string, file: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(temp, file);
      return;
    } catch (error) {
      if (attempt > 10 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await pause(30 * attempt);
    }
  }
}
