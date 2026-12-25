/**
 * Receipts for a folder. The workbench starts the receipt tool (receipt/receipt.mjs) as a program of its own and reads
 * what it leaves behind, so a receipt from here is made exactly like one from a terminal or from a hook.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { open } from '../../receipt/src/freeze.mjs';
import { Problem } from '../../receipt/src/git.mjs';
import { load } from '../../receipt/src/record.mjs';
import { installation, usualChecks } from '../../receipt/src/setup.mjs';
import { writeFileAtomicSync } from '../core/files.js';
import { HttpError } from '../orchestrator/errors.js';
import type { ReceiptEntry, ReceiptOverview, ReceiptRecord } from './types.js';

const TOOL = fileURLToPath(new URL('../../receipt/receipt.mjs', import.meta.url));
/** As it was before the workbench read its own .env file: a check must not see settings that are only meant for us. */
export const ENVIRONMENT: Readonly<NodeJS.ProcessEnv> = { ...process.env };
const KEEP = 30;
const TERMINAL = 'terminal';
const ID = /^\d{8}T\d{6}-[0-9a-f]{6}$/;

export interface ReceiptOrder {
  checks: string[];
  /** Leave out to install from the lock file, as the tool does; an empty list installs nothing. */
  setup?: string[];
  claim?: string;
  by?: string;
  link?: string[];
  timeoutMinutes?: number;
  /** Count the change from this commit. Set by the lane of the fleet; not accepted over HTTP. */
  base?: string;
  /** The tree in git that is to be checked, instead of what lies in the folder. Set by the lane as well. */
  tree?: string;
  lang: 'zh' | 'en';
}

interface Job { id: string; startedAt: string; checks: string[]; problem?: string }
interface Running { job: Job; folder: string; child: ChildProcess; ended: Promise<void> }

const readJson = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return null; } };

export class ReceiptDesk {
  /** One at a time for each workspace: two runs of the same checks would only slow each other down. */
  private readonly running = new Map<string, Running>();

  constructor(private readonly root: string, private readonly environment: NodeJS.ProcessEnv = ENVIRONMENT) {}

  overview(workspace: { id: string; path: string }): ReceiptOverview {
    const receipts = this.entries(workspace);
    try {
      const { top } = open(workspace.path);
      const setup = installation(workspace.path, top)?.command ?? null;
      return { checks: usualChecks(workspace.path, top), setup, receipts };
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return { problem: { code: error.code, detail: String(error.detail) }, checks: [], setup: null, receipts };
    }
  }

  start(workspace: { id: string; path: string }, order: ReceiptOrder): ReceiptEntry {
    if (this.running.has(workspace.id)) throw new HttpError(409, '这个文件夹正在开一张收据，请等它打完，或先停止它');
    const startedAt = new Date().toISOString();
    const job: Job = { id: `${startedAt.slice(0, 19).replace(/[-:]/g, '')}-${randomBytes(3).toString('hex')}`, startedAt, checks: order.checks };
    const folder = path.join(this.drawer(workspace.id), job.id);
    mkdirSync(folder, { recursive: true });
    this.clearOut(workspace.id);
    const several = (name: string, values: string[] = []) => values.map(value => `--${name}=${value}`);
    const args = [TOOL, '--no-animation', `--lang=${order.lang}`, `--out=${folder}`, ...several('check', order.checks), ...several('link', order.link),
      ...(order.setup?.length === 0 ? ['--no-setup'] : several('setup', order.setup)),
      ...(order.timeoutMinutes ? [`--timeout=${order.timeoutMinutes}m`] : []), ...(order.claim ? [`--claim=${order.claim}`] : []), ...(order.by ? [`--by=${order.by}`] : []), ...(order.base ? [`--base=${order.base}`] : []), ...(order.tree ? [`--tree=${order.tree}`] : [])];
    const save = () => writeFileAtomicSync(path.join(folder, 'job.json'), JSON.stringify(job));
    save(); // first: when it cannot be written, no tool may be running that nobody knows of
    // The channel (ipc) is how the tool hears that it should stop, or that we are gone. On Windows a program that is not
    // detached is ended together with us, before it can end the check that it has started.
    const child = spawn(process.execPath, args, { cwd: workspace.path, env: this.environment, windowsHide: true, detached: process.platform === 'win32', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let said = '';
    child.stderr!.setEncoding('utf8').on('data', (text: string) => { said = (said + text).slice(-4_000); });
    const ended = new Promise<void>(resolve => {
      const over = (problem?: string) => {
        if (this.running.get(workspace.id)?.job !== job) return;
        this.running.delete(workspace.id);
        if (problem) { job.problem = problem; try { if (existsSync(folder)) save(); } catch { /* the folder was removed meanwhile */ } }
        resolve();
      };
      child.on('error', error => over(error.message));
      child.once('exit', code => over([0, 1, 3, 130].includes(code ?? -1) ? undefined : said.trim() || `receipt: ${code}`));
    });
    this.running.set(workspace.id, { job, folder, child, ended });
    return this.entry(job, folder, true);
  }

  /** `since` is when the running check began: the paper is written again whenever one ends. */
  read(workspace: { id: string; path: string }, id: string): { entry: ReceiptEntry; record: ReceiptRecord | null; intact: boolean; since?: string } {
    const folder = this.folder(workspace, id);
    const running = this.running.get(workspace.id)?.job.id === id;
    const paper = this.paper(folder);
    const entry = id === TERMINAL ? this.fromTerminal(workspace) : this.entry(readJson<Job>(path.join(folder, 'job.json')) ?? { id, startedAt: '', checks: [] }, folder, running);
    if (!entry) throw new HttpError(404, '没有这张收据');
    const since = running && paper ? { since: statSync(path.join(folder, 'receipt.json')).mtime.toISOString() } : {};
    return { entry, record: paper?.record ?? null, intact: paper?.intact ?? false, ...since };
  }

  /** The saved page: one file to send, print or keep. */
  page(workspace: { id: string; path: string }, id: string): { name: string; html: Buffer } {
    const folder = this.folder(workspace, id);
    const file = path.join(folder, 'receipt.html');
    const paper = this.paper(folder);
    if (!paper || !existsSync(file)) throw new HttpError(404, '没有这张收据');
    return { name: `receipt-${paper.record.code.tree.slice(0, 12)}.html`, html: readFileSync(file) };
  }

  async stop(workspaceId: string, id: string): Promise<void> {
    const running = this.running.get(workspaceId);
    if (running?.job.id !== id) throw new HttpError(409, '这张收据已经打完了');
    await this.end(running);
  }

  /** Resolves when the receipt of this workspace has been printed; at once when none is running. */
  async settled(workspaceId: string): Promise<void> { await this.running.get(workspaceId)?.ended; }

  async dispose(): Promise<void> {
    await Promise.all([...this.running.values()].map(running => this.end(running)));
  }

  private async end({ child, ended }: Running): Promise<void> {
    // It ends the running check with its children, tidies up and writes "unfinished" on the paper. That takes a moment.
    if (child.connected) child.send('stop', () => undefined); // gone already: then there is nothing to stop
    const patience = setTimeout(() => {
      if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5_000 });
      else child.kill('SIGKILL');
    }, 15_000);
    await ended;
    clearTimeout(patience);
  }

  private drawer(workspaceId: string): string { return path.join(this.root, workspaceId); }

  private folder(workspace: { id: string; path: string }, id: string): string {
    if (id === TERMINAL) return path.join(this.top(workspace.path), '.receipt');
    if (!ID.test(id) || !existsSync(path.join(this.drawer(workspace.id), id))) throw new HttpError(404, '没有这张收据');
    return path.join(this.drawer(workspace.id), id);
  }

  private top(folder: string): string { try { return open(folder).top; } catch { return folder; } }

  private paper(folder: string): { record: ReceiptRecord; intact: boolean } | null {
    try { return load(path.join(folder, 'receipt.json')) as { record: ReceiptRecord; intact: boolean }; }
    catch { return null; }
  }

  private entry(job: Job, folder: string, running: boolean): ReceiptEntry {
    const record = running ? null : this.paper(folder)?.record;
    return {
      id: job.id, source: 'workbench', startedAt: job.startedAt, checks: job.checks, state: running ? 'running' : record && !job.problem ? 'done' : 'none',
      ...(record && !job.problem ? { verdict: record.verdict, tree: record.code.tree } : {}), ...(job.problem ? { problem: job.problem } : {}),
    };
  }

  /** The last one that a terminal or a hook printed for this repository. */
  private fromTerminal(workspace: { path: string }): ReceiptEntry | null {
    const folder = path.join(this.top(workspace.path), '.receipt');
    const record = this.paper(folder)?.record;
    return record ? { id: TERMINAL, source: 'terminal', state: 'done', startedAt: new Date(record.issuedAt).toISOString(), verdict: record.verdict, tree: record.code.tree, checks: record.checks.map(check => check.command) } : null;
  }

  private entries(workspace: { id: string; path: string }): ReceiptEntry[] {
    const drawer = this.drawer(workspace.id);
    const now = this.running.get(workspace.id)?.job.id;
    const own = existsSync(drawer) ? readdirSync(drawer).filter(name => ID.test(name)).flatMap(name => {
      const folder = path.join(drawer, name);
      const job = readJson<Job>(path.join(folder, 'job.json'));
      return job && statSync(folder).isDirectory() ? [this.entry(job, folder, name === now)] : [];
    }) : [];
    const theirs = this.fromTerminal(workspace);
    return [...own, ...(theirs ? [theirs] : [])].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /** The drawer holds the last thirty; logs can be large. */
  private clearOut(workspaceId: string): void {
    const drawer = this.drawer(workspaceId);
    const old = readdirSync(drawer).filter(name => ID.test(name)).sort().slice(0, -KEEP);
    for (const name of old) try { rmSync(path.join(drawer, name), { recursive: true, force: true, maxRetries: 2 }); } catch { /* open somewhere: next time */ }
  }
}
