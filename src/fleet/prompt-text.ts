/**
 * How words of others get into a prompt.
 *
 * A line that this program did not write always starts with "> ", and a short piece inside a line stands between “ and ”.
 * So nothing has to be closed or escaped: whatever an agent, a file or a test writes, it cannot begin a line of its own.
 * All limits are in bytes (UTF-8), because one Chinese character is three of them.
 */
import { plain } from '../../receipt/src/claim.mjs';

/** Everything that some reader takes for the end of a line, so that none of them can start an unquoted one. */
const LINE_END = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const EVERY_LINE_END = new RegExp(LINE_END, 'g');
const DOUBLE_QUOTES = /["“”„‟«»＂]/g;
/** Nobody sees these, or takes them for an ordinary space. The wide space of Chinese and Japanese is wide enough to be seen. */
const UNSEEN = /[^\n\t\P{C}]|\p{Default_Ignorable_Code_Point}|[\u2028\u2029]|[^ \u3000\P{Zs}]/gu;
/** Joiners belong to the spelling of some scripts, and they hold an emoji of several parts together. Anywhere else they only hide something. */
const LETTER = '[\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Mongolian}\\p{Script=Nko}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}\\p{Script=Khmer}\\p{Script=Myanmar}\\p{Script=Tibetan}]';
const JOINER = new RegExp(`(?<=${LETTER}\\p{M}*)([\\u200c\\u200d])(?=${LETTER})|(?<=\\p{Extended_Pictographic}[\\ufe0f\\u{1f3fb}-\\u{1f3ff}]?)(\\u200d)(?=\\p{Extended_Pictographic})`, 'u');

export const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

/** The beginning of a text, at most `limit` bytes long and never ending inside a character. */
export function clip(text: string, limit: number): string {
  if (limit <= 0) return '';
  // Every UTF-16 unit is at least one byte, so the rest of a huge text need not be looked at.
  const head = Buffer.from(text.slice(0, limit), 'utf8');
  if (head.length <= limit) return text.slice(0, limit);
  let end = limit;
  while (end > 0 && (head[end]! & 0xc0) === 0x80) end--;
  return head.toString('utf8', 0, end);
}

/** Without escape codes, control, direction and zero-width characters: words are what they look like. */
export function clean(text: string): string {
  const lines = text.replace(EVERY_LINE_END, '\n');
  // What split() cuts at comes back between the parts: the joiners that belong where they stand.
  return /[\u200c\u200d]/.test(lines) ? lines.split(JOINER).map(part => part === '\u200c' || part === '\u200d' ? part : plain(part ?? '')).join('') : plain(lines);
}

/**
 * For code that somebody has to judge. Nothing is taken out: what nobody would see is written as <U+200B>. A change that
 * was cleaned first would be another one than the one that lands.
 */
export const laidOpen = (text: string): string => text.replace(/\r\n/g, '\n').replace(UNSEEN, char => `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`);

/** Quoted lines, together at most `limit` bytes. `cut` says that something is missing. */
export function quote(text: string, limit: number): { text: string; cut: boolean } {
  const lines: string[] = [];
  let room = limit;
  for (const line of clip(text, limit).split(LINE_END)) {
    const quoted = line ? `> ${line}` : '>';
    if (bytes(quoted) + 1 > room) {
      const part = clip(quoted, room - 1);
      if (part.length > 2) lines.push(part);
      return { text: lines.join('\n'), cut: true };
    }
    lines.push(quoted);
    room -= bytes(quoted) + 1;
  }
  return { text: lines.join('\n'), cut: text.length > limit || bytes(text) > limit };
}

/** How much room a text takes in a prompt, where every line of it is quoted. */
export const quotedBytes = (text: string): number => bytes(quote(text, Infinity).text);

/** The beginning of a text that takes at most this room once it is quoted. Whoever is given the same text gets the same beginning. */
export function beginning(text: string, room: number): { text: string; cut: boolean } {
  if (quotedBytes(text) <= room) return { text, cut: false };
  return { text: quote(text, room).text.split('\n').map(line => line.slice(2)).join('\n'), cut: true };
}

/** One short piece of somebody else's text inside a line of the program. */
export const inline = (text: string, limit = 300): string => piece(onOneLine(text).replace(DOUBLE_QUOTES, "'"), limit);

/** Words of the person inside a line. They stay as they were said; only the two marks that would end the piece are changed. */
export const inlineOwner = (text: string, limit: number): string => piece(onOneLine(text).replaceAll('“', '‘').replaceAll('”', '’'), limit);

const onOneLine = (text: string): string => clean(text).replace(/\s+/g, ' ').trim();
function piece(line: string, limit: number): string {
  const head = clip(line, limit);
  return `“${head}${head.length < line.length ? '…' : ''}”`;
}

/** Divides `total` so that short texts are shown whole and what they leave goes to the long ones. */
export function fairShares(sizes: readonly number[], total: number): number[] {
  const shares = sizes.map(() => 0);
  let room = total;
  const byLength = sizes.map((size, index) => ({ size, index })).sort((a, b) => a.size - b.size);
  byLength.forEach(({ size, index }, position) => {
    const share = Math.min(size, Math.floor(room / (byLength.length - position)));
    shares[index] = share;
    room -= share;
  });
  return shares;
}

/** A text of somebody else under a heading of the program. */
export interface Passage { head: string; text: string }

const total = (numbers: readonly number[]): number => numbers.reduce((sum, value) => sum + value, 0);

/** A heading with as many entries as fit. The last line says how many are missing. */
export function listing(heading: string, entries: readonly string[], limit: number, more: (missing: number) => string): { text: string; shown: number } {
  const reserve = bytes(more(entries.length)) + 1;
  let used = bytes(heading);
  let shown = 0;
  while (shown < entries.length) {
    const size = bytes(entries[shown]!) + 1;
    if (used + size + (shown + 1 < entries.length ? reserve : 0) > limit) break;
    used += size;
    shown += 1;
  }
  const missing = entries.length - shown;
  if (!entries.length || used + (missing ? reserve : 0) > limit) return { text: '', shown: 0 };
  return { text: [heading, ...entries.slice(0, shown), ...(missing ? [more(missing)] : [])].join('\n'), shown };
}

/** One text under its heading. `note` is added when the end is missing. */
export function passage({ head, text }: Passage, limit: number, note: string): string {
  const room = limit - bytes(head) - 1;
  let quoted = quote(text, room);
  if (quoted.cut) quoted = quote(text, room - bytes(note) - 1);
  if (!quoted.text) return '';
  return [head, quoted.text, ...(quoted.cut ? [note] : [])].join('\n');
}

/** As many texts as fit whole, from the first one. Only when that one alone is too long it is cut, and `note` says so. */
export function whole(passages: readonly Passage[], limit: number, note: string): string[] {
  const texts: string[] = [];
  let room = limit;
  for (const item of passages) {
    const text = passage(item, texts.length ? Infinity : room, note);
    if (!text || bytes(text) > room) break;
    texts.push(text);
    room -= bytes(text) + 1;
  }
  return texts;
}

/** Several texts that share the room: short ones whole, long ones cut. From the end, those are left out that would get less than `least`. */
export function together(passages: readonly Passage[], limit: number, note: string, least: number): string[] {
  const heads = passages.map(({ head }) => bytes(head) + 2);
  const sizes = passages.map(({ text }) => bytes(quote(text, limit).text) + 1);
  const sharesOf = (count: number): number[] => fairShares(sizes.slice(0, count), limit - total(heads.slice(0, count)));
  const fits = (count: number): boolean => sharesOf(count).every((share, index) => share === sizes[index] || share >= least);
  // Fewer texts always leave more room for each, so the largest number that fits can be found by halving.
  let [most, tooMany] = [0, passages.length + 1];
  while (tooMany - most > 1) {
    const middle = Math.floor((most + tooMany) / 2);
    if (fits(middle)) most = middle;
    else tooMany = middle;
  }
  const shares = sharesOf(most);
  return passages.slice(0, most).map((item, index) => passage(item, heads[index]! - 1 + shares[index]!, note));
}
