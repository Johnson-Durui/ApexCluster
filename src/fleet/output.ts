/**
 * What an agent hands in at the end of a step. It is the same for every runner: the model says what it wants, and the
 * program decides what of it happens. The schema is strict (no optional fields, no ranges), as both CLIs ask for it;
 * turn.ts looks at lengths and counts, and what is too much goes back to its author.
 */
import { z } from 'zod/v4';
import { toStrictJsonSchema } from '../core/strict-json-schema.js';

export const stepOutputSchema = z.object({
  summary: z.string().describe('One or two plain sentences: what this step did. A person outside the project must understand it.'),
  notes: z.string().describe('For yourself: everything your next step has to know. It replaces the earlier notes. Empty when nothing has to be kept.'),
  forAll: z.string().describe('What every task in `delegate` has to know in the same words. The program puts it into each of them, so do not repeat it in `goal`. Empty when there is nothing.'),
  delegate: z.array(z.object({
    key: z.string().describe('Short name used by `after` in this list.'),
    title: z.string(),
    goal: z.string().describe('The whole task. The child sees this, `forAll`, the request of the owner and nothing else of yours.'),
    role: z.enum(['manager', 'worker', 'checker']),
    write: z.boolean(),
    paths: z.array(z.string()).describe('Files or folders it may change. Empty for readers.'),
    doneWhen: z.array(z.string()),
    added: z.array(z.string()).describe('Everything in this task that the owner did not ask for, also what your parent added and you pass on.'),
    after: z.array(z.string()).describe('Keys from this list, or ids of your children, that must be done first.'),
    share: z.number().describe('Part of your remaining budget, 0 to 1. 0 lets the program divide it.'),
  }).strict()),
  messages: z.array(z.object({
    to: z.string().describe('An agent id such as a12, "parent", or "owner" for the person.'),
    kind: z.enum(['question', 'answer', 'handoff', 'inform', 'dispute', 'correction']),
    plain: z.string().describe('One plain sentence that somebody outside your crew understands.'),
    body: z.string(),
    replyTo: z.string().nullable(),
    ifNoAnswer: z.string().nullable().describe('For a question: what you will do if nobody answers.'),
  }).strict()),
  board: z.array(z.object({ plain: z.string(), detail: z.string(), evidence: z.array(z.string()) }).strict()).describe('Facts that others in the mission may need.'),
  terms: z.array(z.object({ term: z.string(), meaning: z.string() }).strict()).describe('Words or abbreviations you had to make up.'),
  rules: z.array(z.object({ text: z.string(), reason: z.string(), quote: z.string().nullable().describe('The exact words of the owner it rests on, at least a few in a row, or null.') }).strict()).describe('Limits you set for the agents below you.'),
  askOwner: z.array(z.object({ question: z.string(), options: z.array(z.string()), ifNoAnswer: z.string().nullable(), blocking: z.boolean() }).strict()),
  stop: z.array(z.string()).describe('Ids of your children whose work is no longer needed.'),
  next: z.enum(['continue', 'wait', 'done']),
  report: z.object({
    outcome: z.enum(['completed', 'partial', 'failed']),
    plain: z.string().describe('The result in at most three plain sentences.'),
    result: z.string().describe('The result itself, complete, in Markdown.'),
    verdict: z.enum(['pass', 'fail', 'none']).describe('Only for a checker.'),
    claims: z.array(z.object({ kind: z.enum(['tests', 'read', 'count']), text: z.string(), done: z.number().nullable(), of: z.number().nullable() }).strict()),
    failures: z.array(z.string()).describe('Everything that did not work or was left out.'),
    decisions: z.array(z.string()).describe('Choices you made that the owner might have made differently.'),
    open: z.array(z.string()),
  }).strict().nullable().describe('Needed when next is "done", otherwise null.'),
}).strict();
export type StepOutput = z.infer<typeof stepOutputSchema>;
export type DelegateItem = StepOutput['delegate'][number];

let strict: ReturnType<typeof toStrictJsonSchema> | undefined;
export const stepOutputJsonSchema = () => strict ??= toStrictJsonSchema(stepOutputSchema);

/** A valid answer in which nothing happens; scripted agents and tests fill in what they need. */
export const quietStep = (over: Partial<StepOutput> = {}): StepOutput => ({
  summary: '', notes: '', forAll: '', delegate: [], messages: [], board: [], terms: [], rules: [], askOwner: [], stop: [], next: 'continue', report: null, ...over,
});
