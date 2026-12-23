// The front page: the story of one change, the receipt this repository printed for itself, and a place to open yours.
import { markup, paper } from '../../../receipt/src/paper.mjs';
import { covered, readIn } from '../../../receipt/src/seal.mjs';
import { en, zh } from '../../../receipt/src/words.mjs';
import type { ReceiptRecord } from '../../../src/receipts/types';
import { hookSettings } from '../../src/lib/hook';
import { tale } from './tale';
import { print, put, tear, type Counter, type Wait } from './till';
import '../../../receipt/src/paper.css';
import './story.css';

const lang = document.documentElement.lang.startsWith('zh') ? 'zh' : 'en';
const words = { zh, en }[lang];
const site = new URL(document.documentElement.dataset.site ?? './', location.href);
const say = {
  zh: { idle: '等着开收据', again: '再放一遍', ask: '请出示收据', copied: '已复制', copy: '复制', intact: '和打印时一样，没有被改过。', altered: '印出来以后被改过。不要相信上面的内容。', sample: '这是一张写好的示例，不是真的收据。', strange: '这个文件不是收据。请放入 receipt.json 或 receipt.html。', back: '退回，再改一遍', done: '通过，可以合并' },
  en: { idle: 'Ready to print', again: 'Play it again', ask: 'Show the receipt', copied: 'Copied', copy: 'Copy', intact: 'As it was printed. Nothing was changed.', altered: 'Changed after it was printed. Do not trust what it says.', sample: 'This is a written example, not a real receipt.', strange: 'This file is not a receipt. Use receipt.json or receipt.html.', back: 'Sent back to work', done: 'Passed, ready to merge' },
}[lang];
const by = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------- the story

const counter: Counter = { stage: by('stage'), feed: by('feed'), desk: by('desk'), says: by('says'), display: by('display'), key: by<HTMLButtonElement>('key') };
const still = matchMedia('(prefers-reduced-motion: reduce)');
const STOPPED = Symbol('stopped');
let telling = 0;

async function tell(): Promise<void> {
  const mine = ++telling;
  const wait: Wait = ms => new Promise((resolve, reject) => setTimeout(() => mine === telling ? resolve() : reject(STOPPED), ms));
  counter.feed.replaceChildren();
  counter.desk.replaceChildren();
  const chapters = tale(lang);
  if (still.matches) {
    for (const [index, { receipt }] of chapters.entries()) {
      const holder = put(counter, receipt, words);
      holder.style.setProperty('--out', `${holder.getBoundingClientRect().height}px`);
      holder.classList.add('stamped', 'torn', index ? 'front' : 'behind');
      counter.desk.append(holder);
    }
    counter.says.hidden = true;
    counter.display.textContent = say.done;
    counter.key.hidden = true;
    return;
  }
  for (const [index, chapter] of chapters.entries()) {
    counter.says.hidden = false;
    counter.says.querySelector('span')!.textContent = chapter.claim;
    counter.display.textContent = say.idle;
    counter.key.textContent = say.ask;
    counter.key.disabled = false;
    await asked(index ? 2600 : 3200, wait);
    counter.key.disabled = true;
    const holder = await print(counter, chapter.receipt, words, wait, chapter.review);
    counter.says.hidden = true;
    const last = index === chapters.length - 1;
    counter.display.textContent = last ? say.done : say.back;
    await wait(last ? 900 : 1900);
    await tear(counter, holder, last ? 'front' : 'behind', wait);
  }
  counter.key.textContent = say.again;
  counter.key.disabled = false;
  counter.key.onclick = () => void start();
}

/** The visitor asks for the receipt, or it asks for itself after a while. */
const asked = (patience: number, wait: Wait) => Promise.race([
  new Promise<void>(resolve => { counter.key.onclick = () => resolve(); }),
  wait(patience),
]);
const start = () => tell().catch(error => { if (error !== STOPPED) throw error; });

// It begins when the machine can be seen: at once on a wide window, after a little scrolling on a phone.
const watcher = new IntersectionObserver(entries => {
  if (!entries.some(entry => entry.isIntersecting)) return;
  watcher.disconnect();
  // The paper is measured before it is printed, so its letters have to be there first.
  void Promise.all([400, 700].map(weight => document.fonts.load(`${weight} 14px "Receipt Mono"`))).then(start, start);
}, { threshold: 0.9 });
watcher.observe(by('machine'));

// ---------------------------------------------------------------- receipts that are real

const sealed = async (record: object) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(covered(record)));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
};

/** Show a receipt from its file. Answers with what can be said about it, or null when it is none. */
async function show(place: HTMLElement, text: string): Promise<{ record: ReceiptRecord; intact: boolean } | null> {
  const found = readIn(text) as { raw: ReceiptRecord; record: ReceiptRecord } | null;
  if (!found) return null;
  place.innerHTML = paper(found.record, words, markup).html;
  return { record: found.record, intact: found.raw.seal === await sealed(found.raw) };
}

const own = by('own');
void fetch(new URL('latest/receipt.json', site)).then(async answer => {
  if (!answer.ok || !await show(by('own-paper'), await answer.text())) return;
  own.hidden = false;
}).catch(() => undefined);

const drop = by('open');
async function open(file: File | undefined): Promise<void> {
  if (!file) return;
  const place = by('opened');
  const word = by('verdict');
  const found = file.size < 8_000_000 ? await show(place, await file.text()).catch(() => null) : null;
  if (!found) place.replaceChildren();
  word.textContent = !found ? say.strange : found.record.sample ? say.sample : found.intact ? say.intact : say.altered;
  word.dataset.tone = found?.intact && !found.record.sample ? 'good' : 'bad';
}
by<HTMLInputElement>('file').addEventListener('change', event => void open((event.target as HTMLInputElement).files?.[0]));
drop.addEventListener('dragover', event => { event.preventDefault(); drop.dataset.over = ''; });
for (const name of ['dragleave', 'drop']) drop.addEventListener(name, () => { delete drop.dataset.over; });
drop.addEventListener('drop', event => { event.preventDefault(); void open(event.dataTransfer?.files[0]); });

// ---------------------------------------------------------------- small things

for (const place of document.querySelectorAll<HTMLElement>('[data-agent]')) place.textContent = hookSettings(place.dataset.agent!, ['npm test']);
for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-copy]')) {
  button.textContent = say.copy;
  button.onclick = () => void navigator.clipboard.writeText(by(button.dataset.copy!).textContent!.trim()).then(() => {
    button.textContent = say.copied;
    setTimeout(() => { button.textContent = say.copy; }, 1800);
  });
}
for (const tab of document.querySelectorAll<HTMLButtonElement>('[role=tab]')) tab.onclick = () => {
  for (const other of tab.parentElement!.querySelectorAll('[role=tab]')) {
    const chosen = other === tab;
    other.setAttribute('aria-selected', String(chosen));
    by(other.getAttribute('aria-controls')!).hidden = !chosen;
  }
};
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[data-lang]')) link.addEventListener('click', () => { try { localStorage.setItem('apex.locale', link.dataset.lang!); } catch { /* private window */ } });
