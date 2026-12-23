/** The receipt as data (receipt/src/record.mjs writes it, receipt/src/slip.mjs lays it out). */
export type Outcome = 'passed' | 'failed' | 'timeout' | 'not-started' | 'not-run' | 'interrupted' | 'accepted' | 'returned';
export type Verdict = 'passed' | 'failed' | 'doubt' | 'unfinished';

export interface ReceiptTests { runner: string; total: number; passed: number; failed: number; skipped: number; unit?: string; reused?: number }

export interface ReceiptCheck {
  command: string;
  folder?: string;
  /** What stands behind the command, printed below it: the package script, or the acceptance rule. */
  script?: string;
  shell?: boolean;
  outcome: Outcome;
  exitCode?: number | null;
  signal?: string | null;
  durationMs?: number;
  timeoutMs?: number;
  output?: { file: string; bytes: number; sha256: string; cut: boolean; tail?: string[] };
  tests?: ReceiptTests[];
  reasons?: { lines: string[]; more: number };
  changed?: string[];
}

export interface ReceiptMark { level: 'doubt' | 'note'; kind: string; [detail: string]: unknown }

/** Work of one model, looked at by a model of another vendor. */
export interface ReceiptReview { title: string; author: string; checker: string; rounds: number; outcome: Outcome }

export interface ReceiptRecord {
  format: 'apexcluster-receipt/1';
  tool: string;
  issuedAt: string;
  code: {
    repository: string;
    folder?: string;
    branch?: string | null;
    commit?: string | null;
    /** The commit from which the change is counted, and its first line. */
    base?: string | null;
    baseSubject?: string | null;
    tree: string;
    changed: { status: string; path: string; oldPath?: string; mode?: string; blob?: string }[];
    added?: number;
    removed?: number;
    submodules: unknown[];
    links: unknown[];
    broughtIn: { path: string; how: string }[];
    movedOn: string[];
  };
  people: { author: string | null; checker: string | null };
  machine?: { name: string; run?: string; secretsRemoved?: number; letThrough?: string[] };
  /** Only for a finished run of the workbench: what was agreed before work began, and where the proof is. */
  run?: { contract: string; trace: string };
  /** A written example for demonstrations. The paper says so where a real one says what it proves. */
  sample?: true;
  claim: string | null;
  setup: ReceiptCheck[];
  reviews?: ReceiptReview[];
  checks: ReceiptCheck[];
  marks: ReceiptMark[];
  accepted: boolean;
  verdict: Verdict;
  seal?: string;
}

/** One line in the pile of earlier receipts. */
export interface ReceiptEntry {
  id: string;
  /** Where it was printed: here in the workbench, or by the command line tool (a hook, a terminal). */
  source: 'workbench' | 'terminal';
  state: 'running' | 'done' | 'none';
  startedAt: string;
  verdict?: Verdict;
  tree?: string;
  checks: string[];
  /** Why there is no receipt, in the words of the tool. */
  problem?: string;
}

export interface ReceiptOverview {
  /** Set when no receipt can be made here: the code of the tool's problem (words.mjs) and its detail. */
  problem?: { code: string; detail: string };
  /** The checks this project names itself, and how its dependencies are installed. */
  checks: string[];
  setup: string | null;
  receipts: ReceiptEntry[];
}
