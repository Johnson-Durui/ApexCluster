// The saved receipt: one HTML file that opens anywhere, prints, and carries its own data.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { markup, paper } from './paper.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const DESK = `
html { background: #e7e2d6; color: #2a2823; color-scheme: light dark; }
body { margin: 0; padding: clamp(1rem, 6vh, 4rem) 0.75rem 3rem; }
nav { display: flex; gap: 0.5rem; justify-content: center; margin-top: 2rem; }
button { padding: 0.6rem 1.1rem; border: 1px solid #b9b19d; border-radius: 6px; background: #f6f2e8; color: inherit; font: 500 0.9375rem/1.3 system-ui, "Microsoft YaHei UI", sans-serif; cursor: pointer; }
button:hover { background: #fffdf7; }
button:focus-visible { outline: 3px solid #17694a; outline-offset: 2px; }
@media (prefers-color-scheme: dark) { html { background: #1c1b18; } .receipt { --paper: #f2ede0; } button { border-color: #4b473d; background: #2a2823; color: #ece6d8; } button:hover { background: #38352e; } }
@media print { html { background: none; } body { padding: 0; } nav { display: none; } }
`;

export function page(record, w) {
  const font = (whole, file) => `url("data:font/woff2;base64,${readFileSync(new URL(file, import.meta.url), 'base64')}")`;
  const css = read('paper.css').replace(/url\("([\w-]+\.woff2)"\)/g, font).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\n\s*/g, '\n').trim();
  const name = `receipt-${record.code.tree.slice(0, 12)}.png`;
  const script = `${read('picture.mjs').replace(/^\/\/.*\n/, '').replace('export ', '')}
document.getElementById('print').onclick = () => print();
document.getElementById('save').onclick = () => savePicture(document.querySelector('.receipt'), document.querySelector('style').textContent, ${JSON.stringify(name)});`;
  const hash = createHash('sha256').update(script).digest('base64');
  const title = markup('title', null, `${w.title} ${record.code.repository} ${w.stamp[record.verdict]}`).html;
  return `<!DOCTYPE html>
<html lang="${w.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; script-src 'sha256-${hash}'">
${title}
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='%23fcf9f1' stroke='%232a2823' d='M3.5 1.5l1.5 1 1.5-1 1.5 1 1.5-1 1.5 1 1.5-1v13l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1z'/%3E%3Cpath stroke='%232a2823' d='M5.500 5.500h5M5.500 8.500h5M8 11.500h2.500'/%3E%3C/svg%3E">
<style>${css}</style>
<style>${DESK}</style>
</head>
<body>
${paper(record, w, markup).html}
<nav><button id="print" type="button">${w.print}</button><button id="save" type="button">${w.save}</button></nav>
<script type="application/json" id="receipt-data">${JSON.stringify(record).replaceAll('<', '\\u003c')}</script>
<script>${script}</script>
</body>
</html>
`;
}
