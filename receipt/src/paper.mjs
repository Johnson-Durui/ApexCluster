// The receipt as markup. `h` makes an element: the tool passes one that writes text, the workbench passes
// React.createElement. Same rows, same classes, same style sheet (paper.css), so there is one receipt, not two.
import { slip } from './slip.mjs';

const dots = h => h('span', { key: 'dots', className: 'receipt-dots', 'aria-hidden': 'true' });
const p = (h, key, name, ...inner) => h('p', { key, className: `receipt-${name}` }, ...inner);
const tone = (name, value) => value ? `${name} receipt-${value}` : name;

const DRAW = {
  title: (row, h, key) => p(h, key, 'title', row.text),
  center: (row, h, key) => p(h, key, row.strong ? 'shop' : 'center', row.text),
  rule: (row, h, key) => h('hr', { key, className: tone('receipt-rule', row.double && 'double') }),
  pair: (row, h, key) => h('div', { key, className: tone(tone('receipt-row', row.strong && 'strong'), row.tone) },
    h('span', { key: 'l' }, row.left), dots(h), h('span', { key: 'r', className: 'receipt-right' }, row.right)),
  item: (row, h, key) => h('div', { key, className: 'receipt-row receipt-item' },
    h('span', { key: 'l' }, row.name), dots(h), h('span', { key: 't', className: 'receipt-time' }, row.time), h('b', { key: 'r', className: tone('receipt-result', row.tone) }, row.result)),
  under: (row, h, key) => p(h, key, tone('under', row.tone), row.text),
  quote: (row, h, key) => p(h, key, 'quote', row.text),
  note: (row, h, key) => p(h, key, tone('note', row.tone), row.text),
  stamp: (row, h, key) => h('div', { key, className: tone('receipt-stamp', row.tone) }, h('span', { key: 's' }, row.text)),
  code: (row, h, key) => h('div', { key, className: 'receipt-code' }, bars(row.text.slice(0, 12), h), h('span', { key: 'n' }, row.text)),
  small: (row, h, key) => p(h, key, 'small', row.text),
  motto: (row, h, key) => p(h, key, 'motto', row.text),
};

export const sheet = (rows, verdict, w, h) => h('article', { className: 'receipt', lang: w.lang, 'data-verdict': verdict },
  h('div', { key: 'paper', className: 'receipt-paper' }, ...rows.map((row, key) => DRAW[row.type](row, h, key))));
export const paper = (record, w, h) => sheet(slip(record, w), record.verdict, w, h);

/** Code 39: five bars and four gaps per character, three of the nine wide. A scanner reads the first 12 digits of the fingerprint. */
const CODE39 = { 0: '000110100', 1: '100100001', 2: '001100001', 3: '101100000', 4: '000110001', 5: '100110000', 6: '001110000', 7: '000100101', 8: '100100100', 9: '001100100',
  A: '100001001', B: '001001001', C: '101001000', D: '000011001', E: '100011000', F: '001011000', '*': '010010100' };

export function bars(text, h) {
  let x = 0;
  let path = '';
  for (const char of `*${text.toUpperCase()}*`) {
    [...CODE39[char]].forEach((wide, i) => {
      const size = wide === '1' ? 2.5 : 1;
      if (i % 2 === 0) path += `M${x} 0h${size}v1h-${size}z`;
      x += size;
    });
    x += 1;
  }
  return h('svg', { key: 'bars', className: 'receipt-bars', viewBox: `0 0 ${x - 1} 1`, preserveAspectRatio: 'none', role: 'img', 'aria-label': text }, h('path', { key: 'p', d: path }));
}

const VOID = new Set(['hr', 'path']);
const escape = text => String(text).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

/** The `h` of the tool: elements as text. */
export function markup(tag, attributes, ...children) {
  const names = Object.entries(attributes ?? {}).filter(([name]) => name !== 'key').map(([name, value]) => ` ${name === 'className' ? 'class' : name}="${escape(value)}"`).join('');
  const inner = children.flat().map(child => child?.html ?? escape(child ?? '')).join('');
  return { html: VOID.has(tag) ? `<${tag}${names}>${tag === 'path' ? '</path>' : ''}` : `<${tag}${names}>${inner}</${tag}>` };
}
