import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunnerPool } from '../src/fleet/pool.js';
import { ScriptedRunner } from '../src/fleet/runners/scripted.js';

const pool = (places: number) => new RunnerPool(new Map([['scripted', new ScriptedRunner(() => ({}), places)]]));

test('a runner has as many places as it says, and giving one back twice counts once', () => {
  const runners = pool(2);
  const first = runners.take('scripted');
  const second = runners.take('scripted');
  assert.ok(first && second);
  assert.equal(runners.take('scripted'), null);
  assert.equal(runners.running('scripted'), 2);
  first();
  first();
  assert.equal(runners.running('scripted'), 1);
  assert.ok(runners.take('scripted'));
  assert.equal(runners.take('scripted'), null);
});

test('a runner that this computer does not have has no places', () => {
  assert.equal(pool(1).take('codex'), null);
});

test('missions that wait for a place take turns', () => {
  const runners = pool(1);
  const served: string[] = [];
  let release = runners.take('scripted')!;
  const wants = (name: string) => () => {
    const place = runners.take('scripted');
    if (!place) return;
    served.push(name);
    release = place;
  };
  const leave = runners.onFree(wants('a'));
  runners.onFree(wants('b'));
  runners.onFree(wants('c'));
  for (let round = 0; round < 6; round++) release();
  assert.deepEqual(served, ['a', 'b', 'c', 'a', 'b', 'c']);
  leave();
  for (let round = 0; round < 4; round++) release();
  assert.deepEqual(served.slice(6), ['b', 'c', 'b', 'c']);
});

test('somebody who leaves while the place is offered is not asked any more', () => {
  const runners = pool(1);
  const asked: string[] = [];
  let leave = () => {};
  runners.onFree(() => { asked.push('a'); leave(); });
  leave = runners.onFree(() => { asked.push('b'); });
  runners.take('scripted')!();
  assert.deepEqual(asked, ['a']);
});
