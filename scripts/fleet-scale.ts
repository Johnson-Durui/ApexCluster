// npm run fleet:scale -- --agents 1000: how the fleet carries a mission of this size on this computer.
// Service, engine, log, texts, prompts, monitors and stream are the real ones. Only the answers of the models come from
// fleet-scale-crew.ts, so nothing is paid for and nothing leaves the computer.
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { defaultConfig } from '../src/config.js';
import { assembleFleet } from '../src/fleet/assemble.js';
import type { StepRequest, StepResult } from '../src/fleet/contracts.js';
import { openMissionLog } from '../src/fleet/log.js';
import { ScriptedRunner } from '../src/fleet/runners/scripted.js';
import type { FleetService } from '../src/fleet/service.js';
import { summarize } from '../src/fleet/state.js';
import { HARD_LIMITS, OVER, type FleetEvent, type Language, type Limits, type MissionState, type Seat } from '../src/fleet/types.js';
import { answerFor, changeFor, filesOf, titleFor, USED } from './fleet-scale-crew.js';
import { CHECK, landingsOf, makeProject, type Landings } from './fleet-scale-files.js';
import { diskOf, gauge, timed, type Disk, type Load } from './fleet-scale-gauge.js';
import type { PageReport } from './fleet-scale-page.js';

export interface ScaleOptions {
  agents: number; missions: number;
  /** Steps at the same time in one mission. */
  running: number;
  children: number; depth: number;
  /** How long a model thinks. */
  thinkMs: number;
  language: Language;
  /** Workers change files in a throwaway repository, and the check of every change takes this long. null: there are no files. */
  checkMs: number | null;
  /** The program is ended when half of the agents exist, and started again. */
  restart: boolean;
  /** Another process follows the first mission, as an open page does. */
  page: boolean;
  /** Everything is written below this folder. */
  folder: string;
  /** After this the missions are stopped, and the numbers go as far as they came. */
  minutes: number;
}

export interface ScaleResult {
  options: ScaleOptions;
  missionIds: string[];
  /** Of all missions together. */
  agents: number; levels: number; steps: number; messages: number; events: number; alerts: number; refusals: number;
  status: string[];
  /** Both parts, when the program was started again in between. */
  work: Load;
  /** Per step: all the time that went by, and the processor time of this program. */
  msPerStep: number; cpuMsPerStep: number;
  /** Ending the program in the middle, opening the mission again, and going on with it. */
  restart: { endMs: number; openMs: number; goOnMs: number; longestMs: number } | null;
  disk: Disk;
  /** The first mission: from its newest snapshot, and from its events alone. */
  open: { ms: number; fromEventsMs: number };
  page: PageReport | null;
  /** Of the first mission. */
  landings: Landings | null;
}

const seat = (family: string): Seat => ({ runner: 'scripted', model: family, effort: 'none', family });
const PROFILE = { lead: seat('scripted-a'), manager: seat('scripted-a'), worker: seat('scripted-a'), checker: seat('scripted-b') };

/** The program over one folder. `api` is where a page would find it; it stays the same when the program starts again. */
class Program {
  fleet!: FleetService;
  private handle!: ReturnType<typeof assembleFleet>['fleetHttp'];
  /** Live states. The models look at them all the time, also while the service is closing and lets nobody in. */
  private readonly states = new Map<string, MissionState>();
  private readonly server: Server;
  private readonly workspaces: WorkspaceRegistry;
  /** The folder that the missions work in. */
  readonly workspaceId: string | null = null;

  constructor(private readonly options: ScaleOptions) {
    const { folder, agents, checkMs } = options;
    this.workspaces = new WorkspaceRegistry(path.join(folder, 'registry'));
    if (checkMs !== null) {
      const project = path.join(folder, 'roomdesk');
      makeProject(project, agents, checkMs);
      this.workspaceId = this.workspaces.grantLocalDirectory(project, 'RoomDesk').id;
    }
    this.server = createServer((req, res) => void this.handle(req, res).catch((error: unknown) => {
      res.writeHead(503).end(error instanceof Error ? error.message : String(error));
    }));
  }

  async open(): Promise<void> {
    const { folder } = this.options;
    const parts = assembleFleet({
      cwd: folder, dataRoot: folder, workbench: defaultConfig(folder), models: folder, api: null, workspaces: this.workspaces,
      overrides: { runners: new Map([['scripted', this.runner()]]) },
    });
    if (!parts.fleet) throw new Error('The fleet did not start.');
    this.fleet = parts.fleet;
    this.states.clear();
    this.handle = parts.fleetHttp;
    if (!this.server.listening) await once(this.server.listen(0, '127.0.0.1'), 'listening');
    await this.fleet.recover();
  }

  get api(): string { return `http://127.0.0.1:${(this.server.address() as { port: number }).port}/api/fleet`; }

  async close(): Promise<void> {
    await this.fleet.shutdown();
    this.server.closeAllConnections();
    this.server.close();
  }

  /** The state as it is, not a copy: looking at it must cost nothing. */
  async state(id: string): Promise<MissionState> {
    const known = this.states.get(id);
    if (known) return known;
    const { log, release } = await this.fleet.hold(id);
    release();
    this.states.set(id, log.state);
    return log.state;
  }

  private runner(): ScriptedRunner {
    const program = this;
    const { thinkMs } = this.options;
    const answer = async ({ missionId, agentId, callTool, role }: StepRequest) => {
      const state = await program.state(missionId);
      const json = answerFor(state, agentId);
      const change = changeFor(state, agentId);
      if (role === 'worker') await callTool('search_board', { text: state.agents[agentId]!.title });
      if (change) await callTool('write_file', change);
      return { json, usage: USED, delayMs: thinkMs };
    };
    return new class extends ScriptedRunner {
      /** Says which files were opened, like a command line program does. */
      override async run(request: StepRequest): Promise<StepResult> {
        return { ...await super.run(request), tools: filesOf(await program.state(request.missionId), request.agentId) };
      }
    }(answer);
  }
}

/** Resolves when every mission looks like this, or with false when the time is up. */
async function until(program: Program, ids: string[], done: (state: MissionState) => boolean, end: number): Promise<boolean> {
  const each = ids.map(async id => {
    const { log, release } = await program.fleet.hold(id);
    try {
      return await new Promise<boolean>(resolve => {
        const look = () => { if (done(log.state)) resolve(true); };
        log.subscribe(look);
        look();
        setTimeout(() => resolve(false), Math.max(0, end - Date.now())).unref();
      });
    } finally { release(); }
  });
  return (await Promise.all(each)).every(Boolean);
}

export async function runScale(options: ScaleOptions, say: (line: string) => void = () => undefined): Promise<ScaleResult> {
  const { agents, missions, language, folder } = options;
  const end = Date.now() + options.minutes * 60_000;
  const limits: Partial<Limits> = {
    agents: Math.min(HARD_LIMITS.agents, Math.max(agents + 20, Math.ceil(agents * 1.1))), depth: options.depth, children: options.children, running: options.running,
    steps: HARD_LIMITS.steps, tokens: HARD_LIMITS.tokens, minutes: HARD_LIMITS.minutes,
  };
  mkdirSync(folder, { recursive: true });
  const program = new Program(options);
  await program.open();
  let stop = gauge();
  const states = await Promise.all(Array.from({ length: missions }, (_, index) => program.fleet.create({
    title: titleFor(agents, language), request: requestFor(language), language, workspaceId: program.workspaceId, checks: program.workspaceId ? [CHECK] : [], review: 'none', web: false, reader: false, profile: PROFILE,
    limits, confirmCost: false, clientRequestId: `scale-${index}`,
  })));
  const ids = states.map(({ state }) => state.id);
  const page = options.page ? await openPage(program.api, ids[0]!) : null;

  let restart: ScaleResult['restart'] = null;
  const loads: Load[] = [];
  if (options.restart) {
    await until(program, ids, state => state.order.length * 2 >= agents || OVER.includes(state.status), end);
    loads.push(stop());
    say('the program ends and starts again');
    stop = gauge();
    const { ms: endMs } = await timed(() => program.fleet.shutdown());
    const { ms: openMs } = await timed(async () => {
      await program.open();
      await Promise.all(ids.map(id => program.state(id)));
    });
    const { ms: goOnMs } = await timed(() => Promise.all(ids.map(id => program.fleet.act(id, { goesOn: true, run: engine => engine.control('resume') }))));
    restart = { endMs, openMs, goOnMs, longestMs: stop().longestMs };
    stop = gauge();
  }
  if (!await until(program, ids, state => OVER.includes(state.status), end)) {
    say('the time is up, everything is stopped');
    await program.fleet.halt();
  }
  loads.push(stop());

  const finals = await Promise.all(ids.map(id => program.state(id)));
  const seqs = await Promise.all(ids.map(async id => (await program.fleet.snapshot(id)).seq));
  const report = page && await closePage(page, seqs[0]!);
  await program.close();
  const sum = (of: (state: MissionState) => number) => finals.reduce((total, state) => total + of(state), 0);
  const work = together(loads);
  const steps = sum(state => state.totals.steps);
  const home = path.join(folder, 'fleet', 'missions', ids[0]!);
  const disk = diskOf(home);
  const landings = program.workspaceId ? landingsOf(eventsOf(home, ids[0]!)) : null;
  return {
    options, missionIds: ids, agents: sum(state => state.order.length), levels: 1 + Math.max(...finals.flatMap(state => Object.values(state.agents).map(agent => agent.depth))),
    steps, messages: sum(state => state.totals.messages), events: seqs.reduce((total, seq) => total + seq, 0),
    alerts: sum(state => state.next.alert - 1), refusals: sum(state => state.totals.refusals), status: finals.map(state => summarize(state).status),
    work, msPerStep: work.wallMs / steps, cpuMsPerStep: work.cpuMs / steps, restart, disk, open: await reopen(home, ids[0]!), page: report, landings,
  };
}

const requestFor = (language: Language): string => language === 'zh'
  ? 'RoomDesk 的预订数据和页面显示有时对不上。请把每一间会议室都核对一遍，写清楚哪里不一致、在哪个文件、应该是什么样。不用改代码。'
  : 'In RoomDesk the bookings and the page do not always agree. Go through every room and say what differs, in which file, and what it should be. Do not change the code.';

function together(loads: Load[]): Load {
  const add = (key: keyof Load) => loads.reduce((sum, load) => sum + load[key], 0);
  const most = (key: keyof Load) => Math.max(...loads.map(load => load[key]));
  return { wallMs: add('wallMs'), cpuMs: add('cpuMs'), longestMs: most('longestMs'), over100: add('over100'), over50: add('over50'), heapMB: most('heapMB'), rssMB: most('rssMB') };
}

function eventsOf(home: string, id: string): FleetEvent[] {
  const log = openMissionLog(home, id);
  const events: FleetEvent[] = [];
  while (events.length < log.durableSeq) events.push(...log.page(events.length).items);
  return events;
}

/** The second time without the snapshots, as after a crash at the worst moment. */
async function reopen(home: string, id: string): Promise<ScaleResult['open']> {
  const open = async () => {
    const { ms, value } = await timed(() => openMissionLog(home, id));
    await value.close();
    return ms;
  };
  const ms = await open();
  for (const name of readdirSync(home)) if (name.startsWith('snapshot-')) rmSync(path.join(home, name));
  return { ms, fromEventsMs: await open() };
}

async function openPage(api: string, id: string): Promise<ChildProcess> {
  const page = fork(fileURLToPath(new URL('./fleet-scale-page.ts', import.meta.url)), [api, id], { execArgv: process.execArgv });
  await once(page, 'message');
  return page;
}

async function closePage(page: ChildProcess, seq: number): Promise<PageReport> {
  page.send(seq);
  const [report] = await Promise.race([once(page, 'message'), once(page, 'exit').then(() => { throw new Error('The page has ended before it could report.'); })]) as [PageReport];
  return report;
}

function table(result: ScaleResult): string {
  const { work, restart, disk, open, page, landings, options } = result;
  const rows: [string, string | number][] = [
    ['missions x agents', `${options.missions} x ${options.agents}, ${result.levels} levels, ${result.status.join(' ').slice(0, 100)}`],
    ['agents, steps, messages', `${result.agents}, ${result.steps}, ${result.messages}`],
    ['events, alerts, refusals', `${result.events}, ${result.alerts}, ${result.refusals}`],
    ['answers take', `${options.thinkMs} ms, ${options.running} at the same time in each mission`],
    ['time', `${round(work.wallMs / 1000)} s, ${round(result.msPerStep)} ms for a step`],
    ['processor', `${round(work.cpuMs / 1000)} s, ${round(result.cpuMsPerStep)} ms for a step`],
    ['longest block', `${round(work.longestMs)} ms; over 100 ms: ${work.over100}, over 50 ms: ${work.over50}`],
    ['memory', `${round(work.heapMB)} MB heap, ${round(work.rssMB)} MB in all`],
    ...(restart ? [['started again', `end ${round(restart.endMs)} ms, open ${round(restart.openMs)} ms, go on ${round(restart.goOnMs)} ms, longest block ${round(restart.longestMs)} ms`] as [string, string]] : []),
    ['on disk (first mission)', `${round(disk.MB)} MB in ${disk.files} files; largest event ${disk.largestEvent.type}, ${disk.largestEvent.bytes} bytes`],
    ['open the log again', `${round(open.ms)} ms, from the events alone ${round(open.fromEventsMs)} ms`],
    ...(page ? [
      ['state over HTTP', `${round(page.snapshot.MB)} MB, here after ${round(page.snapshot.fetchMs)} ms, read in ${round(page.snapshot.parseMs)} ms`],
      ['stream', `${page.stream.events} events in ${page.stream.frames} frames, ${round(page.stream.ms)} ms in all, longest ${round(page.stream.longestFrameMs)} ms, loaded again ${page.stream.resets} times`],
      ['all events applied', `${page.replay.events} in ${round(page.replay.ms)} ms`],
    ] as [string, string][] : []),
    ...(landings ? [
      ['changes', `${landings.landed} of ${landings.made} landed, ${round(landings.perMinute)} per minute; each waited ${round(landings.waitedMs / 1000)} s`],
      ['one change', `${round(landings.beforeChecksMs)} ms before the checks, ${round(landings.checksMs)} ms for checks that take ${options.checkMs} ms`],
    ] as [string, string][] : []),
  ];
  return rows.map(([name, value]) => `  ${name.padEnd(26)}${value}`).join('\n');
}
const round = (value: number): number => Math.round(value * 100) / 100;

/** A tree that uses as many levels as a mission of this size may have on the page. With files, few managers and many who write. */
const shapeOf = (agents: number, files: boolean) => files ? { depth: 2, children: 8 } : agents <= 200 ? { depth: 3, children: 8 } : agents <= 1_000 ? { depth: 4, children: 12 } : { depth: 5, children: 16 };

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      agents: { type: 'string', default: '200' }, missions: { type: 'string', default: '1' }, running: { type: 'string', default: '16' }, think: { type: 'string', default: '0' },
      minutes: { type: 'string', default: '10' }, lang: { type: 'string', default: 'zh' }, folder: { type: 'string' }, json: { type: 'string' },
      'check-ms': { type: 'string' }, 'no-restart': { type: 'boolean', default: false }, keep: { type: 'boolean', default: false },
    },
  });
  const agents = Number(values.agents);
  const checkMs = values['check-ms'] === undefined ? null : Number(values['check-ms']);
  const root = values.folder ?? fileURLToPath(new URL('../data/fleet-scale', import.meta.url));
  const folder = path.join(path.resolve(root), `run-${Date.now()}`);
  try {
    const result = await runScale({
      agents, missions: Number(values.missions), running: Number(values.running), ...shapeOf(agents, checkMs !== null), thinkMs: Number(values.think), checkMs, language: values.lang === 'en' ? 'en' : 'zh',
      restart: !values['no-restart'], page: true, folder, minutes: Number(values.minutes),
    }, line => console.error(line));
    console.log(table(result));
    if (values.json) writeFileSync(values.json, `${JSON.stringify(result, null, 2)}\n`);
  } finally {
    if (!values.keep) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
