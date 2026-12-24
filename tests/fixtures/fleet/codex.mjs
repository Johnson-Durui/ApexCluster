// Stands in for `codex exec --json`. The first word after the system text chooses the scene. What it was given is
// written to its temp folder, which a fleet step points at its own log folder.
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexOptions } from './options.mjs';

codexOptions(process.argv.slice(2));
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const prompt = Buffer.concat(chunks).toString('utf8');
const keys = Object.keys(process.env).filter(name => /API_KEY$/i.test(name));
writeFileSync(path.join(os.tmpdir(), 'seen.json'), JSON.stringify({ argv: process.argv.slice(2), prompt, keys }));

const scene = prompt.split('\n\n')[1];
const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
const item = value => emit({ type: 'item.completed', item: value });
emit({ type: 'thread.started', thread_id: 't' });
if (scene === 'limit') {
  emit({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again later." } });
  process.exit(1);
}
item({ type: 'command_execution', command: 'npm test', exit_code: 1, status: 'failed' });
item({ type: 'file_change', status: 'completed', changes: [{ path: path.join(process.cwd(), 'src', 'b.ts'), kind: 'update' }, { path: 'old.ts', kind: 'delete' }] });
item({ type: 'web_search', query: 'node 24' });
item({ type: 'agent_message', text: scene === 'words' ? 'I am done.' : '{"ok":true}' });
emit({ type: 'turn.completed', usage: { input_tokens: 2000, cached_input_tokens: 500, cache_write_input_tokens: 400, output_tokens: 300, reasoning_output_tokens: 100 } });
