/** How the monitors look at what agents write: sentences to match, words to count, lines to compare. */
import { plain } from '../../../receipt/src/claim.mjs';

/** Nobody hides a rule after that, and a monitor must not be kept busy by one long text. */
const LONGEST = 40_000;
const MOST_SENTENCES = 400;
/** Text without any full stop is looked at in pieces of this length. */
const LONGEST_SENTENCE = 600;

const CJK = /[\u3400-\u9fff]/;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

const CODE_BLOCK = /```[\s\S]*?(?:```|$)/g;
/**
 * Code in a line, links, paths, names of files, hashes, ids and identifiers: names, not words. The parts have a limit,
 * or one long row of letters would keep the pattern busy.
 */
const NAMES = new RegExp([
  '`[^`\\n]{0,200}`', 'https?:\\/\\/\\S+', '[\\w.@-]{0,80}[\\/\\\\][\\w.@\\/\\\\-]+', '\\b[\\w-]{1,80}(?:\\.[\\w-]{1,40}){0,4}\\.[a-z][a-z0-9]{0,5}\\b',
  '\\b[a-z]+(?:[A-Z][a-z0-9]*)+\\b', '\\b(?:[A-Z][a-z0-9]+){2,}\\b', '\\b[A-Za-z0-9]*_\\w*', '\\b[A-Za-z]*\\d\\w*',
].join('|'), 'g');

const STOP = new Set((
  'a an the is are am was were be been being to of in for on at by with me my you your it its this that these those do does did done i we us our they them their he she his her and or not no nor '
  + 'if then than so as from into out up down over under per via can could will would should may might must have has had having but when while after before until about which who whom what how why '
  + 'where all any each every other some more most less least now here there also only just still yet again very too one two three please '
  + '的 了 是 在 我 你 他 她 它 们 我们 你们 他们 一 个 这 那 这个 那个 有 和 与 及 或 就 也 都 还 请 要 不 没 没有 把 被 对 向 从 到 给 让 会 能 可以 可 而 但 但是 因为 所以 如果 已 已经 再 先 后 时 上 下 中 里 等 做 说'
).split(' '));

/** Without escape codes and invisible characters, full-width letters made plain, blocks of code left out. */
export const readable = (text: string): string => plain(text.slice(0, LONGEST)).normalize('NFKC').replace(CODE_BLOCK, '\n');

const PIECES = new RegExp(`[^]{1,${LONGEST_SENTENCE}}`, 'g');

export function sentences(text: string): string[] {
  return readable(text)
    .split(/(?<=[.!?])\s+|(?<=[。!?;])|\n+/)
    .flatMap(part => part.length > LONGEST_SENTENCE ? part.match(PIECES)! : [part])
    .map(part => part.replace(/^[\s>#*+-]+/, '').trim())
    .filter(part => part.length > 3)
    .slice(0, MOST_SENTENCES);
}

/** Every word as it is written, and null where a mark or a name of the kind above breaks the row. */
export function pieces(text: string): (string | null)[] {
  const found: (string | null)[] = [];
  for (const piece of text.replace(NAMES, ' | ').match(/[A-Za-z]+(?:['’][a-z]+)?|[\u3400-\u9fff]+|[^\sA-Za-z\u3400-\u9fff]/g) ?? []) {
    if (CJK.test(piece)) for (const { segment } of segmenter.segment(piece)) found.push(segment);
    else found.push(/^[A-Za-z]/.test(piece) ? piece.replace(/['’]s$/, '') : null);
  }
  return found;
}

/** Words that carry meaning, in lower case and with the plural s taken off. */
export const words = (text: string): string[] => pieces(text).flatMap(word => word === null ? [] : [word.toLowerCase()])
  .filter(word => !STOP.has(word) && (word.length > 1 || CJK.test(word))).map(singular);

export const singular = (word: string): string => /^[a-z]{3,}[^s]s$/.test(word) ? word.slice(0, -1) : word;

/** The same line, however it is written: no case, no marks, no spaces between marks. */
export const flat = (sentence: string): string => sentence.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Long enough that two agents do not write it by chance. */
export const longEnough = (line: string): boolean => {
  const signs = line.match(/[\u3400-\u9fff]/g)?.length ?? 0;
  const latin = line.match(/[a-z0-9]+/g)?.length ?? 0;
  return latin + signs / 2 >= 6;
};

/** How much of `part` is also in `whole`, 0 to 1. */
export function shared(part: ReadonlySet<string>, whole: ReadonlySet<string>): number {
  if (!part.size) return 0;
  let both = 0;
  for (const item of part) if (whole.has(item)) both += 1;
  return both / part.size;
}

/** Fit for the sentence of an alert. */
export const excerpt = (text: string, length = 200): string => {
  const line = plain(text).replace(/\s+/g, ' ').trim();
  return line.length <= length ? line : `${line.slice(0, length - 1)}…`;
};
