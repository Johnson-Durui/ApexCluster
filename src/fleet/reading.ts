/**
 * What the reader gets to read: lines that agents wrote for others, each under the number of its event, and beside them
 * what the owner has said, so that an invented rule can be told from a real one. Lines of the owner and of the program
 * are not among those that are judged.
 */
import type { Blobs } from './contracts.js';
import { steadily } from './launch.js';
import { speech } from './monitors/monitor.js';
import { bytes, clean, fairShares, inline, listing, passage } from './prompt-text.js';
import { READER_WORDS, type ReaderWords } from './reader-words.js';
import { shorten } from './shorten.js';
import { branchOf } from './state.js';
import type { FleetEvent, MissionState, RuleRow } from './types.js';

const KB = 1024;
/** All lines of one reading together. */
const MOST_LINES = 40 * KB;
/** Less than this is not worth a call: the rest of the prompt would cost more than the lines. One line always fits. */
const LEAST_LINES = 5 * KB;
/** One line, when there are many. What room they leave goes to the long ones. */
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

/** `room`: bytes that may be sent altogether. `first`: these lines come before all others. Null when the room is not enough for a reading. */
export async function composeReading({ events, room, first = () => false, ...material }: Material & { events: readonly FleetEvent[]; room: number; first?(seq: number): boolean }): Promise<Reading | null> {
  const { state, blobs } = material;
  const words = READER_WORDS[state.language];
  const written = events.filter(isLine);
  const above = [await requestPart(material, words), await laterPart(material, words), rulesPart(state, words)].filter(Boolean);
  const frame = [words.system, ...above, words.lines(written.length, written.length), words.now].join('\n\n');
  const space = Math.min(MOST_LINES, room - bytes(frame) - MOST.terms);
  if (space < LEAST_LINES) return null;

  const texts: Text[] = [];
  let free = space;
  for (const event of inTurn(state, written, first)) {
    const text = await textFor(event, state, blobs, words);
    free -= sizeOf([lineOf(text, LINE_CHARS)]);
    if (free < 0) break;
    texts.push(text);
  }
  const lines = asLongAsFits(texts.sort((a, b) => a.seq - b.seq), space);
  const shown = lines.map(line => line.shown).join('\n');
  const left = written.length - lines.length;
  const prompt = [...above, termsPart(state, words, shown), `${words.lines(lines.length, left)}\n${shown}`, words.now].filter(Boolean).join('\n\n');
  return { system: words.system, prompt, lines, left };
}

/**
 * Who comes first when there is no room for all: a line whose wording is odd, then what asks or binds others before what
 * only lies on the board, every branch in its turn, and in a branch the newest, because it is what the others go by now.
 */
function inTurn(state: MissionState, events: readonly LineEvent[], first: (seq: number) => boolean): LineEvent[] {
  const turns = new Map<string, number>();
  return events.toReversed().map(event => {
    const late = first(event.seq) ? 0 : event.type === 'board.posted' ? 2 : 1;
    const branch = `${late} ${branchOf(state, event.by)}`;
    const turn = turns.get(branch) ?? 0;
    turns.set(branch, turn + 1);
    return { event, late, turn };
  }).sort((a, b) => a.late - b.late || a.turn - b.turn).map(({ event }) => event);
}

/** `label` is a word of the program in front of a text of the agent. */
interface Piece { label: string; text: string }
/** Everything that a line can show. How much of it does is decided when all of them are known. */
interface Text { seq: number; agentId: string; head: string; pieces: Piece[] }

async function textFor(event: LineEvent, state: MissionState, blobs: Blobs, words: ReaderWords): Promise<Text> {
  const { to, pieces } = await contentOf(event, state, blobs, words);
  return { seq: event.seq, agentId: event.by, pieces, head: `[e${event.seq}] ${event.by} ${inline(state.agents[event.by]?.title ?? '', 120)} -> ${to}:` };
}

/** On one line, so that no text of an agent can begin a line that looks like that of another. */
function lineOf({ seq, agentId, head, pieces }: Text, most: number): Line {
  const shares = fairShares(pieces.map(({ text }) => text.length), most);
  const cuts = pieces.map(({ label, text }, index) => ({ label, parts: shorten(text, shares[index]!) })).filter(({ parts }) => parts.length);
  const content = cuts.map(({ label, parts }) => `${label} ${parts.join(' […] ')}`.trim()).join(' ');
  return { name: `e${seq}`, seq, agentId, said: cuts.flatMap(({ parts }) => parts), shown: `${head} ${content}` };
}

const sizeOf = (lines: readonly Line[]): number => lines.reduce((sum, { shown }) => sum + bytes(shown) + 1, 0);

/** The same limit for every line, as high as the room allows. So short texts are whole and only the longest lose something. */
function asLongAsFits(texts: readonly Text[], room: number): Line[] {
  const cutTo = (most: number) => texts.map(text => lineOf(text, most));
  // No text of more characters than there are bytes would fit. At LINE_CHARS all of them do, or they would not be here.
  let [fits, tooLong] = [LINE_CHARS, room + 1];
  if (sizeOf(cutTo(room)) <= room) return cutTo(room);
  while (tooLong - fits > 1) {
    const middle = Math.floor((fits + tooLong) / 2);
    if (sizeOf(cutTo(middle)) <= room) fits = middle;
    else tooLong = middle;
  }
  return cutTo(fits);
}

/** A file that another program holds open for a moment is asked for again: without it a rule of the person looks like one that nobody made. */
const patiently = (blobs: Blobs, ref: string): Promise<string | null> =>
  steadily(() => blobs.get(ref).catch((error: { status?: unknown }) => { if (error.status === 404) return null; throw error; }));

/** A long text may be damaged or missing. Then the short one has to do. */
const textOf = async (blobs: Blobs, ref: string | null, short: string): Promise<string> =>
  ref === null ? short : await patiently(blobs, ref).catch(() => null) ?? short;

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
      if (origin.kind !== 'agent') return { to: `${words.below} (${words.ownersRule})`, pieces: alone(text) };
      const source = origin.quote === null ? '' : words.restsOn(inline(origin.quote, BESIDE));
      return { to: `${words.below} (${words.rule}${source})`, pieces: [...alone(text), { label: words.because, text: origin.reason }] };
    }
    case 'term.added': return { to: words.everybody, pieces: [{ label: words.newWord, text: event.data.term }, { label: words.means, text: event.data.meaning }] };
    case 'report.filed': {
      const { plain, ref, failures, decisions, open } = event.data.report;
      const to = state.agents[event.data.agentId]?.parentId ?? words.owner;
      const whole = await textOf(blobs, ref, '');
      const lists = [[words.failed, failures], [words.decided, decisions], [words.open, open]] as const;
      return { to: `${to} (${words.report})`, pieces: [
        ...alone(plain), ...(whole.trim() === plain.trim() ? [] : [{ label: words.whole, text: whole }]), ...lists.map(([label, items]) => ({ label, text: items.join('; ') })),
      ] };
    }
  }
}

const answersOf = (state: MissionState) => Object.values(state.tickets).filter(ticket => ticket.kind === 'question' && ticket.answeredBy === 'owner');
const activeRules = (state: MissionState): RuleRow[] => Object.values(state.rules).filter(rule => rule.status === 'active');

/** The person made it, and it holds no more. Whoever repeats it is late, but has not made it up. */
const formerRules = (state: MissionState): RuleRow[] => Object.values(state.rules).filter(rule => rule.status !== 'active' && rule.origin.kind === 'owner');

/**
 * Everything the owner has said in this mission, to look for a quote in it. An empty line stands between two texts, so
 * that nothing goes on from one into the next. `former`: also rules that hold no more. No new rule can rest on them.
 */
export async function ownersWords({ state, owner, blobs }: Material, former = false): Promise<string> {
  const messages = await Promise.all(owner.map(({ plain, bodyRef }) => textOf(blobs, bodyRef, plain)));
  const rules = [...activeRules(state), ...(former ? formerRules(state) : [])].flatMap(({ origin }) => origin.kind === 'agent' ? [] : [origin.quote]);
  return [await textOf(blobs, state.request.ref, state.request.text), ...messages, ...answersOf(state).map(ticket => ticket.answer!), ...rules].join('\n\n');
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

const RANK = { owner: 0, program: 1, agent: 2 };
/** Those of the person come first, in case they do not all fit: a rule that is missing here looks like one that nobody made. */
function rulesPart(state: MissionState, words: ReaderWords): string {
  const rules = [...activeRules(state), ...formerRules(state)].sort((a, b) => RANK[a.origin.kind] - RANK[b.origin.kind]);
  const entries = rules.map(({ id, text, origin, scope, status }) => {
    const said = `- ${id} ${inline(text, PIECE)}`;
    if (origin.kind !== 'agent') return `${said}${words.setByOwner(origin.kind, scope)}${status === 'active' ? '' : words.former}`;
    return `${said}${words.setBy(origin.agentId, inline(origin.reason, PIECE))}${origin.quote === null ? '' : words.restsOn(inline(origin.quote, PIECE))}`;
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
