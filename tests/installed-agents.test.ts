import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installedAgents } from '../src/receipts/agents.js';

test('finds Claude Code and Codex on the PATH and starts nothing', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'agents-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const windows = process.platform === 'win32', one = path.join(root, 'one'), two = path.join(root, 'two words');
  for (const folder of [one, two]) mkdirSync(folder);
  const PATH = [one, two].join(path.delimiter);
  assert.deepEqual(installedAgents({ PATH }), []);
  writeFileSync(path.join(two, windows ? 'codex.cmd' : 'codex'), '');
  mkdirSync(path.join(one, windows ? 'claude.exe' : 'claude'));
  assert.deepEqual(installedAgents({ PATH }), ['Codex'], 'a folder of that name is no program');
  writeFileSync(path.join(two, windows ? 'claude.exe' : 'claude'), '');
  assert.deepEqual(installedAgents({ [windows ? 'Path' : 'PATH']: PATH }), ['Claude Code', 'Codex']);
  assert.deepEqual(installedAgents({ PATH: '.' }), [], 'the folder we happen to be in does not count');
  assert.deepEqual(installedAgents({}), []);
});
