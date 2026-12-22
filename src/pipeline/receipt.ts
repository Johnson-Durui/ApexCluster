/**
 * The receipt of a finished run: the same paper that the command line tool prints, filled from the frozen contract,
 * the reviews and the sealed command records. The program writes it after acceptance; no model has a hand in it.
 */
import { counts } from '../../receipt/src/counts.mjs';
import { FORMAT, judge, sealOf } from '../../receipt/src/record.mjs';
import { plain } from '../../receipt/src/claim.mjs';
import type { ReceiptCheck, ReceiptMark, ReceiptRecord, ReceiptReview, ReceiptTests } from '../receipts/types.js';
import type { FrozenContract } from './contract.js';
import { approvedProposal } from './implementation-evidence.js';
import type { ImplementationState, MilestoneProof } from './implementation-types.js';

/** Vendors by the name they call themselves. The registry of models only knows their short names. */
const VENDORS: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', xai: 'xAI', deepseek: 'DeepSeek', meta: 'Meta' };
const vendor = (family: string) => VENDORS[family.toLowerCase()] ?? family;

interface SealedCommand { command?: { argv: string[]; timeoutMs: number }; result: { exitCode: number | null; timedOut: boolean; cancelled: boolean; durationMs: number; stdoutRef: string } }

export interface RunReceiptInput {
  /** The name on the paper: the folder that was worked on. */
  repository: string;
  issuedAt: string;
  contract: FrozenContract;
  state: ImplementationState;
  traceHash: string;
  /** Stored text by its reference; the store checks it against the hash it was registered with. */
  read: (ref: string) => string;
}

export function buildRunReceipt({ repository, issuedAt, contract, state, traceHash, read }: RunReceiptInput): ReceiptRecord {
  const plan = approvedProposal(state)?.plan;
  if (!plan || !state.acceptance) throw new Error('成品尚未验收，不能开收据');
  const proofs = state.acceptance.checks;
  const attempts = state.milestones.map(milestone => milestone.attempts.at(-1));

  const reviews = plan.milestones.flatMap((milestone): ReceiptReview[] => {
    const progress = state.milestones.find(item => item.id === milestone.id);
    const review = progress?.attempts.at(-1)?.review;
    return progress && review ? [{ title: milestone.title, author: vendor(review.authorFamily), checker: vendor(review.reviewerFamily),
      rounds: progress.attempts.length, outcome: progress.status === 'complete' && review.outcome === 'passed' ? 'accepted' : 'returned' }] : [];
  });

  const checks = contract.acceptance.filter(rule => rule.kind !== 'manual').map((rule): ReceiptCheck => {
    const name = { command: rule.command ?? rule.description, script: rule.kind === 'command' ? `${rule.id} ${rule.description}` : `${rule.id}, browser`, shell: rule.kind === 'command' };
    const proof = proofs.find(item => item.checkId === rule.id);
    return proof ? { ...name, ...outcome(proof, read) } : { ...name, outcome: 'not-run' };
  });

  const byHand = contract.acceptance.filter(rule => rule.kind === 'manual').map(rule => rule.description);
  const marks: ReceiptMark[] = byHand.length ? [{ level: 'note', kind: 'by-hand', items: byHand }] : [];
  const last = proofs.at(-1) ?? attempts.at(-1)?.checks?.at(-1);
  if (!last) throw new Error('没有任何命令回执，不能开收据');

  const record: ReceiptRecord = {
    format: FORMAT as ReceiptRecord['format'], tool: 'apexcluster-workbench', issuedAt,
    code: { repository, tree: last.fingerprint, changed: changes(state), submodules: [], links: [], broughtIn: [], movedOn: [] },
    people: { author: null, checker: null },
    machine: { name: 'Docker (network: none)' },
    run: { contract: contract.sha256, trace: traceHash },
    claim: null, setup: [], reviews, checks, marks, accepted: false, verdict: 'unfinished',
  };
  record.verdict = judge(record);
  record.seal = sealOf(record);
  return record;
}

function outcome(proof: MilestoneProof, read: (ref: string) => string): Pick<ReceiptCheck, 'outcome' | 'exitCode' | 'durationMs' | 'timeoutMs' | 'tests' | 'output'> {
  const text = read(proof.ref);
  const { command, result } = JSON.parse(text) as SealedCommand;
  const found = counts(plain(read(result.stdoutRef))) as ReceiptTests[];
  return {
    outcome: result.timedOut ? 'timeout' : result.cancelled ? 'interrupted' : proof.ok ? 'passed' : 'failed',
    exitCode: result.exitCode, durationMs: result.durationMs, ...(command ? { timeoutMs: command.timeoutMs } : {}),
    ...(found.length ? { tests: found } : {}), output: { file: proof.ref, bytes: Buffer.byteLength(text), sha256: proof.hash, cut: false },
  };
}

/** Every file that an accepted piece of work touched, once. */
function changes(state: ImplementationState): ReceiptRecord['code']['changed'] {
  const files = new Map<string, string>();
  for (const { attempts, status } of state.milestones) {
    const change = status === 'complete' ? attempts.at(-1)?.candidate?.changes : undefined;
    for (const path of change?.created ?? []) files.set(path, 'A');
    for (const path of change?.modified ?? []) if (files.get(path) !== 'A') files.set(path, 'M');
    for (const path of change?.deleted ?? []) files.set(path, 'D');
  }
  return [...files].map(([path, status]) => ({ status, path })).sort((a, b) => a.path.localeCompare(b.path));
}
