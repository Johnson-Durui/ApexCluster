import assert from 'node:assert/strict';
import test from 'node:test';
import { sealOf } from '../receipt/src/record.mjs';
import { slip } from '../receipt/src/slip.mjs';
import { en } from '../receipt/src/words.mjs';
import type { FrozenContract } from '../src/pipeline/contract.js';
import { buildRunReceipt } from '../src/pipeline/receipt.js';
import type { ImplementationState, MilestoneAttempt, MilestoneProof, PipelineReview } from '../src/pipeline/implementation-types.js';

const hash = (digit: string) => digit.repeat(64);
const contract: FrozenContract = {
  version: 1, requirements: [], assumptions: [], sources: [], artifacts: [], sha256: hash('a'),
  acceptance: [
    { id: 'AC-001', requirementIds: ['R-001'], kind: 'command', description: 'One seat, one booking', command: 'node --test tests/booking.test.mjs' },
    { id: 'AC-002', requirementIds: ['R-001'], kind: 'ui', description: 'The calendar shows who booked' },
    { id: 'AC-003', requirementIds: ['R-001'], kind: 'manual', description: 'It feels quick on a phone' },
  ],
};
const proof = (checkId: string, ok = true): MilestoneProof => ({ checkId, ref: `blobs/${checkId}.json`, hash: hash('b'), snapshotId: 's', fingerprint: hash('c'), ok });
const review = (author: string, reviewer: string, outcome: PipelineReview['outcome'] = 'passed') =>
  ({ authorFamily: author, reviewerFamily: reviewer, outcome }) as PipelineReview;
const attempt = (number: number, given: PipelineReview, changes: { created?: string[]; modified?: string[]; deleted?: string[] } = {}): MilestoneAttempt =>
  ({ number, authorTaskId: 't', review: given, candidate: { changes: { created: [], modified: [], deleted: [], ...changes } } }) as unknown as MilestoneAttempt;

function finished(checks: MilestoneProof[]): ImplementationState {
  const milestone = (id: string, title: string) => ({ id, title, owner: 'sol', acceptanceIds: [], dependsOn: [], paths: [], checks: [] });
  return {
    version: 1, round: 1, rootTaskId: 'root', planHash: hash('d'),
    proposals: [{ plan: { version: 1, contractHash: hash('a'), milestones: [milestone('M-API', 'Booking API'), milestone('M-UI', 'Calendar page')] }, hash: hash('d'), ref: 'plan', reviewTaskId: 'r', review: review('anthropic', 'openai') }],
    milestones: [
      { id: 'M-API', status: 'complete', attempts: [attempt(1, review('openai', 'anthropic', 'failed')), attempt(2, review('openai', 'anthropic'), { created: ['src/api.mjs'], modified: ['package.json'] })] },
      { id: 'M-UI', status: 'complete', attempts: [attempt(1, review('anthropic', 'openai'), { created: ['src/page.mjs'], modified: ['src/api.mjs'] })] },
    ],
    acceptance: { taskId: 'final', checks, manualIds: ['AC-003'] },
  } as unknown as ImplementationState;
}

const sealed = (result: object) => JSON.stringify({ ok: true, command: { argv: ['sh'], timeoutMs: 60_000 }, result: { exitCode: 0, timedOut: false, cancelled: false, durationMs: 812, stdoutRef: 'out', network: 'none', ...result } });
const store: Record<string, string> = { 'blobs/AC-001.json': sealed({}), 'blobs/AC-002.json': sealed({ durationMs: 3_100, stdoutRef: 'shot' }), shot: '',
  out: 'TAP version 13\n# tests 12\n# suites 0\n# pass 12\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 300\n' };
const receipt = (checks: MilestoneProof[], files = store) => buildRunReceipt({ repository: 'reading-room', issuedAt: '2026-12-22T07:04:31.000Z', contract, state: finished(checks), traceHash: hash('e'),
  read: ref => files[ref] ?? assert.fail(`nothing stored at ${ref}`) });

test('a finished run on paper: who wrote, who checked, how often it went back, and every rule with what ran', () => {
  const record = receipt([proof('AC-001'), proof('AC-002')]);
  assert.equal(record.verdict, 'passed');
  assert.deepEqual(record.reviews, [
    { title: 'Booking API', author: 'OpenAI', checker: 'Anthropic', rounds: 2, outcome: 'accepted' },
    { title: 'Calendar page', author: 'Anthropic', checker: 'OpenAI', rounds: 1, outcome: 'accepted' },
  ]);
  assert.deepEqual(record.checks.map(check => [check.command, check.outcome, check.exitCode, check.durationMs, check.tests?.[0]?.passed]),
    [['node --test tests/booking.test.mjs', 'passed', 0, 812, 12], ['The calendar shows who booked', 'passed', 0, 3_100, undefined]]);
  assert.deepEqual(record.code.changed.map(file => `${file.status} ${file.path}`), ['M package.json', 'A src/api.mjs', 'A src/page.mjs']);
  assert.equal(record.code.tree, hash('c'));
  assert.equal(record.seal, sealOf(record));
  const printed = slip(record, en).map(row => Object.values(row).join(' ')).join('\n');
  for (const words of ['written by OpenAI, checked by Anthropic, accepted on attempt 2', 'aaaaaaaaaaaa, before work began', '1 thing only you can check', 'It feels quick on a phone', 'PASSED', 'eeeeeeeeeeee']) assert.ok(printed.includes(words), `${words}\n${printed}`);
});

test('a rule without proof, or with a failed one, never comes out as passed', () => {
  const missing = receipt([proof('AC-001')]);
  assert.deepEqual([missing.verdict, missing.checks[1]?.outcome], ['failed', 'not-run']);
  const failed = receipt([proof('AC-001', false), proof('AC-002')], { ...store, 'blobs/AC-001.json': sealed({ exitCode: 1 }) });
  assert.deepEqual([failed.verdict, failed.checks[0]?.outcome, failed.checks[0]?.exitCode], ['failed', 'failed', 1]);
  const late = receipt([proof('AC-001', false), proof('AC-002')], { ...store, 'blobs/AC-001.json': sealed({ exitCode: null, timedOut: true }) });
  assert.deepEqual([late.verdict, late.checks[0]?.outcome], ['failed', 'timeout']);
});

test('no acceptance, no receipt', () => {
  const state = finished([]);
  delete state.acceptance;
  assert.throws(() => buildRunReceipt({ repository: 'x', issuedAt: '', contract, state, traceHash: '', read: () => '' }), /尚未验收/);
});
