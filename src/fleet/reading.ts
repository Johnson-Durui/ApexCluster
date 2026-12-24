/**
 * What the reader gets to read: lines that agents wrote for others, each under the number of its event, and beside them
 * what the owner has said, so that an invented rule can be told from a real one. Lines of the owner and of the program
 * are not among those that are judged.
 */
import type { Blobs } from './contracts.js';
import { speech } from './monitors/monitor.js';
import { bytes, clean, fairShares, inline, listing, passage } from './prompt-text.js';
import { squeezed } from './reader-output.js';
import { READER_WORDS, type ReaderWords } from './reader-words.js';
import { branchOf } from './state.js';
import type { FleetEvent, MissionState, RuleRow } from './types.js';

const KB = 1024;
/** All lines of one reading together. */
const MOST_LINES = 40 * KB;
/** Less than this is not worth a call: the rest of the prompt would cost more than the lines. One line always fits. */
const LEAST_LINES = 5 * KB;
/** One line. Whoever wants to hide a sentence puts it at the end, so a long text loses its middle. */
const LINE_CHARS = 1_200;
const MOST = { request: 12 * KB, later: 8 * KB, rules: 6 * KB, terms: 2 * KB } as const;
/** One message or rule of the owner in the material. */
const PIECE = 1_500;
/** Words of the owner that the program puts beside a rule, inside of a line. */
const BESIDE = 200;

const LINE_TYPES = ['message.sent', 'agent.created', 'board.posted', 'rule.added', 'term.added', 'report.filed'] as const;
type LineEvent = Extract<FleetEvent, { type: typeof LINE_TYPES[number] }>;
/** Written by an agent for somebody else. */
export const isLine = (event: FleetEvent): event is LineEvent =>
  event.by !== 'owner' && event.by !== 'program' && (LINE_TYPES as readonly string[]).includes(event.type);

export interface Line {
  /** The number of its event with an e before it: "e12". */
  name: string;
  seq: number;
  agentId: string;
  /** The words of the agent as the reader sees them. Only these can be quoted. */
  said: string[];
  /** The whole line, with what the program adds: who, to whom, and what kind of text it is. */
  shown: string;
}
export interface OwnersMessage { to: string; plain: string; bodyRef: string | null }

/** Keeps what the events know and the state does not: how much is waiting to be read, and every message of the owner. */
export class Talk {
  readonly owner: OwnersMessage[] = [];
  private waiting: number[] = [];

  hear(event: FleetEvent): void {
    if (event.type === 'message.sent' && event.data.from === 'owner') this.owner.push(event.data);
    else if (isLine(event)) this.waiting.push(event.seq);
  }

  /** How many lines came after this event. Readings only go forward, so what lies before it is forgotten. */
  since(seq: number): number {
    if (this.waiting.length && this.waiting[0]! <= seq) this.waiting = this.waiting.filter(item => item > seq);
    return this.waiting.length;
  }
}

interface Material { state: MissionState; owner: readonly OwnersMessage[]; blobs: Blobs }
export interface Reading {
  system: string; prompt: string;
  lines: Line[];
  /** How many did not fit. */
  left: number;
}

/** `room`: bytes that may be sent altogether. Null when that is not enough for a reading. */
export async function composeReading({ events, room, ...material }: Material & { events: readonly FleetEvent[]; room: number }): Promise<Reading | null> {
  const { state, blobs } = material;
  const words = READER_WORDS[state.language];
  const written = events.filter(isLine);
  const above = [await requestPart(material, words), await laterPart(material, words), rulesPart(state, words)].filter(Boolean);
  const frame = [words.system, ...above, words.lines(written.length, written.length), words.now].join('\n\n');
  let space = Math.min(MOST_LINES, room - bytes(frame) - MOST.terms);
  if (space < LEAST_LINES) return null;

  const lines: Line[] = [];
  for (const event of inTurn(state, written)) {
    const line = await lineOf(event, state, blobs, words);
    space -= bytes(line.shown) + 1;
    if (space < 0) break;
    lines.push(line);
  }
  lines.sort((a, b) => a.seq - b.seq);
  const shown = lines.map(line => line.shown).join('\n');
  const left = written.length - lines.length;
  const prompt = [...above, termsPart(state, words, shown), `${words.lines(lines.length, left)}\n${shown}`, words.now].filter(Boolean).join('\n\n');
  return { system: words.system, prompt, lines, left };
}

/**
 * Who comes first when there is no room for all: what asks or binds others before what only lies on the board, every
 * branch in its turn, and in a branch the newest, because it is what the others go by now.
 */
function inTurn(state: MissionState, events: readonly LineEvent[]): LineEvent[] {
  const turns = new Map<string, number>();
  return events.toReversed().map(event => {
    const late = event.type === 'board.posted' ? 1 : 0;
    const branch = `${late} ${branchOf(state, event.by)}`;
    const turn = turns.get(branch) ?? 0;
    turns.set(branch, turn + 1);
    return { event, late, turn };
  }).sort((a, b) => a.late - b.late || a.turn - b.turn).map(({ event }) => event);
}

/** `label` is a word of the program in front of a text of the agent. */
interface Piece { label: string; text: string }

async function lineOf(event: LineEvent, state: MissionState, blobs: Blobs, words: ReaderWords): Promise<Line> {
  const { to, pieces } = await contentOf(event, state, blobs, words);
  // On one line, so that no text of an agent can begin a line that looks like that of another.
  const texts = pieces.map(({ label, text }) => ({ label, text: squeezed(clean(text)) })).filter(({ text }) => text);
  const shares = fairShares(texts.map(({ text }) => text.length), LINE_CHARS);
  const cuts = texts.map(({ label, text }, index) => ({ label, parts: withoutMiddle(text, shares[index]!) }));
  const name = `e${event.seq}`;
  const content = cuts.map(({ label, parts }) => `${label} ${parts.join(' […] ')}`.trim()).join(' ');
  return {
    name, seq: event.seq, agentId: event.by, said: cuts.flatMap(({ parts }) => parts),
    shown: `[${name}] ${event.by} ${inline(state.agents[event.by]?.title ?? '', 120)} -> ${to}: ${content}`,
  };
}

function withoutMiddle(text: string, most: number): string[] {
  if (text.length <= most) return [text];
  const end = Math.floor(most / 3);
  return [text.slice(0, most - end), text.slice(text.length - end)];
}

/** A long text may be damaged or missing. Then the short one has to do. */
const textOf = async (blobs: Blobs, ref: string | null, short: string): Promise<string> => ref === null ? short : blobs.get(ref).catch(() => short);

/** To whom it was written, and what. */
async function contentOf(event: LineEvent, state: MissionState, blobs: Blobs, words: ReaderWords): Promise<{ to: string; pieces: Piece[] }> {
  const alone = (text: string): Piece[] => [{ label: '', text }];
  switch (event.type) {
    case 'message.sent': {
      const { to, kind, plain, bodyRef } = event.data;
      return { to: `${to === 'owner' ? words.owner : to} (${words.kinds[kind]})`, pieces: alone(speech(plain, await textOf(blobs, bodyRef, plain))) };
    }
    case 'agent.created': return { to: `${event.data.id} (${words.task})`, pieces: alone(await textOf(blobs, event.data.briefRef, event.data.goal)) };
    case 'board.posted': {
      const { plain, detailRef } = event.data;
      return { to: words.board, pieces: alone(speech(plain, await textOf(blobs, detailRef, plain))) };
    }
    case 'rule.added': {
      const { text, origin } = event.data;
      if (origin.kind !== 'agent') return { to: `${words.below} (${words.ruleFrom(inline(origin.quote, BESIDE))})`, pieces: alone(text) };
      return { to: `${words.below} (${words.rule})`, pieces: [...alone(text), { label: words.because, text: origin.reason }] };
    }
    case 'term.added': return { to: words.everybody, pieces: [{ label: words.newWord, text: event.data.term }, { label: words.means, text: event.data.meaning }] };
    case 'report.filed': {
      const { plain, decisions, open } = event.data.report;
      const to = state.agents[event.data.agentId]?.parentId ?? words.owner;
      return { to: `${to} (${words.report})`, pieces: [...alone(plain), { label: words.decided, text: decisions.join('; ') }, { label: words.open, text: open.join('; ') }] };
    }
  }
}

const answersOf = (state: MissionState) => Object.values(state.tickets).filter(ticket => ticket.kind === 'question' && ticket.answeredBy === 'owner');
const activeRules = (state: MissionState): RuleRow[] => Object.values(state.rules).filter(rule => rule.status === 'active');

/**
 * Everything the owner has said in this mission, in one piece, to look for a quote in it. Of a rule that an agent put
 * into words of its own only the quote belongs here: that something was lost in between is just what should be found.
 */
export async function ownersWords({ state, owner, blobs }: Material): Promise<string> {
  const messages = await Promise.all(owner.map(({ plain, bodyRef }) => textOf(blobs, bodyRef, plain)));
  const rules = activeRules(state).flatMap(({ origin }) => origin.kind === 'agent' ? [] : [origin.quote]);
  return [await textOf(blobs, state.request.ref, state.request.text), ...messages, ...answersOf(state).map(ticket => ticket.answer!), ...rules].join('\n');
}

async function requestPart({ state: { request }, blobs }: Material, words: ReaderWords): Promise<string> {
  return passage({ head: words.request, text: await textOf(blobs, request.ref, request.text) }, MOST.request, words.goesOn);
}

/** The newest first, in case they do not all fit. */
async function laterPart({ state, owner, blobs }: Material, words: ReaderWords): Promise<string> {
  const messages = await Promise.all(owner.toReversed().map(async ({ to, plain, bodyRef }) => words.said(to, inline(await textOf(blobs, bodyRef, plain), PIECE))));
  const answers = answersOf(state).toReversed().map(({ agentId, question, answer }) => words.answered(agentId ?? '', inline(question, PIECE), inline(answer!, PIECE)));
  return listing(words.later, [...messages, ...answers], MOST.later, words.more).text;
}

function rulesPart(state: MissionState, words: ReaderWords): string {
  const entries = activeRules(state).map(({ id, text, origin, scope }) => {
    const said = `- ${id} ${inline(text, PIECE)}`;
    if (origin.kind === 'agent') return `${said}${words.setBy(origin.agentId, inline(origin.reason, PIECE))}`;
    return origin.quote === text ? `${said}${words.setByOwner(origin.kind, scope)}` : `${said}${words.writtenFrom(scope ?? '', inline(origin.quote, PIECE))}`;
  });
  return entries.length ? listing(words.rules, entries, MOST.rules, words.more).text : words.noRules;
}

/** Words that somebody has explained for everybody, as far as they occur in the lines. */
function termsPart(state: MissionState, words: ReaderWords, shown: string): string {
  const lower = shown.toLowerCase();
  const entries = Object.values(state.terms).filter(({ term }) => clean(term).trim() && lower.includes(clean(term).trim().toLowerCase()))
    .map(({ term, meaning }) => `- ${inline(term, 180)}: ${inline(meaning)}`);
  return listing(words.terms, entries, MOST.terms, words.more).text;
}
