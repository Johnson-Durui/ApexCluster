/**
 * What the events of a mission add up to. The server and the page run this same code over the same events, so it knows
 * no clock, no chance and no Node: time and ids come from the event. It copies what it keeps, because the log still
 * holds the event, and it can go on with a clone or with a state read back from JSON.
 *
 * It only changes the status of an agent where an event says so, with two exceptions: a new agent waits for the agents
 * in `after` or is ready, and step.started makes it running. step.ended leaves it running: the engine says in the same
 * turn what comes next, so nobody can start the agent in between.
 */
import { RUNNER_FAILURES } from './contracts.js';
import {
  ENDED, KEEP, type AgentRow, type AlertRow, type CandidateRow, type FleetEvent, type FleetEventData, type FleetEventType, type Limits,
  type MessageRow, type MissionState, type MissionSummary, type Notice, type PauseRow, type ReadingRow, type Seat,
} from './types.js';

/** Only then can there be time at work. What a step still does after a pause was asked for does not count. */
const ACTIVE: readonly MissionState['status'][] = ['running', 'finishing'];
/** Long lists are shortened in portions, so that the cost of looking through them is spread over many events. */
const PORTION = 50;
/** An alert that is seen again and again keeps the newest numbers. */
const CAUSES = 20;
/** Notices that send an agent back after it has handed in. */
const SENT_BACK: readonly Notice['kind'][] = ['returned', 'gate', 'question', 'retry'];
const DRAFTS = 12;

export function emptyMission(id: string): MissionState {
  const nobody = { runner: 'scripted', model: '', effort: '', family: '' } as const;
  return {
    id, title: '', status: 'stopped', why: null, stoodSince: null, createdAt: '', updatedAt: '', activeMs: 0, language: 'zh',
    request: { text: '', ref: null, hash: '' },
    limits: { agents: 0, depth: 0, children: 0, running: 0, steps: 0, tokens: 0, usd: 0, minutes: 0, messages: 0, returns: 0 },
    profile: { lead: nobody, manager: nobody, worker: nobody, checker: nobody },
    workspace: null, checks: [], review: 'none', web: false, reader: null,
    reading: { open: null, to: 0, times: 0, failed: 0, lines: 0, left: 0, found: 0, refused: 0, tokens: 0, usd: 0 }, simulated: false,
    agents: {}, order: [], messages: [], board: [], refusals: [], rules: {}, terms: {}, alerts: {}, tickets: {}, candidates: {}, pauses: {},
    promoted: null,
    totals: {
      steps: 0, failedSteps: 0, tokens: 0, usd: 0, usdKnown: true, messages: 0, ownerMessages: 0, refusals: 0, landed: 0, returned: 0, lastOwnerAt: '',
    },
    next: { agent: 1, message: 1, board: 1, refusal: 1, rule: 1, alert: 1, ticket: 1, candidate: 1, step: 1, reading: 1 },
  };
}

export const ended = (row: Pick<AgentRow, 'status'>): boolean => ENDED.includes(row.status);

/** What an agent may still use or hand down. Nothing once it has ended: the rest went back to the one above. */
export function left(state: MissionState, id: string): { tokens: number; usd: number | null; agents: number } {
  const agent = state.agents[id];
  if (!agent || ended(agent)) return { tokens: 0, usd: 0, agents: 0 };
  const { grant, spent, given } = agent;
  return {
    tokens: Math.max(0, grant.tokens - spent.tokens - given.tokens),
    usd: usdLeft(state, agent),
    agents: Math.max(0, grant.agents - given.agents),
  };
}

/** An agent without a limit of its own has what the nearest one above it with a limit has left. */
function usdLeft(state: MissionState, agent: AgentRow): number | null {
  for (let row: AgentRow | undefined = agent; row; row = row.parentId === null ? undefined : state.agents[row.parentId]) {
    if (row.grant.usd !== null) return Math.max(0, money(row.grant.usd - row.spent.usd - row.given.usd));
  }
  return null;
}

/**
 * How long the mission has worked by now; `minutes` limits this. Only the time in which a step, a reading or the checks
 * of a change run is work. A mission that waits for a person, or for an account that is used up, does not run out of time.
 */
export function workedMs(state: MissionState, now: number): number {
  const { status, next, totals, reading, candidates } = state;
  // Every step that has begun and not ended yet: counted, because looking at all agents after each event would take too long.
  const works = ACTIVE.includes(status) && (next.step - 1 > totals.steps || reading.open !== null || Object.values(candidates).some(row => row.state === 'testing'));
  return state.activeMs + (works ? Math.max(0, now - Date.parse(state.updatedAt)) : 0);
}

export function livingChildren(state: MissionState, id: string): AgentRow[] {
  return (state.agents[id]?.children ?? []).map(child => state.agents[child]!).filter(child => !ended(child));
}

/** The agent and everybody below it, parents before children. */
export function subtree(state: MissionState, id: string): string[] {
  const found = state.agents[id] ? [id] : [];
  // The list grows while the loop runs over it.
  for (const next of found) found.push(...state.agents[next]!.children);
  return found;
}

/** Its ancestor directly below the lead, or itself. */
export function branchOf(state: MissionState, id: string): string {
  let row = state.agents[id];
  while (row && row.parentId !== null && state.agents[row.parentId]?.parentId != null) row = state.agents[row.parentId];
  return row?.id ?? id;
}

/** One name for one matter, so that a longer pause takes the place of a shorter one. */
export const pauseKey = ({ runner, family, model }: Pick<PauseRow, 'runner' | 'family' | 'model'>): string => [runner, family, model].filter(part => part !== null).join('|');

/** The pause that keeps this seat from starting, or undefined. */
export const pauseOf = (state: MissionState, seat: Seat): PauseRow | undefined => Object.values(state.pauses).find(pause =>
  pause.runner === seat.runner && (pause.family === null || pause.family === seat.family) && (pause.model === null || pause.model === seat.model));

/** All answers were written in advance, so no model was paid. */
export const costsNothing = ({ simulated, profile, reader, agents }: Pick<MissionState, 'simulated' | 'profile' | 'reader' | 'agents'>): boolean =>
  simulated && [...Object.values(profile), ...reader ? [reader] : [], ...Object.values(agents).map(row => row.seat)].every(seat => seat.runner === 'scripted');

/** Tickets: open ones. Alerts: open ones that ask a person to decide. */
export function summarize(state: MissionState): MissionSummary {
  const agents = Object.values(state.agents);
  const count = (status: AgentRow['status']) => agents.filter(agent => agent.status === status).length;
  return {
    id: state.id, title: state.title, status: state.status, createdAt: state.createdAt, updatedAt: state.updatedAt,
    agents: agents.length, running: count('running'), done: count('done'), failed: count('failed'),
    tickets: Object.values(state.tickets).filter(ticket => ticket.answer === null).length,
    alerts: Object.values(state.alerts).filter(alert => !alert.closed && alert.level === 'act').length,
    tokens: state.totals.tokens, usd: state.totals.usd, usdKnown: state.totals.usdKnown, simulated: state.simulated,
    costsNothing: costsNothing(state), outcome: state.agents[state.order[0] ?? '']?.report?.outcome ?? null,
  };
}

/** JSON leaves undefined out, so a state that is read back would differ from the one in memory if it were kept. */
const defined = <T extends object>(data: T): T => Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) as T;

/** Sums of small prices would end in 0.30000000000000004. */
const money = (usd: number): number => Math.round(usd * 1e9) / 1e9;

interface Amount { tokens: number; usd: number; agents: number }

/**
 * What an agent takes out of the budget of the one above it: everything it was granted while it lives, and only what
 * was used once it has ended. Whatever it used beyond its grant counts too, so the one above has that much less.
 */
function held({ grant, spent, given, status }: AgentRow): Amount {
  const used = { tokens: spent.tokens + given.tokens, usd: money(spent.usd + given.usd), agents: 1 + given.agents };
  if (ended({ status })) return used;
  return { tokens: Math.max(grant.tokens, used.tokens), usd: Math.max(grant.usd ?? 0, used.usd), agents: Math.max(1 + grant.agents, used.agents) };
}

/** Changes the numbers of an agent and passes the difference up. It climbs only as far as something changes. */
function settle(state: MissionState, agent: AgentRow, change: () => void): void {
  const before = held(agent);
  change();
  const after = held(agent);
  draw(state, agent.parentId, { tokens: after.tokens - before.tokens, usd: after.usd - before.usd, agents: after.agents - before.agents });
}

/** Takes an amount from an agent for one of its children. A negative amount comes back. */
function draw(state: MissionState, id: string | null, amount: Amount): void {
  const agent = id === null ? undefined : state.agents[id];
  if (!agent || !(amount.tokens || amount.usd || amount.agents)) return;
  settle(state, agent, () => {
    const { given } = agent;
    agent.given = { tokens: given.tokens + amount.tokens, usd: money(given.usd + amount.usd), agents: given.agents + amount.agents };
  });
}

/** Raises or lowers what the lead has by as much as the limits of the mission moved. */
function moveLead(state: MissionState, before: Limits): void {
  const lead = state.agents[state.order[0] ?? ''];
  if (!lead) return;
  const { grant } = lead;
  const { limits } = state;
  lead.grant = {
    ...grant,
    depth: Math.max(0, grant.depth + limits.depth - before.depth),
    agents: Math.max(0, grant.agents + limits.agents - before.agents),
    tokens: Math.max(0, grant.tokens + limits.tokens - before.tokens),
    usd: limits.usd === null || before.usd === null || grant.usd === null ? limits.usd : Math.max(0, money(grant.usd + limits.usd - before.usd)),
  };
}

/**
 * What a step was shown only counts as read when it ended well. After any other end, or when the program stopped in the
 * middle, the next step sees it again. Between the end of the step and the next status of the agent its answer is carried
 * out; what it had read is kept until then, in case the program stops there.
 */
function closeStep(state: MissionState, agent: AgentRow, ok: boolean): void {
  const { shown } = agent;
  delete agent.shown;
  if (!ok || !shown) return;
  agent.heard = { mail: shown.mail, notices: agent.notices.slice(0, shown.notices) };
  agent.notices = agent.notices.slice(shown.notices);
  if (!shown.mail.length) return;
  agent.unread = agent.unread.filter(id => !shown.mail.includes(id));
  for (const row of messagesOf(state, shown.mail)) row.read = true;
}

/** The answer to what it had read was not carried out to the end, so it reads that once more. */
function hearAgain(state: MissionState, agent: AgentRow): void {
  const { heard } = agent;
  if (!heard) return;
  delete agent.heard;
  const mail = messagesOf(state, heard.mail);
  for (const row of mail) row.read = false;
  const known = new Set(mail.map(row => row.id));
  agent.unread = [...heard.mail.filter(id => known.has(id)), ...agent.unread];
  agent.notices = [...heard.notices, ...agent.notices];
}

/** From the newest back, because it is nearly always a late one. */
function messagesOf(state: MissionState, ids: readonly string[]): MessageRow[] {
  const wanted = new Set(ids);
  const found: MessageRow[] = [];
  for (let index = state.messages.length - 1; index >= 0 && found.length < wanted.size; index -= 1) {
    const row = state.messages[index]!;
    if (wanted.has(row.id)) found.push(row);
  }
  return found;
}

const tooLong = (rows: readonly unknown[], keep: number): boolean => rows.length > keep && (rows.length - keep) % PORTION === 1;

/** Drops the oldest rows, one portion more than needed. Rows that may not go stay, however many there are. */
function shortened<T>(rows: T[], keep: number, mayGo: (row: T) => boolean = () => true): T[] {
  let surplus = rows.length - keep + PORTION - 1;
  return rows.filter(row => {
    if (surplus === 0 || !mayGo(row)) return true;
    surplus -= 1;
    return false;
  });
}

function shorten<T>(rows: Record<string, T>, keep: number, mayGo: (row: T) => boolean): void {
  const ids = Object.keys(rows);
  let surplus = ids.length - keep;
  for (const id of ids) {
    if (surplus <= 0) return;
    if (!mayGo(rows[id]!)) continue;
    delete rows[id];
    surplus -= 1;
  }
}

/** What the person said stays: it counts to the end, for everybody below too. So does mail that somebody still has to read, and a question whose asker may still get an answer. */
function messageMayGo(state: MissionState): (row: MessageRow) => boolean {
  const answered = new Set(state.messages.filter(row => row.kind === 'answer').map(row => row.replyTo));
  return row => {
    const lives = (id: string) => state.agents[id] !== undefined && !ended(state.agents[id]);
    if (row.from === 'owner' || (!row.read && lives(row.to))) return false;
    return row.kind !== 'question' || answered.has(row.id) || !lives(row.from);
  };
}

/**
 * The mission stood still and goes on. Whoever pressed that has perhaps not looked at the questions yet, so for each
 * the time that was left goes on too. The pause of a model ends at a real time and is not moved.
 */
function goOn(state: MissionState, since: string, at: string): void {
  const moved = new Map<string, string>();
  for (const ticket of Object.values(state.tickets)) {
    const { id, until, ifNoAnswer, answer } = ticket;
    if (answer !== null || ifNoAnswer === null || until === null) continue;
    const later = new Date(Date.parse(until) + Date.parse(at) - Math.max(Date.parse(since), Date.parse(ticket.at))).toISOString();
    moved.set(until, later);
    state.tickets[id] = { ...ticket, until: later };
  }
  for (const agent of Object.values(state.agents)) {
    const until = agent.wait?.for === 'owner' ? moved.get(agent.wait.until ?? '') : undefined;
    if (until) agent.wait = { ...agent.wait!, until };
  }
}

/** What a call to a model has used goes into the sums of the mission. */
function charge({ totals }: MissionState, { usage, usd, basis, failure }: FleetEventData<'step.ended'> | FleetEventData<'reading.ended'>) {
  const runnersFault = (RUNNER_FAILURES as readonly (string | undefined)[]).includes(failure?.kind);
  // `input` includes what came from the cache, `output` includes the reasoning.
  const tokens = usage ? usage.input + usage.output : 0;
  totals.tokens += tokens;
  totals.usd = money(totals.usd + (usd ?? 0));
  // A price of unknown basis is an estimate; no price at all is only right when the runner did not get to work, and then nothing was used.
  const known = usd === null ? usage === null && runnersFault : basis !== 'unknown';
  totals.usdKnown &&= known;
  return { tokens, usd: usd ?? 0, runnersFault, known };
}

/** What landed, was taken back or was set aside by the person is counted and named to the end. Only tries that came to nothing may go. */
const candidateMayGo = ({ state, why }: CandidateRow): boolean => state === 'returned' || (state === 'dropped' && why !== 'review');
const alertMayGo = (row: AlertRow): boolean => row.closed || row.level !== 'act';

type Handlers = { [T in FleetEventType]: (state: MissionState, data: FleetEventData<T>, event: FleetEvent) => void };

const handlers: Handlers = {
  'mission.created'(state, data, { at }) {
    const { title, language, review, web, simulated } = data;
    Object.assign(state, {
      title, language, review, web, simulated, reader: data.reader && { ...data.reader }, status: 'running', createdAt: at,
      request: { ...data.request }, limits: { ...data.limits }, profile: { ...data.profile }, checks: [...data.checks],
      workspace: data.workspace && { ...data.workspace },
    } satisfies Partial<MissionState>);
    state.totals.lastOwnerAt = at;
  },
  'mission.status'(state, { status, why }, { at }) {
    state.status = status;
    state.why = why;
    // That it was interrupted is only written at the next start.
    if (status === 'paused' || status === 'interrupted') state.stoodSince ??= status === 'paused' ? at : state.updatedAt;
    else {
      if (state.stoodSince) goOn(state, state.stoodSince, at);
      state.stoodSince = null;
    }
  },
  'mission.limits'(state, { limits }) {
    const before = state.limits;
    state.limits = { ...before, ...defined(limits) };
    moveLead(state, before);
  },
  'mission.workspace'(state, data) {
    if (state.workspace) state.workspace = { ...state.workspace, ...defined(data) };
  },
  'mission.promoted'(state, { commit }, { at }) {
    state.promoted = { commit, at };
  },

  'agent.created'(state, data, { at }) {
    // Refused before anything has changed. Two agents under one id would mix up their money and their mail.
    if (state.agents[data.id]) throw new Error(`There is already an agent ${data.id}`);
    const waits = data.after.some(id => state.agents[id]?.status !== 'done');
    const agent: AgentRow = {
      ...data, added: [...data.added], after: [...data.after], seat: { ...data.seat }, grant: { ...data.grant, paths: [...data.grant.paths] },
      spent: { tokens: 0, usd: 0, steps: 0 }, given: { tokens: 0, usd: 0, agents: 0 },
      status: waits ? 'waiting' : 'ready', wait: waits ? { for: 'siblings', since: at, until: null } : null, why: null,
      children: [], steps: 0, usdKnown: true, misses: 0, idle: 0, stopping: false, unread: [], notices: [], notesRef: null, said: '', report: null,
      sent: 0, refusals: 0, returns: 0, createdAt: at, updatedAt: at,
    };
    state.agents[agent.id] = agent;
    state.order.push(agent.id);
    state.next.agent += 1;
    if (agent.parentId !== null) state.agents[agent.parentId]?.children.push(agent.id);
    draw(state, agent.parentId, held(agent));
  },
  /** The end of an agent is final: what it did not use has gone back to the one above and may be spent already. */
  'agent.status'(state, { id, status, wait, why }, { at }) {
    const agent = state.agents[id];
    if (!agent || ended(agent)) return;
    if (agent.status === 'running' && status !== 'running') closeStep(state, agent, false);
    delete agent.heard;
    settle(state, agent, () => { agent.status = status; });
    agent.wait = status === 'waiting' && wait ? { ...wait, since: at } : null;
    agent.why = why ?? null;
    agent.updatedAt = at;
  },
  'agent.stopping'(state, { id }) {
    const agent = state.agents[id];
    if (agent && !ended(agent)) agent.stopping = true;
  },
  /** Never more than the one above has left, or for the lead, than the mission allows. */
  'agent.granted'(state, data, { at }) {
    const agent = state.agents[data.id];
    if (!agent) return;
    const { limits } = state;
    const { grant } = agent;
    const room = agent.parentId === null
      ? { tokens: limits.tokens - grant.tokens, usd: limits.usd === null ? null : limits.usd - (grant.usd ?? 0), agents: limits.agents - 1 - grant.agents }
      : left(state, agent.parentId);
    const more = (wanted: number, most: number | null) => Math.max(0, Math.min(wanted, most ?? wanted));
    settle(state, agent, () => {
      agent.grant = {
        ...grant,
        tokens: grant.tokens + more(data.tokens, room.tokens),
        usd: grant.usd === null ? null : money(grant.usd + more(data.usd, room.usd)),
        agents: grant.agents + more(data.agents, room.agents),
      };
    });
    agent.updatedAt = at;
  },
  'agent.notice'(state, { id, notice }, { at }) {
    const agent = state.agents[id];
    if (!agent) return;
    if (notice.kind === 'interrupted') hearAgain(state, agent);
    if (SENT_BACK.includes(notice.kind) && agent.answerRef) agent.drafts = [...(agent.drafts ?? []).filter(ref => ref !== agent.answerRef), agent.answerRef].slice(-DRAFTS);
    agent.notices.push({ ...notice });
    agent.updatedAt = at;
  },

  'step.started'(state, { id, agentId, n, read, notices }, { at }) {
    state.next.step += 1;
    const agent = state.agents[agentId];
    if (!agent) return;
    if (!ended(agent)) agent.status = 'running';
    agent.wait = null;
    agent.why = null;
    agent.steps = n;
    agent.shown = { step: id, mail: [...read], notices: Math.min(notices ?? agent.notices.length, agent.notices.length) };
    agent.updatedAt = at;
  },
  'step.ended'(state, data, { at }) {
    const { totals } = state;
    const agent = state.agents[data.agentId];
    const ok = data.status === 'ok';
    const missed = data.status === 'failed' || data.status === 'timed_out';
    const { tokens, usd, runnersFault, known } = charge(state, data);
    totals.steps += 1;
    if (missed) totals.failedSteps += 1;
    if (!agent) return;
    // A step that the runner refused or a person cancelled costs what it cost, but it is not one of the steps the agent has.
    const counts = !runnersFault && data.status !== 'cancelled';
    settle(state, agent, () => {
      const { spent } = agent;
      agent.spent = { tokens: spent.tokens + tokens, usd: money(spent.usd + usd), steps: spent.steps + (counts ? 1 : 0) };
    });
    agent.usdKnown &&= known;
    if (ok) agent.misses = 0;
    else if (missed && counts) agent.misses += 1;
    if (counts) agent.idle = data.progress ? 0 : agent.idle + 1;
    if (data.said !== null) agent.said = data.said;
    if (ok || data.notesRef !== null) agent.notesRef = data.notesRef;
    if (ok && data.outputRef !== null) agent.answerRef = data.outputRef;
    else delete agent.answerRef;
    closeStep(state, agent, ok);
    agent.updatedAt = at;
  },
  /** One without lines asks no model: it only says that these lines are left out for good. */
  'reading.started'(state, { id, to, lines, left: omitted }) {
    const { reading } = state;
    state.next.reading += 1;
    state.reading = { ...reading, open: { id, to, lines, left: omitted }, times: reading.times + (lines ? 1 : 0) };
  },
  /** Nobody in the mission ordered it, so it comes out of what the lead still has: the limit of the mission holds for it too. */
  'reading.ended'(state, data) {
    const { reading } = state;
    const { tokens, usd } = charge(state, data);
    const ok = data.status === 'ok';
    const { to, lines, left: omitted } = (ok && reading.open) || { to: reading.to, lines: 0, left: 0 };
    state.reading = {
      ...reading, open: null, to, lines: reading.lines + lines, left: reading.left + omitted, failed: reading.failed + (ok ? 0 : 1),
      found: reading.found + data.found, refused: reading.refused + data.refused, tokens: reading.tokens + tokens, usd: money(reading.usd + usd),
    };
    draw(state, state.order[0] ?? null, { tokens, usd, agents: 0 });
  },
  'report.filed'(state, { agentId, report }, { at }) {
    const agent = state.agents[agentId];
    if (!agent) return;
    agent.report = report;
    agent.updatedAt = at;
  },

  'message.sent'(state, data, { at, by }) {
    const reader = state.agents[data.to];
    const sender = state.agents[data.from];
    // The person reads on the page, and no step waits for that.
    state.messages.push({ ...data, at, read: !reader, ...(by === 'program' ? { byProgram: true } : {}) });
    reader?.unread.push(data.id);
    if (sender) sender.sent += 1;
    state.totals.messages += 1;
    if (data.from === 'owner') state.totals.ownerMessages += 1;
    state.next.message += 1;
    if (tooLong(state.messages, KEEP.messages)) state.messages = shortened(state.messages, KEEP.messages, messageMayGo(state));
  },
  'board.posted'(state, data, { at }) {
    state.board.push({ ...data, at });
    state.next.board += 1;
    if (tooLong(state.board, KEEP.board)) state.board = shortened(state.board, KEEP.board);
  },
  'refusal.recorded'(state, data, { at }) {
    state.refusals.push({ ...data, at });
    state.next.refusal += 1;
    if (tooLong(state.refusals, KEEP.refusals)) state.refusals = shortened(state.refusals, KEEP.refusals);
    state.totals.refusals += 1;
    const agent = state.agents[data.agentId];
    if (agent) agent.refusals += 1;
  },
  'rule.added'(state, data, { at }) {
    state.rules[data.id] = { ...data, at, status: 'active' };
    state.next.rule += 1;
  },
  'rule.ended'(state, { id, status }) {
    const rule = state.rules[id];
    if (rule) rule.status = status;
  },
  'term.added'(state, data, { at }) {
    // The word comes from a model. Written the plain way, "__proto__" would change the object instead of the list.
    Object.defineProperty(state.terms, data.term, { value: { ...data, at }, enumerable: true, configurable: true, writable: true });
  },

  'alert.raised'(state, data, { at }) {
    state.alerts[data.id] = { ...data, agentIds: [...data.agentIds], cause: data.cause.slice(-CAUSES), at, again: 0, closed: false };
    state.next.alert += 1;
    // Remarks and closed ones go first. A warning that nobody has closed goes only when there is nothing else.
    shorten(state.alerts, KEEP.alerts, row => row.closed || row.level === 'note');
    shorten(state.alerts, KEEP.alerts, alertMayGo);
  },
  'alert.again'(state, { id, agentIds, cause }) {
    const alert = state.alerts[id];
    if (!alert) return;
    alert.again += 1;
    alert.agentIds.push(...agentIds.filter(agentId => !alert.agentIds.includes(agentId)));
    alert.cause = [...alert.cause, ...cause].slice(-CAUSES);
  },
  'alert.closed'(state, { id }) {
    const alert = state.alerts[id];
    if (alert) alert.closed = true;
  },
  'ticket.opened'(state, data, { at }) {
    state.tickets[data.id] = { ...data, at, answer: null, answeredBy: null };
    state.next.ticket += 1;
  },
  'ticket.answered'(state, { id, answer, by }, { at }) {
    const ticket = state.tickets[id];
    if (!ticket) return;
    ticket.answer = answer;
    ticket.answeredBy = by;
    ticket.answeredAt = at;
  },

  'candidate.made'(state, data, { at }) {
    state.candidates[data.id] = {
      ...data, at, state: state.review === 'none' ? 'queued' : 'checking', why: null, checkedBy: null, landed: null, receiptId: null, verdict: null,
    };
    state.next.candidate += 1;
    shorten(state.candidates, KEEP.candidates, candidateMayGo);
  },
  'candidate.state'(state, { id, ...change }) {
    const candidate = state.candidates[id];
    if (!candidate) return;
    const before = candidate.state;
    Object.assign(candidate, { why: null, ...defined(change) });
    if (before === candidate.state) return;
    if (before === 'landed') state.totals.landed -= 1;
    if (candidate.state === 'landed') state.totals.landed += 1;
    if (candidate.state !== 'returned') return;
    state.totals.returned += 1;
    // What the person sends back, or wants to add something to, is no failed try.
    const author = state.agents[candidate.agentId];
    if (author && candidate.why !== 'owner') author.returns += 1;
  },

  'runner.paused'(state, { key, ...pause }) {
    state.pauses[key] = pause;
  },
  'runner.resumed'(state, { key }) {
    delete state.pauses[key];
  },
};

/** Applies one event. The cost does not depend on how many agents there are. `activeMs` goes up to the time of the last event; see workedMs. */
export function applyEvent(state: MissionState, event: FleetEvent): void {
  const passed = state.updatedAt ? Date.parse(event.at) - Date.parse(state.updatedAt) : 0;
  // `interrupted` is written at the next start. Nobody knows how much of the time before it was work, so none of it counts.
  const wasOff = event.type === 'mission.status' && event.data.status === 'interrupted';
  const worked = wasOff ? state.activeMs : workedMs(state, Date.parse(event.at));
  // A log written by a later version may hold events that are unknown here.
  const handler = handlers[event.type] as ((state: MissionState, data: unknown, event: FleetEvent) => void) | undefined;
  handler?.(state, event.data, event);
  state.activeMs = worked;
  if (passed > 0 || !state.updatedAt) state.updatedAt = event.at;
  if (event.by === 'owner') state.totals.lastOwnerAt = event.at;
}
