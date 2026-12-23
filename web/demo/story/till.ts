// The till on the front page. A printer cannot change a line that is already on the paper, so the clock of a running
// check stands in the small window of the machine, and the line is printed when the check has ended.
import { markup, paper } from '../../../receipt/src/paper.mjs';
import type { ReceiptRecord } from '../../../src/receipts/types';

/** What is on the machine and around it. */
export interface Counter { stage: HTMLElement; feed: HTMLElement; desk: HTMLElement; says: HTMLElement; display: HTMLElement; key: HTMLButtonElement }
export type Wait = (ms: number) => Promise<void>;

/** Lay a receipt on the counter without printing it, for example for people who prefer no movement. */
export function put(counter: Counter, record: ReceiptRecord, words: { lang: string }): HTMLElement {
  const holder = document.createElement('div');
  holder.className = 'sheet';
  holder.innerHTML = paper(record, words, markup).html;
  counter.feed.append(holder);
  // The whole paper should be seen between the machine and the top of the page. Small print has a limit, though.
  const room = counter.feed.clientHeight;
  const least = Number.parseFloat(getComputedStyle(counter.stage).getPropertyValue('--least')) || 0.8;
  holder.style.setProperty('--fit', String(Math.max(least, Math.min(1, room / holder.offsetHeight))));
  return holder;
}

export async function print(counter: Counter, record: ReceiptRecord, words: { lang: string; time(ms: number): string }, wait: Wait, review?: string): Promise<HTMLElement> {
  const holder = put(counter, record, words);
  const feed = (distance: number) => holder.style.setProperty('--out', `${distance}px`);
  const work = async (text: string, ms: number) => {
    const steps = Math.ceil(ms / 100);
    for (let step = 0; step <= steps; step++) {
      counter.display.textContent = `${text}  ${words.time(step * 100)}`;
      await wait(100);
    }
  };
  const lines = [...holder.querySelector('.receipt-paper')!.children];
  const jobs = [...(record.reviews ?? []).map(() => ({ text: review ?? '', ms: 1800 })), ...record.checks.map(check => ({ text: check.command, ms: check.durationMs ?? 0 }))];
  holder.classList.add('printing');
  for (const line of lines) {
    if (line.classList.contains('receipt-item')) { const job = jobs.shift()!; await work(job.text, job.ms); }
    if (line.classList.contains('receipt-double')) counter.display.textContent = '';
    feed(line.getBoundingClientRect().bottom - holder.getBoundingClientRect().top + 10);
    await wait(line.classList.contains('receipt-rule') ? 60 : 95);
  }
  feed(holder.getBoundingClientRect().height);
  await wait(260);
  holder.classList.remove('printing');
  holder.classList.add('stamped');
  await wait(420);
  return holder;
}

/** Tear it off and lay it aside. */
export async function tear(counter: Counter, holder: HTMLElement, place: 'behind' | 'front', wait: Wait): Promise<void> {
  counter.desk.append(holder);
  holder.classList.add('torn');
  await wait(180);
  holder.classList.add(place);
  await wait(560);
}
