/** One mission through the runners for Claude Code and Codex. Programs of our own stand in for both (fixtures/fleet/player.mjs). */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { MissionState } from '../src/fleet/types.js';
import { assertAddsUp, assertBooks, assertTrunk, begin, launch, ours, place, roomsOf, textOf } from './fleet-e2e-kit.js';
import { git } from './fleet-repository.js';
import { makeHarness } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const player = (as: string) => ({ command: process.execPath, args: [path.join(here, 'fixtures', 'fleet', 'player.mjs'), as] });
const CHECK = "import { readFileSync, existsSync } from 'node:fs';\nif (existsSync('shelf.txt') && !readFileSync('shelf.txt', 'utf8').trim()) throw new Error('the shelf is empty');\n";
const stranger = (words: string) => ({ command: process.execPath, args: [path.join(here, 'fixtures', 'fleet', 'stranger.mjs'), words] });
const byTitle = (state: MissionState, title: string) => Object.values(state.agents).find(row => row.title === title);
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('Claude Code writes, Codex looks at it, the check sends it back once, and a program that is stopped is really gone', { timeout: 120_000 }, async t => {
  const shop = place({ 'check.mjs': CHECK });
  const { config } = makeHarness();
  const adapters = { ...config.adapters, claude: { ...config.adapters.claude, command: player('claude') }, codex: { ...config.adapters.codex, command: player('codex') } };
  const program = await launch(t, shop, { models: path.join(here, '..', 'config'), workbench: { ...config, adapters } });
  const { site, profile } = program;
  assert.deepEqual([profile.lead.runner, profile.worker.runner, profile.checker.runner], ['claude-code', 'claude-code', 'codex']);
  // Asked for in the page, because it uses somebody's plan.
  const id = await begin(program, { title: 'Lead', request: 'Build a shelf.', review: 'other-family', confirmCost: true });

  const busy = await site.until(id, 'the shelf has landed and the other one still runs', state => byTitle(state, 'Shelf')?.status === 'done' && byTitle(state, 'Endless')?.status === 'running');
  const endless = byTitle(busy, 'Endless')!;
  const pid = Number(textOf(path.join(shop.home, 'w', id, endless.id), 'endless.txt'));
  assert.ok(alive(pid));
  assert.equal((await site.post(`/missions/${id}/control`, { action: 'stop', agentId: endless.id })).status, 200);
  assert.equal(alive(pid), false, 'when the stop has been answered the program has ended');

  const over = await site.until(id, 'the mission ends', ({ status }) => ['finished', 'failed', 'stopped', 'interrupted'].includes(status));
  assert.deepEqual([over.status, over.why, byTitle(over, 'Endless')!.status], ['finished', null, 'stopped']);
  assert.deepEqual(Object.values(over.candidates).map(row => [row.title, row.state, row.why]), [['Shelf', 'returned', 'checks'], ['Shelf', 'landed', null]]);
  assert.deepEqual([over.agents.a1!.seat.family, byTitle(over, 'Check: Shelf')!.seat.family], ['anthropic', 'openai']);
  assert.equal(assertTrunk(shop, over).length, 1);

  const events = await site.events(id);
  assertAddsUp(over, events);
  assertBooks(over, events);
  const steps = events.filter(event => event.type === 'step.ended');
  assert.ok(steps.every(({ data }) => data.exitConfirmed));
  assert.ok(steps.some(({ data }) => data.agentId === byTitle(over, 'Shelf')!.id && data.tools.some(tool => tool.op === 'write' && tool.target === 'shelf.txt')));
  assert.equal(over.totals.usdKnown, false, 'nobody knows what the stopped step has cost');

  assert.equal((await site.post(`/missions/${id}/promote`)).status, 200);
  assert.deepEqual([textOf(shop.folder, 'shelf.txt'), existsSync(path.join(shop.folder, 'endless.txt'))], ['books\n', false]);
  await program.fleet.shutdown();
  assert.deepEqual([ours(shop.folder), roomsOf(shop, id)], [{ checkouts: 0, branches: [`flt/${id}/${endless.id}`, `flt/${id}/trunk`] }, []]);
  assert.equal(git(shop.folder, 'show', `flt/${id}/${endless.id}:endless.txt`), String(pid), 'work that never landed is kept on a branch');
});

test('another version of Claude Code costs one launch, no agent, and tells the person what to do', { timeout: 60_000 }, async t => {
  const { config } = makeHarness();
  const adapters = { ...config.adapters, claude: { ...config.adapters.claude, command: stranger("error: unknown option '--restricted'") }, codex: { ...config.adapters.codex, command: player('codex') } };
  const program = await launch(t, place({ 'check.mjs': CHECK }), { models: path.join(here, '..', 'config'), workbench: { ...config, adapters } });
  const id = await begin(program, { title: 'Lead', request: 'Build a shelf.', confirmCost: true });
  const { totals, agents, pauses, tickets, status } = await program.site.until(id, 'the runner is paused', state => Object.keys(state.pauses).length);
  assert.deepEqual(Object.values(pauses).map(({ runner, until }) => [runner, until]), [['claude-code', null]]);
  const [ticket] = Object.values(tickets);
  assert.match(ticket!.question, /does not know an option that the fleet uses.*unknown option '--restricted'/);
  assert.deepEqual([status, agents.a1!.status, agents.a1!.misses, totals.steps, totals.tokens, totals.usdKnown], ['running', 'ready', 0, 1, 0, true]);
});
