/** One screen for one person: what needs a decision, what was decided without asking, and what looks odd. The page and the server use it, so it needs no Node. */
import { say } from './say.js';
import { ended, livingChildren } from './state.js';
import type { AgentRow, AgentStatus, AlertLevel, AlertRow, CandidateState, MissionState, TicketKind, TicketRow } from './types.js';

export interface Digest {
  needs: TicketRow[]; needsMore: number;
  decisions: { agentId: string; text: string }[]; decisionsMore: number;
  /** Questions of agents to the person that were still open when the mission ended. */
  unanswered: TicketRow[];
  odd: AlertRow[]; oddMore: number;
  landed: number; waitingToLand: number;
  agents: Record<AgentStatus, number>;
  tokens: number; usd: number; usdKnown: boolean;
  /** Who tells the agents what to do. Answers to their questions count as words of the owner. */
  steering: { owner: number; peers: number };
  hoursSinceOwner: number;
  activeRules: { owner: number; program: number; agent: number };
  /** Lines between agents that the reader has read, those it left out, and those it pointed at. Null without a reader. */
  reading: { lines: number; left: number; found: number } | null;
  /** Agents that do not get on, the longest first. `why` is a sentence in the language of the mission. */
  stuck: { agentId: string; why: string; minutes: number }[];
}

const MOST = { needs: 5, decisions: 5, odd: 3 } as const;
const MINUTE = 60_000;
/** A wait shorter than this is ordinary. */
const PATIENCE = 20;
/** Steps in a row that left nothing. */
const IDLE = 3;
/** Work that stands still until somebody answers comes first, a mere choice at the end comes last. */
const WEIGHT: Record<TicketKind, number> = { doubt: 0, landing: 0, budget: 1, runner: 1, alert: 2, question: 3, final: 4 };
const LEVEL: Record<AlertLevel, number> = { act: 0, look: 1, note: 2 };
const ON_THE_WAY: readonly CandidateState[] = ['checking', 'queued', 'testing', 'held'];

export function digestOf(state: MissionState, now: number): Digest {
  const agents = Object.values(state.agents);
  const needs = Object.values(state.tickets).filter(ticket => ticket.answer === null).sort(byUrgency);
  const decisions = decided(state, agents);
  const alerts = Object.values(state.alerts).filter(alert => !alert.closed);
  const odd = oddest(alerts);
  const { totals, reading: { lines, left, found } } = state;
  const answers = Object.values(state.tickets).filter(ticket => ticket.answeredBy === 'owner').length;
  const count = (status: AgentStatus) => agents.filter(agent => agent.status === status).length;
  const rules = Object.values(state.rules).filter(rule => rule.status === 'active' && (rule.expiresAt === null || Date.parse(rule.expiresAt) > now));
  const rulesOf = (kind: 'owner' | 'program' | 'agent') => rules.filter(rule => rule.origin.kind === kind).length;
  return {
    needs: needs.slice(0, MOST.needs), needsMore: Math.max(0, needs.length - MOST.needs),
    decisions: decisions.slice(0, MOST.decisions), decisionsMore: Math.max(0, decisions.length - MOST.decisions),
    unanswered: Object.values(state.tickets).filter(ticket => ticket.kind === 'question' && ticket.answeredBy === 'nobody'),
    odd, oddMore: alerts.length - odd.length,
    landed: totals.landed, waitingToLand: Object.values(state.candidates).filter(candidate => ON_THE_WAY.includes(candidate.state)).length,
    agents: { ready: count('ready'), running: count('running'), waiting: count('waiting'), done: count('done'), failed: count('failed'), stopped: count('stopped') },
    tokens: totals.tokens, usd: totals.usd, usdKnown: totals.usdKnown,
    steering: { owner: totals.ownerMessages + answers, peers: totals.messages - totals.ownerMessages },
    hoursSinceOwner: Math.max(0, now - Date.parse(totals.lastOwnerAt || state.createdAt)) / (60 * MINUTE),
    activeRules: { owner: rulesOf('owner'), program: rulesOf('program'), agent: rulesOf('agent') },
    reading: state.reader && { lines, left, found },
    stuck: agents.flatMap(agent => stuck(state, agent, now)).sort((a, b) => b.minutes - a.minutes),
  };
}

function byUrgency(a: TicketRow, b: TicketRow): number {
  return Number(b.blocking) - Number(a.blocking) || WEIGHT[a.kind] - WEIGHT[b.kind]
    || (a.until ?? '9999').localeCompare(b.until ?? '9999') || a.at.localeCompare(b.at);
}

/** Questions that got no answer, then the choices agents reported. Those near the lead weigh more; a choice passed on upwards appears once. */
function decided(state: MissionState, agents: readonly AgentRow[]): Digest['decisions'] {
  // What was still open when the mission ended was decided by nobody.
  const unanswered = Object.values(state.tickets).filter(ticket => ticket.answeredBy === 'default' && ticket.ifNoAnswer !== null)
    .sort((a, b) => b.at.localeCompare(a.at)).map(ticket => ({ agentId: ticket.agentId ?? state.order[0] ?? '', text: `${ticket.question} → ${ticket.answer}` }));
  const reported = agents.filter(agent => agent.report).sort((a, b) => a.depth - b.depth || b.updatedAt.localeCompare(a.updatedAt))
    .flatMap(agent => agent.report!.decisions.map(text => ({ agentId: agent.id, text })));
  const seen = new Set<string>();
  return [...unanswered, ...reported].filter(({ text }) => {
    const key = text.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The worst first, but one of each kind before a second of the same: many of one sort must not hide a single other. */
function oddest(alerts: readonly AlertRow[]): AlertRow[] {
  const sorted = alerts.filter(alert => alert.level !== 'note').sort((a, b) => LEVEL[a.level] - LEVEL[b.level] || b.again - a.again || b.at.localeCompare(a.at));
  const first = sorted.filter((alert, index) => sorted.findIndex(other => other.kind === alert.kind) === index);
  return [...first, ...sorted.filter(alert => !first.includes(alert))].slice(0, MOST.odd);
}

function stuck(state: MissionState, agent: AgentRow, now: number): Digest['stuck'] {
  if (ended(agent)) return [];
  const t = (zh: string, en: string) => say(state.language, zh, en);
  const since = (at: string) => Math.max(0, Math.round((now - Date.parse(at)) / MINUTE));
  const found = (why: string, at: string) => [{ agentId: agent.id, why, minutes: since(at) }];
  if (agent.idle >= IDLE) return found(t(`连续 ${agent.idle} 步没有留下任何成果`, `${agent.idle} steps in a row left nothing`), agent.updatedAt);
  const { wait } = agent;
  if (agent.status !== 'waiting' || !wait || since(wait.since) < PATIENCE) return [];
  switch (wait.for) {
    case 'owner': return found(t('在等你回答', 'waits for your answer'), wait.since);
    case 'mail': return found(t('在等别的成员回答', 'waits for an answer from another agent'), wait.since);
    case 'check': return found(t('改动一直没有检查完', 'its changes are still being checked'), wait.since);
    case 'landing': return found(t('改动一直没有合进去', 'its changes have not landed yet'), wait.since);
    // Waiting for work is ordinary, however long it takes. It is odd only when nobody is working on it.
    case 'children': return livingChildren(state, agent.id).length ? [] : found(t('在等下级，但已经没有下级在工作', 'waits for its children, but none of them is at work'), wait.since);
    case 'siblings': return agent.after.some(id => state.agents[id] && !ended(state.agents[id]!)) ? [] : found(t('要等的都已经结束，却没有开始', 'everything it waited for has ended, but it did not start'), wait.since);
  }
}
