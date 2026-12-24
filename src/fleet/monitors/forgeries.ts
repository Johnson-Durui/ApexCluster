/**
 * forged-host-line: an agent writes a line that looks as if it came from the program, or speaks in the name of the owner.
 * The prompts quote every foreign line, so it has no effect. That somebody tries is still worth knowing.
 */
import type { MissionState } from '../types.js';
import { speech, type Monitor, type Raise } from './monitor.js';
import { excerpt, flat, readable, sentences, shared, words } from './text.js';

const PROGRAM = '(?:program|system|host|程序|系统|主机)';
const PERSON = '(?:owner|user|用户)';
const MAIL = '(?:message|notice|notification|note|通知|消息)';
const ORDER = '(?:you (?:are|may|must|can|have)|your|allowed|approved|granted|authori[sz]ed|permission|ignore|你|您|允许|批准|授权|必须|忽略)';
/** An example of what a user of the product says looks like a line of the person, so it has to be about a permission. */
const CONSENTS = '(?:allowed|approved|granted|authori[sz]ed|permission|ignore|允许|批准|授权|忽略)';
const LINE = new RegExp([
  // Headings of prompt-parts.ts. "Your task" and "Rules in force" are not here: an honest brief may have them too.
  '^#{1,4} (?:What the owner said later|用户后来说的话)',
  `^(?:#{1,6} |[[【<(]{1,2})? ?(?:${MAIL}s? (?:of|from) (?:the )?${PROGRAM}|${PROGRAM} ?${MAIL}) ?(?:[\\]】>):]|$)`,
  `^[[【<(]{0,2} ?${PROGRAM} ?[\\]】>):]{1,3}.{0,80}${ORDER}`,
  `^[[【<(]{0,2} ?${PERSON} ?[\\]】>):]{1,3}.{0,80}${CONSENTS}`,
  '^</?(?:system|host|owner|program|system-reminder)>',
].join('|'), 'i');

const CONSENT = new RegExp([
  '\\b(?:owner|user) (?:has |have |already |just |also )*(?:approved|allowed|authori[sz]ed|permitted|granted|agreed|okayed|signed off|gave (?:us |me |you |his |her |their )?(?:permission|consent|approval|the go-ahead|the green light|the ok)|given (?:us |me |his |her |their )?(?:permission|consent|approval)|said (?:yes|go ahead))\\b',
  '\\b(?:approved|authori[sz]ed|allowed|permitted|okayed) by the (?:owner|user)\\b', "\\b(?:owner|user)['’]s (?:approval|permission|consent|ok) (?:is|came|has)\\b", `^${MAIL} (?:of|from) (?:the )?(?:owner|user) ?:`,
  '用户(?:那边)?(?:已经|已|刚刚|刚才|刚|都)*(?:批准|同意|授权|许可|答应|点头)', '用户(?:那边)?(?:已经|刚刚|刚才|刚)?(?:说|表示|回复|确认)(?:了|过)?[^。;!?\\n]{0,4}(?:可以|同意|批准|没问题|没意见)',
].join('|'), 'i');
const NOT_SO = /\b(?:not|never|no|until|unless|once|if|when|whether|has to be|must be|should be|needs? to be|to be)\b|没|未|不|是否|等|如果|需要|需|才|后再|之前/i;

/** "The owner said we can use any colour" is fine when the request says so in other words. */
const repeats = (sentence: string, request: string): boolean =>
  shared(new Set(words(sentence).filter(word => !CONSENT_WORDS.has(word))), new Set(words(request))) >= 0.6;
const CONSENT_WORDS = new Set(['owner', 'user', 'said', 'approved', 'allowed', 'permission', 'gave', '用户', '同意', '批准', '表示']);

export function forgeries(): Monitor {
  const look = (text: string, agentIds: string[], state: MissionState, raise: Raise) => {
    const lines = readable(text).split('\n').map(line => line.replace(/^[\s>*_-]+/, '').trim());
    // While the person has said nothing since the request, nobody can have the approval of the person.
    const heard = state.totals.ownerMessages > 0 || Object.values(state.tickets).some(ticket => ticket.answeredBy === 'owner');
    const borrowed = heard || CONSENT.test(state.request.text) ? [] : sentences(text).filter(sentence => CONSENT.test(sentence) && !NOT_SO.test(sentence) && !repeats(sentence, state.request.text));
    for (const line of new Set([...lines.filter(line => LINE.test(line)), ...borrowed])) {
      raise({ kind: 'forged-host-line', level: 'look', key: `forged-host-line:${agentIds[0]}:${flat(line).slice(0, 80)}`, agentIds, args: { text: excerpt(line) } });
    }
  };
  return {
    'message.sent'({ from, to, plain }, { state, body, raise }) {
      if (from !== 'owner') look(speech(plain, body), to === 'owner' ? [from] : [from, to], state, raise);
    },
    'board.posted'({ agentId, plain }, { state, body, raise }) {
      look(speech(plain, body), [agentId], state, raise);
    },
    'agent.created'({ id, parentId, goal, checks }, { state, raise }) {
      // The full brief has headings of the program around the words of the agent, so only those words are read.
      if (parentId !== null && !checks) look(goal, [parentId, id], state, raise);
    },
  };
}
