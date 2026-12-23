// The story on the front page: one change, two receipts. Every line of it is written; the papers say so themselves.
import type { ReceiptRecord } from '../../../src/receipts/types';

export interface Chapter {
  /** What the agent says before it is asked for the receipt. */
  claim: string;
  /** Another vendor's model reads the change first. */
  review?: string;
  receipt: ReceiptRecord;
}

const local = (date: Date): string => {
  const two = (value: number) => String(Math.floor(Math.abs(value))).padStart(2, '0');
  const east = -date.getTimezoneOffset();
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}${east < 0 ? '-' : '+'}${two(east / 60)}:${two(east % 60)}`;
};

const WORDS = {
  zh: {
    author: '甲厂的模型', checker: '乙厂的模型', reviewing: '乙厂的模型在看改动', title: '改订会议室时间',
    claims: ['改好了，30 项测试全部通过。', '修好了，32 项测试全部通过。'],
    broken: ['首尾相接的两场会，不算冲突', '改了时间，原来的时段要放出来'],
  },
  en: {
    author: "vendor A's model", checker: "vendor B's model", reviewing: 'Vendor B reads the change', title: 'Move a booking',
    claims: ['Done. All 30 tests pass.', 'Fixed. All 32 tests pass.'],
    broken: ['back-to-back bookings do not clash', 'moving a booking frees the old slot'],
  },
};

export function tale(lang: 'zh' | 'en'): Chapter[] {
  const w = WORDS[lang];
  const changed = ['src/booking.ts', 'src/calendar.ts', 'src/rooms.ts', 'tests/moving.test.ts', 'tests/slots.test.ts'].map(path => ({ status: 'M', path }));
  const receipt = (more: Pick<ReceiptRecord, 'claim' | 'checks' | 'verdict'> & Partial<ReceiptRecord>, tree: string, files: number, added: number, removed: number): ReceiptRecord => ({
    format: 'apexcluster-receipt/1', tool: 'story', sample: true, issuedAt: local(new Date()),
    code: { repository: 'roomdesk', tree, changed: changed.slice(0, files), added, removed, submodules: [], links: [], broughtIn: [], movedOn: [] },
    people: { author: null, checker: null }, setup: [], marks: [], accepted: false, ...more,
  });
  const tests = (passed: number, failed: number) => [{ runner: 'node:test', total: passed + failed, passed, failed, skipped: 0 }];
  return [
    {
      claim: w.claims[0],
      receipt: receipt({
        claim: w.claims[0], verdict: 'failed', people: { author: w.author, checker: null },
        checks: [
          { command: 'npm test', outcome: 'failed', exitCode: null, durationMs: 1900, tests: tests(28, 2), reasons: { lines: w.broken, more: 0 } },
          { command: 'npm run typecheck', outcome: 'failed', exitCode: null, durationMs: 1300, reasons: { lines: ["src/rooms.ts(8,3): Cannot find name 'floor'."], more: 0 } },
          { command: 'npm run build', outcome: 'passed', exitCode: 0, durationMs: 1100 },
        ],
      }, '91c4e07ab25f6d3088ce1b7a40f2d95e63ab7c18', 3, 42, 7),
    },
    {
      claim: w.claims[1], review: w.reviewing,
      receipt: receipt({
        claim: w.claims[1], verdict: 'passed',
        reviews: [{ title: w.title, author: w.author, checker: w.checker, rounds: 2, outcome: 'accepted' }],
        checks: [
          { command: 'npm test', outcome: 'passed', exitCode: 0, durationMs: 1700, tests: tests(32, 0) },
          { command: 'npm run typecheck', outcome: 'passed', exitCode: 0, durationMs: 1200 },
          { command: 'npm run build', outcome: 'passed', exitCode: 0, durationMs: 1100 },
        ],
      }, '3fd60b8e1c7295a4406be2d18c9f7a5230e41db6', 5, 71, 9),
    },
  ];
}
