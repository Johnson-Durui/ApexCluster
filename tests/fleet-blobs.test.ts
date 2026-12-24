/** Long texts beside the log of a mission. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { openBlobs } from '../src/fleet/blobs.js';
import { HttpError } from '../src/orchestrator/errors.js';
import { tempDir } from './helpers.js';

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
const files = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name);
const status = (code: number) => (error: unknown) => error instanceof HttpError && error.status === code;

test('a text is kept under its content and comes back unchanged', async () => {
  const dir = path.join(tempDir('fleet-blobs-'), 'blobs');
  const blobs = openBlobs(dir);
  const text = '第一行\r\n\0 second line 🧵\n';
  const ref = await blobs.put(text);
  assert.equal(ref, hashOf(text));
  assert.equal(readFileSync(path.join(dir, ref.slice(0, 2), ref), 'utf8'), text);
  assert.equal(await blobs.get(ref), text);
  assert.equal(await openBlobs(dir).get(await blobs.put('')), '');
});

test('the same text is written once, also when many agents bring it at the same moment', async () => {
  const dir = tempDir('fleet-blobs-');
  const blobs = openBlobs(dir);
  const refs = await Promise.all(Array.from({ length: 50 }, () => blobs.put('the request of the owner')));
  const file = path.join(dir, refs[0]!.slice(0, 2), refs[0]!);
  assert.deepEqual([new Set(refs).size, files(dir)], [1, [refs[0]]]);

  const long = new Date('2020-01-01T00:00:00Z');
  utimesSync(file, long, long);
  await blobs.put('the request of the owner');
  await openBlobs(dir).put('the request of the owner');
  assert.equal(statSync(file).mtimeMs, long.getTime(), 'a text that is there is not written again');
});

test('a text whose file was damaged is not handed out, and bringing it again repairs a file that was cut off', async () => {
  const dir = tempDir('fleet-blobs-');
  const blobs = openBlobs(dir);
  const ref = await blobs.put('a report');
  const file = path.join(dir, ref.slice(0, 2), ref);
  writeFileSync(file, 'b report');
  await assert.rejects(blobs.get(ref), status(500));
  writeFileSync(file, 'a rep');
  await assert.rejects(blobs.get(ref), status(500));
  await blobs.put('a report');
  assert.equal(await blobs.get(ref), 'a report');
});

test('a ref that is unknown, or no ref at all, is "not found" and never a path', async () => {
  const dir = tempDir('fleet-blobs-');
  writeFileSync(path.join(dir, 'secret'), 'x');
  const blobs = openBlobs(path.join(dir, 'blobs'));
  for (const ref of [hashOf('never stored'), '../secret', '..', '', 'A'.repeat(64), `${hashOf('x')}/..`]) await assert.rejects(blobs.get(ref), status(404), ref);
});

test('a full disk is reported, leaves nothing half written, and the next try works', async t => {
  const dir = tempDir('fleet-blobs-');
  const blobs = openBlobs(dir);
  const probe = await open(process.execPath, 'r');
  await probe.close();
  const full = t.mock.method(Object.getPrototypeOf(probe) as FileHandle, 'sync', async () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); });
  await assert.rejects(blobs.put('a brief'), /ENOSPC/);
  assert.deepEqual(files(dir), []);
  full.mock.restore();
  assert.equal(await blobs.get(await blobs.put('a brief')), 'a brief');
});
