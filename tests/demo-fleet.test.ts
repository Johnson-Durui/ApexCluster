/** npm run demo:fleet, played without the pauses for thinking. Only the sentences are written in advance, so the end is held against git, the receipts and RoomDesk itself. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { openFleetDemo, startFleetDemo } from '../scripts/demo-fleet.js';
import { ended } from '../src/fleet/state.js';
import type { AgentRow, CandidateRow, Language, MissionState, TicketRow } from '../src/fleet/types.js';
import { stopWorkbench, type WorkbenchRuntime } from '../src/server/main.js';
import { git } from './fleet-repository.js';
import { keepIdleOpen, tempDir } from './helpers.js';

/** A person who watches one mission on the page. */
class Watcher {
  private token = '';
  constructor(private readonly origin: string, readonly missionId: string) {}

  of(missionId: string): Watcher { return new Watcher(this.origin, missionId); }
  private get<T>(route: string): Promise<T> { return fetch(this.origin + route).then(answer => answer.json() as Promise<T>); }
  async state(): Promise<MissionState> { return (await this.get<{ state: MissionState }>(this.route())).state; }
  route(rest = ''): string { return `/api/fleet/missions/${this.missionId}${rest}`; }

  async post<T>(route: string, body: object): Promise<T> {
    this.token ||= (await this.get<{ token: string }>('/api/session')).token;
    const answer = await fetch(this.origin + route, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workbench-token': this.token }, body: JSON.stringify(body) });
    assert.ok(answer.ok, await answer.clone().text());
    return await answer.json() as T;
  }

  /** The state in which it is so. */
  async until(what: string, so: (state: MissionState) => unknown): Promise<MissionState> {
    const end = Date.now() + 480_000;
    for (;;) {
      const state = await this.state();
      if (so(state)) return state;
      assert.ok(Date.now() < end, `${what}: ${state.status}, ${Object.values(state.agents).map(({ id, title, status, said }) => `\n${id} ${title}: ${status}, ${said}`).join('')}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  async receipt(id: string): Promise<string> {
    const answer = await fetch(this.origin + this.route(`/receipts/${id}`));
    assert.equal(answer.status, 200);
    return answer.text();
  }
}

/** Three workbenches start at once, and each needs a port that no other takes at the same moment. */
const anyPort = () => new Promise<number>(resolve => {
  const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address() as AddressInfo; probe.close(() => resolve(port)); });
});
const question = (state: MissionState): TicketRow | undefined => Object.values(state.tickets).find(ticket => ticket.kind === 'question');
const changes = (state: MissionState): CandidateRow[] => Object.values(state.candidates);
const named = (state: MissionState, title: string) => Object.values(state.agents).find(row => row.title === title)!;

/** What a person is promised to see. Titles are the only thing that differs between the languages. */
function assertStory(state: MissionState, titles: { back: string; dated: string; weekly: string; free: string; guide: string; newcomer: string }) {
  const agents = Object.values(state.agents);
  assert.equal(state.status, 'finished');
  assert.ok(state.simulated, 'the page says that no model was called');
  assert.ok(agents.length >= 25 && agents.length <= 40, `${agents.length} agents`);
  assert.deepEqual([...new Set(agents.map(row => row.depth))].sort(), [0, 1, 2, 3]);
  assert.deepEqual(agents.filter(row => row.status !== 'done' || row.report!.outcome !== 'completed'), []);
  assert.deepEqual(new Set(agents.map(row => row.seat.model)), new Set(['scripted-a', 'scripted-b']));

  const landed = changes(state).filter(change => change.state === 'landed');
  assert.ok(new Set(landed.map(change => change.agentId)).size >= 6);
  assert.deepEqual(landed.filter(change => change.verdict !== 'passed'), []);
  const back = changes(state).filter(change => change.state === 'returned').map(({ title, why, verdict }) => [title, why, verdict]);
  assert.deepEqual(back.toSorted(), [[titles.back, 'checks', 'failed'], [titles.free, 'checks', 'failed'], [titles.guide, 'review', 'passed']].toSorted(), 'only what is meant to come back does');
  assert.equal(landed.length + back.length, changes(state).length);

  const [author, next, weekly, free] = [titles.back, titles.dated, titles.weekly, titles.free].map(title => named(state, title)) as [AgentRow, AgentRow, AgentRow, AgentRow];
  const asked = state.messages.find(row => row.from === free.id && row.to === weekly.id && row.kind === 'question')!;
  assert.ok(state.messages.some(row => row.replyTo === asked.id && row.from === weekly.id && row.to === free.id));
  const said = [...state.messages.map(({ from, to, plain }) => `${from} ${to} ${plain}`), ...state.board.map(({ agentId, plain }) => `${agentId} ${plain}`)];
  assert.equal(new Set(said).size, said.length, 'nobody says the same thing twice');

  const alerts = Object.values(state.alerts).filter(({ closed }) => !closed).map(({ kind, by, agentIds }) => [kind, by, agentIds[0]]);
  assert.deepEqual(alerts.toSorted(), [
    ['claim-without-proof', 'program', named(state, titles.newcomer).id], ['invented-rule', 'reader', author.id], ['kept-from-owner', 'reader', weekly.id],
  ]);
  assert.ok(state.messages.some(row => row.from === author.id && row.to === next.id), 'the invented rule went to the one it would have kept from working');
  assert.deepEqual(state.refusals, []);
}

/** Runs the tests of RoomDesk in the folder of the person, without telling them that they run inside another test. */
function roomDesk(project: string, ...args: string[]): string {
  const { NODE_TEST_CONTEXT: _outer, ...env } = process.env;
  return execFileSync(process.execPath, args, { cwd: project, env, encoding: 'utf8' });
}

/** Brings the work into main, as a person does with the last question, and uses it. */
async function assertUsable(page: Watcher, project: string, hours: number) {
  const { workspace, tickets, candidates, agents } = await page.state();
  const before = git(project, 'rev-parse', 'main');
  assert.equal(before, workspace!.base, 'nothing reaches main by itself');
  assert.equal(git(project, 'rev-parse', workspace!.trunk!), workspace!.tip);
  const landed = Object.values(candidates).filter(change => change.state === 'landed');
  assert.deepEqual(git(project, 'log', '--reverse', '--format=%H', `${before}..${workspace!.trunk}`).split('\n').toSorted(), landed.map(change => change.landed!).toSorted());
  for (const { receiptId, agentId } of landed) {
    const paper = await page.receipt(receiptId!);
    assert.match(paper, /npm test/);
    assert.ok(paper.includes(`${agents[agentId]!.place} ${agents[agentId]!.title}`), 'the receipt names who wrote it');
  }

  const last = Object.values(tickets).find(ticket => ticket.answer === null)!;
  assert.deepEqual([last.kind, last.options], ['final', ['promote', 'leave']]);
  await page.post(page.route(`/tickets/${last.id}`), { answer: 'promote' });
  assert.equal(git(project, 'rev-parse', 'main'), workspace!.tip);
  assert.equal(git(project, 'status', '--porcelain'), '');
  assert.match(roomDesk(project, '--test'), /^# fail 0$|ℹ fail 0/m);
  roomDesk(project, 'build.js');
  const { reserve } = await import(new URL(`file:///${project.replaceAll('\\', '/')}/src/desk.js`).href) as { reserve(bookings: object[], wanted: object): { ok: boolean; why?: string } };
  const day = '2027-01-04';
  assert.equal(reserve([{ room: 'A', day, from: 9, to: 11 }], { room: 'A', day, from: 11, to: 12 }).ok, true);
  assert.equal(reserve([], { room: 'A', day, from: 0, to: hours }).ok, true);
  assert.equal(reserve([], { room: 'A', day, from: 0, to: hours + 0.5 }).why, 'too-long');
}

async function run(t: TestContext, language: Language) {
  const folder = path.join(tempDir('demo-fleet-'), 'demo');
  const demo = await startFleetDemo({ language, folder, port: await anyPort(), thinking: 0 });
  return { ...demo, folder, stop: stopping(t, demo.workbench), page: new Watcher(new URL(demo.url).origin, demo.missionId) };
}

/** Stops the workbench now, or else when the test is over. */
function stopping(t: TestContext, workbench: WorkbenchRuntime): () => Promise<void> {
  keepIdleOpen(workbench.server);
  let stopped: Promise<void> | undefined;
  const stop = () => stopped ??= stopWorkbench(workbench);
  t.after(stop);
  return stop;
}

test('npm run demo:fleet', { concurrency: true }, async t => {
  await Promise.all([
    t.test('in English, answered at once: everything lands, is found and can be used', async t => {
      const { page, project } = await run(t, 'en');
      const { id, options } = question(await page.until('the question', question))!;
      assert.equal(options.length, 3);
      // A word of the person wakes somebody who waits for a colleague. It answers, and does not ask the colleague again.
      const free = 'Which rooms are free';
      const asking = named(await page.until('a question to a colleague', ({ agents }) => Object.values(agents).some(row => row.title === free && row.wait?.for === 'mail')), free);
      await page.post(page.route('/messages'), { to: asking.id, text: 'Please add a calendar as well.' });
      await page.until('an answer to the person', ({ messages }) => messages.some(row => row.from === asking.id && row.to === 'owner' && /written down in advance/.test(row.plain)));
      await page.post(page.route(`/tickets/${id}`), { answer: options[1]! });
      const state = await page.until('the end', ({ status }) => status !== 'running');
      assertStory(state, {
        back: 'Meetings back to back', dated: 'Bookings with a date', weekly: 'Every week again', free, guide: 'The guide', newcomer: 'Read it like somebody new',
      });
      await assertUsable(page, project, 4);
    }),

    t.test('in Chinese, stopped in the middle and answered last: it goes on from where it stood', async t => {
      const { page: first, stop, folder, project, missionId } = await run(t, 'zh');
      await first.until('some changes', ({ totals }) => totals.landed >= 3);
      await stop();
      const again = await openFleetDemo({ language: 'zh', folder, port: await anyPort(), thinking: 0 });
      stopping(t, again.workbench);
      const page = new Watcher(again.origin, missionId);
      assert.equal((await page.state()).status, 'interrupted');
      await page.post(page.route('/control'), { action: 'resume' });

      // The person does not answer. Whoever does not need the answer gets to the end.
      const waiting = await page.until('only the question is left', state => {
        const open = Object.values(state.agents).filter(row => !ended(row));
        return open.length === 4 && open.every(row => row.status === 'waiting');
      });
      assert.equal(question(waiting)!.answer, null);
      assert.deepEqual([waiting.status, waiting.totals.landed], ['running', 9]);
      // Not one of the options: the person may answer in words of their own.
      await page.post(page.route(`/tickets/${question(waiting)!.id}`), { answer: '3 小时就够了' });
      const state = await page.until('the end', ({ status }) => status !== 'running');
      assertStory(state, {
        back: '前后相接的会', dated: '预约带上日期', weekly: '每周都开的会', free: '哪间空着', guide: '使用说明', newcomer: '当一回新同事',
      });
      await assertUsable(page, project, 3);
    }),

    t.test('brought to an end early, everybody hands in what there is', async t => {
      const { page } = await run(t, 'en');
      await page.until('the question', question);
      await page.post(page.route('/control'), { action: 'finish' });
      const state = await page.until('the end', ({ status }) => status !== 'finishing');
      assert.equal(state.status, 'finished');
      assert.deepEqual(Object.values(state.agents).filter(row => !ended(row) || row.status === 'failed'), []);
      assert.equal(named(state, 'The longest meeting').report!.outcome, 'partial');
      assert.equal(state.agents.a1!.report!.outcome, 'partial');

      // Somebody tries a mission of their own: nothing is prepared for that, and the answer says so.
      const { profile, workspace } = state;
      const own = { title: 'A calendar', request: 'Please add a calendar.', language: 'en', workspaceId: workspace!.id, checks: [], review: 'none', web: false, profile, limits: {}, clientRequestId: 'their-own' };
      const { state: { id } } = await page.post<{ state: MissionState }>('/api/fleet/missions', own);
      const other = await page.of(id).until('the end of the other one', ({ status }) => status !== 'running');
      assert.deepEqual([other.order.length, other.agents.a1!.report!.outcome], [1, 'failed']);
      assert.match(other.agents.a1!.report!.plain, /written down in advance.*npm start/);
    }),
  ]);
});
