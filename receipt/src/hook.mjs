// For coding agents. Claude Code and Codex CLI both run a "Stop" hook when the agent wants to end its turn: they send
// JSON on stdin and read JSON from stdout. {"decision":"block","reason":…} sends the agent back to work with a reason.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { open, snapshot, treeOf } from './freeze.mjs';
import { git, Problem } from './git.mjs';
import { make } from './make.mjs';
import { drawer, load, put } from './record.mjs';
import { plain } from './run.mjs';
import { slip } from './slip.mjs';
import { Printer } from './terminal.mjs';
import { tmpdir } from 'node:os';

/** After this many returns in one session the agent may stop anyway: the person decides, not a loop. */
const RETURNS = 3;

const read = async stream => { let text = ''; for await (const chunk of stream.setEncoding('utf8')) text += chunk; return text; };

/** The sentence in which the agent says that it is done, word for word. */
export function claimIn(message) {
  const sentences = plain(message ?? '').replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^[ \t]*(?:[#>*-]+|\d+\.)[ \t]+/gm, '').replace(/[*_`]{1,3}(?=\S)|(?<=\S)[*_`]{1,3}/g, '')
    .split(/(?<=[。！？!?])|(?<=\.)\s+|\n+/).map(item => item.trim()).filter(Boolean);
  const counted = /\d[^.。]{0,40}\b(?:tests?|checks?|specs?)\b[^.。]{0,40}\bpass|\ball\b[^.。]{0,40}\b(?:tests?|checks?)\b|\btests?\b[^.。]{0,20}\bpass|(?:测试|检查|用例)[^。]{0,20}(?:通过|全过|成功|绿)|全部通过|\d+\s*项[^。]{0,8}(?:通过|全过)/i;
  const done = /\b(?:done|complete[d]?|finished|fixed|implemented|works|ready)\b|完成|做完|修好|搞定|可以合并|没有问题/i;
  return sentences.find(item => counted.test(item)) ?? sentences.find(item => done.test(item)) ?? null;
}

export async function hook(options, w) {
  const answer = value => { if (value) process.stdout.write(`${JSON.stringify(value)}\n`); return 0; };
  let input;
  try { input = JSON.parse(await read(process.stdin)); } catch { return answer({ systemMessage: w.hook.noInput }); }
  if (input.hook_event_name !== 'Stop' || input.permission_mode === 'plan') return 0;
  // It has only paused: helpers of its own are still at work, and it will stop again when they are done.
  if (input.background_tasks?.some(task => /^(subagent|workflow|teammate)$/.test(task.type) && !/^(completed|failed|stopped|killed)$/.test(task.status))) return 0;

  const work = mkdtempSync(path.join(tmpdir(), 'receipt-hook-'));
  try {
    const cwd = input.cwd && existsSync(input.cwd) ? input.cwd : options.cwd;
    const repo = open(cwd);
    const folder = path.join(repo.top, '.receipt');
    const notebook = path.join(folder, 'hook.json');
    let seen = {};
    try { seen = JSON.parse(readFileSync(notebook, 'utf8')); } catch { /* the first time */ }
    const session = seen.session === input.session_id ? seen : { session: input.session_id, returns: 0 };
    const { tree } = snapshot(repo, work, options.maxFile);
    if (session.tree === tree) return 0; // already answered for exactly this code
    if (untouched(repo, tree, input.transcript_path)) return 0;

    const { record, out } = await make({ ...options, cwd, out: folder, claim: options.claim ?? claimIn(input.last_assistant_message) }, w, new Printer({ write() {} }));
    const back = record.verdict !== 'passed' && session.returns < RETURNS;
    if (!existsSync(folder)) drawer(folder);
    put(notebook, JSON.stringify({ ...session, tree: record.code.tree, returns: session.returns + (back ? 1 : 0) }));
    const file = path.relative(cwd, path.join(out, 'receipt.html'));
    if (record.verdict === 'passed') return answer({ systemMessage: w.hook.passed(record.checks.length, file) });
    if (!back) return answer({ systemMessage: w.hook.enough(RETURNS, w.stamp[record.verdict], file) });
    const lines = [];
    await new Printer({ write: text => lines.push(text) }).rows(slip(record, w));
    return answer({ decision: 'block', reason: `${w.hook[record.verdict === 'doubt' ? 'doubt' : 'failed']}\n\n${lines.join('')}\n${w.hook.logs(path.relative(cwd, out))}` });
  } catch (error) {
    // Without a receipt the agent may stop, but nobody should believe there is one.
    const why = error instanceof Problem ? w.problems[error.code]?.(error.detail) ?? error.message : error.message;
    if (error.code === 'not-a-repository') return 0;
    return answer({ systemMessage: w.hook.none(why) });
  } finally { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

/** A conversation that changed no code needs no receipt: the folder is as committed, and the commit is older than the session. */
function untouched(repo, tree, transcript) {
  if (!repo.commit || treeOf(repo, repo.commit) !== tree) return false;
  try {
    const began = statSync(transcript).birthtimeMs;
    return Number(git(['log', '-1', '--format=%ct'], { cwd: repo.top })) * 1000 < began;
  } catch { return false; }
}
