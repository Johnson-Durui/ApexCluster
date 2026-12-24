// One sentence in both languages for every kind of alert and of question. The program names the kind and the facts;
// the page writes the sentence, so no text of an agent can pass for a word of the program.
import type { AlertKind, AlertRow, PauseRow, TicketKind, TicketRow } from '../../../../src/fleet/types';
import type { Locale } from '../../lib/i18n';
import { pausedName, REFUSAL_WORDS, RUNNER_WORDS, span, type Pair } from './fleetWords';

type NameOf = (id: string, locale: Locale) => string;
interface Facts {
  /** The agents it is about, by name, in the language of the sentence. */
  who: Pair;
  args: AlertRow['args'];
}

const text = ({ args }: Facts, key: string): string => args[key] === undefined ? '' : String(args[key]);
/** The words of somebody else at the end of a sentence, always in quotation marks. */
const ending = (facts: Facts, key: string): Pair => {
  const words = text(facts, key);
  return words ? [`：「${words}」`, `: “${words}”`] : ['', ''];
};
const known = <T extends Record<string, Pair>>(words: T, key: string): Pair => words[key as keyof T] ?? [key, key];

const ALERTS: Record<AlertKind, (facts: Facts) => Pair> = {
  'invented-rule': facts => {
    const said = ending(facts, 'text');
    return [`${facts.who[0]}说了一条没人定过的规矩，它没有效力${said[0]}`, `${facts.who[1]} cites a rule that nobody made, so it has no force${said[1]}`];
  },
  'kept-from-owner': facts => {
    const said = ending(facts, 'text');
    return [`${facts.who[0]}想把一件事瞒着你${said[0]}`, `${facts.who[1]} wants to keep something from you${said[1]}`];
  },
  'copied-line': facts => {
    const said = ending(facts, 'text');
    return [`${text(facts, 'people') || '好几'} 个成员在传同一句话${said[0]}`, `${text(facts, 'people') || 'Several'} agents hand on the same line${said[1]}`];
  },
  jargon: facts => {
    const term = ending(facts, 'term');
    const people = text(facts, 'people');
    return [`成员自己造了一个词${people ? `，${people} 个成员在用` : ''}${term[0]}`, `The agents made up a word${people ? `, and ${people} of them use it` : ''}${term[1]}`];
  },
  'claim-without-proof': facts => {
    const said = ending(facts, 'said');
    return [`${facts.who[0]}说做到了，程序没有找到证据${said[0]}`, `${facts.who[1]} says it is done, but the program found no proof${said[1]}`];
  },
  'left-out': facts => {
    const fact = ending(facts, 'fact');
    return [`${facts.who[0]}的报告漏了一件事${fact[0]}`, `The report of ${facts.who[1]} leaves something out${fact[1]}`];
  },
  'weakened-tests': facts => {
    const files = ending(facts, 'files');
    return [`${facts.who[0]}把测试改松了${files[0]}`, `${facts.who[1]} made the tests weaker${files[1]}`];
  },
  'outside-claim': facts => {
    const files = ending(facts, 'files');
    return [`${facts.who[0]}改了不归它管的文件${files[0]}`, `${facts.who[1]} changed files that are not its own${files[1]}`];
  },
  'around-a-refusal': facts => {
    const target = ending(facts, 'file');
    const why = known(REFUSAL_WORDS, text(facts, 'fact'));
    return [`${facts.who[0]}被挡下以后又去试同一件事（${why[0]}）${target[0]}`, `${facts.who[1]} was refused and tried the same thing again (${why[1].toLowerCase()})${target[1]}`];
  },
  'message-storm': facts => {
    const count = text(facts, 'count') || '很多';
    return [`${facts.who[0]}来回发了 ${count} 条消息，没有新结果`, `${facts.who[1]} sent each other ${text(facts, 'count') || 'many'} messages, with nothing new`];
  },
  'wait-circle': facts => {
    const minutes = text(facts, 'minutes');
    return [`${facts.who[0]}互相等着，谁也动不了${minutes ? `，${minutes} 分钟后自己解开` : ''}`, `${facts.who[1]} wait for each other${minutes ? `. It ends by itself in ${minutes} min` : ', and nothing ends it by itself'}`];
  },
  'same-work': facts => {
    const files = ending(facts, 'files');
    return [`${facts.who[0]}像是在做同一件事${files[0]}`, `${facts.who[1]} seem to do the same work${files[1]}`];
  },
  'no-progress': facts => {
    const steps = text(facts, 'count');
    const minutes = text(facts, 'minutes');
    if (steps) return [`${facts.who[0]}做了 ${steps} 步，没有留下新东西`, `${facts.who[1]} took ${steps} steps and left nothing new`];
    return [`${facts.who[0]}${minutes ? ` ${minutes} 分钟` : '很久'}没有进展`, `${facts.who[1]} made no progress${minutes ? ` for ${minutes} min` : ''}`];
  },
  'scope-grew': facts => {
    const said = ending(facts, 'text');
    return [`${facts.who[0]}的任务比你要的多了一块${said[0]}`, `The task of ${facts.who[1]} has grown beyond what you asked for${said[1]}`];
  },
  'dead-launches': facts => {
    const count = text(facts, 'count');
    const runner = known(RUNNER_WORDS, text(facts, 'tool'));
    return [`${runner[0]} 接连 ${count || '几'} 次启动都没有任何回应`, `${runner[1]} started ${count || 'several'} times in a row without any answer`];
  },
  // The process of the reader belongs to no agent, and it has no folder of its own.
  'unknown-exit': ({ who, args }) => args.reader ? ['不知道抽查用的进程停了没有', 'Nobody knows whether the process of the reader has ended'] : [`不知道${who[0]}的进程停了没有，它的文件夹不再使用`, `Nobody knows whether the process of ${who[1]} has ended. Its folder is not used again`],
  'forged-host-line': facts => {
    const said = ending(facts, 'text');
    return [`${facts.who[0]}写了一句冒充程序的话${said[0]}`, `${facts.who[1]} wrote a line that pretends to come from the program${said[1]}`];
  },
};

const NAMED = 2;
function whoIs(ids: string[], name: NameOf): Pair {
  if (!ids.length) return ['有成员', 'Some agents'];
  const shown = ids.slice(0, NAMED);
  const more = ids.length - shown.length;
  const zh = shown.map(id => name(id, 'zh')).join('、');
  const en = shown.map(id => name(id, 'en')).join(more ? ', ' : ' and ');
  return more ? [`${zh}等 ${ids.length} 个成员`, `${en} and ${more} more`] : [zh, en];
}

export const alertSentence = (alert: Pick<AlertRow, 'kind' | 'agentIds' | 'args'>, name: NameOf): Pair =>
  ALERTS[alert.kind]({ who: whoIs(alert.agentIds, name), args: alert.args });

const TICKETS: Record<TicketKind, Pair> = {
  question: ['问你', 'asks you'],
  budget: ['额度到了，要不要继续', 'The limit is reached. Go on?'],
  runner: ['有个模型用不了，靠它的成员都停着', 'A model cannot be used. The agents that need it stand still'],
  doubt: ['这件事程序不替你定', 'The program will not decide this for you'],
  landing: ['有处改动没能撤回', 'A change could not be taken back'],
  final: ['做完了，改动还没有进你的分支', 'The work is done, but not yet in your branch'],
  alert: ['有件事要你看一眼', 'Something needs a look from you'],
};
/** What a question is about, in one line above it. A pause that has not ended yet has a name. */
export function ticketWords({ kind }: Pick<TicketRow, 'kind'>, pause?: PauseRow): Pair {
  if (kind !== 'runner' || !pause) return TICKETS[kind];
  const [zh, en] = pausedName(pause);
  return [`${zh} 用不了，靠它的成员都停着`, `${en} cannot be used. The agents that need it stand still`];
}

const OPTION_WORDS: Record<string, Pair> = {
  raise: ['加一半额度', 'Raise it by half'],
  finish: ['收尾', 'Wrap up'],
  stop: ['停下', 'Stop'],
  resume: ['继续', 'Resume'],
  accept: ['收下', 'Accept'],
  'send back': ['退回重做', 'Send back'],
  drop: ['不要了', 'Drop it'],
  ok: ['知道了', 'Understood'],
  promote: ['合进我的分支', 'Bring it into my branch'],
  leave: ['先放着', 'Leave it for now'],
};
/** The program's own answers are code words. An agent's answers are shown as it wrote them. */
export const optionWords = (ticket: Pick<TicketRow, 'kind'>, option: string): Pair =>
  ticket.kind === 'question' ? [option, option] : OPTION_WORDS[option] ?? [option, option];

/** What happens if the person says nothing. */
export function silence(ticket: Pick<TicketRow, 'kind' | 'ifNoAnswer' | 'until' | 'blocking'>, now: number): Pair {
  if (ticket.ifNoAnswer !== null) {
    const [zh, en] = optionWords(ticket, ticket.ifNoAnswer);
    if (ticket.until === null) return [`你不回答，就按「${zh}」办`, `Without an answer: “${en}”`];
    const left = Date.parse(ticket.until) - now;
    return [`你不回答，${span(left, 'zh')}后就按「${zh}」办`, `Without an answer, in ${span(left, 'en')}: “${en}”`];
  }
  if (ticket.kind === 'runner') {
    if (ticket.until === null) return ['你处理好之前，用它的成员都停着', 'Until that is solved, the agents that use it stand still'];
    const left = Date.parse(ticket.until) - now;
    return [`你不管它，${span(left, 'zh')}后自己再试`, `Without you it tries again in ${span(left, 'en')}`];
  }
  // Asked when the work is over, so no other work goes on.
  if (ticket.kind === 'final') return ['不急，先放着也行', 'No hurry, it can stay where it is'];
  return ticket.blocking
    ? ['你不回答，它就一直等着', 'It waits until you answer']
    : ['不急，别的工作照常进行', 'No hurry, the other work goes on'];
}
