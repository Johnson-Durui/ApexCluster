// How a receipt is read back, and what its seal covers. No imports from node: the web page opens receipts too.
import { plain } from './claim.mjs';

export const FORMAT = 'apexcluster-receipt/1';

const sorted = value => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const cleaned = value => typeof value === 'string' ? plain(value) : Array.isArray(value) ? value.map(cleaned)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleaned(item)])) : value;

/** Everything on the paper as one text, in one fixed order. Its SHA-256 is the seal: it catches a changed number; it is not a signature. */
export const covered = record => JSON.stringify(sorted({ ...record, seal: undefined }));

/** A receipt from its file, the JSON or the page, which carries the same data inside. `record` is fit to be shown, `raw` is what the seal is about. */
export function readIn(text) {
  let raw;
  try { raw = JSON.parse(/<script type="application\/json" id="receipt-data">([\s\S]*?)<\/script>/.exec(text)?.[1] ?? text); }
  catch { return null; }
  return raw?.format === FORMAT && raw.code && Array.isArray(raw.checks) ? { raw, record: cleaned(raw) } : null;
}
