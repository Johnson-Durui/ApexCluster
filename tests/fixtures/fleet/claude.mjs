// Stands in for `claude -p --output-format stream-json`. The first word of the prompt chooses the scene. What it was
// given is written to its temp folder, which a fleet step points at its own log folder.
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeOptions } from './options.mjs';

const argv = process.argv.slice(2);
claudeOptions(argv);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const prompt = Buffer.concat(chunks).toString('utf8');
const keys = Object.keys(process.env).filter(name => /API_KEY$|AUTH_TOKEN$|EFFORT_LEVEL$/i.test(name));
writeFileSync(path.join(os.tmpdir(), 'seen.json'), JSON.stringify({ argv, prompt, cwd: process.cwd(), keys }));

const scene = prompt.split(/\s/)[0];
const model = argv[argv.indexOf('--model') + 1];
const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
const assistant = (id, content, usage, more = {}) => emit({ type: 'assistant', parent_tool_use_id: null, message: { id, model: `${model}-20260922`, content, usage }, ...more });
const answer = (id, isError) => emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...(isError ? { is_error: true } : {}), content: 'x' }] } });
const result = over => emit({ type: 'result', subtype: 'success', is_error: false, result: '{"ok":true}', structured_output: { ok: true }, total_cost_usd: 0.25, ...over });

emit({ type: 'system', subtype: 'init', model, session_id: 's', apiKeySource: 'none' });
if (scene === 'limit') {
  emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600 } });
  result({ is_error: true, result: "You've hit your limit", structured_output: undefined, total_cost_usd: 0 });
  process.exit(1);
}
const usage = { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 50, output_tokens: 20 };
assistant('m1', [{ type: 'text', text: 'Reading.' }], usage);
assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: path.join(process.cwd(), 'src', 'a.ts') } }], usage);
answer('t1');
if (scene === 'slow') await new Promise(resolve => setTimeout(resolve, 60_000));
assistant('m2', [
  { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: path.join(process.cwd(), 'src', 'a.ts') } },
  { type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: path.join(process.cwd(), '.env') } },
  { type: 'tool_use', id: 't4', name: 'StructuredOutput', input: {} },
], usage);
answer('t2');
answer('t3', true);
// A helper of another model that writes far more than the seat's model, for example while it sums up web pages.
assistant('h1', [{ type: 'text', text: 'pages' }], usage, { parent_tool_use_id: 't9', message: { id: 'h1', model: 'claude-haiku-5-5', content: [], usage } });
const answeredBy = scene === 'mismatch' ? 'claude-sonnet-5-5' : model;
if (scene === 'mismatch') emit({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm3', model: answeredBy, content: [] } });
result({ modelUsage: {
  [answeredBy]: { inputTokens: 200, cacheReadInputTokens: 1800, cacheCreationInputTokens: 100, outputTokens: 60, thinkingTokens: 25 },
  'claude-haiku-5-5': { inputTokens: 10, outputTokens: 500 },
} });
