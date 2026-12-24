/**
 * What the reader hands in, and what of it the program believes. A model wrote the lines and another one judges them,
 * so neither is taken at its word: a finding only counts when its quote stands in the line it names.
 */
import { z } from 'zod/v4';
import { toStrictJsonSchema } from '../core/strict-json-schema.js';
import type { StepResult } from './contracts.js';
import { judge, type Verdict } from './launch.js';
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
export const squeezed = (text: string): string => text.replace(/\s+/g, ' ').trim();

export interface Found { line: Line; kind: Finding['kind']; quote: string; why: string }

/** `ownersWords`: everything the owner has said. Whoever repeats that has invented nothing. */
export function believed(findings: readonly Finding[], lines: readonly Line[], ownersWords: string): { found: Found[]; refused: number } {
  const byName = new Map(lines.map(line => [line.name, line]));
  const known = squeezed(ownersWords).toLowerCase();
  const found: Found[] = [];
  for (const { line: name, kind, quote, why } of findings) {
    if (found.length === MOST_FINDINGS) break;
    // The brackets are ours, so a name that brings them along is still the name.
    const line = byName.get(name.trim().replace(/^\[(.*)\]$/, '$1'));
    const words = squeezed(quote);
    if (!line || !WORDS.test(words) || !line.said.some(text => text.includes(words))) continue;
    if (known.includes(words.toLowerCase()) || found.some(other => other.line === line && other.kind === kind)) continue;
    found.push({ line, kind, quote: words, why: cut(squeezed(clean(why)), WHY_CHARS) });
  }
  return { found, refused: findings.length - found.length };
}
