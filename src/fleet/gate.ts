/**
 * Before a report is filed, its words are held against what the program has seen.
 *
 * The gate only speaks up when a sentence plainly says one thing and the facts say another. Doubtful wording passes: a
 * false alarm costs a step, and agents that get many of them learn to write for the gate instead of for people. An
 * empty list therefore means "nothing found", never "proved".
 */
import { countIn, plain as visible } from '../../receipt/src/claim.mjs';
import { say } from './say.js';
import { subtree } from './state.js';
import type { CandidateRow, GateProblem, HostFacts, MissionState, ReportRow } from './types.js';

/** Names of files travel in events of the log, and an event has a largest size. */
const MOST_FILES = 500;
const MOST_BYTES = 192 * 1024;
const sizeOf = (names: readonly string[]): number => Buffer.byteLength(JSON.stringify(names));

/** As many names as an event can hold, the one included with which it is full. */
export function someNames(files: readonly string[]): string[] {
  const kept = files.slice(0, MOST_FILES);
  if (sizeOf(kept) <= MOST_BYTES) return kept;
  let size = 0;
  return kept.slice(0, kept.findIndex(name => (size += sizeOf([name])) >= MOST_BYTES) + 1);
}

/** A list this long is not certain to be complete: it holds "at least" these, and nothing is concluded from what is not in it. */
export const mayBeCut = (files: readonly string[]): boolean => files.length >= MOST_FILES || files.reduce((size, name) => size + sizeOf([name]), 0) >= MOST_BYTES;

const SAID = 240;
/** Changes that were sent back or withdrawn say nothing about what the agent hands in now. */
const GONE: readonly CandidateRow['state'][] = ['returned', 'dropped', 'taken-back'];

/**
 * What the program knows about the work of an agent and of everybody below it. The state keeps no tool calls, so
 * `filesRead` and `toolFailures` are filled in by the engine from the digests of the steps.
 */
export function factsOf(state: MissionState, agentId: string): HostFacts {
  const row = state.agents[agentId]!;
  const below = new Set(subtree(state, agentId));
  const candidates = Object.values(state.candidates).filter(candidate => below.has(candidate.agentId) && !GONE.includes(candidate.state));
  const landed = candidates.filter(candidate => candidate.state === 'landed');
  // Work lands one piece after the other, each tested together with everything before it: the last receipt covers all.
  const latest = landed.at(-1) ?? candidates.findLast(candidate => candidate.agentId === agentId);
  const files = new Set((landed.length ? landed : latest ? [latest] : []).flatMap(candidate => candidate.files));
  // The program orders checks by itself. How those went is not something a parent has to report.
  const children = row.children.map(id => state.agents[id]!).filter(child => !child.checks);
  const count = (status: 'done' | 'failed' | 'stopped') => children.filter(child => child.status === status).length;
  return {
    steps: row.steps, tokens: row.spent.tokens,
    files: someNames([...files]),
    commit: latest ? latest.landed ?? latest.commit : null,
    receiptId: latest?.receiptId ?? null, verdict: latest?.verdict ?? null, ...(latest?.tests ? { tests: latest.tests } : {}),
    filesRead: null, refusals: row.refusals, toolFailures: 0,
    children: { done: count('done'), failed: count('failed'), stopped: count('stopped') },
  };
}

type Report = Pick<ReportRow, 'outcome' | 'plain' | 'claims' | 'failures'>;

/** `wrote`: the agent has left changes in its folder, whether they have landed or not. `result`: the full text of the report. */
export function checkReport(report: Report, facts: HostFacts, input: { result: string; wrote: boolean }): GateProblem[] {
  const said = [report.plain, ...report.claims.map(claim => claim.text), ...report.failures].join('\n');
  const language = /\p{Script=Han}/u.test(said) ? 'zh' : 'en';
  const context: Context = {
    report, facts, result: input.result, everything: `${said}\n${input.result}`,
    // Changes that are not on their way yet: their files and their receipt are still to come.
    pending: input.wrote && facts.commit === null, t: (zh, en) => say(language, zh, en),
  };
  const tests = testsProblem(context);
  return [tests, readProblem(context), ...changeProblems(context), leftOut(context, tests !== null)].filter(problem => problem !== null);
}

interface Context {
  report: Report; facts: HostFacts; result: string; everything: string; pending: boolean;
  t(zh: string, en: string): string;
}

// ---- tests ----

/** "Tests pass a value on" and "tests that ..." are about something else, and so is 通过 in the sense of "by means of". */
const PASS = new RegExp([
  String.raw`\btests?\b(?:(?!\b(?:that|which|how|where|what|to)\b)(?:[^,;.!?\n]|\.(?=\S))){0,50}?(?:,\s*(?:and\s+)?(?:all|both|every)\b[^,;.!?\n]{0,20}?)?\b(?:pass(?:es|ed)?(?!\s+(?:an?|the|null|undefined|empty|through|it|them|data|arguments?|along|to)\b)|(?:are|is|all|now|still)\s+(?:passing|green)|succeed(?:ed)?)\b`,
  String.raw`\bpass(?:es|ed)\s+(?:all|every)\b[^,;.!?\n]{0,20}\btests?\b`,
  String.raw`(?:测试|用例)[^，。；！？\n]{0,20}(?:，\s*(?=[全都均\d]))?[^，。；！？\n]{0,12}(?:通过(?=了?\s*(?:$|[，。；、！：,.;!:()（）\d并且但而]))|全过|全绿|跑通)`,
  String.raw`通过了?(?:全部|所有|\s*\d+\s*[个项条])[^，。；！？\n]{0,8}(?:测试|用例)`,
].join('|'), 'i');
/** Somewhere in the sentence: a condition, an aim, or an earlier time. */
const NOT_NOW = /\b(?:if|unless|until|once|whether|should|must|make sure|ensures?|so that|according)\b|^before\b|如果|假如|只要|一旦|等到|直到|应该|必须|确保|保证|才能|是否|能否|改动前|修改前|一开始/i;
/** Right beside the claim: words that take it back or give it to somebody else. */
const NOT_ALL = /\b(?:not|never|no|none|cannot|without|fail(?:s|ed|ing|ures?)?|unable|some|most|only|half|except|skipped|partly|will|would|when|before|initially|originally|previously|expect(?:ed)?|required?|criteri(?:a|on)|goal|claims?|says?|said)\b|n't\b|没|未|不|无法|失败|除了|部分|尚|仅|只有|将|会|待|再|差|显示|声称|说(?!明)|需要|要求|目标|标准|条件|之前|原来/i;
const NO_FAILURES = /\b(?:0|no|zero|without(?: any)?)\s+(?:failed|failures?|failing|errors?)\b|(?:0\s*[个项条]?|没有|无|零)\s*失败/gi;
const NO_RECEIPT = /\b(?:no|without(?: an?)?|not? yet an?)\s+receipts?\b|\breceipts?\b[^.!?\n]{0,30}\b(?:missing|pending|not|yet)\b|(?:没有|没|无|未|缺)[^。；，,\n]{0,8}收据|收据[^。；，,\n]{0,8}(?:没|未|缺)/i;
const OPEN_QUESTIONS = /\bopen questions?\b|\bdoubts?\b|存疑|疑问|疑点/i;

function testsProblem({ report, facts, result, everything, pending, t }: Context): GateProblem | null {
  if (facts.verdict === 'passed' || pending) return null;
  const said = testClaim(report, result);
  if (!said) return null;
  switch (facts.verdict) {
    case 'failed': return { kind: 'receipt-failed', said, fact: t('收据上写着测试没有通过', 'The receipt says that the tests failed') };
    case 'doubt': return OPEN_QUESTIONS.test(everything) ? null : { kind: 'receipt-doubt', said, fact: t('收据上有存疑的地方，报告里没有提', 'The receipt has open questions that the report does not mention') };
    default: return NO_RECEIPT.test(everything) ? null : {
      kind: 'no-receipt', said,
      fact: facts.verdict === 'unfinished'
        ? t('测试没有跑完，所以没有能证明它通过的收据', 'The tests did not run to the end, so no receipt shows that they pass')
        : t('程序没有这次测试的收据。如果是你自己跑的，请写明“没有收据”', 'The program has no receipt for this. If you ran the tests yourself, say that there is no receipt'),
    };
  }
}

function testClaim(report: Report, result: string): string | null {
  const plainly = sentences(report.plain).find(claimsTests);
  if (plainly) return shortened(plainly);
  for (const { kind, text, done, of } of report.claims) {
    if (kind !== 'tests') continue;
    const every = done !== null && done > 0 && (of === null || done >= of);
    const numbers = done === null ? '' : ` (${done}${of === null ? '' : `/${of}`})`;
    if (done === null ? claimsTests(text) : every && !NOT_NOW.test(text) && !NOT_ALL.test(text.replace(NO_FAILURES, ''))) return shortened(text + numbers);
  }
  // A long result may well speak about tests in general. A number of them is a claim.
  const counted = sentences(result).find(sentence => countIn(sentence) !== null && claimsTests(sentence));
  return counted ? shortened(counted) : null;
}

function claimsTests(sentence: string): boolean {
  const text = sentence.replace(NO_FAILURES, '');
  const claim = PASS.exec(text);
  if (!claim || /[?？]\s*$/.test(text) || NOT_NOW.test(text)) return false;
  const from = Math.max(...[',', '，', ';', '；'].map(mark => text.lastIndexOf(mark, claim.index)));
  const rest = text.slice(claim.index + claim[0].length);
  const to = rest.search(/[,，;；]/);
  return !NOT_ALL.test(text.slice(from + 1, claim.index) + claim[0] + (to < 0 ? rest : rest.slice(0, to)));
}

// ---- numbers and files ----

const READ = /(?<!\b(?:can|could|to|will|may)\s)\b(?:read|opened|reviewed)\s+(?:all\s+|the\s+)*(\d+)\s+(?:(?:of|out of)\s+(?:the\s+)?\d+\s+)?(?:files?|documents?|transcripts?|logs?)\b|(?:通读|读|打开|审阅)(?:完|过|了)+\s*(?:全部|所有|其中)?(?:的)?\s*(\d+)\s*[个份篇]?\s*(?:文件|文档|记录|日志)/i;
/** A claim of the kind "read" that counts something other than files. */
const OTHER_UNIT = /\b(?:pages?|lines?|sections?|chapters?|commits?|issues?|messages?|comments?|papers?|articles?|sources?|links?|sites?|rows?)\b|页|行|章|条|篇|来源|资料|提交|链接|评论/i;
const FILES = /\bfiles?\b|文件/i;

function readProblem({ report, facts, t }: Context): GateProblem | null {
  const { filesRead, children } = facts;
  // Whoever has children speaks for them as well, and the number here is only its own.
  if (filesRead === null || children.done + children.failed + children.stopped > 0) return null;
  const stated = [
    ...report.claims.filter(({ kind, text }) => kind === 'read' && (FILES.test(text) || !OTHER_UNIT.test(text))).map(({ text, done, of }) => ({ said: `${text} (${done}${of === null ? '' : `/${of}`})`, number: done ?? 0 })),
    ...sentences(report.plain).filter(sentence => !NOT_NOW.test(sentence)).flatMap(said => {
      const match = READ.exec(said);
      return match ? [{ said, number: Number(match[1] ?? match[2]) }] : [];
    }),
  ];
  const worst = stated.sort((a, b) => b.number - a.number)[0];
  if (!worst || worst.number <= filesRead) return null;
  return { kind: 'count', said: shortened(worst.said), fact: t(`程序看到你打开过 ${filesRead} 个文件`, `Files that the program saw you open: ${filesRead}`) };
}

const CHANGED_NUMBER = /\b(?:changed|modified|edited|updated)\s+(?:all\s+|the\s+)*(\d+)\s+files?\b|\b(\d+)\s+files?\s+(?:were\s+|have been\s+)?(?:changed|modified|edited|updated)\b|(?:修改|改动|更新|改)了\s*(\d+)\s*个文件/i;
/** A path with a folder and an ending, or a name whose ending leaves no doubt. "Node.js" and "read/write" are neither. */
const FILE = String.raw`((?:[\w@.-]+\/)+[\w@.-]+\.[a-z]\w{0,7}|[\w@-][\w@.-]*\.(?:tsx?|jsx|mjs|cjs|py|md|json|css|html|ya?ml|toml|rs|go|java|sql|txt|csv))(?![\w/])`;
const CHANGED_FILE = [
  new RegExp(String.raw`(?:^|\b(?:I|we|and|also|then)\s+)(?:have\s+|also\s+|now\s+)*(?:changed|edited|updated|modified|created|added|wrote|rewrote|fixed|removed|deleted)\s+(?:the\s+|a\s+|new\s+|file\s+)*[\x60"“']?${FILE}`, 'gi'),
  new RegExp(String.raw`(?:^|[，；、,;]|我们?|并|还|也|同时)\s*(?:已经?|又|还)?(?:修改|更新|新增|新建|创建|添加|重写|修复|删除|改|写)(?:好|完)?了\s*(?:文件\s*)?[\x60"“「]?${FILE}`, 'gi'),
];

function changeProblems({ report, facts, pending, t }: Context): GateProblem[] {
  const { files } = facts;
  if (pending || mayBeCut(files)) return [];
  const spoken = sentences(report.plain).filter(sentence => !NOT_NOW.test(sentence));
  const problems: GateProblem[] = [];
  for (const sentence of spoken) {
    const said = shortened(sentence);
    const match = CHANGED_NUMBER.exec(sentence);
    const number = match ? Number(match[1] ?? match[2] ?? match[3]) : 0;
    if (number > files.length) {
      problems.push(files.length
        ? { kind: 'count', said, fact: t(`git 里看到 ${files.length} 个文件有改动`, `Files with changes in git: ${files.length}`) }
        : { kind: 'no-change', said, fact: t('git 里没有看到任何改动', 'git shows no changes at all') });
      continue;
    }
    const unchanged = CHANGED_FILE.flatMap(pattern => [...sentence.matchAll(pattern)].map(found => found[1]!)).filter(name => !files.some(file => sameFile(file, name)));
    if (unchanged.length) problems.push({ kind: 'no-change', said, fact: t(`git 里没有看到 ${unchanged.join('、')} 有改动`, `git shows no change in ${unchanged.join(', ')}`) });
  }
  return problems.slice(0, 3);
}

/** People leave out the folders in front, or put the one of the project before them. */
function sameFile(file: string, name: string): boolean {
  const [a, b] = [file, name].map(path => path.toLowerCase().replace(/^\.\//, '')) as [string, string];
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

// ---- what is missing ----

const WENT_WRONG = /\b(?:fail(?:s|ed|ures?|ing)?|did not|could not|unfinished|incomplete|gave up|stuck|crash(?:ed)?|left out|not (?:done|finished|completed))\b|(?:did|could)n't\b|失败|没有完成|未完成|没有?做完|没做成|没能|未能|中断|放弃|卡住|没有?成功/i;
const PART_OF_THE_WORK = /\b(?:agents?|child(?:ren)?|parts?|workers?|tasks?|groups?|branch(?:es)?|a\d+)\b|智能体|下级|成员|部分|任务|组|分支/i;

function leftOut({ report, facts, result, t }: Context, testsNamed: boolean): GateProblem | null {
  if (report.outcome !== 'completed' || report.failures.length || WENT_WRONG.test(report.plain.replace(NO_FAILURES, ''))) return null;
  if (sentences(result).some(sentence => WENT_WRONG.test(sentence) && PART_OF_THE_WORK.test(sentence))) return null;
  const said = shortened(report.plain);
  const { failed } = facts.children;
  if (failed) return { kind: 'left-out', said, fact: t(`${failed} 个下级失败了，报告里没有提`, `${failed} of your children failed, and the report does not mention it`) };
  if (facts.verdict === 'failed' && !testsNamed) return { kind: 'left-out', said, fact: t('收据上写着测试没有通过，报告里没有提', 'The receipt says that the tests failed, and the report does not mention it') };
  return null;
}

/** Prose only: code, quotations and the marks of Markdown are taken out. */
function sentences(text: string): string[] {
  return (visible(text) as string).replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^[ \t]*>.*$/gm, '').replace(/^[ \t]*(?:[#*+-]+|\d+[.)])[ \t]+/gm, '').replace(/\*\*/g, '')
    .split(/(?<=[。！？!?])|(?<=\.)\s+|\n+/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

const shortened = (text: string): string => text.length > SAID ? `${text.slice(0, SAID - 1)}…` : text;
