// Receipts of the online demo. Nothing ran for them, and the paper itself says so where a real one names the machine.
import type { ReceiptCheck, ReceiptRecord } from '../../../src/receipts/types';
import { registerText, TEST_FAIL, TEST_PASS } from './content';
import { sha256Hex } from './sha256';

const MACHINE = '在线演示：预设数据，没有真的运行';
const FILES: [status: string, path: string][] = [['A', 'index.html'], ['A', 'package.json'], ['A', 'src/app.js'], ['A', 'src/roomdesk-core.mjs'], ['A', 'src/styles.css'], ['A', 'tests/roomdesk-core-test.mjs']];
const tree = (what: string) => sha256Hex(what).slice(0, 40);
const tests = (failed = TEST_FAIL) => [{ runner: 'node:test', total: TEST_PASS + TEST_FAIL, passed: TEST_PASS + TEST_FAIL - failed, failed, skipped: 0 }];

export const DEMO_CHECKS = ['npm test'];

const paper = (more: Partial<ReceiptRecord> & Pick<ReceiptRecord, 'issuedAt' | 'checks' | 'verdict'>): ReceiptRecord => ({
  format: 'apexcluster-receipt/1', tool: 'apexcluster-demo',
  code: { repository: 'roomdesk', branch: 'main', tree: tree(more.verdict), changed: FILES.map(([status, path]) => ({ status, path })), submodules: [], links: [], broughtIn: [], movedOn: [] },
  people: { author: null, checker: null }, machine: { name: MACHINE }, claim: null, setup: [], marks: [], accepted: false, ...more,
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
const failed: ReceiptCheck = { ...passed, outcome: 'failed', exitCode: 1, tests: tests(1), reasons: { lines: ['半开区间：首尾相接不算重叠，有交集才算'], more: 0 } };

export const folderReceipt = (issuedAt: string, verdict: 'passed' | 'failed', claim: string | null = null, author: string | null = null): ReceiptRecord =>
  paper({ issuedAt, verdict, claim, people: { author, checker: null }, checks: [verdict === 'passed' ? passed : failed] });
export const printing = (issuedAt: string): ReceiptRecord => paper({ issuedAt, verdict: 'unfinished', checks: [{ command: 'npm test', outcome: 'not-run' }] });
