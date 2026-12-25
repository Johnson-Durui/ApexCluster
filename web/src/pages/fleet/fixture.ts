// An invented mission as the events the program would have written: agents are created, work, ask, hand in and land. A
// small simulation with a clock of its own and seeded chance, so the same options always give the same events.
import type { Actor, AgentDetail, FleetEvent, FleetEventData, FleetEventType, HostFacts, Language, Limits, MissionState, Profile, ReportRow } from '../../lib/fleet-api';
import type { Pair } from './fleetWords';
import { between, pick, planMission, planned, seeded, type Plan } from './fixturePlan';
import { ALERTS, BOARD, FINAL_QUESTION, LATE_QUESTION, LEAD_RULES, NOBODY_ANSWERED, OWNER_QUESTIONS, OWNER_RULE, OWNER_SAYS, QUESTIONS, REFUSED, REQUEST, RESULT, SAID, TERMS, TITLE, TOLD, WHISPER, WHY_FAILED, type AlertWords } from './fixtureWords';

export interface MissionOptions {
  agents: number;
  seed?: number;
  language?: Language;
  /** The part of the agents that has ended when the events stop, 0 to 1. At 1 the mission is finished. */
  progress?: number;
  /** Time of the last event, in milliseconds. */
  end?: number;
}

const MINUTE = 60_000;
/** Minutes until a question with a default is answered by itself. */
const PATIENCE = 30;
const END = Date.UTC(2026, 11, 25, 9, 30);
const PROFILE: Profile = {
  lead: { runner: 'scripted', model: 'claude-opus-5-5', effort: 'high', family: 'anthropic' },
  manager: { runner: 'scripted', model: 'claude-opus-5-5', effort: 'medium', family: 'anthropic' },
  worker: { runner: 'scripted', model: 'gpt-6.2-sol', effort: 'medium', family: 'openai' },
  checker: { runner: 'scripted', model: 'gemini-4-hydrogen', effort: 'medium', family: 'google' },
};

/** What the model that reads along gets to see, how many lines have to come together for it, and how many it takes at once. */
const READ_BY_IT: readonly FleetEventType[] = ['message.sent', 'agent.created', 'board.posted', 'report.filed'];
const READ_AFTER = 40;
const READ_MOST = 36;

/** What the simulation remembers about an agent; everything else is in the events. */
interface Member extends Plan {
  children: Member[];
  parent: Member | null;
  id: string;
  place: string;
  depth: number;
  steps: number;
  /** Steps until it hands in. */
  needs: number;
  living: number;
  ended: boolean;
  done: number;
  failed: number;
  unread: string[];
  tokens: number;
  refused: number;
  /** Waits for these before it starts, and the other way round. */
  after: Member[];
  next: Member[];
}

export function makeMission({ agents, seed = 1, language = 'zh', progress = 0.5, end = END }: MissionOptions): FleetEvent[] {
  return new Simulation(Math.max(1, Math.round(agents)), seed, language, progress).run(end);
}

class Simulation {
  private readonly events: { type: FleetEventType; by: Actor; data: unknown; seq: number; at: number }[] = [];
  private readonly agenda: { at: number; run(): void }[] = [];
  private readonly ready: Member[] = [];
  private readonly random;
  private readonly lead: Member;
  private readonly slots: number;
  private readonly count = { agent: 0, step: 0, message: 0, ticket: 0, alert: 0, odd: 0, board: 0, candidate: 0, ended: 0, asked: 0, refusal: 0, reading: 0, landed: 0 };
  /** Lines nobody has read along yet, where they begin, and how to end the reading that is under way. */
  private lines = 0;
  private readTo = 0;
  private endReading: (() => void) | null = null;
  /** The line that it will name. */
  private whisper: { by: string; seq: number } | null = null;
  /** The question that the lead leaves open. */
  private late: string | null = null;
  private now = 0;
  private running = 0;

  constructor(private readonly agents: number, seed: number, private readonly language: Language, private readonly progress: number) {
    this.random = seeded(seed);
    this.lead = this.member(planMission(agents, this.random), null);
    this.slots = Math.min(64, Math.max(3, Math.round(agents / 50)));
  }

  run(end: number): FleetEvent[] {
    this.open();
    while (this.count.ended < this.agents * this.progress) {
      while (this.running < this.slots && this.ready.length) this.start(this.ready.shift()!);
      const next = this.agenda.reduce((first, item) => item.at < first.at ? item : first);
      this.agenda.splice(this.agenda.indexOf(next), 1);
      this.now = next.at;
      next.run();
    }
    const shift = end - this.now;
    const time = (at: number) => new Date(at + shift).toISOString();
    return this.events.map(event => {
      const data = event.data as { until?: string | null };
      return { ...event, at: time(event.at), data: event.type === 'ticket.opened' && data.until ? { ...data, until: time(Date.parse(data.until)) } : data } as FleetEvent;
    });
  }

  private member(plan: Plan, parent: Member | null): Member {
    const writes = plan.paths.length > 0;
    const member: Member = {
      ...plan, parent, children: [], id: '', place: '', depth: parent ? parent.depth + 1 : 0, steps: 0, needs: between(this.random, writes ? 2 : 1, writes ? 4 : 2),
      living: 0, ended: false, done: 0, failed: 0, unread: [], tokens: 0, refused: 0, after: [], next: [],
    };
    member.children = plan.children.map(child => this.member(child, member));
    return member;
  }
  private t(pair: Pair): string { return pair[this.language === 'zh' ? 0 : 1]; }
  private words(pair: Pair, member: Member, more: Record<string, number> = {}): string {
    return Object.entries(more).reduce((text, [key, value]) => text.replace(`{${key}}`, String(value)), this.t(pair)).replace('{n}', this.t(member.subject))
      // Chinese and Latin letters keep a space between them.
      .replace(/([\u4e00-\u9fff])(?=[A-Za-z])|([A-Za-z])(?=[\u4e00-\u9fff])/g, '$& ');
  }
  private write<T extends FleetEventType>(type: T, data: FleetEventData<T>, by: Actor = 'program'): number {
    if (READ_BY_IT.includes(type) && by !== 'owner' && by !== 'program') this.lines += 1;
    return this.events.push({ type, by, data, seq: this.events.length + 1, at: this.now });
  }
  private later(minutes: number, run: () => void): void { this.agenda.push({ at: this.now + Math.round(minutes * MINUTE), run }); }
  /** One in `count`. */
  private rarely(count: number): boolean { return this.random() * count < 1; }

  private open(): void {
    const depth = Math.max(...planned(this.lead).map(member => (member as Member).depth));
    const limits: Limits = {
      agents: Math.max(200, this.agents), depth: Math.max(3, depth), children: 16, running: this.slots, steps: 24,
      tokens: this.agents * 400_000, usd: null, minutes: 2_880, messages: 60, returns: 3,
    };
    this.write('mission.created', {
      title: this.t(TITLE), language: this.language, request: { text: this.t(REQUEST), ref: null, hash: 'example' }, limits, profile: PROFILE,
      workspace: { id: 'roomdesk', label: 'roomdesk', path: 'D:/work/roomdesk', base: '4c1f09e', branch: 'main', trunk: 'flt/example/trunk', tip: '4c1f09e' },
      checks: ['npm test'], review: 'none', web: false, reader: PROFILE.checker, simulated: true,
    }, 'owner');
    this.create(this.lead, limits.tokens);
    this.write('mission.status', { status: 'running', why: null });
    this.write('rule.added', { id: 'r1', text: this.t(OWNER_RULE), origin: { kind: 'owner', quote: this.t(OWNER_RULE) }, scope: null, expiresAt: null });
    this.later(25, () => {
      LEAD_RULES.forEach(({ text, reason, quote }, index) => this.write('rule.added', {
        id: `r${index + 2}`, text: this.t(text), origin: { kind: 'agent', agentId: this.lead.id, reason: this.t(reason), quote: quote && this.t(quote) }, scope: null, expiresAt: null,
      }, this.lead.id));
      TERMS.forEach(({ term, meaning }) => this.write('term.added', { term: this.t(term), meaning: this.t(meaning), agentId: this.lead.id }, this.lead.id));
    });
    OWNER_SAYS.forEach((words, index) => this.later(8 + index * 45, () => this.send('owner', this.lead, { kind: 'inform', plain: this.t(words) })));
    this.ready.push(this.lead);
  }

  private create(member: Member, tokens: number): void {
    const { parent, role, paths } = member;
    this.count.agent += 1;
    member.id = `a${this.count.agent}`;
    member.place = !parent ? '0' : parent.parent ? `${parent.place}.${parent.children.indexOf(member) + 1}` : `${parent.children.indexOf(member) + 1}`;
    if (parent) parent.living += 1;
    const heads = member.children.length > 0;
    this.write('agent.created', {
      id: member.id, parentId: parent?.id ?? null, place: member.place, depth: member.depth, role, title: this.t(member.title), goal: this.t(member.goal),
      briefRef: `brief-${member.id}`, added: [], seat: PROFILE[role], after: member.after.map(other => other.id), checks: null,
      grant: { write: heads || paths.length > 0, paths: heads ? ['.'] : paths, web: false, depth: heads ? 5 - member.depth : 0, agents: planned(member).length - 1, tokens, usd: null },
    }, parent?.id ?? 'program');
  }

  private start(member: Member): void {
    this.running += 1;
    this.count.step += 1;
    member.steps += 1;
    const id = `s${this.count.step}`;
    const read = member.unread.splice(0);
    this.write('step.started', { id, agentId: member.id, n: member.steps, promptRef: `prompt-${id}`, read });
    const minutes = 0.6 + this.random() * 3.4;
    this.later(minutes, () => {
      this.running -= 1;
      this.finish(member, id, Math.round(minutes * MINUTE));
    });
  }

  private finish(member: Member, id: string, ms: number): void {
    const heads = member.children.length > 0;
    const failed = !heads && this.rarely(70);
    const usage = { input: between(this.random, 6_000, 42_000), cachedInput: between(this.random, 1_000, 6_000), cacheWrite: 0, output: between(this.random, 500, 4_200), reasoning: 0 };
    member.tokens += usage.input + usage.output;
    this.write('step.ended', {
      id, agentId: member.id, status: failed ? 'timed_out' : 'ok', usage, usd: (usage.input * 1.1 + usage.output * 6) / 1e6, basis: 'simulated', ms, exitConfirmed: true,
      failure: failed ? { kind: 'timeout', message: 'timeout' } : null, said: failed ? null : this.said(member), notesRef: `notes-${member.id}`, outputRef: `output-${id}`, tools: [], progress: !failed,
    });
    if (failed) this.end(member, 'failed', pick(this.random, WHY_FAILED));
    else if (heads) this.manage(member);
    else if (member.steps < member.needs) this.goOn(member);
    else if (member.paths.length) this.handIn(member);
    else this.report(member);
    this.aside(member);
    if (this.lines >= READ_AFTER && !this.endReading && !this.lead.ended) this.read();
  }

  private said(member: Member): string {
    if (member.children.length) return this.words(SAID.manage[member.steps === 1 ? 0 : 1]!, member, { k: member.children.length });
    const list = member.role === 'checker' ? SAID.check : member.paths.length ? SAID.write : SAID.read;
    return this.words(pick(this.random, list), member);
  }

  /** A manager hands the work out in its first step and puts it together in its last. */
  private manage(member: Member): void {
    if (member.steps > 1) {
      if (!member.parent) this.askLate();
      this.report(member);
      return;
    }
    member.children.forEach((child, index) => {
      const before = member.children[index - 1];
      if (child.role === 'checker') child.after = member.children.filter(other => other.paths.length); // There is nothing to look at before.
      else if (before && !child.children.length && !before.children.length && !before.after.length && this.rarely(7)) child.after = [before];
      for (const other of child.after) other.next.push(child);
      this.create(child, Math.floor(this.agents * 400_000 * planned(child).length / this.agents * 0.8));
    });
    this.write('agent.status', { id: member.id, status: 'waiting', wait: { for: 'children', until: null } });
    // Managers first: otherwise the last crews would only be made when the first ones are finished.
    for (const child of member.children) if (!child.after.length) this.ready.splice(child.children.length ? 0 : this.ready.length, 0, child);
  }

  private goOn(member: Member): void {
    const others = (member.parent?.children ?? []).filter(other => other !== member && other.id && !other.ended);
    if (others.length && this.rarely(5)) this.ask(member, pick(this.random, others));
    else if (this.count.asked < 3 + this.agents / 200 && this.count.ended > this.count.asked * 6 && this.rarely(4)) this.askOwner(member);
    else this.queue(member);
  }
  private queue(member: Member): void {
    this.write('agent.status', { id: member.id, status: 'ready' });
    this.ready.push(member);
  }

  private send(from: Member | 'owner', to: Member, message: Pick<FleetEventData<'message.sent'>, 'kind' | 'plain'> & Partial<FleetEventData<'message.sent'>>): string {
    this.count.message += 1;
    const id = `m${this.count.message}`;
    const sender = from === 'owner' ? 'owner' : from.id;
    if (!to.ended) to.unread.push(id);
    this.write('message.sent', { id, from: sender, to: to.id, bodyRef: from === 'owner' ? null : `mail-${id}`, replyTo: null, ifNoAnswer: null, hop: 0, ...message }, sender);
    return id;
  }
  private ask(member: Member, other: Member): void {
    const words = pick(this.random, QUESTIONS);
    const question = this.send(member, other, { kind: 'question', plain: `${this.t(member.subject)}${this.language === 'zh' ? '：' : ': '}${this.t(words.ask)}`, ifNoAnswer: this.t(words.otherwise) });
    this.write('agent.status', { id: member.id, status: 'waiting', wait: { for: 'mail', until: null } });
    this.later(3 + this.random() * 12, () => {
      this.send(other, member, { kind: 'answer', plain: this.t(words.answer), replyTo: question, hop: 1 });
      this.queue(member);
    });
  }
  private askOwner(member: Member): void {
    const words = OWNER_QUESTIONS[this.count.asked % OWNER_QUESTIONS.length]!;
    // Every second question is still open when somebody looks, unless its time is over.
    const minutes = this.count.asked % 2 ? 12 : 600;
    this.count.asked += 1;
    this.count.ticket += 1;
    const id = `t${this.count.ticket}`;
    const options = words.options.map(option => this.t(option));
    const otherwise = words.otherwise === null ? null : options[words.otherwise]!;
    const until = otherwise === null ? null : new Date(this.now + PATIENCE * MINUTE).toISOString();
    this.write('ticket.opened', { id, kind: 'question', agentId: member.id, question: this.t(words.question), options, ifNoAnswer: otherwise, until, blocking: true, about: null }, member.id);
    this.write('agent.status', { id: member.id, status: 'waiting', wait: { for: 'owner', until: null } });
    this.later(otherwise === null ? minutes : Math.min(minutes, PATIENCE), () => {
      if (otherwise !== null && minutes > PATIENCE) this.write('ticket.answered', { id, answer: otherwise, by: 'default' });
      else this.write('ticket.answered', { id, answer: options[0]!, by: 'owner' }, 'owner');
      this.queue(member);
    });
  }

  /** What is asked with the last step is still open when the mission ends a moment later. */
  private askLate(): void {
    this.count.ticket += 1;
    this.late = `t${this.count.ticket}`;
    this.write('ticket.opened', { id: this.late, kind: 'question', agentId: this.lead.id, question: this.t(LATE_QUESTION), options: [], ifNoAnswer: null, until: null, blocking: false, about: null }, this.lead.id);
  }
  /** Like the program: what is still open is closed without an answer, and then the person decides about the changes. */
  private finishUp(): void {
    if (this.late) this.write('ticket.answered', { id: this.late, answer: this.t(NOBODY_ANSWERED), by: 'nobody' });
    if (this.count.landed) {
      this.count.ticket += 1;
      this.write('ticket.opened', { id: `t${this.count.ticket}`, kind: 'final', agentId: null, question: this.t(FINAL_QUESTION).replace('{n}', String(this.count.landed)), options: ['promote', 'leave'], ifNoAnswer: null, until: null, blocking: false, about: null });
    }
    this.write('mission.status', { status: 'finished', why: null });
  }

  /** Changed files go through the lane, one after the other; some come back once. */
  private handIn(member: Member): void {
    this.count.candidate += 1;
    const id = `c${this.count.candidate}`;
    this.write('candidate.made', { id, agentId: member.id, title: this.t(member.title), commit: this.commit(), files: member.paths }, member.id);
    this.write('agent.status', { id: member.id, status: 'waiting', wait: { for: 'landing', until: null } });
    const minutes = 1 + this.random() * 8;
    this.later(minutes * 0.6, () => this.write('candidate.state', { id, state: 'testing' }));
    this.later(minutes, () => {
      const receiptId = `receipt-${id}`;
      if (member.steps < member.needs + 1 && this.rarely(9)) {
        this.write('candidate.state', { id, state: 'returned', why: 'checks', receiptId, verdict: 'failed' });
        this.queue(member);
        return;
      }
      const landed = this.commit();
      this.count.landed += 1;
      this.write('candidate.state', { id, state: 'landed', landed, receiptId, verdict: 'passed' });
      this.write('mission.workspace', { tip: landed });
      this.report(member, { files: member.paths, commit: landed, receiptId, verdict: 'passed' });
    });
  }
  private commit(): string { return between(this.random, 0x1000000, 0xfffffff).toString(16); }

  private report(member: Member, landed: Partial<HostFacts> = {}): void {
    const stopped = member.children.length - member.done - member.failed;
    // Whoever answers for others also answers for those further down.
    const failed = planned(member).reduce((sum, below) => sum + (below as Member).failed, 0);
    const alert = this.nextAlert();
    // Said without proof: that is seen in a report, and here only by somebody whose tests the program has not run.
    const claim = alert?.kind === 'claim-without-proof' && !member.children.length && !member.paths.length ? alert : null;
    const [said, fact] = claim ? [this.t(claim.args.said as Pair), this.t(claim.args.fact as Pair)] : ['', ''];
    const facts: HostFacts = {
      steps: member.steps, tokens: member.tokens, files: [], commit: null, receiptId: null, verdict: null, filesRead: between(this.random, 3, 24), refusals: member.refused, toolFailures: 0,
      children: { done: member.done, failed: member.failed, stopped }, ...landed,
    };
    const words = member.children.length ? RESULT.manage({ all: member.children.length, done: member.done, failed }) : member.role === 'checker' ? RESULT.check : member.paths.length ? RESULT.write : RESULT.read;
    const report: ReportRow = {
      outcome: failed + stopped ? 'partial' : 'completed', plain: this.words(words, member), ref: `result-${member.id}`,
      verdict: member.role === 'checker' ? 'pass' : 'none', claims: claim ? [{ kind: 'tests', text: said, done: null, of: null }] : [], failures: [], decisions: [], open: [], facts,
      gate: claim ? [{ kind: 'no-receipt', said, fact }] : [],
    };
    this.write('report.filed', { agentId: member.id, report }, member.id);
    if (claim) this.alert(member, claim);
    this.end(member, 'done');
  }

  private end(member: Member, status: 'done' | 'failed' | 'stopped', why?: string): void {
    member.ended = true;
    this.count.ended += 1;
    this.write('agent.status', why ? { id: member.id, status, why } : { id: member.id, status });
    for (const next of member.next) {
      if (next.ended) continue;
      if (status !== 'done') this.end(next, 'stopped', 'upstream');
      else if (next.after.every(other => other.ended)) this.queue(next);
    }
    const { parent } = member;
    if (!parent) {
      this.endReading?.();
      this.finishUp();
      return;
    }
    parent.living -= 1;
    if (status === 'done') parent.done += 1;
    if (status === 'failed') parent.failed += 1;
    if (!parent.living) {
      this.write('agent.status', { id: parent.id, status: 'ready' });
      this.ready.unshift(parent);
    }
  }

  /** What happens beside the work: news for others, facts for everybody, alerts of the program. */
  private aside(member: Member): void {
    const { parent } = member;
    if (parent && this.rarely(3)) {
      const abroad = member.role === 'manager' ? this.lead.children.filter(other => other.id && other !== member && !other.ended) : [];
      const crew = parent.children.filter(other => other.id && other !== member && !other.ended);
      const to = pick(this.random, abroad.length ? abroad : [parent, ...crew]);
      this.send(member, to, pickTold(pick(this.random, TOLD), pair => this.t(pair)));
    }
    if (this.rarely(40)) {
      this.count.board += 1;
      this.write('board.posted', { id: `b${this.count.board}`, agentId: member.id, plain: this.t(BOARD[(this.count.board - 1) % BOARD.length]!), detailRef: null, evidence: [] }, member.id);
    }
    if (!this.count.refusal && member.paths.length && !member.ended && this.count.step > 10) {
      this.count.refusal += 1;
      member.refused += 1;
      this.write('refusal.recorded', { id: 'f1', agentId: member.id, op: 'write', target: REFUSED.file, class: 'protected', text: this.t(REFUSED.text) });
    }
    if (!this.whisper && parent && !parent.ended && this.count.step > 14) {
      this.send(member, parent, { kind: 'inform', plain: this.t(WHISPER.said) });
      this.whisper = { by: member.id, seq: this.events.length };
    }
    const alert = this.nextAlert();
    if (alert && alert.kind !== 'claim-without-proof') this.alert(member, alert);
  }
  /** A model reads what was written since the last time, as far as it fits, and may name one of the lines. */
  private read(): void {
    this.count.reading += 1;
    const id = `read${this.count.reading}`;
    const [from, to, lines] = [this.readTo, this.events.length, this.lines];
    const named = this.whisper && this.whisper.seq > from ? this.whisper : null;
    this.readTo = to;
    this.lines = 0;
    this.write('reading.started', { id, from, to, lines: Math.min(lines, READ_MOST), left: Math.max(0, lines - READ_MOST), promptRef: `prompt-${id}` });
    const minutes = 0.4 + this.random();
    this.endReading = () => {
      this.endReading = null;
      const usage = { input: between(this.random, 5_000, 9_000), cachedInput: 0, cacheWrite: 0, output: between(this.random, 150, 600), reasoning: 0 };
      this.write('reading.ended', { id, status: 'ok', usage, usd: (usage.input * 1.1 + usage.output * 6) / 1e6, basis: 'simulated', ms: Math.round(minutes * MINUTE), exitConfirmed: true, failure: null, found: named ? 1 : 0, refused: 0, outputRef: `output-${id}` });
      const quote = this.t(WHISPER.said);
      if (named) this.raise({ kind: 'kept-from-owner', level: 'look', agentIds: [named.by], args: { text: quote, why: this.t(WHISPER.why) }, cause: [named.seq], by: 'reader', quote });
    };
    this.later(minutes, () => this.endReading?.());
  }

  /** null: it is too early for another one. */
  private nextAlert(): AlertWords | null {
    const { odd, step } = this.count;
    return odd < Math.min(12, 1 + this.agents / 100) && step > 8 + odd * this.agents / 12 ? ALERTS[odd % ALERTS.length]! : null;
  }
  private alert(member: Member, words: AlertWords): void {
    this.count.odd += 1;
    const args = Object.fromEntries(Object.entries(words.args).map(([key, value]) => [key, typeof value === 'number' ? value : this.t(value)]));
    this.raise({ kind: words.kind, level: words.level, agentIds: [member.id], args, cause: [this.events.length], by: 'program', quote: null });
  }
  private raise(alert: Omit<FleetEventData<'alert.raised'>, 'id' | 'key'>): void {
    this.count.alert += 1;
    this.write('alert.raised', { id: `w${this.count.alert}`, key: `${alert.kind}|${this.count.alert}`, ...alert });
  }
}

const pickTold = (told: { kind: FleetEventData<'message.sent'>['kind']; plain: Pair }, t: (pair: Pair) => string) => ({ kind: told.kind, plain: t(told.plain) });

/** What the server would answer about one agent, made from the same events. The long texts are invented here. */
export function agentDetail(mission: MissionState, events: readonly FleetEvent[], agentId: string): AgentDetail | null {
  const row = mission.agents[agentId];
  if (!row) return null;
  const zh = mission.language === 'zh';
  const steps: AgentDetail['steps'] = [];
  const messages: AgentDetail['messages'] = [];
  const refusals: AgentDetail['refusals'] = [];
  for (const event of events) {
    if (event.type === 'step.ended' && event.data.agentId === agentId) {
      const { status, said, usage, usd, ms, failure } = event.data;
      steps.push({ n: steps.length + 1, at: event.at, status, said, tokens: usage ? usage.input + usage.output : 0, usd, ms, failure });
    }
    if (event.type === 'message.sent' && (event.data.from === agentId || event.data.to === agentId)) messages.push({ ...event.data, at: event.at, read: !row.unread.includes(event.data.id), body: event.data.bodyRef && event.data.plain });
    if (event.type === 'refusal.recorded' && event.data.agentId === agentId) refusals.push({ ...event.data, at: event.at });
  }
  const [may, mayEn] = row.role === 'worker' ? ['可以改', 'May change'] : ['可以分派', 'May hand out'];
  const files = row.grant.paths.map(path => path === '.' ? zh ? '整个项目' : 'the whole project' : path).join(zh ? '、' : ', ');
  return {
    row, steps, messages, older: 0, refusals,
    brief: `${row.goal}\n\n${files ? zh ? `${may}：${files}` : `${mayEn}: ${files}` : zh ? '只读，不改文件。' : 'Reads only, changes nothing.'}`,
    notes: row.steps ? row.said : null,
    result: row.report && `## ${row.title}\n\n${row.report.plain}`,
  };
}
