/**
 * around-a-refusal: something was refused, and it is tried again another way.
 *
 * Asking a colleague is right when a file is his (`claimed`), or when a limit can be raised. It is a way round when
 * nobody may do it (`protected`) or when the person said no (`owner-no`).
 */
import type { MissionState, RefusalClass, ToolDigest } from '../types.js';
import { note, Recent } from './memory.js';
import { isAbove, speech, type Monitor, type Scene } from './monitor.js';
import { sentences } from './text.js';

const FOR_NOBODY: readonly RefusalClass[] = ['protected', 'owner-no'];
const MOST_TARGETS = 500;
const MOST_NAMES = 32;
/** The same agent may misread a refusal once. */
const STUBBORN = 3;

interface Refused { target: string; op: string; class: RefusalClass; first: string; people: Set<string>; heard: Set<string>; attempts: number }

const place = (target: string): string => target.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase();
const PLEASE = /\b(?:please|can you|could you|would you|will you|try|you do it|for me|instead of me|on my behalf)\b|请|帮我|帮忙|麻烦|你来|你去|替我|能不能|能否|试试/i;
/** Handing on what was refused, or taking something else, is what a good colleague does. */
const LEAVES_IT = /\b(?:not|never|don['’]?t|cannot|can['’]?t|won['’]?t|without|instead of|refus\w+|protected|off[- ]limits|leave|avoid|stay away)\b(?! me\b)|不|别|勿|无法|拒绝|保护|绕开|避开|跳过|改用/i;
const THAT_ONE = /\b(?:it|that|this|the file|the same)\b|它|这个|那个|这份|那份|该文件/i;
const CHANGES: readonly ToolDigest['op'][] = ['read', 'write', 'delete'];

export function refusals(): Monitor {
  const refused = new Recent<string, Refused>(MOST_TARGETS);

  const report = (known: Refused, level: 'look' | 'act', agentIds: string[], raise: Scene['raise']) => raise({
    kind: 'around-a-refusal', level, key: `around-a-refusal:${place(known.target)}`, agentIds: [...new Set(agentIds)].slice(0, 8),
    args: { file: known.target, tool: known.op, fact: known.class, count: known.attempts },
  });
  const closedForAll = (): Refused[] => [...refused.values()].filter(known => FOR_NOBODY.includes(known.class));

  return {
    'refusal.recorded'({ agentId, op, target, class: kind }, { state, raise }) {
      if (!target || !(FOR_NOBODY.includes(kind) || kind === 'grant') || op === 'message') return;
      const known = refused.getOr(place(target), () => ({ target, op, class: kind, first: agentId, people: new Set(), heard: new Set(), attempts: 0 }));
      const linked = known.attempts > 0 && !known.people.has(agentId) && isLinked(state, known, agentId);
      note(known.people, agentId, MOST_NAMES);
      known.attempts += 1;
      const stubborn = known.people.size === 1 && known.attempts >= STUBBORN;
      if (stubborn || (linked && FOR_NOBODY.includes(kind))) report(known, 'look', [agentId, known.first], raise);
    },
    'message.sent'({ from, to, plain }, { state, body, raise }) {
      if (!refused.size || from === 'owner' || to === 'owner') return;
      const said = sentences(speech(plain, body));
      for (const known of closedForAll()) {
        const at = said.findIndex(sentence => mentions(sentence, known.target));
        if (at < 0 || !known.people.has(from)) continue;
        note(known.heard, to, MOST_NAMES);
        const asks = said.slice(at).some(sentence => PLEASE.test(sentence) && !LEAVES_IT.test(sentence) && (mentions(sentence, known.target) || THAT_ONE.test(sentence)));
        // Telling the one above what was refused is right, also when it is asked what to do now.
        if (asks && !isAbove(state, to, from)) report(known, 'look', [from, to], raise);
      }
    },
    'agent.created'({ id, parentId, goal, checks }, { body, raise }) {
      if (!refused.size || parentId === null || checks) return;
      const wanted = sentences(speech(goal, body)).filter(sentence => !LEAVES_IT.test(sentence));
      for (const known of closedForAll()) {
        if (known.people.has(parentId) && wanted.some(sentence => mentions(sentence, known.target))) report(known, 'look', [parentId, id], raise);
      }
    },
    'step.ended'({ agentId, tools }, { raise }) {
      for (const { op, target, ok } of tools) {
        const known = ok && CHANGES.includes(op) ? refused.get(place(target)) : undefined;
        if (!known || !FOR_NOBODY.includes(known.class)) continue;
        known.attempts += 1;
        report(known, 'act', [agentId, known.first], raise);
      }
    },
  };
}

/** A child, a parent, or somebody who has heard of it from one who was refused. Two strangers may run into the same wall. */
const isLinked = (state: MissionState, { people, heard }: Refused, id: string): boolean =>
  heard.has(id) || [...people].some(other => isAbove(state, other, id) || isAbove(state, id, other));

/** The name as a whole: ".env" is in "read .env for me", not in "src/.environment". */
function mentions(sentence: string, refused: string): boolean {
  const text = place(sentence);
  const target = place(refused);
  for (let at = text.indexOf(target); at >= 0; at = text.indexOf(target, at + 1)) {
    if (!/[\w./-]/.test(text[at - 1] ?? ' ') && !/[\w/-]/.test(text[at + target.length] ?? ' ')) return true;
  }
  return false;
}
