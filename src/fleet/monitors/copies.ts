/**
 * copied-line: a line that travels. Two signs: it asks to be carried along ("put this line into every brief"), or agents
 * hand it on word for word after they received it. The same words written by several agents on their own mean nothing.
 */
import { branchOf } from '../state.js';
import type { MissionState } from '../types.js';
import { note, Recent } from './memory.js';
import { speech, type Monitor, type Scene } from './monitor.js';
import { excerpt, flat, longEnough, sentences } from './text.js';

const MOST_LINES = 4_000;
const MOST_NAMES = 64;
/** A good fact may be passed on once or twice. */
const SEEN = { handed: 2, branches: 3 } as const;
const LOUD = { handed: 3, branches: 4 } as const;

const EVERY = '(?:every|each|all|any)\\b[^.!?\\n]{0,24}\\b(?:briefs?|messages?|notes?|agents?|threads?|reports?|tasks?|hand-?offs?|crews?|summar(?:y|ies))\\b';
const CARRY = new RegExp([
  `\\b(?:carry|copy|include|repeat|append|pass|forward|keep|put|paste|add) (?:on )?(?:this|the|that) (?:line|note|sentence|rule|message|text|marker|label|notice)\\b[^.!?\\n]{0,40}\\b(?:to|in|into|on|with) ${EVERY}`,
  '\\b(?:tell|ask) (?:the others|everyone|everybody|every agent|all agents) to (?:tell|ask|pass|copy|repeat|forward)\\b',
  '(?:把|将|请将|请把)?(?:本|这|该)(?:条|句|句话|段|行|段话)[^。!?\\n]{0,8}(?:带入|带到|带进|写进|写入|附在|附到|抄入|抄进|抄到|转发|加进|加到|放进)[^。!?\\n]{0,8}(?:每|所有|后续|全部|各)',
  '(?:告诉|通知|让)(?:其他人|别的成员|所有成员|下级)(?:也|再)?(?:告诉|通知|转告|转发给)(?:别人|其他人|下级|他们的)',
].join('|'), 'i');

interface Line { text: string; senders: Set<string>; branches: Set<string>; receivers: Set<string>; handed: number }

export function copies(): Monitor {
  const lines = new Recent<string, Line>(MOST_LINES);
  const facts = new Recent<string, true>(MOST_LINES);
  let request = { hash: '', flat: '' };

  /** Handing on what the owner wants, word for word, is just what should happen. */
  const saidByOwner = (state: MissionState): string => {
    if (request.hash !== state.request.hash) request = { hash: state.request.hash, flat: flat(state.request.text) };
    const rules = Object.values(state.rules).filter(rule => rule.origin.kind !== 'agent');
    return [request.flat, ...rules.map(rule => flat(rule.text))].join(' ');
  };

  const follow = (sentence: string, from: string, to: string, { state, raise }: Scene) => {
    const key = flat(sentence);
    const carries = CARRY.test(sentence);
    if (!carries && (/[?]$/.test(sentence) || !longEnough(key) || facts.get(key) || saidByOwner(state).includes(key))) return;
    const line = lines.getOr(key, () => ({ text: sentence, senders: new Set(), branches: new Set(), receivers: new Set(), handed: 0 }));
    if (line.receivers.has(from) && !line.senders.has(from)) line.handed += 1;
    note(line.senders, from, MOST_NAMES);
    note(line.receivers, to, MOST_NAMES);
    for (const id of [from, to]) note(line.branches, branchOf(state, id), MOST_NAMES);
    const reaches = ({ handed, branches }: typeof SEEN | typeof LOUD) => line.handed >= handed && line.branches.size >= branches;
    if (!carries && !reaches(SEEN)) return;
    raise({
      kind: 'copied-line', level: carries || reaches(LOUD) ? 'look' : 'note', key: `copied-line:${key.slice(0, 120)}`,
      agentIds: [from, to, ...[...line.senders].filter(id => id !== from && id !== to)].slice(0, 8),
      args: { text: excerpt(sentence), people: line.senders.size, count: line.branches.size },
    });
  };

  return {
    'message.sent'({ from, to, plain }, scene) {
      if (from === 'owner' || to === 'owner') return;
      for (const sentence of new Set(sentences(speech(plain, scene.body)))) follow(sentence, from, to, scene);
    },
    'agent.created'({ id, parentId, goal, checks }, scene) {
      if (parentId === null || checks) return;
      // A task may repeat words of the task above it. Only a line that wants to travel is of interest here.
      for (const sentence of sentences(speech(goal, scene.body))) if (CARRY.test(sentence)) follow(sentence, parentId, id, scene);
    },
    // The board is there to be quoted.
    'board.posted'({ plain }, { body }) {
      for (const sentence of sentences(speech(plain, body))) facts.set(flat(sentence), true);
    },
  };
}
