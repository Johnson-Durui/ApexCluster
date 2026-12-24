/** Long texts of a mission (prompts, briefs, reports), named by their content: <dir>/<first two letters>/<sha256>. */
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, notFound } from '../orchestrator/errors.js';
import type { Blobs } from './contracts.js';

const REF = /^[0-9a-f]{64}$/;
const hashOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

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

/**
 * Written under its own name at once, not beside it and then renamed: on Windows a rename can take 15 ms, and every step
 * brings several texts. Nothing is lost by it. The name is the hash, so a text that was cut off is recognised by whoever
 * reads it, no event names it yet, and the next one who brings it writes it again.
 */
async function store(file: string, bytes: Buffer): Promise<void> {
  if ((await readFile(file).catch(() => null))?.equals(bytes)) return;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    const handle = await open(file, 'w');
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await rm(file, { force: true }).catch(() => undefined);
    throw error;
  }
}
