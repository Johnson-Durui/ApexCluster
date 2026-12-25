/** Git cannot go through the folder of an author: it hears about it once, and the person when nothing comes of that. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { FilesInTheWay } from '../src/fleet/contracts.js';
import { done, FakeWorkspace, openMission, play, writer } from './fleet-engine-kit.js';

/** The author leaves a name behind that git refuses, and puts it right in this step. */
async function mission(mendsIn: number) {
  const workspace = new FakeWorkspace();
  let mended = false;
  const { checkpoint, drop } = workspace;
  workspace.checkpoint = async agentId => {
    if (!mended) throw new FilesInTheWay([], ['src/aux.ts'], 'Git on Windows cannot store these names: "src/aux.ts"');
    return checkpoint.call(workspace, agentId);
  };
  workspace.drop = async agentId => {
    if (!mended) throw new Error('its folder was not removed: /slots/a2');
    return drop.call(workspace, agentId);
  };
  const opened = await openMission({
    workspace, script: play({
      Lead: ({ n }) => n === 1 ? { delegate: [writer('Audio', ['src'])], next: 'wait' } : done(),
      Audio: ({ id, n }) => {
        mended = n >= mendsIn;
        workspace.changed.set(id, ['src/audio.ts']);
        return done();
      },
    }),
  });
  await opened.run();
  return opened;
}

test('an author is told what stands in the way of git, and hands in again', async () => {
  const { agent, blobs, events, state } = await mission(2);
  assert.deepEqual([state.status, agent('Audio').status, agent('Audio').steps, state.totals.landed], ['finished', 'done', 2, 1]);
  const second = events('step.started').filter(event => event.data.agentId === agent('Audio').id)[1]!;
  assert.match(await blobs.get(second.data.promptRef), /could not be saved[\s\S]*cannot store these names: "src\/aux\.ts"/);
  assert.deepEqual(events('ticket.opened').map(event => event.data.kind), ['final']);
});

test('the second time in a row it has failed, and the person reads where its folder is', async () => {
  const { agent, events, state } = await mission(Infinity);
  assert.deepEqual([state.status, agent('Audio').status, agent('Audio').steps], ['finished', 'failed', 2]);
  assert.match(agent('Audio').why!, /cannot store these names: "src\/aux\.ts"/);
  assert.deepEqual(events('ticket.opened').map(event => [event.data.kind, event.data.question]), [['alert', 'its folder was not removed: /slots/a2']]);
});
