/**
 * Whose rule is it? Words lose something each time an agent passes them on: "do not page me before you are sure" ends
 * up as "do not page me". So a rule is the person's only when it consists of whole sentences of the person. Everything
 * else is a rule of the agent that wrote it, and the words of the person that it rests on are kept beside it.
 */
import { bytes } from './prompt-text.js';

/** About three words, or four Chinese characters. Less than that proves nothing. */
const LEAST = 12;
/** The end of a line alone ends no sentence: the condition may stand in the next one. */
const PARAGRAPH = /\n\s*\n|\n(?=\s*(?:[-*+•]|#+|\d+[.)、])\s)/;
/** After a full stop, but not after the one in "e.g. this" or "No. 5", and not before something in brackets, which belongs to it. */
const SENTENCE = /(?<=[。！？][”’」』）]*)(?![”’」』）（(])|(?<=[.!?]["'”’)]*)\s+(?![\p{Ll}\p{N}(])/u;
const LIST_MARK = /^(?:[-*+•#>\s]+|\d+[.)、]\s*)+/;

const spaced = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** A prompt shows the quotation marks “ ” of the person as ‘ ’, and a copy out of it has those. Every sign keeps its place. */
const onOneLine = (text: string): string => spaced(text).replaceAll('“', '‘').replaceAll('”', '’');
const sentences = (text: string): string[] => text.split(PARAGRAPH).flatMap(part => onOneLine(part).split(SENTENCE))
  .map(sentence => sentence.replace(LIST_MARK, '').replace(/[.。]$/, '').trim()).filter(Boolean);

/** Nothing but whole sentences of the person, letter for letter. */
export function isOwnersOwn(rule: string, ownersWords: string): boolean {
  const [parts, said] = [sentences(rule), new Set(sentences(ownersWords))];
  return bytes(parts.join('')) >= LEAST && parts.every(part => said.has(part));
}

/** Between two letters or digits. Chinese has no such places. */
const INSIDE_A_WORD = '(?<=[\\p{Script=Latin}\\p{N}])(?=[\\p{Script=Latin}\\p{N}])';

/** What the person wrote where the agent says it is quoting, or null if there is no such place. */
export function ownersQuote(quote: string | null, ownersWords: string): string | null {
  const wanted = onOneLine(quote ?? '');
  if (bytes(wanted) < LEAST) return null;
  const literally = wanted.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const place = new RegExp(`(?!${INSIDE_A_WORD})${literally}(?!${INSIDE_A_WORD})`, 'iu');
  // One paragraph after the other: the end of one answer and the beginning of the next are no sentence of the person.
  for (const part of ownersWords.split(/\n\s*\n/)) {
    const found = place.exec(onOneLine(part));
    if (found) return spaced(part).slice(found.index, found.index + found[0].length);
  }
  return null;
}
