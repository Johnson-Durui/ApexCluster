// Plays the agents of a small mission, once as `claude -p` and once as `codex exec`: the first argument says which.
// It knows who it is only from the prompt, and works on the files of the folder it was started in, as the real ones do.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [as, ...argv] = process.argv.slice(2);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const prompt = Buffer.concat(chunks).toString('utf8');
const title = /You are a\d+, the lead\./.test(prompt) ? 'Lead' : /You are a\d+ \(\w+, “(.+?)”\)/.exec(prompt)?.[1];
const step = Number(/This is your step (\d+)/.exec(prompt)?.[1]);

const quiet = { summary: '', notes: '', delegate: [], messages: [], board: [], terms: [], rules: [], askOwner: [], stop: [], next: 'continue', report: null };
const done = (plain, more = {}) => ({ ...quiet, summary: plain, next: 'done', report: { outcome: 'completed', plain, result: plain, verdict: 'none', claims: [], failures: [], decisions: [], open: [], ...more } });
const writer = (name, file) => ({ key: name, title: name, goal: `Write ${file}.`, role: 'worker', write: true, paths: [file], doneWhen: [], added: [], after: [], share: 0 });
const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
const model = argv[argv.indexOf('--model') + 1];
const usage = { input_tokens: 1_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 100 };
let calls = 0;
/** One tool of the program, as its stream reports it. */
const used = (name, file) => {
  if (as === 'codex') { emit({ type: 'item.completed', item: { type: 'command_execution', command: `cat ${file}`, exit_code: 0, status: 'completed' } }); return; }
  const id = `t${++calls}`;
  emit({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${calls}`, model, content: [{ type: 'tool_use', id, name, input: { file_path: path.join(process.cwd(), file) } }], usage } });
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
};

const parts = {
  Lead: () => step === 1 ? { ...quiet, summary: 'Two pieces.', delegate: [writer('Shelf', 'shelf.txt'), writer('Endless', 'endless.txt')], next: 'wait' }
    : /Endless[^\n]*(?:stopped|done|failed)/.test(prompt) ? done('The shelf is there.') : { ...quiet, next: 'wait' },
  Shelf: () => {
    // The first try does not pass the check of the project. What the check said is in the second prompt.
    writeFileSync('shelf.txt', /the shelf is empty/.test(prompt) ? 'books\n' : '');
    used('Write', 'shelf.txt');
    return done('The shelf is written.');
  },
  Endless: async () => {
    writeFileSync('endless.txt', `${process.pid}\n`);
    await new Promise(resolve => setTimeout(resolve, 120_000));
    return done();
  },
  'Check: Shelf': () => {
    const text = readFileSync('shelf.txt', 'utf8');
    used('Read', 'shelf.txt');
    return done(`It holds ${text.length} characters.`, { verdict: 'pass' });
  },
};

if (as === 'claude') emit({ type: 'system', subtype: 'init', model, session_id: 's', apiKeySource: 'none' });
else emit({ type: 'thread.started', thread_id: 't' });
const answer = await parts[title]();
if (as === 'claude') {
  emit({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(answer), structured_output: answer, total_cost_usd: 0.01, modelUsage: { [model]: { inputTokens: 1_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 100 } } });
} else {
  emit({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(answer) } });
  emit({ type: 'turn.completed', usage: { input_tokens: 1_000, cached_input_tokens: 0, output_tokens: 100, reasoning_output_tokens: 0 } });
}
