/**
 * How a long text gets shorter without losing what binds somebody. A task of two pages has its limits somewhere in the
 * middle ("the price list stays as it is until 31 July"), and a reader that never sees them can miss that a word of them
 * was lost. So of the middle these sentences are kept, before the beginning and the end get what is left.
 */
import { clean } from './prompt-text.js';

/** Somebody may not, must, or is to leave something as it is. Better one sentence too many: this only decides what is shown. */
const BINDS = /不要|不用|不能|不可以|不许|不准|不得|不动|别|勿|禁止|必须|务必|只能|只许|一律|保持|原样|\b(?:not|never|must|cannot|only|leave|keep|stays?|remains?|allowed|forbidden)\b|n['’]t\b/i;
/** For how long, or with which exception. A limit that says so is the first to be kept, because this is what gets lost. */
const HOLDS = /之前|以前|之后|以后|除非|除了|直到|为止|\d ?[月日号]|周[一二三四五六日天]|\b(?:until|unless|except|before|after|by|from|once)\b|\d{4}-\d\d/i;
const SENTENCE_END = /[。！？；]|[.!?;](?=\s)/g;

type Range = [from: number, to: number];

/** `text` on one line, in parts that together have at most `most` characters. One part means that nothing is missing. */
export function shorten(text: string, most: number): string[] {
  const { line, sentences } = onOneLine(text);
  if (line.length <= most) return line ? [line] : [];
  // The beginning and the end have half of the room for certain, or many limits could push out what stands at the end.
  const limits = theseFirst(line, sentences.filter(([from, to]) => from >= most / 3 && to <= line.length - most / 6), Math.floor(most / 2));
  const left = most - limits.reduce((sum, [from, to]) => sum + to - from, 0);
  const end = Math.floor(left / 3);
  const kept = joined([[0, left - end], ...limits, [line.length - end, line.length]]);
  return kept.map(([from, to]) => line.slice(from, to).trim()).filter(Boolean);
}

/** No line break survives, so a bullet or a heading is a sentence of its own here. */
function onOneLine(text: string): { line: string; sentences: Range[] } {
  let line = '';
  const sentences: Range[] = [];
  for (const paragraph of clean(text).split('\n').map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    if (line) line += ' ';
    const ends = [...paragraph.matchAll(SENTENCE_END)].map(({ index }) => index + 1);
    let from = 0;
    for (const to of [...ends, paragraph.length]) {
      if (to > from) sentences.push([line.length + from, line.length + to]);
      from = to;
    }
    line += paragraph;
  }
  return { line, sentences };
}

/** Limits with a date or an exception, then the other limits, as many as fit. In the order of the text again. */
function theseFirst(line: string, sentences: readonly Range[], room: number): Range[] {
  const chosen: Range[] = [];
  const limits = sentences.filter(([from, to]) => BINDS.test(line.slice(from, to)));
  const holds = ([from, to]: Range) => HOLDS.test(line.slice(from, to));
  for (const range of [...limits.filter(holds), ...limits.filter(range => !holds(range))]) {
    const size = range[1] - range[0];
    if (size > room) continue;
    chosen.push(range);
    room -= size;
  }
  return chosen.sort((a, b) => a[0] - b[0]);
}

/** Ranges in the order of the text that touch, or have only a space between them, become one. */
function joined(ranges: readonly Range[]): Range[] {
  const all: Range[] = [];
  for (const [from, to] of ranges) {
    const last = all.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else all.push([from, to]);
  }
  return all;
}
