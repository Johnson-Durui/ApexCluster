/** A mission with 150 agents through the whole program, the way `npm run fleet:scale` runs it: nothing is lost, and nobody is left over. */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { rangeOf, USED } from '../scripts/fleet-scale-crew.js';
import { runScale } from '../scripts/fleet-scale.js';
import { openMissionLog } from '../src/fleet/log.js';
import { ended } from '../src/fleet/state.js';
import type { AgentRow, FleetEvent } from '../src/fleet/types.js';
import { tempDir } from './helpers.js';

const AGENTS = 150;

test('a hundred and fifty agents finish their mission over a restart, and every sum is right', async () => {
  const folder = tempDir('fleet-scale-');
  const result = await runScale({
    agents: AGENTS, missions: 1, running: 16, depth: 3, children: 8, thinkMs: 0, checkMs: null, language: 'en', restart: true, page: false, folder, minutes: 8, // more than it needs: the computers of GitHub took over a minute
  });
  assert.deepEqual([result.status, result.agents, result.levels], [['finished'], AGENTS, 4]);

  const log = openMissionLog(path.join(folder, 'fleet', 'missions', result.missionIds[0]!), result.missionIds[0]!);
  const { state } = log;
  const events: FleetEvent[] = [];
  while (events.length < log.durableSeq) events.push(...log.page(events.length).items);
  await log.close();

  const agents = Object.values(state.agents);
  assert.deepEqual(agents.filter(agent => !ended(agent) || agent.status !== 'done' || !agent.report).map(({ id, status }) => `${id} ${status}`), [], 'everybody has handed in a report');
  const rooms = agents.map(agent => rangeOf(agent).from).sort((a, b) => a - b);
  assert.deepEqual(rooms, Array.from({ length: AGENTS }, (_, index) => index + 1), 'every room was given to one agent, also over the restart');

  // The restart cuts steps off. Those are counted as steps, but nobody knows what they used.
  const steps = events.filter(event => event.type === 'step.ended');
  const known = steps.filter(({ data }) => data.usage).length;
  const used = known * (USED.input + USED.output);
  const started = events.filter(event => event.type === 'step.started').length;
  assert.equal(steps.length, started, 'every step that began has ended');
  assert.deepEqual([state.totals.steps, state.totals.tokens], [steps.length, used]);
  const sum = (of: (agent: AgentRow) => number) => agents.reduce((total, agent) => total + of(agent), 0);
  assert.deepEqual([sum(agent => agent.spent.steps), sum(agent => agent.spent.tokens)], [steps.length, used], 'the agents together used what the mission used');
  const lead = state.agents[state.order[0]!]!;
  assert.equal(lead.spent.tokens + lead.given.tokens, used, 'what was handed down and not used came back to the lead');
  assert.equal(state.totals.messages, state.messages.length);
});
