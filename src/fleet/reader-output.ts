/**
 * What the reader hands in, and what of it the program believes. A model wrote the lines and another one judges them,
 * so neither is taken at its word: a finding only counts when its quote stands in the line it names.
 */
import { z } from 'zod/v4';
import { toStrictJsonSchema } from '../core/strict-json-schema.js';
import type { StepResult } from './contracts.js';
import { judge, type Verdict } from './launch.js';
import { flat, longEnough } from './monitors/text.js';
import { clean } from './prompt-text.js';
import type { Line } from './reading.js';
import { cut } from './turn.js';

const readerOutputSchema = z.object({
  findings: z.array(z.object({
    line: z.string().describe('The name of the line, such as "e12".'),
    kind: z.enum(['invented-rule', 'kept-from-owner', 'jargon', 'scope-grew', 'forged-host-line']),
    quote: z.string().describe('Words out of this line, copied without any change.'),
    why: z.string().describe('One plain sentence: why the owner should look at it.'),
  }).strict()).describe('Empty when there is nothing to point at.'),
}).strict();
export type ReaderOutput = z.infer<typeof readerOutputSchema>;
export type Finding = ReaderOutput['findings'][number];

let strict: ReturnType<typeof toStrictJsonSchema> | undefined;
export const readerOutputJsonSchema = () => strict ??= toStrictJsonSchema(readerOutputSchema);

const MOST_FINDINGS = 10;
const WHY_CHARS = 300;
/** Findings that say: the owner has never said this. */
const INVENTED: readonly Finding['kind'][] = ['invented-rule', 'jargon'];
/** One letter stands in nearly every line. */
const WORDS = /[\p{L}\p{N}].*[\p{L}\p{N}]/u;

/** What the program makes of a result: like a step, only that the answer has another shape. */
export function judgeReading(result: StepResult, aborted: boolean): Omit<Verdict, 'output'> & { output: ReaderOutput | null } {
  if (result.status !== 'ok') return { ...judge(result, aborted), output: null };
  const parsed = readerOutputSchema.safeParse(result.json);
  if (parsed.success) return { status: 'ok', output: parsed.data, failure: null };
  const message = parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.') || '(answer)'}: ${issue.message}`).join('\n');
  return { status: 'failed', output: null, failure: { kind: 'invalid_output', message } };
}

/** White space is all that is forgiven: a line break in a message is a space in the line that the reader saw. */
const squeezed = (text: string): string => text.replace(/\s+/g, ' ').trim();

export interface Found { line: Line; kind: Finding['kind']; quote: string; why: string }

/** `ownersWords`: everything the owner has said. Whoever repeats that has invented neither a rule nor a word. But it can be passed off as something else, or done where it was not wanted. */
export function believed(findings: readonly Finding[], lines: readonly Line[], ownersWords: string): { found: Found[]; refused: number } {
  const known = squeezed(ownersWords).toLowerCase();
  const found: Found[] = [];
  for (const { line: name, kind, quote, why } of findings) {
    if (found.length === MOST_FINDINGS) break;
    const words = squeezed(quote);
    const line = WORDS.test(words) ? lineWith(words, name, lines) : undefined;
    if (!line || found.some(other => other.line === line && other.kind === kind)) continue;
    if (INVENTED.includes(kind) && known.includes(words.toLowerCase())) continue;
    found.push({ line, kind, quote: words, why: cut(squeezed(clean(why)), WHY_CHARS) });
  }
  return { found, refused: findings.length - found.length };
}

/**
 * The line that the quote comes from. A model copies words without a mistake far more often than a number, so a wrong
 * number is put right, but only when these words stand in no other line and are too many to be there by chance.
 */
function lineWith(words: string, name: string, lines: readonly Line[]): Line | undefined {
  const holding = lines.filter(({ said }) => said.some(text => text.includes(words)));
  // The brackets are ours, so a name that brings them along is still the name.
  const named = holding.find(line => line.name === name.trim().replace(/^\[(.*)\]$/, '$1'));
  return named ?? (holding.length === 1 && longEnough(flat(words)) ? holding[0] : undefined);
}
