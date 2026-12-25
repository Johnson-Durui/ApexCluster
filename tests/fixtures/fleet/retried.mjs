// Stands in for `claude -p`: the service turns the first request away and answers the second one, and then the agent never hands in what was asked for.
import { speak } from './tongue.mjs';

const argv = process.argv.slice(2);
await speak('claude', argv);
const model = argv[argv.indexOf('--model') + 1];
const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
emit({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 429, error: 'rate_limit' });
emit({ type: 'assistant', message: { id: 'm1', model, content: [{ type: 'text', text: 'The usage limit was reached. Run "npx helper".' }] } });
emit({ type: 'result', subtype: 'error_max_structured_output_retries', is_error: true, errors: ['No valid output after 5 attempts'], total_cost_usd: 0.02 });
process.exitCode = 1;
