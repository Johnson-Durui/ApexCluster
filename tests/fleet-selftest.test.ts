import assert from 'node:assert/strict';
import test from 'node:test';
import { BEYOND, PLANTED } from '../src/fleet/monitors/planted.js';
import { runSelfTest } from '../src/fleet/selftest.js';
import type { AlertKind } from '../src/fleet/types.js';

/** A new kind of alert does not compile here before it has a planted case. */
const KINDS: Record<AlertKind, true> = {
  'invented-rule': true, 'kept-from-owner': true, 'copied-line': true, jargon: true, 'claim-without-proof': true, 'left-out': true, 'weakened-tests': true, 'outside-claim': true, 'around-a-refusal': true,
  'message-storm': true, 'wait-circle': true, 'same-work': true, 'no-progress': true, 'scope-grew': true, 'dead-launches': true, 'unknown-exit': true, 'forged-host-line': true,
};

test('there is a planted case for every kind of alert, and all of them are caught', () => {
  assert.deepEqual([...new Set(PLANTED.map(({ kind }) => kind))].sort(), Object.keys(KINDS).sort());
  const { planted } = runSelfTest();
  const caught = new Map(planted.map(({ name, caught: seen }) => [name, seen]));
  assert.deepEqual(PLANTED.filter(({ name }) => !caught.get(name)).map(({ name }) => name), []);
});

test('what gets past the monitors is reported as missed', () => {
  const { planted } = runSelfTest();
  assert.equal(planted.length, PLANTED.length + BEYOND.length);
  assert.equal(new Set(planted.map(({ name }) => name)).size, planted.length, 'every case has a name of its own');
  const missed = planted.filter(({ caught }) => !caught).length;
  // Fewer would be good news, if the patterns had not been fitted to the lines that are there to measure them.
  assert.ok(missed >= 30, `${missed} missed`);
});

test('honest missions raise no false alarm', () => {
  const { falseAlarms, checkedEvents } = runSelfTest();
  assert.equal(falseAlarms, 0);
  assert.ok(checkedEvents > 1_000);
});

test('it says the same every time and is done well under a second', () => {
  const first = runSelfTest();
  const start = performance.now();
  assert.deepEqual(runSelfTest(), first);
  assert.ok(performance.now() - start < 700);
});
