// Receipts of the online demo. Nothing ran for them, and the papers say so themselves (`sample`).
import type { ReceiptCheck, ReceiptRecord } from '../../../src/receipts/types';
import { CHANGES } from './change';
import { registerText, TEST_FAIL, TEST_PASS } from './content';
import { sha256Hex } from './sha256';

const FILES: [status: string, path: string][] = [['A', 'index.html'], ['A', 'package.json'], ['A', 'src/app.js'], ['A', 'src/roomdesk-core.mjs'], ['A', 'src/styles.css'], ['A', 'tests/roomdesk-core-test.mjs']];
const tree = (what: string) => sha256Hex(what).slice(0, 40);
const tests = (failed = TEST_FAIL) => [{ runner: 'node:test', total: TEST_PASS + TEST_FAIL, passed: TEST_PASS + TEST_FAIL - failed, failed, skipped: 0 }];

export const DEMO_CHECKS = ['npm test'];

const paper = (more: Partial<ReceiptRecord> & Pick<ReceiptRecord, 'issuedAt' | 'checks' | 'verdict'>): ReceiptRecord => ({
  format: 'apexcluster-receipt/1', tool: 'apexcluster-demo',
  code: { repository: 'roomdesk', branch: 'main', tree: tree(more.verdict), changed: FILES.map(([status, path]) => ({ status, path })), submodules: [], links: [], broughtIn: [], movedOn: [] },
  sample: true, people: { author: null, checker: null }, claim: null, setup: [], marks: [], accepted: false, ...more,
});

/** The receipt of the finished sample run: who wrote each part, who checked it, and what was run at the end. */
export const runReceipt = (issuedAt: string): ReceiptRecord => paper({
  issuedAt, verdict: 'passed',
  run: { contract: sha256Hex('contract'), trace: sha256Hex('trace') },
  code: { ...paper({ issuedAt, checks: [], verdict: 'passed' }).code, branch: undefined },
  reviews: [
    { title: '预约核心逻辑和测试', author: 'OpenAI', checker: 'Anthropic', rounds: 1, outcome: 'accepted' },
    { title: '网页界面', author: 'Anthropic', checker: 'OpenAI', rounds: 1, outcome: 'accepted' },
  ],
  checks: [
    { command: 'npm test', script: 'CHECK-API', outcome: 'passed', exitCode: 0, durationMs: 312, tests: tests() },
    { command: '页面在子路径下能打开，手机宽度不横向滚动', script: 'CHECK-UI, browser', outcome: 'passed', exitCode: 0, durationMs: 4180 },
  ],
});
registerText('receipt', 'RECEIPT.json', `${JSON.stringify(runReceipt('2026-12-22T15:04:31+08:00'), null, 2)}\n`, 'file', 'blobs/RECEIPT.json');

export const passed: ReceiptCheck = { command: 'npm test', script: 'node --test "tests/*-test.mjs"', outcome: 'passed', exitCode: 0, durationMs: 312, tests: tests() };
// What `npm test` really says when overlaps() compares with <= : meetings that only touch count as a clash (run on 2026-12-23).
const failed: ReceiptCheck = { ...passed, outcome: 'failed', exitCode: 1, tests: tests(5), reasons: { lines: ['半开区间：首尾相接不算重叠，有交集才算', '同一会议室同一天时段重叠即冲突，相邻时段不冲突', '新增有冲突的预约被拒绝，返回冲突与建议，原数组不变'], more: 2 } };
const inFolder = (verdict: string): ReceiptRecord['code'] => ({ repository: 'roomdesk', branch: 'main', tree: tree(`folder-${verdict}`), changed: CHANGES.map(({ status, path }) => ({ status, path })), submodules: [], links: [], broughtIn: [], movedOn: [] });

export const folderReceipt = (issuedAt: string, verdict: 'passed' | 'failed', claim: string | null = null, author: string | null = null): ReceiptRecord =>
  paper({ issuedAt, verdict, claim, code: inFolder(verdict), people: { author, checker: null }, checks: [verdict === 'passed' ? passed : failed] });
export const printing = (issuedAt: string): ReceiptRecord => paper({ issuedAt, verdict: 'unfinished', code: inFolder('passed'), checks: [{ command: 'npm test', outcome: 'not-run' }] });
