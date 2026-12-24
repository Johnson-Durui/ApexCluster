/**
 * The whole fleet as the workbench puts it together: a real repository, log, texts, engine, worktrees, receipts, monitors
 * and HTTP. Only the model is replaced, by a function that plays every agent. What the mission says about itself is then
 * held against what git and the receipts say.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { load } from '../receipt/src/record.mjs';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { assembleFleet, type FleetOptions } from '../src/fleet/assemble.js';
import type { StepRequest } from '../src/fleet/contracts.js';
import type { MissionInput } from '../src/fleet/order.js';
import { quietStep, type StepOutput } from '../src/fleet/output.js';
import { ScriptedRunner, type ScriptedAnswer } from '../src/fleet/runners/scripted.js';
import type { FleetService } from '../src/fleet/service.js';
import { applyEvent, emptyMission } from '../src/fleet/state.js';
import type { AgentRow, FleetEvent, MissionState, Profile } from '../src/fleet/types.js';
import type { ReceiptRecord } from '../src/receipts/types.js';
import { git, repository } from './fleet-repository.js';
import { order } from './fleet-service-kit.js';
import { serve, type Site, type Snapshot } from './fleet-site.js';
import { makeHarness } from './helpers.js';

/** One agent at one step, as the function that plays it sees it. */
export interface Turn {
  id: string; title: string; n: number; agent: AgentRow; state: MissionState; request: StepRequest;
  /** Runs a tool of the program; the call must work. */
  use(name: string, args: unknown): Promise<string>;
  /** The call must be refused. */
  refused(name: string, args: unknown): Promise<string>;
}
export type Part = (turn: Turn) => Promise<Partial<StepOutput> | ScriptedAnswer> | Partial<StepOutput> | ScriptedAnswer;

/** What every step uses. Checked against the sum in the end. */
export const USED = { input: 900, cachedInput: 100, cacheWrite: 0, output: 100, reasoning: 20 };

export interface Program { fleet: FleetService; site: Site; workspaceId: string; profile: Profile; faults: string[] }

/** A folder for everything: the project of the person beside the records of the workbench. */
export function place(files: Record<string, string>) {
  const { folder, home, base } = repository(files);
  mkdirSync(path.join(home, 'config'));
  writeFileSync(path.join(home, 'config', 'fleet.config.json'), JSON.stringify({ workRoot: path.join(home, 'w'), heavy: 2 }));
  return { folder, home, base, records: path.join(home, 'data', 'fleet') };
}
export type Place = ReturnType<typeof place>;

/** Starts the program over a folder, with every agent played by `play`. A second call over the same one is the next start of it. */
export async function start(t: TestContext, at: Place, play: Part): Promise<Program> {
  /** Mistakes in the script itself would otherwise only look like a failed step. */
  const faults: string[] = [];
  let fleet: FleetService | undefined;
  const runner = new ScriptedRunner(async request => {
    try {
      return await answer(fleet!, request, play);
    } catch (error) {
      if (!request.signal.aborted) faults.push(`${request.agentId}: ${(error as Error).stack}`);
      throw error;
    }
  });
  const program = await launch(t, at, { overrides: { runners: new Map([['scripted', runner]]) } }, started => { fleet = started; });
  return { ...program, faults };
}

/** The program as main.ts puts it together. */
export async function launch(t: TestContext, { folder, home }: Place, options: Partial<FleetOptions>, started: (fleet: FleetService) => void = () => undefined): Promise<Program> {
  const registry = new WorkspaceRegistry(path.join(home, 'data', 'registry'));
  const { id: workspaceId } = registry.grantLocalDirectory(folder, 'Shop');
  const { fleet, fleetHttp } = assembleFleet({ cwd: home, dataRoot: path.join(home, 'data'), workbench: makeHarness().config, models: home, api: null, workspaces: registry, ...options });
  assert.ok(fleet);
  started(fleet);
  await fleet.recover();
  t.after(() => fleet.shutdown());
  const site = await serve(t, fleetHttp);
  const { profile } = await site.get<{ profile: Profile }>(`/setup?workspace=${workspaceId}`);
  return { fleet, site, workspaceId, profile, faults: [] };
}

async function answer(fleet: FleetService, request: StepRequest, play: Part): Promise<ScriptedAnswer> {
  const { state, seq } = await fleet.snapshot(request.missionId);
  // Before a model is asked, and money spent, the record of it must be on the disk.
  const started = (await fleet.events(request.missionId, Math.max(0, seq - 400), 500)).items.some(event => event.type === 'step.started' && event.data.id === request.stepId);
  assert.ok(started, `${request.stepId} runs, and the log does not know it`);
  const agent = state.agents[request.agentId]!;
  const call = async (name: string, args: unknown, works: boolean): Promise<string> => {
    const { text, isError = false } = await request.callTool(name, args);
    assert.equal(isError, !works, `${agent.title}: ${name} ${JSON.stringify(args)}: ${text}`);
    return text;
  };
  const reply = await play({
    id: agent.id, title: agent.title, n: agent.steps, agent, state, request,
    use: (name, args) => call(name, args, true), refused: (name, args) => call(name, args, false),
  });
  return isRaw(reply) ? { usage: USED, ...reply } : { json: quietStep(reply), usage: USED };
}

const isRaw = (reply: object): reply is ScriptedAnswer => ['json', 'text', 'failure', 'delayMs', 'exitConfirmed'].some(key => key in reply);

export async function begin({ site, workspaceId, profile }: Program, input: Partial<MissionInput>): Promise<string> {
  const response = await site.post('/missions', order({ workspaceId, profile, language: 'en', checks: ['node check.mjs'], ...input }));
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json() as Snapshot).state.id;
}

/** Follows the stream like the page does, until it is told to stop. */
export async function follow(t: TestContext, { site }: Program, id: string): Promise<{ events: FleetEvent[]; stop(): Promise<void> }> {
  const page = new AbortController();
  const response = await site.request(`/fleet/stream?mission=${id}&since=0`, { signal: page.signal });
  assert.equal(response.status, 200);
  const events: FleetEvent[] = [];
  const reading = (async () => {
    const decoder = new TextDecoder();
    let text = '';
    for await (const chunk of response.body!) {
      text += decoder.decode(chunk as Uint8Array, { stream: true });
      const frames = text.split('\n\n');
      text = frames.pop()!;
      for (const frame of frames) {
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (/^event: fleet_events$/m.test(frame)) events.push(...(JSON.parse(data!) as { events: FleetEvent[] }).events);
        else assert.ok(!data, `an unexpected frame: ${frame.slice(0, 200)}`);
      }
    }
  })().catch(error => { if (!page.signal.aborted) events.push(error); });
  const stop = async () => {
    page.abort();
    await reading;
  };
  t.after(stop);
  return { events, stop };
}

/** The same events give the same state, with whatever path they came to the page. */
export function assertAddsUp(state: MissionState, events: FleetEvent[]): void {
  assert.deepEqual(events.map(event => event.seq), events.map((_, index) => index + 1), 'every number once and in order');
  const replayed = emptyMission(state.id);
  for (const event of events) applyEvent(replayed, structuredClone(event));
  assert.deepEqual(JSON.parse(JSON.stringify(replayed)), state);
}

/** Money and tokens: what the steps used is what the mission, and what the tree below the lead, says. */
export function assertBooks(state: MissionState, events: FleetEvent[]): void {
  const steps = events.filter(event => event.type === 'step.ended');
  const used = steps.reduce((sum, { data: { usage } }) => sum + (usage ? usage.input + usage.output : 0), 0);
  assert.equal(state.totals.tokens, used, 'the mission counts what its steps used');
  assert.equal(state.totals.steps, steps.length);
  const lead = state.agents.a1!;
  assert.equal(lead.spent.tokens + lead.given.tokens, used, 'and so does the lead, once everybody below it has ended');
  assert.equal(state.order.reduce((sum, id) => sum + state.agents[id]!.spent.tokens, 0), used);
  assert.equal(events.filter(event => event.type === 'step.started').length, steps.length, 'no step is left open');
}

const lines = (text: string): string[] => text.split('\n').filter(Boolean);

/**
 * The trunk as git has it against the changes as the mission has them: every landed one is one plain commit on the
 * commit that was tested with it, and its receipt is about exactly these files.
 */
export function assertTrunk({ folder, base, records }: Place, state: MissionState): string[] {
  const trunk = state.workspace!.trunk!;
  assert.equal(git(folder, 'rev-parse', trunk), state.workspace!.tip);
  const commits = lines(git(folder, 'rev-list', '--reverse', `${base}..${trunk}`));
  const order: string[] = [];
  let parent = base;
  for (const commit of commits) {
    assert.equal(git(folder, 'log', '-1', '--format=%P', commit), parent, 'one plain commit after the other');
    const message = git(folder, 'log', '-1', '--format=%B', commit);
    const trailer = (name: string) => new RegExp(`^${name}: (.+)$`, 'm').exec(message)?.[1];
    assert.equal(trailer('Fleet-Mission'), state.id);
    const task = trailer('Fleet-Task')!;
    order.push(task);
    const receiptId = trailer('Receipt')!;
    const paper = paperOf(records, state.id, task, receiptId);
    assert.deepEqual([paper.record.code.tree, paper.record.code.base, paper.intact, paper.record.seal], [git(folder, 'rev-parse', `${commit}^{tree}`), parent, true, trailer('Receipt-Seal')], `the receipt of ${task} is about this very commit`);
    const back = trailer('Fleet-Reverts');
    if (back) {
      assert.equal(Object.values(state.candidates).find(row => row.landed === back)?.state, 'taken-back');
    } else {
      const row = state.candidates[task]!;
      assert.ok(['landed', 'taken-back'].includes(row.state), `${task} is on the trunk and the mission says ${row.state}`);
      assert.deepEqual([row.landed, row.receiptId, row.verdict, row.agentId, trailer('Fleet-Candidate')], [commit, receiptId, paper.record.verdict, trailer('Fleet-Agent'), row.commit]);
      assert.equal(paper.record.verdict, 'passed');
      assert.deepEqual([...row.files].sort(), lines(git(folder, 'diff-tree', '-r', '--name-only', parent, commit)).sort());
    }
    parent = commit;
  }
  const said = Object.values(state.candidates).filter(row => row.landed !== null).map(row => row.id).sort();
  assert.deepEqual(order.filter(task => !task.endsWith('-back')).sort(), said, 'what the mission says has landed is what git has');
  return order;
}

/** The receipt as it lies on the disk. */
export function paperOf(records: string, missionId: string, task: string, receiptId: string): { record: ReceiptRecord; intact: boolean } {
  return load(path.join(records, 'receipts', `${missionId}-${task}`, receiptId.slice(task.length + 1), 'receipt.json')) as { record: ReceiptRecord; intact: boolean };
}

/** What the person has in the repository: checkouts and branches of ours. */
export const ours = (folder: string): { checkouts: number; branches: string[] } => ({
  checkouts: lines(git(folder, 'worktree', 'list')).length - 1,
  branches: lines(git(folder, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/flt')),
});
export const roomsOf = ({ home }: Place, id: string): string[] => {
  const folder = path.join(home, 'w', id);
  return existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name) : [];
};
export const textOf = (folder: string, name: string): string => readFileSync(path.join(folder, name), 'utf8').replaceAll('\r\n', '\n');
