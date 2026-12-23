import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { missing } from '../scripts/prepare.mjs';
import { tempDir } from './helpers.js';

const lock = (version: string) => JSON.stringify({ packages: { '': { version: '3.0.0' }, 'node_modules/tool': { version }, 'node_modules/only-on-mac': { version: '1.0.0', optional: true } } });

test('npm start prepares what is missing, and nothing else', () => {
  const root = tempDir('prepare-');
  let clock = 1_700_000_000;
  const put = (file: string, text = '') => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
    clock += 10; utimesSync(path.join(root, file), clock, clock);
  };
  put('package-lock.json', lock('1.0.0'));
  put('web/package-lock.json', lock('1.0.0'));
  put('web/src/pages/Home.tsx');
  put('receipt/src/paper.css');
  assert.deepEqual(missing(root), ['root', 'web', 'page'], 'a fresh clone');

  put('node_modules/.package-lock.json', lock('1.0.0'));
  put('web/node_modules/.package-lock.json', lock('1.0.0'));
  assert.deepEqual(missing(root), ['page']);
  put('web/dist/index.html');
  assert.deepEqual(missing(root), []);

  put('receipt/src/paper.css');
  assert.deepEqual(missing(root), ['page'], 'a source of the page is newer than the page');
  put('web/dist/index.html');
  put('package-lock.json', lock('1.1.0'));
  assert.deepEqual(missing(root), ['root'], 'a pull brought another version of a package');
});

test('a release that brings the page along does not need the packages that build it', () => {
  const root = tempDir('prepare-');
  for (const file of ['package-lock.json', 'web/package-lock.json']) { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), lock('1.0.0')); }
  mkdirSync(path.join(root, 'web/dist'), { recursive: true });
  writeFileSync(path.join(root, 'web/dist/index.html'), '');
  assert.deepEqual(missing(root), ['root']);
});
