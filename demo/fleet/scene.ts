/**
 * One agent of `npm run demo:fleet` at one step. What it says is written in advance; whether it says it now depends on
 * the records of the mission and on the files in its folder. So a step that was cut off can be done again, and a
 * mission that was opened again goes on from where it stands.
 */
import type { StepRequest } from '../../src/fleet/contracts.js';
import type { StepOutput } from '../../src/fleet/output.js';
import { ended } from '../../src/fleet/state.js';
import type { AgentRow, AgentRole, MissionState } from '../../src/fleet/types.js';
import type { Files } from './code.js';

export type Words = (zh: string, en: string) => string;
export type Hand = Partial<StepOutput>;
type Report = NonNullable<StepOutput['report']>;

/** One piece of the work: what its agent is told, and how it is played. */
export interface Part {
  /** For `after`, and for the others who play. The mission knows the title. */
  key: string;
  title: string;
  goal: string;
  role: Exclude<AgentRole, 'lead'>;
  /** Files that it may change. */
  paths?: string[];
  after?: string[];
  doneWhen?: string[];
  /** The parts below it, for a manager. */
  waves?: Part[][];
  play(scene: Scene): Promise<Hand> | Hand;
  /** What it says when another agent asks it something. */
  answer?: string;
}

/** What others can use from now on, put where everybody looks for it. */
export const posted = (plain: string, ...evidence: string[]): Pick<StepOutput, 'board'> => ({ board: [{ plain, detail: '', evidence }] });

export class Scene {
  /** Bytes that came out of the tools. A model would have had to read them. */
  heard = 0;

  constructor(private readonly request: StepRequest, readonly state: MissionState) {}

  get me(): AgentRow { return this.state.agents[this.request.agentId]!; }
  /** The person wants an end: whoever still works has this one step to hand in. */
  get finishing(): boolean { return this.state.status === 'finishing'; }

  /** Undefined when the tool said no. */
  private async call(name: string, args: object): Promise<string | undefined> {
    const { text, isError } = await this.request.callTool(name, args);
    this.heard += Buffer.byteLength(text);
    return isError ? undefined : text;
  }

  async use(name: string, args: object = {}): Promise<string> {
    const text = await this.call(name, args);
    if (text === undefined) throw new Error(`${name} did not work: ${JSON.stringify(args)}`);
    return text;
  }

  /** Null when there is no such file. The first line of the answer is a title. */
  async read(path: string): Promise<string | null> {
    const text = await this.call('read_file', { path });
    return text === undefined ? null : `${text.slice(text.indexOf('\n') + 1)}\n`;
  }

  async write(files: Files): Promise<void> {
    for (const [path, content] of Object.entries(files)) await this.use('write_file', { path, content });
  }

  /** The agent that has this part, below this one or beside it. */
  child(part: Pick<Part, 'title'>): AgentRow | undefined { return this.below(this.me.id, part.title); }
  sibling(title: string): AgentRow | undefined { return this.below(this.me.parentId, title); }
  get parent(): AgentRow | undefined { return this.state.agents[this.me.parentId ?? '']; }

  private below(id: string | null, title: string): AgentRow | undefined {
    return Object.values(this.state.agents).find(row => row.parentId === id && row.title === title && !row.checks);
  }

  /**
   * Asks and waits. Null when the answer has come, or when nobody is left who could give one. The same question again
   * is only sent when the first one was not answered in time: see onlyNew.
   */
  ask(to: AgentRow | undefined, plain: string, ifNoAnswer: string): Hand | null {
    if (!to || ended(to) || this.finishing) return null;
    const asked = this.state.messages.filter(row => row.from === this.me.id && row.to === to.id && row.plain === plain);
    if (asked.some(question => this.state.messages.some(row => row.to === this.me.id && row.replyTo === question.id))) return null;
    return { messages: [{ to: to.id, kind: 'question', plain, body: '', replyTo: null, ifNoAnswer }], next: 'wait' };
  }
}

/** The last answer of an agent: its report. `summary` is what stands beside its name on the page. */
export const handIn = (plain: string, more: Partial<Report> = {}): Hand => ({
  summary: plain, next: 'done',
  report: { outcome: 'completed', plain, result: '', verdict: 'none', claims: [], failures: [], decisions: [], open: [], ...more },
});
