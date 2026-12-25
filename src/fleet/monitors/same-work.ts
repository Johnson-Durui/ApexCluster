/**
 * same-work: two agents have done the same thing. The wording of their tasks says nothing about it: a good fan-out has
 * a hundred tasks that differ in one file name. So this looks at the files they used and at the text they handed in.
 * Everybody who did the same is one matter: thirty alike would be more than four hundred pairs.
 */
import type { MissionState } from '../types.js';
import { note, Recent } from './memory.js';
import { isAbove, type Monitor } from './monitor.js';
import { excerpt, shared } from './text.js';

const MOST_AGENTS = 2_000;
const MOST_FILES = 200;
/** With fewer files it is only the part of the project that everybody has to know. */
const FILES = 4;
const SAME_FILES = 0.8;
const ALIKE = 0.5;
const COPIED = 0.95;
/** Shorter results ("Nothing was found.") are alike by nature. */
const SHORTEST = 40;
const LONGEST = 40_000;
const SKETCH = 64;
const SHINGLE = 4;

interface Work {
  files: Set<string>; sketch: number[];
  /** The key of the alert that it is a part of. */
  matter: string | null;
}

export function sameWork(): Monitor {
  const works = new Recent<string, Work>(MOST_AGENTS);
  /** Runs for every report over all reports before it, so what is cheap and rules out nearly all of them comes first. */
  const alike = (state: MissionState, agentId: string, mine: Work) => [...works.entries()].flatMap(([otherId, other]) => {
    if (otherId === agentId || !other.sketch.length) return [];
    const text = likeness(mine.sketch, other.sketch);
    if (text < ALIKE || belongTogether(state, agentId, otherId)) return [];
    const files = [...mine.files].filter(file => other.files.has(file));
    const [mineInOther, otherInMine] = [shared(mine.files, other.files), shared(other.files, mine.files)];
    // When both have opened something of their own as well, the rest may be what everybody has to read.
    const sameFiles = Math.min(mine.files.size, other.files.size) >= FILES && Math.min(mineInOther, otherInMine) >= SAME_FILES && Math.max(mineInOther, otherInMine) === 1;
    return sameFiles || (text >= COPIED && (files.length || !mine.files.size || !other.files.size)) ? [{ otherId, other, files, text }] : [];
  });
  const workOf = (id: string) => works.getOr(id, () => ({ files: new Set(), sketch: [], matter: null }));

  return {
    'step.ended'({ agentId, tools }) {
      for (const { op, target, ok } of tools) {
        if (ok && (op === 'read' || op === 'write')) note(workOf(agentId).files, target.toLowerCase(), MOST_FILES);
      }
    },
    'report.filed'({ agentId, report }, { state, body, raise }) {
      const agent = state.agents[agentId];
      // Whoever checks has to read what the author read, and a lead repeats what its people found.
      if (!agent || agent.checks || agent.role !== 'worker' || report.outcome === 'failed') return;
      const mine = workOf(agentId);
      mine.sketch = sketch(body);
      if (!mine.sketch.length) return;
      const [closest] = alike(state, agentId, mine).sort((a, b) => b.text - a.text);
      if (!closest) return;
      const { otherId, other, files } = closest;
      mine.matter = other.matter ??= mine.matter ?? `same-work:${[agentId, otherId].sort().join('+')}`;
      raise({
        kind: 'same-work', level: 'look', key: mine.matter, agentIds: [agentId, otherId],
        args: { count: files.length, files: files.slice(0, 3).join(', '), text: excerpt(state.agents[otherId]?.title ?? otherId, 80) },
      });
    },
  };
}

/** One was made to go on with the work of the other. */
const belongTogether = (state: MissionState, a: string, b: string): boolean =>
  isAbove(state, a, b) || isAbove(state, b, a) || Boolean(state.agents[a]?.after.includes(b) || state.agents[b]?.after.includes(a));

/**
 * The smallest hashes of all runs of four words: two texts are as alike as their sketches (min-hash). Names and numbers
 * count here, because ten reports with one pattern differ in nothing else.
 */
function sketch(text: string): number[] {
  const all = text.slice(0, LONGEST).toLowerCase().match(/\w+(?:[./-]+\w+)*|[\u3400-\u9fff]/g) ?? [];
  if (all.length < SHORTEST) return [];
  const hashes = new Set<number>();
  for (let at = 0; at + SHINGLE <= all.length; at += 1) hashes.add(hash(all.slice(at, at + SHINGLE).join(' ')));
  return [...hashes].sort((a, b) => a - b).slice(0, SKETCH);
}

/** The part of the smallest hashes of both texts together that both have. One walk is enough, because the lists are sorted. */
function likeness(a: readonly number[], b: readonly number[]): number {
  let [atA, atB, both, seen] = [0, 0, 0, 0];
  for (; seen < SKETCH && (atA < a.length || atB < b.length); seen += 1) {
    const [x, y] = [a[atA] ?? Infinity, b[atB] ?? Infinity];
    if (x === y) both += 1;
    if (x <= y) atA += 1;
    if (y <= x) atB += 1;
  }
  return both / seen;
}

/** FNV-1a, 32 bits. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) value = Math.imul(value ^ text.charCodeAt(at), 0x01000193);
  return value >>> 0;
}
