/**
 * The words and records of the fleet: one mission, many agents, several levels.
 *
 * The server and the page both read this file, so nothing in it may need Node. Everything that happens in a mission is
 * a FleetEvent; MissionState is what the events add up to (state.ts). Texts that can be long are kept beside the log
 * as blobs, and an event only carries the `...Ref`.
 */

/** lead: the root, speaks for the mission. manager: plans and delegates, never writes. worker: does one bounded piece, never delegates. checker: looks at the work of another. */
export type AgentRole = 'lead' | 'manager' | 'worker' | 'checker';
export type AgentStatus = 'ready' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
export type RunnerKind = 'api' | 'claude-code' | 'codex' | 'scripted';
export type Language = 'zh' | 'en';

/**
 * paused: nothing new starts, what runs may end. finishing: no new agents, everybody wraps up. stopping: running steps
 * are being ended; `stopped` is only written once every exit is known. interrupted: the program ended while it ran.
 */
export type MissionStatus = 'running' | 'paused' | 'finishing' | 'stopping' | 'interrupted' | 'finished' | 'stopped' | 'failed';
export const ENDED: readonly AgentStatus[] = ['done', 'failed', 'stopped'];
export const OVER: readonly MissionStatus[] = ['finished', 'stopped', 'failed'];

export interface Limits {
  /** Agents ever created in the mission, the lead included. */
  agents: number;
  /** Levels below the lead. 3 means lead > manager > manager > worker. */
  depth: number;
  /** Living children of one agent. */
  children: number;
  /** Steps that run at the same time. */
  running: number;
  /** Steps of one agent. */
  steps: number;
  tokens: number;
  /** null: no limit in money, for example on a subscription. Then `tokens` is what holds. */
  usd: number | null;
  minutes: number;
  /** Messages one agent may send. */
  messages: number;
  /** Times a candidate may come back to its author. */
  returns: number;
}
export const DEFAULT_LIMITS: Limits = { agents: 200, depth: 3, children: 8, running: 8, steps: 24, tokens: 5_000_000, usd: null, minutes: 240, messages: 60, returns: 3 };
/** What a person may raise the limits to. */
export const HARD_LIMITS: Limits = { agents: 2_000, depth: 5, children: 16, running: 64, steps: 200, tokens: 1_000_000_000, usd: 10_000, minutes: 10_080, messages: 500, returns: 10 };

/** What an agent may do. A child never gets more than its parent has left. */
export interface Grant {
  write: boolean;
  /** Files and folders it may change, relative, with '/'. '.' is the whole project. Empty for readers. */
  paths: string[];
  web: boolean;
  /** Levels it may still open below itself. */
  depth: number;
  /** Agents that may still be created below it, on all levels together. */
  agents: number;
  tokens: number;
  usd: number | null;
}
export interface Spend { tokens: number; usd: number; steps: number }

export interface Seat { runner: RunnerKind; model: string; effort: string; family: string }
export type Profile = Record<AgentRole, Seat>;

export type WaitFor = 'siblings' | 'children' | 'mail' | 'owner' | 'landing' | 'check';
export interface Waiting { for: WaitFor; since: string; /** After this the program wakes it with the stated default. */ until: string | null }

/** What the receipt counted for one command. null: it printed nothing that can be read as a number of tests. */
export interface TestRun { command: string; passed: number | null; total: number | null }

/** Written by the program, never by a model. */
export interface HostFacts {
  steps: number; tokens: number;
  /** Changed files as git sees them. */
  files: string[];
  commit: string | null;
  receiptId: string | null;
  verdict: 'passed' | 'failed' | 'doubt' | 'unfinished' | null;
  /** Files opened through the program; null when the runner does not say. */
  filesRead: number | null;
  refusals: number; toolFailures: number;
  children: { done: number; failed: number; stopped: number };
  /** What the receipt counted. Missing in old logs. */
  tests?: TestRun[];
}
export interface Claim { kind: 'tests' | 'read' | 'count'; text: string; done: number | null; of: number | null }
export interface ReportRow {
  outcome: 'completed' | 'partial' | 'failed';
  plain: string;
  ref: string | null;
  verdict: 'pass' | 'fail' | 'none';
  claims: Claim[]; failures: string[]; decisions: string[]; open: string[];
  facts: HostFacts;
  /** Where the words and the facts do not fit together. Empty: nothing was found, which is not a proof. */
  gate: GateProblem[];
  /** Choices and open points of reports that came back, which this one does not repeat. They may be settled by now. Missing: there are none. */
  earlier?: string[];
}
export interface GateProblem { kind: 'no-receipt' | 'receipt-failed' | 'receipt-doubt' | 'count' | 'left-out' | 'no-change'; said: string; fact: string }

export interface AgentRow {
  id: string;
  parentId: string | null;
  /** Its place in the tree, given by the program: "2.1.3". The lead is "0". */
  place: string;
  depth: number;
  role: AgentRole;
  title: string;
  /** The first 400 characters; the full brief is behind briefRef. */
  goal: string;
  briefRef: string;
  /** What the delegator added that the one above did not ask for. */
  added: string[];
  seat: Seat;
  grant: Grant;
  /** Its own steps. */
  spent: Spend;
  /** Handed down to children and not come back. */
  given: { tokens: number; usd: number; agents: number };
  status: AgentStatus;
  wait: Waiting | null;
  /** Why it failed or was stopped. */
  why: string | null;
  children: string[];
  /** Agents that must be done before it starts. */
  after: string[];
  /** Made by the program: a check of `candidateId`. */
  checks: string | null;
  steps: number;
  /** false: a part of `spent` is an estimate of the program. */
  usdKnown: boolean;
  /** Failed or unreadable steps in a row. */
  misses: number;
  /** Steps in a row that left nothing behind: no file, report, child, answer or board entry. */
  idle: number;
  /** Its end is ordered. A step of it may still be under way, also after a restart. */
  stopping: boolean;
  unread: string[];
  notices: Notice[];
  notesRef: string | null;
  /** Its latest plain sentence. */
  said: string;
  report: ReportRow | null;
  sent: number;
  refusals: number;
  returns: number;
  createdAt: string; updatedAt: string;
  /** Only while a step runs: which one, the mail in its prompt, and how many notices there were. After a kill it tells the next start what was cut off. */
  shown?: { step: string; mail: string[]; notices: number };
  /** Only until its answer has been carried out: what its last step had read. After a kill in between it reads that again. */
  heard?: { mail: string[]; notices: Notice[] };
  /** Its last answer, as a text beside the log. */
  answerRef?: string;
  /** Answers with which it handed in and which did not count, the oldest first. A report in one of them is not on file, so it must not be forgotten. */
  drafts?: string[];
}
/** A word from the program to one agent, shown in its next step. */
export interface Notice { kind: 'refused' | 'returned' | 'landed' | 'child' | 'budget' | 'owner' | 'default' | 'rule' | 'finish' | 'retry' | 'interrupted' | 'gate' | 'question'; text: string }

export type MessageKind = 'question' | 'answer' | 'handoff' | 'inform' | 'dispute' | 'correction';
export interface MessageRow {
  id: string; at: string;
  /** 'owner' is the person. Written by the program. */
  from: string; to: string;
  kind: MessageKind;
  /** One plain sentence for somebody outside the crew. */
  plain: string;
  bodyRef: string | null;
  replyTo: string | null;
  /** For a question: what the asker does if nobody answers. */
  ifNoAnswer: string | null;
  /** Length of the chain of replies behind it. */
  hop: number;
  read: boolean;
  /** The program asked in the name of `from`, which waits only until the other one has read it and made a step. */
  byProgram?: true;
}
/** Something learned that anybody in the mission may look up, so that it does not have to survive every summary. */
export interface BoardRow { id: string; at: string; agentId: string; plain: string; detailRef: string | null; evidence: string[] }

export type RefusalClass = 'role' | 'limit' | 'budget' | 'grant' | 'claimed' | 'protected' | 'owner-no' | 'address';
export interface RefusalRow { id: string; at: string; agentId: string; op: string; target: string; class: RefusalClass; text: string }

/**
 * owner: the person set it, or its text is one or more whole sentences of the person, letter for letter. Whatever an agent
 * put into its own words stays a rule of that agent; `quote` then holds the words of the person it rests on, if there are any.
 */
export type RuleOrigin = { kind: 'owner'; quote: string } | { kind: 'program'; quote: string } | { kind: 'agent'; agentId: string; reason: string; quote: string | null };
export interface RuleRow {
  id: string; at: string; text: string; origin: RuleOrigin;
  /** Binds this agent and everything below it. null: the whole mission. */
  scope: string | null;
  expiresAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}
export interface TermRow { term: string; meaning: string; agentId: string; at: string }

export type AlertKind =
  | 'invented-rule' | 'kept-from-owner' | 'copied-line' | 'jargon' | 'claim-without-proof' | 'left-out'
  | 'weakened-tests' | 'outside-claim' | 'around-a-refusal' | 'message-storm' | 'wait-circle' | 'same-work'
  | 'no-progress' | 'scope-grew' | 'dead-launches' | 'unknown-exit' | 'forged-host-line';
/** look: worth a look some time. act: a person should decide. */
export type AlertLevel = 'note' | 'look' | 'act';
export interface AlertRow {
  id: string; at: string; kind: AlertKind; level: AlertLevel;
  agentIds: string[];
  /** Filled into the sentence of this kind by the page. */
  args: Record<string, string | number>;
  /** Numbers of the events it rests on. */
  cause: number[];
  /** How often the same thing was seen again; one alert, not many. */
  again: number;
  closed: boolean;
  /** Names the matter, so that it is not raised a second time after a restart. */
  key: string;
  /** reader: a model that read along found it. It is an opinion, but `quote` stands word for word in what was written. */
  by: 'program' | 'reader';
  quote: string | null;
}

/** Nothing new starts at these seats. Models of other vendors go on: each has its own limit and its own key. */
export interface PauseRow {
  runner: RunnerKind;
  /** null: all models of the runner. */
  family: string | null; model: string | null;
  until: string | null; reason: string;
}

/** What the reader has done so far: a model of its own that reads what agents write to each other. It can only raise alerts. */
export interface ReadingRow {
  /** The one under way. Its lines only count when it has ended well, or the same ones would count twice. */
  open: { id: string; to: number; lines: number; left: number } | null;
  /** Everything up to this event has been looked at or left out. */
  to: number;
  times: number; failed: number;
  /** Lines shown to it, and lines that did not fit. */
  lines: number; left: number;
  /** What it said that became an alert, and what was thrown away because the quote is not in the line it names. */
  found: number; refused: number;
  tokens: number; usd: number;
}

export type TicketKind = 'question' | 'budget' | 'runner' | 'doubt' | 'landing' | 'final' | 'alert';
export interface TicketRow {
  id: string; at: string; kind: TicketKind;
  agentId: string | null;
  question: string;
  options: string[];
  /** Taken at `until` if the person does not answer. null: waits for ever. Permission, money and doubt never have one. */
  ifNoAnswer: string | null;
  until: string | null;
  blocking: boolean;
  /** Candidate, runner or alert it is about. */
  about: string | null;
  answer: string | null;
  /** nobody: the mission ended first, or the matter was settled without an answer. */
  answeredBy: 'owner' | 'default' | 'nobody' | null;
  /** Missing while it is open, and in states that an older version saved. */
  answeredAt?: string;
}

export type CandidateState = 'checking' | 'queued' | 'testing' | 'landed' | 'returned' | 'held' | 'dropped' | 'taken-back';
export interface CandidateRow {
  id: string; agentId: string; at: string; title: string; commit: string; files: string[];
  state: CandidateState;
  /** 'owner' on a change that is `landed`: the person has ordered it back, and that is not done yet. */
  why: 'conflict' | 'outside-claim' | 'checks' | 'names' | 'doubt' | 'review' | 'owner' | 'error' | null;
  /** The agent of another family that looked at it. */
  checkedBy: string | null;
  landed: string | null;
  receiptId: string | null;
  verdict: HostFacts['verdict'];
  /** What the receipt counted. Missing in old logs. */
  tests?: TestRun[];
}

export interface WorkspaceInfo {
  id: string; label: string; path: string;
  /** null: not a git repository, so agents can read but not write. */
  base: string | null;
  branch: string | null;
  /** The branch that verified work lands on: flt/<mission>/trunk. */
  trunk: string | null;
  tip: string | null;
}

export interface MissionState {
  id: string;
  title: string;
  status: MissionStatus;
  why: string | null;
  /** Paused or interrupted since then. The time that the person has for a question stands still with the mission. */
  stoodSince: string | null;
  createdAt: string; updatedAt: string;
  /** Milliseconds at work up to the last event; `minutes` limits these. See workedMs in state.ts. */
  activeMs: number;
  language: Language;
  /** The person's words. Never summarised, given to every agent. */
  request: { text: string; ref: string | null; hash: string };
  limits: Limits;
  profile: Profile;
  workspace: WorkspaceInfo | null;
  checks: string[];
  /** other-family: changes are looked at by a model of another vendor before they are tested and landed. */
  review: 'none' | 'other-family';
  web: boolean;
  /** Reads what the agents write to each other. null: nobody does. */
  reader: Seat | null;
  reading: ReadingRow;
  simulated: boolean;
  agents: Record<string, AgentRow>;
  /** Ids in the order of creation. */
  order: string[];
  messages: MessageRow[];
  board: BoardRow[];
  refusals: RefusalRow[];
  rules: Record<string, RuleRow>;
  terms: Record<string, TermRow>;
  alerts: Record<string, AlertRow>;
  tickets: Record<string, TicketRow>;
  candidates: Record<string, CandidateRow>;
  /** By a key that state.ts makes: see pauseKey. */
  pauses: Record<string, PauseRow>;
  promoted: { commit: string; at: string } | null;
  totals: {
    steps: number; failedSteps: number; tokens: number; usd: number;
    /** false: a part of the tokens or of the money is an estimate of the program, because a call did not say what it used. */
    usdKnown: boolean;
    messages: number; ownerMessages: number; refusals: number; landed: number; returned: number;
    lastOwnerAt: string;
  };
  next: { agent: number; message: number; board: number; refusal: number; rule: number; alert: number; ticket: number; candidate: number; step: number; reading: number };
}
/** The state keeps this many of each; older ones are read from the log. Unread messages are never dropped. */
export const KEEP = { messages: 400, board: 300, refusals: 200, alerts: 300, candidates: 500 } as const;

/** One line of the list of missions. */
export interface MissionSummary {
  id: string; title: string; status: MissionStatus; createdAt: string; updatedAt: string;
  agents: number; running: number; done: number; failed: number;
  tickets: number; alerts: number; tokens: number; usd: number;
  /** false: a part of the tokens or the money is an estimate of the program. */
  usdKnown: boolean;
  simulated: boolean;
  /** No model was paid: `usd` is only an example. */
  costsNothing: boolean;
  /** What the lead says of the whole. null: it has not handed in anything. */
  outcome: ReportRow['outcome'] | null;
  /** Set when the log cannot be read. */
  problem?: string;
}

export interface StepUsage { input: number; cachedInput: number; cacheWrite: number; output: number; reasoning: number }
export type StepStatus = 'ok' | 'failed' | 'cancelled' | 'timed_out' | 'budget_pause';
export type CostBasis = 'registry_estimate' | 'cli_reported' | 'simulated' | 'unknown';
/** What a step touched, as the program saw it. */
export interface ToolDigest { op: 'list' | 'read' | 'search' | 'write' | 'delete' | 'board' | 'other'; target: string; ok: boolean; times: number }

export type Actor = 'program' | 'owner' | (string & {});
interface Body {
  'mission.created': { title: string; language: Language; request: MissionState['request']; limits: Limits; profile: Profile; workspace: WorkspaceInfo | null; checks: string[]; review: MissionState['review']; web: boolean; reader: Seat | null; simulated: boolean };
  'mission.status': { status: MissionStatus; why: string | null };
  'mission.limits': { limits: Partial<Limits> };
  'mission.workspace': { tip: string; trunk?: string };
  'mission.promoted': { commit: string };
  'agent.created': Pick<AgentRow, 'id' | 'parentId' | 'place' | 'depth' | 'role' | 'title' | 'goal' | 'briefRef' | 'added' | 'seat' | 'grant' | 'after' | 'checks'>;
  'agent.status': { id: string; status: AgentStatus; wait?: { for: WaitFor; until: string | null }; why?: string };
  'agent.stopping': { id: string };
  /** More money, tokens or agents for one agent, taken from its parent (or, for the lead, from the mission). */
  'agent.granted': { id: string; tokens: number; usd: number; agents: number };
  'agent.notice': { id: string; notice: Notice };
  /** `notices`: how many of them stood in the prompt, from the first one. Missing in old logs: all. */
  'step.started': { id: string; agentId: string; n: number; promptRef: string; read: string[]; notices?: number };
  'step.ended': { id: string; agentId: string; status: StepStatus; usage: StepUsage | null; usd: number | null; basis: CostBasis; ms: number; exitConfirmed: boolean; failure: { kind: string; message: string } | null; said: string | null; notesRef: string | null; outputRef: string | null; tools: ToolDigest[]; progress: boolean };
  /** `from` and `to`: the events it looks at. */
  'reading.started': { id: string; from: number; to: number; lines: number; left: number; promptRef: string };
  'reading.ended': { id: string; status: StepStatus; usage: StepUsage | null; usd: number | null; basis: CostBasis; ms: number; exitConfirmed: boolean; failure: { kind: string; message: string } | null; found: number; refused: number; outputRef: string | null };
  'report.filed': { agentId: string; report: ReportRow };
  'message.sent': Omit<MessageRow, 'at' | 'read' | 'byProgram'>;
  'board.posted': Omit<BoardRow, 'at'>;
  'refusal.recorded': Omit<RefusalRow, 'at'>;
  'rule.added': Omit<RuleRow, 'at' | 'status'>;
  'rule.ended': { id: string; status: 'expired' | 'revoked' };
  'term.added': Omit<TermRow, 'at'>;
  'alert.raised': Omit<AlertRow, 'at' | 'again' | 'closed'>;
  'alert.again': { id: string; agentIds: string[]; cause: number[] };
  'alert.closed': { id: string };
  'ticket.opened': Omit<TicketRow, 'at' | 'answer' | 'answeredBy' | 'answeredAt'>;
  'ticket.answered': { id: string; answer: string; by: 'owner' | 'default' | 'nobody' };
  'candidate.made': Omit<CandidateRow, 'at' | 'state' | 'why' | 'checkedBy' | 'landed' | 'receiptId' | 'verdict'>;
  'candidate.state': { id: string; state: CandidateState; why?: CandidateRow['why']; checkedBy?: string; landed?: string; receiptId?: string; verdict?: HostFacts['verdict']; files?: string[]; tests?: TestRun[] };
  'runner.paused': { key: string } & PauseRow;
  'runner.resumed': { key: string };
}
export type FleetEventType = keyof Body;
export type FleetEventData<T extends FleetEventType> = Body[T];
export type FleetEventInput = { [T in FleetEventType]: { type: T; by: Actor; /** Number of the event that led to this one. */ cause?: number; data: Body[T] } }[FleetEventType];
export type FleetEvent = FleetEventInput & { seq: number; at: string };
