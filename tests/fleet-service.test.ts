/** What becomes of missions over their whole life: ordered, stopped, closed, and found again by the next start. */
import assert from 'node:assert/strict';
import fs, { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ConfigError } from '../src/config.js';
import { loadFleetConfig } from '../src/fleet/config.js';
import { MissionEngine } from '../src/fleet/engine.js';
import type { FleetLog } from '../src/fleet/log.js';
import type { FleetKit } from './fleet-service-kit.js';
import { fakeRunner, fleetKit, order, profile, PROJECT, seat } from './fleet-service-kit.js';
import { DEFAULT_LIMITS, type MissionState } from '../src/fleet/types.js';
import { HttpError } from '../src/orchestrator/errors.js';
import { tempDir } from './helpers.js';

const refused = (status: number, words: RegExp) => (error: unknown) => {
  assert.ok(error instanceof HttpError, String(error));
  assert.equal(error.status, status);
  assert.match(error.message, words);
  return true;
};
const LATER = 6 * 60_000;
const start = async (kit: FleetKit, patch: Parameters<typeof order>[0] = {}): Promise<MissionState> => (await kit.service.create(order(patch))).state;
const missionFile = (kit: FleetKit, id: string) => path.join(kit.root, 'missions', id, 'mission.json');

test('nothing is written before the first mission, and a mission is on the disk before the order is answered', async () => {
  const kit = fleetKit();
  assert.deepEqual(kit.service.list(), []);
  assert.deepEqual(kit.service.summary(), { running: 0, tickets: 0, alerts: 0 });
  await kit.service.setup();
  await kit.service.recover();
  await kit.service.halt();
  assert.equal(existsSync(kit.root), false);

  const input = order({ workspaceId: PROJECT.id, checks: ['npm test'], limits: { agents: 12 } });
  const { state, seq } = await kit.service.create(input);
  assert.match(state.id, /^m-\d{8}-[0-9a-f]{8}$/);
  assert.equal(state.status, 'running');
  assert.equal(state.request.text, input.request);
  assert.deepEqual(state.limits, { ...DEFAULT_LIMITS, agents: 12 });
  assert.equal(state.workspace?.trunk, `flt/${state.id}/trunk`);
  assert.equal((await kit.service.events(state.id, 0, 500)).items.at(-1)?.seq, seq);
  assert.deepEqual(kit.engines[0]!.calls, [['start']]);
  assert.equal(kit.service.activeCount, 1);
  await kit.service.shutdown();
});

test('the same order twice is one mission, also at the same moment and after a restart', async () => {
  const kit = fleetKit();
  const input = order();
  const [first, second] = await Promise.all([kit.service.create(input), kit.service.create(input)]);
  assert.equal(first.state.id, second.state.id);
  await kit.service.shutdown();

  const next = kit.again();
  assert.equal((await next.service.create(input)).state.id, first.state.id);
  assert.equal(next.service.list().length, 1);
  assert.equal(next.engines.length, 0);
  await next.service.shutdown();
});

test('the same id with another order is refused, also while the first one is being made and after a restart', async () => {
  const kit = fleetKit();
  const input = order();
  const other = { ...input, request: '只提醒，不要自动冻结。' };
  const first = kit.service.create(input);
  await assert.rejects(kit.service.create(other), refused(409, /内容不一样/));
  await first;
  await assert.rejects(kit.service.create(other), refused(409, /没有建/));
  await kit.service.shutdown();
  const next = kit.again();
  await assert.rejects(next.service.create({ ...input, limits: { steps: 3 } }), refused(409, /内容不一样/));
  assert.equal(next.service.list().length, 1);
  await next.service.shutdown();
});

test('an order that fails leaves nothing behind and may be given again', async () => {
  let broken = true;
  const kit = fleetKit();
  const { createEngine } = kit.parts;
  kit.parts.createEngine = deps => {
    if (broken) throw new Error('kaputt');
    return createEngine(deps);
  };
  const unwritten = fleetKit({ openWorkspace: () => { throw new HttpError(409, '分支已经存在'); } });
  await assert.rejects(unwritten.service.create(order({ workspaceId: PROJECT.id })), refused(409, /分支已经存在/));
  assert.deepEqual(unwritten.service.list(), []);
  assert.equal(existsSync(unwritten.root), false);

  // Here the first events are on the disk already: the mission is kept, and does not pretend to run.
  const input = order();
  await assert.rejects(kit.service.create(input), /kaputt/);
  broken = false;
  const { state } = await kit.service.create(input);
  assert.equal(state.status, 'interrupted');
  assert.equal(kit.service.list().length, 1);
  assert.equal(kit.service.activeCount, 0);
  await kit.service.shutdown();
});

test('who sits where is checked against the runners and not taken from the request', async () => {
  const kit = fleetKit();
  const paid = profile(seat('claude-code', 'claude'));
  await assert.rejects(kit.service.create(order({ profile: paid })), refused(400, /费用/));
  await assert.rejects(kit.service.create(order({ confirmCost: true, profile: profile(seat('claude-code', 'other')) })), refused(409, /不认识这个型号/));
  await assert.rejects(kit.service.create(order({ confirmCost: true, profile: profile(seat('codex', 'gpt')) })), refused(409, /没有登录/));
  await assert.rejects(kit.service.create(order({ confirmCost: true, profile: profile(seat('api', 'gpt')) })), refused(409, /这里没有 api/));

  const claimed = { ...paid, checker: { ...paid.checker, family: 'somebody else' } };
  const real = await start(kit, { confirmCost: true, profile: claimed });
  assert.equal(real.profile.checker.family, 'claude');
  assert.equal(real.simulated, false);
  const mixed = await start(kit, { confirmCost: true, profile: profile(seat('claude-code', 'claude'), seat('scripted', 'plain')) });
  assert.equal(mixed.simulated, true);
  await kit.service.shutdown();
});

test('a scripted runner is offered only when the service got one', async () => {
  const real = fleetKit({ runners: new Map([['claude-code', fakeRunner('claude-code', 'claude')]]) });
  assert.deepEqual((await real.service.setup()).runners.map(({ kind }) => kind), ['claude-code']);
  await assert.rejects(real.service.create(order()), refused(409, /这里没有 scripted/));
});

test('the setup names the checks of the chosen folder, and only folders that are still open to us', async () => {
  const { service } = fleetKit();
  const setup = await service.setup(PROJECT.id);
  assert.deepEqual([setup.git, setup.checks, setup.workspaces, setup.limits], [true, ['npm test'], [PROJECT], DEFAULT_LIMITS]);
  assert.equal((await service.setup()).git, null);
  assert.deepEqual([setup.committed, setup.uncommitted], [true, 0]);
  // Without a commit there is nothing to work from, so agents can only read. The form has to say so before the start.
  for (const [base, uncommitted, committed] of [[null, 12, false], ['c1', 3, true]] as const) {
    const other = fleetKit({ describe: async () => ({ git: true, base, uncommitted, checks: [] }) });
    const facts = await other.service.setup(PROJECT.id);
    assert.deepEqual([facts.git, facts.committed, facts.uncommitted], [true, committed, uncommitted]);
  }
  await assert.rejects(service.setup('gone'), refused(404, /授权/));
  await assert.rejects(service.create(order({ workspaceId: 'gone' })), refused(404, /授权/));
});

test('a folder without a commit that holds the records themselves is refused', async () => {
  const parent = tempDir('fleet-inside-');
  const kit = fleetKit({ workspaces: () => [{ ...PROJECT, path: parent }], describe: async () => ({ git: true, base: null, uncommitted: 0, checks: [] }) }, path.join(parent, 'data', 'fleet'));
  await assert.rejects(kit.service.create(order({ workspaceId: PROJECT.id })), refused(409, /没有 Git 提交/));
  assert.equal(existsSync(kit.root), false);
});

test('after a restart what ran is interrupted, and goes on only when a person says so', async () => {
  const kit = fleetKit();
  const { id } = await start(kit, { workspaceId: PROJECT.id });
  // No shutdown: the program was killed.
  const next = kit.again();
  assert.equal(next.service.list()[0]?.status, 'interrupted', 'also before anything was read');
  await next.service.recover();
  assert.equal((await next.service.snapshot(id)).state.status, 'interrupted');
  assert.equal(next.engines.length, 0);
  assert.equal(next.service.activeCount, 0);

  await next.service.act(id, { goesOn: true, run: engine => engine.control('resume') });
  assert.deepEqual(next.engines[0]!.calls, [['start'], ['control', 'resume']]);
  assert.deepEqual(next.files, ['prepare']);
  assert.equal(next.service.activeCount, 1);
  await next.service.shutdown();
  assert.deepEqual(next.files, ['prepare', 'dispose false', 'receipts'], 'the checkouts of an unfinished mission stay');
});

test('a mission that was paused counts as interrupted after a crash when a reading was still open', async () => {
  const kit = fleetKit();
  const { id } = await start(kit);
  const { log } = kit.engines[0]!.deps;
  await kit.service.act(id, { run: engine => engine.control('pause') });
  await kit.again().service.recover();
  const standing = async () => (await kit.again().service.snapshot(id)).state.status;
  assert.equal(await standing(), 'paused');
  await log.commit({ type: 'reading.started', by: 'program', data: { id: 'reading-1', from: 0, to: log.lastSeq, lines: 9, left: 0, promptRef: '' } });
  assert.equal(await standing(), 'interrupted');
  await kit.service.shutdown();
});

test('the list knows after a crash what was open and what had been answered, before any log is read', async () => {
  const kit = fleetKit();
  await start(kit);
  const { log } = kit.engines[0]!.deps;
  const open = (ticket: string) => log.append({ type: 'ticket.opened', by: 'a1', data: { id: ticket, kind: 'question', agentId: 'a1', question: 'Which one?', options: [], ifNoAnswer: null, until: null, blocking: true, about: null } });
  open('t1');
  open('t2');
  await log.flushed();
  assert.equal(kit.again().service.summary().tickets, 2);
  await log.commit({ type: 'ticket.answered', by: 'owner', data: { id: 't1', answer: 'the blue one', by: 'owner' } });
  assert.equal(kit.again().service.summary().tickets, 1);
  await kit.service.shutdown();
});

test('after a crash the list says what the record says, also of a mission that did not run', async () => {
  const kit = fleetKit();
  const { id } = await start(kit);
  await kit.service.act(id, { run: engine => engine.control('pause') });
  // Something that is not written into the list at once.
  const { log } = kit.engines[0]!.deps;
  await log.commit({ type: 'agent.status', by: 'program', data: { id: 'a1', status: 'failed', why: 'unreadable' } });
  assert.equal(JSON.parse(readFileSync(missionFile(kit, id), 'utf8')).summary.failed, 0);
  const next = kit.again();
  await next.service.recover();
  assert.equal(next.service.list().find(item => item.id === id)?.failed, 1);
  await next.service.shutdown();
  await kit.service.shutdown();
});

test('the page of an agent gets its newest messages and hears how many came before them', async () => {
  const kit = fleetKit();
  const { id } = await start(kit);
  const { log } = kit.engines[0]!.deps;
  const mail = (count: number) => log.commit(...Array.from({ length: count }, (_, i) => ({
    type: 'message.sent' as const, by: 'owner', data: { id: `m${i}`, from: 'owner', to: 'a1', kind: 'inform' as const, plain: `Number ${i}.`, bodyRef: null, replyTo: null, ifNoAnswer: null, hop: 0 },
  })));
  await mail(3);
  assert.equal((await kit.service.agent(id, 'a1')).older, 0);
  await mail(104);
  const { messages, older } = await kit.service.agent(id, 'a1');
  assert.deepEqual([messages.length, older, messages.at(-1)!.plain], [100, 7, 'Number 103.']);
  await kit.service.shutdown();
});

test('a mission whose record can no longer be written counts as stopped, and leaves the memory', async t => {
  const kit = fleetKit();
  const { id } = await start(kit);
  const probe = await open(process.execPath, 'r');
  await probe.close();
  const full = t.mock.method(Object.getPrototypeOf(probe) as FileHandle, 'datasync', async () => { throw new Error('ENOSPC: no space left on device'); });
  const log = kit.engines[0]!.deps.log as FleetLog;
  await assert.rejects(log.commit({ type: 'agent.status', by: 'program', data: { id: 'a1', status: 'ready' } }), /ENOSPC/);
  full.mock.restore();
  const [row] = kit.service.list();
  assert.deepEqual([row!.status, row!.running], ['interrupted', 0]);
  assert.match(row!.problem!, /ENOSPC/);
  assert.deepEqual([kit.service.activeCount, kit.service.summary().running], [0, 0]);
  await kit.service.closeIdle(Date.now() + LATER);
  assert.equal(log.closed, true);
  assert.equal((await kit.service.snapshot(id)).state.status, 'interrupted', 'read again from what is on the disk');
  await kit.service.shutdown();
});

test('a change that was ordered back when the program ended: the next start hands the mission to its engine, also when it was over', async () => {
  const kit = fleetKit();
  const { id } = await start(kit, { workspaceId: PROJECT.id });
  await kit.service.act(id, { run: engine => engine.control('finish') });
  const { log } = kit.engines[0]!.deps;
  await log.commit(
    { type: 'candidate.made', by: 'a1', data: { id: 'c1', agentId: 'a1', title: '价格', commit: 'b'.repeat(40), files: ['prices.csv'] } },
    { type: 'candidate.state', by: 'owner', data: { id: 'c1', state: 'landed', why: 'owner' } },
  );
  await kit.service.shutdown();

  const next = kit.again();
  await next.service.recover();
  assert.deepEqual(next.engines.map(({ calls }) => calls), [[['start']]]);
  await next.engines[0]!.deps.log.commit({ type: 'candidate.state', by: 'program', data: { id: 'c1', state: 'taken-back', why: 'owner' } });
  await next.service.shutdown();

  const third = kit.again();
  await third.service.recover();
  assert.equal(third.engines.length, 0, 'it is done');
  await third.service.shutdown();
});

/** Another program holds files with this in their name until the answer is called. */
function hold(t: TestContext, call: 'renameSync' | 'readFileSync', part: string): () => void {
  const real = fs[call] as (...args: unknown[]) => unknown;
  let held = true;
  t.mock.method(fs, call, (...args: unknown[]) => {
    if (held && args.some(arg => String(arg).includes(part))) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return real(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return () => { held = false; };
}

test('a file of the list that is held makes nobody wait, and is written afterwards', { timeout: 60_000 }, async t => {
  const kit = fleetKit();
  const { id } = await start(kit);
  const letGo = hold(t, 'renameSync', 'mission.json');
  const began = performance.now();
  await kit.service.act(id, { run: engine => engine.control('pause') });
  assert.ok(performance.now() - began < 1_000, 'the program did not stand still');
  assert.equal(JSON.parse(readFileSync(missionFile(kit, id), 'utf8')).summary.status, 'running');
  letGo();
  while (JSON.parse(readFileSync(missionFile(kit, id), 'utf8')).summary.status !== 'paused') await new Promise(resolve => { setTimeout(resolve, 100); });
  await kit.service.shutdown();
});

test('a record that is held for a moment while the program starts is no damaged one', async t => {
  const kit = fleetKit();
  const { id } = await start(kit);
  const next = kit.again();
  const letGo = hold(t, 'readFileSync', path.join('events', 'events-'));
  await next.service.recover();
  assert.deepEqual(next.service.list().map(({ status, problem }) => [status, problem]), [['interrupted', undefined]]);
  letGo();
  assert.equal((await next.service.snapshot(id)).state.status, 'interrupted');
  await next.service.shutdown();
  await kit.service.shutdown();
});

test('a mission does not go on in a folder that was taken back', async () => {
  const kit = fleetKit();
  const { id } = await start(kit, { workspaceId: PROJECT.id });
  await kit.service.shutdown();
  const next = kit.again({ workspaces: () => [] });
  await assert.rejects(next.service.act(id, { goesOn: true, run: engine => engine.control('resume') }), refused(404, /授权/));
  assert.equal((await next.service.snapshot(id)).state.status, 'interrupted', 'reading is still possible');
  await next.service.shutdown();
});

test('one damaged mission stands in the list with its reason and keeps no other from being read', async () => {
  const kit = fleetKit();
  const [broken, lost, sound] = [await start(kit), await start(kit), await start(kit)];
  await kit.service.shutdown();
  const events = path.join(kit.root, 'missions', broken.id, 'events');
  writeFileSync(path.join(events, readdirSync(events)[0]!), '{"seq":1}\nnot json\n{"seq":3}\n');
  for (const name of readdirSync(path.dirname(events)).filter(item => item.startsWith('snapshot-'))) rmSync(path.join(path.dirname(events), name));
  writeFileSync(missionFile(kit, broken.id), '{');
  writeFileSync(missionFile(kit, lost.id), '');

  const next = kit.again();
  await next.service.recover();
  const list = new Map(next.service.list().map(item => [item.id, item]));
  assert.equal(list.size, 3);
  assert.match(list.get(broken.id)!.problem ?? '', /记录/);
  assert.deepEqual([list.get(lost.id)!.title, list.get(lost.id)!.problem], [lost.title, undefined], 'read again from the log');
  assert.equal(list.get(sound.id)!.status, 'interrupted');
  await assert.rejects(next.service.snapshot(broken.id), refused(409, /打不开/));
  await next.service.shutdown();
});

test('recover never rejects', async () => {
  const kit = fleetKit();
  mkdirSync(path.dirname(kit.root), { recursive: true });
  mkdirSync(kit.root);
  writeFileSync(path.join(kit.root, 'missions'), 'a file where a folder belongs');
  await kit.service.recover();
});

test('stop everything reaches every running mission, and is still remembered when the program is killed on the way', async () => {
  const kit = fleetKit();
  const [quick, slow] = [await start(kit), await start(kit)];
  const waiting = await start(kit);
  await kit.service.act(waiting.id, { run: engine => engine.control('pause') });
  let letGo = () => {};
  kit.engines[1]!.before = call => call === 'control' ? new Promise<void>(resolve => { letGo = resolve; }) : undefined;
  const halting = kit.service.halt();
  await new Promise(resolve => setImmediate(resolve));

  await assert.rejects(kit.service.act(slow.id, { run: engine => engine.control('resume') }), refused(409, /全部停止/));
  assert.deepEqual(new Set(JSON.parse(readFileSync(path.join(kit.root, 'halted.json'), 'utf8')) as string[]), new Set([quick.id, slow.id, waiting.id]));

  // The real engine, because ending a mission is its work: nobody is left waiting in one that is over.
  const killed = kit.again({ createEngine: deps => new MissionEngine(deps) });
  await killed.service.recover();
  assert.deepEqual(new Set(killed.service.list().map(({ status }) => status)), new Set(['stopped']));
  const { state } = await killed.service.snapshot(slow.id);
  assert.deepEqual([state.status, state.agents.a1?.status], ['stopped', 'stopped']);
  assert.equal(existsSync(path.join(kit.root, 'halted.json')), false, 'nothing left to remember');
  await killed.service.shutdown();

  letGo();
  await halting;
  await kit.service.shutdown().catch(() => undefined);
});

test('stop everything also reaches a mission that is just being resumed, and a change on its way back in one that is over', async () => {
  const kit = fleetKit();
  const [resuming, over, asleep, finished] = [await start(kit), await start(kit), await start(kit), await start(kit)];
  kit.engines[0]!.write('interrupted');
  kit.engines[2]!.write('interrupted');
  for (const at of [1, 3]) kit.engines[at]!.write('finished');
  kit.engines[1]!.landing = true;
  let ready = () => {};
  kit.engines[0]!.before = call => call === 'control' ? new Promise<void>(resolve => { const before = ready; ready = () => { before(); resolve(); }; }) : undefined;
  const resumed = kit.service.act(resuming.id, { goesOn: true, run: engine => engine.control('resume') });
  await new Promise(resolve => setImmediate(resolve));
  const halting = kit.service.halt();
  ready();
  assert.deepEqual((await halting).map(({ id }) => id), [resuming.id, over.id]);
  await resumed;
  assert.deepEqual(kit.engines.map(({ calls }) => calls.filter(([name, action]) => name === 'control' && action === 'stop').length), [1, 1, 0, 0]);
  assert.deepEqual([asleep.id, finished.id].map(id => kit.service.list().find(row => row.id === id)!.status), ['interrupted', 'finished']);
  await kit.service.shutdown();
});

test('stop everything also ends a mission that was paused before the program began', async () => {
  const kit = fleetKit();
  const [paused, asleep] = [await start(kit), await start(kit)];
  await kit.service.act(paused.id, { run: engine => engine.control('pause') });
  kit.engines[1]!.write('interrupted');
  await kit.service.shutdown();

  const next = kit.again({ createEngine: deps => new MissionEngine(deps) });
  await next.service.recover();
  assert.equal(next.service.list().find(({ id }) => id === paused.id)!.status, 'paused');
  assert.deepEqual((await next.service.halt()).map(({ id, status }) => [id, status]), [[paused.id, 'stopped']]);
  assert.deepEqual(next.service.list().find(({ id }) => id === asleep.id)!.status, 'interrupted');
  assert.equal((await next.service.snapshot(paused.id)).state.agents.a1!.status, 'stopped');
  assert.equal(existsSync(path.join(kit.root, 'halted.json')), false, 'nothing left to remember');
  await next.service.shutdown();
});

test('an order from before everything was stopped starts nothing afterwards', async () => {
  let ready = () => {};
  const kit = fleetKit();
  const { openWorkspace } = kit.parts;
  kit.parts.openWorkspace = wanted => {
    const workspace = openWorkspace(wanted);
    return { ...workspace, prepare: () => new Promise(resolve => { ready = () => resolve(workspace.info); }) };
  };
  const ordered = kit.service.create(order({ workspaceId: PROJECT.id }));
  await new Promise(resolve => setImmediate(resolve));
  await kit.service.halt();
  ready();
  await assert.rejects(ordered, refused(409, /全部停止/));
  assert.equal(kit.engines.length, 0);
  assert.deepEqual(kit.service.list(), []);
  assert.deepEqual(kit.files, ['dispose true']);
});

test('what is over leaves the memory when nobody looks at it, and can be read again', async () => {
  const kit = fleetKit();
  const { id } = await start(kit, { workspaceId: PROJECT.id });
  const running = await start(kit);
  await kit.service.act(id, { run: engine => engine.control('finish') });
  const held = await kit.service.hold(id);

  await kit.service.closeIdle(Date.now() + LATER);
  assert.equal(held.log.closed, false, 'a page still follows it');
  held.release();
  await kit.service.closeIdle(Date.now());
  assert.equal(held.log.closed, false, 'it was used just now');
  await kit.service.closeIdle(Date.now() + LATER);
  assert.equal(held.log.closed, true);
  assert.deepEqual(kit.files, ['prepare', 'dispose true']);
  assert.equal(kit.engines[1]!.calls.length, 1, 'the one that runs is left alone');

  assert.equal((await kit.service.snapshot(id)).state.status, 'finished');
  assert.equal(kit.engines.length, 2, 'reading needs no engine');
  assert.equal((await kit.service.snapshot(running.id)).state.status, 'running');
  await kit.service.shutdown();
});

test('a mission that is over stays open while something the person began in it goes on', async () => {
  const kit = fleetKit();
  const { id } = await start(kit, { workspaceId: PROJECT.id });
  await kit.service.act(id, { run: engine => engine.control('finish') });
  let landed = () => {};
  kit.engines[0]!.settled = () => new Promise<void>(resolve => { landed = resolve; });
  await kit.service.act(id, { goesOn: true, run: engine => engine.takeBack('c1') });
  const { log, release } = await kit.service.hold(id);
  release();
  await kit.service.closeIdle(Date.now() + LATER);
  assert.equal(log.closed, false);
  landed();
  await new Promise(resolve => setImmediate(resolve));
  await kit.service.closeIdle(Date.now() + LATER);
  assert.equal(log.closed, true);
  await kit.service.shutdown();
});

test('a mission whose folder is gone cannot go on, but can still be stopped', async () => {
  const kit = fleetKit();
  const { id } = await start(kit, { workspaceId: PROJECT.id });
  await kit.service.shutdown();
  const next = kit.again({ openWorkspace: wanted => ({ ...kit.parts.openWorkspace(wanted), prepare: async () => { throw new Error('找不到仓库了'); } }) });
  await assert.rejects(next.service.act(id, { goesOn: true, run: engine => engine.control('resume') }), refused(409, /找不到仓库了/));
  await next.service.act(id, { run: engine => engine.control('stop') });
  assert.equal(next.service.list()[0]?.status, 'stopped');
  await next.service.shutdown();
});

test('the end of the program lets every engine end first, and starts nothing any more', async () => {
  const kit = fleetKit();
  const { id } = await start(kit, { workspaceId: PROJECT.id });
  await kit.service.shutdown(1234);
  assert.deepEqual(kit.engines[0]!.calls.at(-1), ['shutdown', 1234]);
  assert.deepEqual(kit.files, ['prepare', 'dispose false', 'receipts']);
  await assert.rejects(kit.service.create(order()), refused(503, /正在停止/));
  await assert.rejects(kit.service.snapshot(id), refused(503, /正在停止/));
  assert.equal((JSON.parse(readFileSync(missionFile(kit, id), 'utf8')) as { summary: { status: string } }).summary.status, 'interrupted');
});

test('the end of the program takes about the time that was given, whatever hangs, and what is left behind is named', async t => {
  const said: string[] = [];
  t.mock.method(console, 'warn', (line: string) => { said.push(line); });
  const forEver = () => new Promise<never>(() => undefined);
  const kit = fleetKit({ dispose: forEver });
  const { openWorkspace } = kit.parts;
  kit.parts.openWorkspace = wanted => ({ ...openWorkspace(wanted), dispose: forEver });
  const { id } = await start(kit, { workspaceId: PROJECT.id });
  const began = Date.now();
  await kit.service.shutdown(100);
  assert.ok(Date.now() - began < 5_000);
  assert.deepEqual([said.some(line => line.includes(`任务 ${id} 的文件夹`)), said.some(line => line.includes('收据的程序'))], [true, true]);
  assert.equal((JSON.parse(readFileSync(missionFile(kit, id), 'utf8')) as { summary: { status: string } }).summary.status, 'interrupted');
});

test('a limit in dollars is refused for a model whose price nobody knows, before anything is written', async () => {
  const kit = fleetKit();
  const wanted = { profile: profile(seat('claude-code', 'claude')), confirmCost: true };
  await assert.rejects(kit.service.create(order({ ...wanted, limits: { usd: 5 } })), refused(409, /不知道 claude-1 的价格.*去掉金额上限/));
  assert.equal(existsSync(kit.root), false);
  await start(kit, wanted);
  await start(kit, { limits: { usd: 5 } }); // nobody pays for the scripted one
  await kit.service.shutdown();
});

test('a refused action changes nothing', async () => {
  const kit = fleetKit();
  const { id } = await start(kit);
  const before = (await kit.service.snapshot(id)).seq;
  await assert.rejects(kit.service.act(id, { check: () => { throw new HttpError(409, '不行'); }, run: engine => engine.promote() }), refused(409, /不行/));
  await assert.rejects(kit.service.act('m-20260101-00000000', { run: engine => engine.promote() }), refused(404, /没有这个任务/));
  assert.deepEqual([kit.engines[0]!.calls, (await kit.service.snapshot(id)).seq], [[['start']], before]);
  await kit.service.shutdown();
});

test('the settings file is optional, the example is valid, and a mistake is named', () => {
  const cwd = tempDir('fleet-config-');
  const data = path.join(cwd, 'data');
  const file = path.join(cwd, 'config', 'fleet.config.json');
  const plain = loadFleetConfig(cwd, data);
  assert.deepEqual([plain.root, plain.workRoot, plain.temp, plain.limits], [path.join(data, 'fleet'), path.join(data, 'fleet', 'work'), null, DEFAULT_LIMITS]);
  assert.ok(plain.heavy >= 1);

  mkdirSync(path.dirname(file));
  copyFileSync(fileURLToPath(new URL('../config/fleet.config.example.json', import.meta.url)), file);
  assert.equal(path.dirname(loadFleetConfig(cwd, data).temp!), loadFleetConfig(cwd, data).workRoot);
  writeFileSync(file, JSON.stringify({ workRoot: './w', limits: { agents: 9 }, heavy: 1 }));
  const chosen = loadFleetConfig(cwd, data);
  assert.deepEqual([chosen.workRoot, chosen.limits.agents, chosen.limits.depth, chosen.heavy], [path.join(cwd, 'w'), 9, DEFAULT_LIMITS.depth, 1]);

  for (const [text, words] of [['{', /不是合法的 JSON/], ['{"limits":{"agents":0}}', /limits\.agents/], ['{"heavi":1}', /heavi/]] as const) {
    writeFileSync(file, text);
    assert.throws(() => loadFleetConfig(cwd, data), (error: Error) => error instanceof ConfigError && words.test(error.message) && error.message.includes(file));
  }
});
