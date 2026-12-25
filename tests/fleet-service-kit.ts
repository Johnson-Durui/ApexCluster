/** A FleetService whose engine, workspace and runners only write down what they are asked to do. */
import path from 'node:path';
import type { FleetWorkspace, RunnerInfo, StepRunner } from '../src/fleet/contracts.js';
import type { EngineDeps } from '../src/fleet/engine.js';
import type { MissionInput } from '../src/fleet/order.js';
import { FleetService, type Engine, type FleetParts, type WorkspaceChoice } from '../src/fleet/service.js';
import { DEFAULT_LIMITS, type MissionStatus, type Profile, type RunnerKind, type Seat, type WorkspaceInfo } from '../src/fleet/types.js';
import { tempDir } from './helpers.js';

const TIP = 'a'.repeat(40);
export const PROJECT: WorkspaceChoice = { id: 'w1', label: '记账', path: path.resolve('/projects/ledger') };
export const RECEIPT = { html: Buffer.from('<!doctype html><title>收据</title>'), name: '收据 c1.html' };

/** One model, `family`, behind a runner that never runs anything. */
export function fakeRunner(kind: RunnerKind, family: string, ok = true): StepRunner {
  const info: RunnerInfo = {
    kind, ok, ...(ok ? {} : { reason: '没有登录' }), paidBy: kind === 'scripted' ? 'nothing' : 'subscription', concurrency: 3,
    models: [{ id: `${family}-1`, family, efforts: ['high'], defaultEffort: 'high', inputPerMillion: null, outputPerMillion: null }],
  };
  return {
    kind, concurrency: 3, info: () => info, available: () => ok ? { ok } : { ok, reason: '没有登录' },
    run: async () => { throw new Error('no step belongs into these tests'); },
  };
}

export const seat = (runner: RunnerKind, family: string): Seat => ({ runner, model: `${family}-1`, effort: 'high', family });
export function profile(lead: Seat, checker = lead): Profile { return { lead, manager: lead, worker: lead, checker }; }

let orders = 0;
export function order(patch: Partial<MissionInput> = {}): MissionInput {
  return {
    title: '预算提醒', request: '超出预算时提醒我。\n不要改数据格式。', language: 'zh', workspaceId: null, checks: [], review: 'none', web: false, reader: false,
    profile: profile(seat('scripted', 'plain')), limits: {}, confirmCost: false, clientRequestId: `order-${++orders}`, ...patch,
  };
}

/** Does what the service relies on: a stop ends in `stopped`, and everything else is written down. */
export class FakeEngine implements Engine {
  readonly calls: unknown[][] = [];
  /** Set by a test to hold back a stop or to make an action fail. */
  before: (call: string) => Promise<void> | void = () => undefined;

  constructor(readonly deps: EngineDeps) {}

  start(): void { this.calls.push(['start']); }
  async control(...args: Parameters<Engine['control']>): Promise<void> {
    await this.did('control', args);
    const status: Partial<Record<typeof args[0], MissionStatus>> = { stop: 'stopped', finish: 'finished', pause: 'paused', resume: 'running' };
    if (args[1] === undefined) this.write(status[args[0]]!);
  }
  answer(...args: Parameters<Engine['answer']>) { return this.did('answer', args); }
  say(...args: Parameters<Engine['say']>) { return this.did('say', args); }
  addRule(...args: Parameters<Engine['addRule']>) { return this.did('addRule', args); }
  revokeRule(...args: Parameters<Engine['revokeRule']>) { return this.did('revokeRule', args); }
  setLimits(...args: Parameters<Engine['setLimits']>) { return this.did('setLimits', args); }
  resumeRunner(...args: Parameters<Engine['resumeRunner']>) { return this.did('resumeRunner', args); }
  closeAlert(...args: Parameters<Engine['closeAlert']>) { return this.did('closeAlert', args); }
  promote(...args: Parameters<Engine['promote']>) { return this.did('promote', args); }
  takeBack(...args: Parameters<Engine['takeBack']>) { return this.did('takeBack', args); }
  /** A change is on its way. */
  landing = false;
  /** What an action began and has not ended. */
  settled = async (): Promise<void> => undefined;
  async shutdown(...args: Parameters<Engine['shutdown']>): Promise<void> {
    await this.did('shutdown', args);
    if (this.deps.log.state.status === 'running') this.write('interrupted');
  }

  write(status: MissionStatus): void {
    this.deps.log.append({ type: 'mission.status', by: 'program', data: { status, why: null } });
  }
  private async did(name: string, args: unknown[]): Promise<void> {
    await this.before(name);
    this.calls.push([name, ...args]);
  }
}

export interface FleetKit {
  root: string;
  engines: FakeEngine[];
  /** What the workspaces were asked: 'prepare', 'dispose true' and so on. */
  files: string[];
  parts: FleetParts;
  service: FleetService;
  /** A new program over the same folder. Without `shutdown` first it is one that was killed. */
  again(patch?: Partial<FleetParts>): FleetKit;
}

export function fleetKit(patch: Partial<FleetParts> = {}, root = path.join(tempDir('fleet-service-'), 'fleet')): FleetKit {
  const engines: FakeEngine[] = [];
  const files: string[] = [];
  const parts: FleetParts = {
    config: { root, workRoot: path.join(root, 'work'), temp: null, limits: DEFAULT_LIMITS, concurrency: {}, heavy: 1 },
    runners: new Map([fakeRunner('scripted', 'plain'), fakeRunner('claude-code', 'claude'), fakeRunner('codex', 'gpt', false)].map(runner => [runner.kind, runner])),
    workspaces: () => [PROJECT],
    describe: async () => ({ git: true, base: TIP, uncommitted: 0, checks: ['npm test'] }),
    openWorkspace: ({ missionId, source }) => fakeWorkspace(missionId, source, files),
    createMonitors: () => ({ observe: () => [], tick: () => [] }),
    createEngine: deps => {
      const engine = new FakeEngine(deps);
      engines.push(engine);
      return engine;
    },
    dispose: async () => { files.push('receipts'); },
    ...patch,
  };
  return { root, engines, files, parts, service: new FleetService(parts), again: next => fleetKit({ ...patch, ...next }, root) };
}

function fakeWorkspace(missionId: string, { id, label, path: folder }: WorkspaceChoice, files: string[]): FleetWorkspace {
  const info: WorkspaceInfo = { id, label, path: folder, base: TIP, branch: 'main', trunk: `flt/${missionId}/trunk`, tip: TIP };
  let ready = false;
  const unused = async () => { throw new Error('the engine of these tests touches no files'); };
  return {
    info,
    prepare: async () => {
      if (!ready) files.push('prepare');
      ready = true;
      return info;
    },
    dispose: async remove => { files.push(`dispose ${remove}`); },
    receipt: receiptId => receiptId === 'c1-receipt' ? RECEIPT : null,
    reading: unused, slot: unused, checkpoint: unused, changeOf: unused, viewing: unused, test: unused, cancel: unused, refresh: unused, startOver: unused, drop: unused, land: unused, takeBack: unused, accept: unused, landedSince: unused, promote: unused, takeIn: unused,
  };
}
