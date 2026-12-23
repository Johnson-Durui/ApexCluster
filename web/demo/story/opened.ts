// A receipt that somebody sent. The page carries its data inside, and each of the two can be changed without the other.
import { markup, paper } from '../../../receipt/src/paper.mjs';
import { covered, readIn } from '../../../receipt/src/seal.mjs';
import { en, zh } from '../../../receipt/src/words.mjs';
import type { ReceiptRecord } from '../../../src/receipts/types';

/** intact: the data fits its seal. altered: it does not. repainted: the page shows something else than its data says. */
export type Finding = 'intact' | 'altered' | 'repainted' | 'sample';

const sealOf = async (record: object) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(covered(record)));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
};

/** Everything that can be read on the page has to be what its own data gives when it is drawn again. */
function showsItsData(text: string, raw: ReceiptRecord): boolean {
  const page = new DOMParser().parseFromString(text, 'text/html');
  if (!page.getElementById('receipt-data')) return true; // the JSON file shows nothing by itself
  const words = page.documentElement.lang.startsWith('zh') ? zh : en;
  const drawn = document.createElement('div');
  drawn.innerHTML = paper(raw, words, markup).html;
  for (const script of page.querySelectorAll('script')) script.remove();
  const read = (value: string | null) => (value ?? '').replace(/\s+/g, '');
  return read(page.body.textContent) === read(`${drawn.textContent}${words.print}${words.save}`);
}

/** Null when the text is no receipt. */
export async function look(text: string): Promise<{ record: ReceiptRecord; finding: Finding } | null> {
  const found = readIn(text) as { raw: ReceiptRecord; record: ReceiptRecord } | null;
  if (!found) return null;
  const finding = found.record.sample ? 'sample' : found.raw.seal !== await sealOf(found.raw) ? 'altered' : showsItsData(text, found.raw) ? 'intact' : 'repainted';
  return { record: found.record, finding };
}
