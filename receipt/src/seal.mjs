// How a receipt is read back, and what its seal covers. No imports from node: the web page opens receipts too.
import { plain } from './claim.mjs';
import { slip } from './slip.mjs';
import { en } from './words.mjs';

export const FORMAT = 'apexcluster-receipt/1';

const sorted = value => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const cleaned = value => typeof value === 'string' ? plain(value) : Array.isArray(value) ? value.map(cleaned)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleaned(item)])) : value;

/** Everything on the paper as one text, in one fixed order. Its SHA-256 is the seal: it catches a changed number; it is not a signature. */
export const covered = record => JSON.stringify(sorted({ ...record, seal: undefined }));

/** Is it put together like a receipt? The file may come from anybody. What has no date, no stamp, or cannot be laid out is none. */
function fits(record) {
  try {
    return ['passed', 'failed', 'doubt', 'unfinished'].includes(record.verdict) && Date.parse(record.issuedAt) > 0 && /^[0-9a-f]{40,64}$/.test(record.code.tree)
      && [record.code.changed, record.code.broughtIn, record.setup, record.checks, record.marks].every(Array.isArray) && record.checks.length > 0
      && [...record.setup, ...record.checks].every(check => typeof check.command === 'string' && typeof check.outcome === 'string')
      && slip(record, en).every(row => [row.text, row.name, row.left, row.right, row.result].every(part => part === undefined || typeof part === 'string'));
  } catch { return false; }
}

/** A receipt from its file, the JSON or the page, which carries the same data inside. `record` is fit to be shown, `raw` is what the seal is about. */
export function readIn(text) {
  let raw;
  try { raw = JSON.parse(/<script type="application\/json" id="receipt-data">([\s\S]*?)<\/script>/.exec(text)?.[1] ?? text); }
  catch { return null; }
  if (raw?.format !== FORMAT) return null;
  const record = cleaned(raw);
  return fits(record) ? { raw, record } : null;
}
