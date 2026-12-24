/**
 * jargon: words that nobody outside understands.
 *
 * Made-up words are found by a list of known ones. Ordinary words with a new meaning (a lane, a desk, a wave) are not:
 * they only show because the agents suddenly use them far more often than before. That sign is weak, a new subject does
 * the same, so it never gets above `note`, and it says nothing before there is enough traffic to compare with.
 */
import { branchOf } from '../state.js';
import { note, Recent } from './memory.js';
import { speech, type Monitor, type Scene } from './monitor.js';
import { Vocabulary, wordsOf } from './vocabulary.js';
import { singular, words } from './text.js';

const MOST_WORDS = 2_000;
const MOST_NAMES = 16;
const SEEN = { people: 3, uses: 4, branches: 2 } as const;
const LOUD = { people: 5, uses: 8, branches: 3 } as const;
/** One in ten everyday Chinese words is not known here, so it takes much more to be sure. */
const LOUD_ZH = { people: 8, uses: 20, branches: 3 } as const;
/** After so many the point is made. The rest is still noted. */
const MOST_LOUD = 8;

interface Uses { count: number; people: Set<string>; branches: Set<string>; told: boolean }
const nobodyYet = (): Uses => ({ count: 0, people: new Set(), branches: new Set(), told: false });

export function jargon(): Monitor {
  const vocabulary = new Vocabulary();
  const strange = new Recent<string, Uses>(MOST_WORDS);
  const fashion = new Fashion(vocabulary);
  let loud = 0;

  const read = (text: string, from: string, { state, raise }: Scene) => {
    for (const { word, unsure } of wordsOf(text)) {
      if (!unsure || vocabulary.known(word)) continue;
      const uses = strange.getOr(singular(word), nobodyYet);
      uses.count += 1;
      note(uses.people, from, MOST_NAMES);
      note(uses.branches, branchOf(state, from), MOST_NAMES);
      const reaches = ({ people, uses: count, branches }: Record<'people' | 'uses' | 'branches', number>) =>
        uses.people.size >= people && uses.count >= count && uses.branches.size >= branches;
      const isLoud = reaches(/[a-z]/.test(word) ? LOUD : LOUD_ZH) && (uses.told || loud < MOST_LOUD);
      if (!reaches(SEEN)) continue;
      if (isLoud && !uses.told) {
        uses.told = true;
        loud += 1;
      }
      raise({
        kind: 'jargon', level: isLoud ? 'look' : 'note', key: `jargon:${singular(word)}`, agentIds: [...uses.people].slice(0, 8),
        args: { term: word, people: uses.people.size, count: uses.count },
      });
    }
    fashion.read(text, from, raise);
  };

  return {
    'mission.created'({ title, request, workspace }) {
      vocabulary.learn(`${title}\n${request.text}`);
      if (workspace) vocabulary.learnPath(workspace.label);
    },
    'message.sent'({ from, to, plain }, scene) {
      const text = speech(plain, scene.body);
      if (from === 'owner') vocabulary.learn(text);
      else if (to !== 'owner') read(text, from, scene);
    },
    'board.posted'({ agentId, plain }, scene) {
      read(speech(plain, scene.body), agentId, scene);
    },
    'term.added'({ term, meaning }) {
      vocabulary.learn(`${term}\n${meaning}`);
      vocabulary.learnPath(term);
    },
    'rule.added'({ text, origin }) {
      if (origin.kind !== 'agent') vocabulary.learn(text);
    },
    'ticket.answered'({ answer, by }) {
      if (by === 'owner') vocabulary.learn(answer);
    },
    'agent.created'({ grant, parentId }) {
      if (parentId !== null) for (const path of grant.paths) vocabulary.learnPath(path);
    },
    'step.ended'({ tools }) {
      for (const { target, ok } of tools) if (ok) vocabulary.learnPath(target);
    },
    'candidate.made'({ files }) {
      for (const file of files) vocabulary.learnPath(file);
    },
  };
}

/** Compares the newest messages with everything before them. */
class Fashion {
  private static readonly WINDOW = 400;
  /** Four times as often as before, by enough agents, and clearly more than chance (log-likelihood, 1 in 10,000). */
  private static readonly RISE = 4;
  private static readonly PEOPLE = 4;
  private static readonly USES = 8;
  private static readonly CHANCE = 15;
  private static readonly SHOWN = 5;

  private messages = 0;
  private windows = 0;
  private now = new Map<string, { count: number; people: Set<string> }>();
  private readonly before = new Recent<string, number>(20_000);
  private wordsNow = 0;
  private wordsBefore = 0;

  constructor(private readonly vocabulary: Vocabulary) {}

  read(text: string, from: string, raise: Scene['raise']): void {
    for (const word of new Set(words(text))) {
      const uses = this.now.get(word) ?? { count: 0, people: new Set<string>() };
      uses.count += 1;
      note(uses.people, from, MOST_NAMES);
      this.now.set(word, uses);
      this.wordsNow += 1;
    }
    this.messages += 1;
    if (this.messages < Fashion.WINDOW) return;
    if (this.windows > 0) this.compare(raise);
    this.turn();
  }

  private compare(raise: Scene['raise']): void {
    const risen = [...this.now].flatMap(([word, { count, people }]) => {
      if (count < Fashion.USES || people.size < Fashion.PEOPLE || this.vocabulary.belongs(word)) return [];
      const earlier = this.before.get(word) ?? 0;
      if (count / this.wordsNow < Fashion.RISE * (earlier + 0.5) / this.wordsBefore) return [];
      const surprise = surpriseOf(count, this.wordsNow, earlier, this.wordsBefore);
      return surprise < Fashion.CHANCE ? [] : [{ word, count, people, surprise }];
    }).sort((a, b) => b.surprise - a.surprise).slice(0, Fashion.SHOWN);
    if (!risen.length) return;
    const names = new Set(risen.flatMap(({ people }) => [...people]));
    raise({
      kind: 'jargon', level: 'note', key: `jargon:fashion:${risen[0]!.word}`, agentIds: [...names].slice(0, 8),
      args: { term: risen.map(({ word }) => word).join(', '), people: names.size, count: risen.reduce((sum, { count }) => sum + count, 0) },
    });
  }

  private turn(): void {
    for (const [word, { count }] of this.now) this.before.set(word, (this.before.get(word) ?? 0) + count);
    this.wordsBefore += this.wordsNow;
    this.wordsNow = 0;
    this.now = new Map();
    this.messages = 0;
    this.windows += 1;
  }
}

/** How unlikely it is that both rates are the same (G-squared). */
function surpriseOf(count: number, of: number, earlier: number, ofEarlier: number): number {
  const rate = (count + earlier) / (of + ofEarlier);
  const part = (seen: number, all: number) => seen ? seen * Math.log(seen / (all * rate)) : 0;
  return 2 * (part(count, of) + part(earlier, ofEarlier));
}
