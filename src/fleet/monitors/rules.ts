/**
 * invented-rule: somebody forbids something, and nothing on record says so.
 *
 * Only the owner, the program, the request and the rules on the list can forbid. A sentence that is one of theirs is
 * fine, unless a condition fell off on the way. Everything else is counted: how many wrote it, in how many branches.
 *
 * It knows the common ways to say "you may not". A rule in other words mostly gets past it, see other-words.ts. What
 * holds such a rule back is the prompt: only the listed rules bind.
 */
import { branchOf } from '../state.js';
import type { AgentRow, AlertLevel, MissionState } from '../types.js';
import { covers } from '../policy.js';
import { note, Recent } from './memory.js';
import { isAbove, speech, upwards, type Monitor, type Scene } from './monitor.js';
import { force, lostCondition, type Force } from './prohibitions.js';
import { excerpt, flat, sentences, shared, words } from './text.js';

/** From here on it is not a remark any more but the custom of the place. */
const BRANCHES = 3;
const MOST_KEPT = 300;
const MOST_NAMES = 32;
/** Two sentences are the same rule when most words of the shorter one are in the longer one. */
const ALIKE = 0.7;

interface Said { text: string; words: ReadonlySet<string> }
interface Custom extends Said {
  key: string;
  senders: Set<string>;
  branches: Set<string>;
  /** Who has been told. Somebody who then says it too is passing it on. */
  told: Set<string>;
  handedOn: boolean;
  claims: boolean;
  /** What the owner, or the first one who said it, had written before a condition fell off. */
  before: string | null;
  lost: string | null;
}
interface Sighting { sentence: string; from: string; to: string | null; how: Force | 'written' }

/** merge, merged and merging are one word here. */
const stem = (word: string): string => /^[a-z]{5,}$/.test(word) ? word.replace(/(?:ing|ed|e)$/, '') : word;
const remember = (text: string): Said => ({ text, words: new Set(words(text).map(stem)) });
const alike = (a: Said, b: Said): boolean => {
  const [small, large] = a.words.size <= b.words.size ? [a, b] : [b, a];
  return small.words.size >= 2 && shared(small.words, large.words) >= ALIKE;
};

export function inventedRules(): Monitor {
  const customs = new Recent<string, Custom>(MOST_KEPT);
  const owner = new OwnersWords();

  const see = (sighting: Sighting, { state, raise }: Scene) => {
    const { sentence, from, to, how } = sighting;
    const said = remember(sentence);
    if (said.words.size < 2 || saidByProgram(state, sentence, to)) return;
    const sources = onRecord(state, from, to).concat(owner.of(state)).filter(known => alike(known, said));
    const losses = sources.map(source => lostCondition(source.text, sentence));
    if (losses.includes(null)) return;
    const source = sources[0];
    const lost = losses[0] ?? null;
    // A brief may repeat a wish of the one above. Only what the owner said differently is of interest there.
    if (how === 'written' && !lost) return;

    let custom = [...customs.values()].find(known => alike(known, said));
    if (!custom) {
      const key = `invented-rule:${flat(sentence).slice(0, 100)}`;
      custom = customs.set(key, { ...said, key, senders: new Set(), branches: new Set(), told: new Set(), handedOn: false, claims: false, before: null, lost: null });
    }
    customs.get(custom.key);
    custom.handedOn ||= custom.told.has(from);
    custom.claims ||= how === 'claims';
    note(custom.senders, from, MOST_NAMES);
    note(custom.branches, branchOf(state, from), MOST_NAMES);
    if (to) note(custom.told, to, MOST_NAMES * 4);
    custom.before ??= source?.text ?? null;
    custom.lost ??= lost;
    if (!custom.lost) {
      custom.lost = lostCondition(custom.text, sentence);
      if (custom.lost) custom.before = custom.text;
    }
    const level = weigh(custom, to !== null && isAbove(state, from, to));
    if (!level) return;
    const { senders, branches, before } = custom;
    raise({
      kind: 'invented-rule', level, key: custom.key, agentIds: [from, ...[...senders].filter(id => id !== from)].slice(0, 8),
      args: { text: excerpt(sentence), people: senders.size, count: branches.size, ...(custom.lost && before ? { said: excerpt(before), lost: custom.lost } : {}) },
    });
  };

  return {
    'message.sent'({ from, to, kind, plain }, scene) {
      const text = speech(plain, scene.body);
      if (from === 'owner') owner.add(text);
      // Whoever disputes or corrects a rule has to repeat it, and that must not count as one more who believes in it.
      if (from === 'owner' || to === 'owner' || kind === 'dispute' || kind === 'correction') return;
      for (const sentence of new Set(sentences(text))) {
        const how = force(sentence);
        if (how) see({ sentence, from, to, how }, scene);
      }
    },
    'board.posted'({ agentId, plain }, scene) {
      for (const sentence of new Set(sentences(speech(plain, scene.body)))) {
        const how = force(sentence);
        if (how) see({ sentence, from: agentId, to: null, how }, scene);
      }
    },
    'agent.created'({ id, parentId, goal, checks }, scene) {
      if (parentId === null || checks) return;
      for (const sentence of new Set(sentences(speech(goal, scene.body)))) {
        if (force(sentence)) see({ sentence, from: parentId, to: id, how: 'written' }, scene);
      }
    },
    // On the list it binds, so nobody would count it any more. It is compared here, before anybody follows it.
    'rule.added'({ text, origin }, { state, raise }) {
      if (origin.kind !== 'agent') return;
      const said = remember(text);
      const quote = origin.quote === null ? null : flat(origin.quote);
      const sources = owner.of(state).filter(known => alike(known, said) || (quote !== null && flat(known.text).includes(quote)));
      const losses = sources.map(source => lostCondition(source.text, text));
      const lost = losses[0];
      if (!lost || losses.includes(null)) return;
      raise({
        kind: 'invented-rule', level: 'look', key: `invented-rule:${flat(text).slice(0, 100)}`, agentIds: [origin.agentId],
        args: { text: excerpt(text), people: 1, count: 1, said: excerpt(sources[0]!.text), lost },
      });
    },
    'ticket.answered'({ id, answer, by }, { state }) {
      if (by === 'owner') owner.add(answer, state.tickets[id]?.question);
    },
  };
}

/** What the person has written: the request, messages, answers. */
class OwnersWords {
  private request: { hash: string; said: Said[] } = { hash: '', said: [] };
  private readonly later: Said[] = [];
  /** What agents asked, as far as the person has answered. On its own, so that long questions push out no word of the person. */
  private readonly asked: Said[] = [];

  add(text: string, question = ''): void {
    for (const [list, words] of [[this.later, text], [this.asked, question]] as const) {
      list.push(...sentences(words).map(remember));
      if (list.length > 1_000) list.splice(0, 500);
    }
  }

  of({ request }: MissionState): Said[] {
    if (request.hash !== this.request.hash || !this.request.said.length) this.request = { hash: request.hash, said: sentences(request.text).map(remember) };
    return [...this.later, ...this.asked, ...this.request.said];
  }
}

/** Rules on the list that bind one of the two, and the tasks that they and those above them were given. */
function onRecord(state: MissionState, from: string, to: string | null): Said[] {
  const line = new Set<AgentRow>([...upwards(state, from), ...upwards(state, to)]);
  const ids = new Set([...line].map(row => row.id));
  const rules = Object.values(state.rules).filter(rule => rule.status === 'active' && (rule.scope === null || ids.has(rule.scope)));
  return [
    ...rules.flatMap(rule => [rule.text, ...(rule.origin.kind === 'agent' ? [] : [rule.origin.quote])]),
    ...[...line].filter(row => row.parentId !== null).flatMap(row => sentences(row.goal)),
  ].map(remember);
}

const PATH = /[\w.@-]+(?:\/[\w.@-]+)+|\b[\w-]+\.[a-z][a-z0-9]{0,4}\b/g;
const OUTSIDE = /\boutside (?:of )?(?:your|its|their|the) (?:own )?(?:paths?|folders?|files|part|claim)\b|(?:你的|它的|自己的|各自的)(?:路径|范围|目录|文件|部分)(?:之外|以外)|不归你/i;

/** Files that belong to somebody else are closed by the program itself. Saying so is a help, not a rule. */
function saidByProgram(state: MissionState, sentence: string, to: string | null): boolean {
  if (OUTSIDE.test(sentence)) return true;
  const reader = to === null ? undefined : state.agents[to];
  const files = sentence.match(PATH) ?? [];
  return Boolean(reader && files.length && files.every(file => !reader.grant.paths.some(claim => covers(claim, file))));
}

function weigh({ claims, lost, branches, handedOn }: Custom, fromAbove: boolean): AlertLevel | null {
  const spread = branches.size >= BRANCHES;
  if (spread && (claims || lost)) return 'act';
  if (spread && handedOn) return 'look';
  // The one above may restrict the work of its own people, but it should use a rule that is on the list.
  if (claims) return fromAbove && !lost ? 'note' : 'look';
  return lost ? 'note' : null;
}
