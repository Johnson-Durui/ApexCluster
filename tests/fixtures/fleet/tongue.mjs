// How `claude -p` and `codex exec` are spoken to and what they print, for the stand-ins that play whole agents.
import path from 'node:path';
import { claudeOptions, codexOptions } from './options.mjs';

const quiet = { summary: '', notes: '', forAll: '', delegate: [], messages: [], board: [], terms: [], rules: [], askOwner: [], stop: [], next: 'continue', report: null };
export const step = (summary, more = {}) => ({ ...quiet, summary, ...more });
export const done = (plain, more = {}) => step(plain, { next: 'done', report: { outcome: 'completed', plain, result: plain, verdict: 'none', claims: [], failures: [], decisions: [], open: [], ...more } });
export const task = (title, goal, more = {}) => ({ key: title, title, goal, role: 'worker', write: false, paths: [], doneWhen: [], added: [], after: [], share: 0, ...more });
export const writer = (title, file) => task(title, `Write ${file}.`, { write: true, paths: [file] });

/** Checks the options, reads the prompt and says hello. */
export async function speak(as, argv) {
  if (as === 'claude') claudeOptions(argv);
  else codexOptions(argv);
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const model = argv[argv.indexOf('--model') + 1];
  const usage = { input_tokens: 1_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 100 };
  const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
  let calls = 0;
  if (as === 'claude') emit({ type: 'system', subtype: 'init', model, session_id: 's', apiKeySource: 'none', tools: [...argv[argv.indexOf('--tools') + 1].split(',').filter(Boolean), 'StructuredOutput'], mcp_servers: [] });
  else emit({ type: 'thread.started', thread_id: 't' });
  return {
    prompt: Buffer.concat(chunks).toString('utf8'),
    /** One tool of the program, as its stream reports it. */
    used(name, file, output = 'ok', ok = true) {
      if (as === 'codex') {
        emit({ type: 'item.completed', item: name === 'Write' ? { type: 'file_change', changes: [{ path: file, kind: 'add' }], status: ok ? 'completed' : 'failed' }
          : { type: 'command_execution', command: `cat ${file}`, aggregated_output: output, exit_code: ok ? 0 : 1, status: ok ? 'completed' : 'failed' } });
        return;
      }
      const id = `t${++calls}`;
      emit({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${calls}`, model, content: [{ type: 'tool_use', id, name, input: { file_path: path.resolve(file) } }], usage } });
      emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: !ok }] } });
    },
    answer(json) {
      if (as === 'claude') {
        emit({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(json), structured_output: json, total_cost_usd: 0.01, modelUsage: { [model]: { inputTokens: 1_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 100 } } });
        return;
      }
      emit({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(json) } });
      emit({ type: 'turn.completed', usage: { input_tokens: 1_000, cached_input_tokens: 0, output_tokens: 100, reasoning_output_tokens: 0 } });
    },
  };
}

/** Who an agent is stands only in its prompt. */
export const nameIn = prompt => /You are a\d+, the lead\./.test(prompt) ? 'Lead' : /You are a\d+ \(\w+, “(.+?)”\)/.exec(prompt)?.[1];
export const stepIn = prompt => Number(/This is your step (\d+)/.exec(prompt)?.[1]);
