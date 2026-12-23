// One layout for every form of the receipt. The terminal, the printable page and the workbench draw these rows
// and nothing else, so the three always say the same. No imports from node: this also runs in the browser.

export const oneLine = text => String(text).replace(/\s+/g, ' ').trim();
/** A thermal printer has no emoji. Digits, letters and signs stay. */
const noPictures = text => text.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, char => /[\u0000-\u00ff]/.test(char) ? char : '').replace(/\s+/g, ' ').trim();
export const cutTo = (text, length) => [...text].length > length ? `${[...text].slice(0, length - 1).join('')}…` : text;
/** Shorten a text to a number of columns; a Chinese character takes two. */
const within = (text, columns) => {
  let used = 0;
  const end = [...text].findIndex(char => (used += char > '\u2e7f' ? 2 : 1) > columns);
  return end < 0 ? text : `${[...text].slice(0, end - 1).join('').trimEnd()}…`;
};
const pair = (left, right, more) => ({ type: 'pair', left, right: String(right), ...more });

/** 2026-12-22T15:04:31+08:00 to 2026-12-22 15:04:31 +08:00: the time of the place where it was printed. */
const when = iso => iso.replace('T', ' ').replace(/(Z|[+-]\d\d:\d\d)$/, ' $1');

export function head(record, w) {
  const { code, people, machine, run } = record;
  return [
    { type: 'title', text: w.title },
    { type: 'center', text: oneLine(code.repository), strong: true },
    { type: 'center', text: when(record.issuedAt) },
    ...(machine ? [{ type: 'center', text: machine.name }] : []),
    { type: 'rule' },
    pair(w.code, code.tree.slice(0, 12)),
    ...(code.branch ? [pair(w.branch, oneLine(code.branch))] : []),
    ...(code.folder ? [pair(w.inFolder, oneLine(code.folder))] : []),
    ...(run ? [pair(w.agreed, w.before(run.contract.slice(0, 12)))] : []),
    pair(w.change, code.changed.length ? `${w.files(code.changed.length)}${code.added === undefined ? '' : `  +${code.added}  -${code.removed}`}` : w.unchanged),
    ...(code.base === undefined ? [] : [pair(w.since, code.base ? oneLine(`${code.base.slice(0, 7)} ${within(oneLine(code.baseSubject ?? ''), 28)}`) : w.nothing)]),
    ...(people.author ? [pair(w.author, oneLine(people.author)), pair(w.checker, people.checker ? oneLine(people.checker) : w.program)] : []),
    { type: 'rule' },
  ];
}

const TONE = { passed: 'good', accepted: 'good', 'not-run': 'faint' };

export function item(check, w, setup = false) {
  const { outcome } = check;
  const ran = !['not-started', 'not-run'].includes(outcome);
  const under = [];
  if (check.script) under.push({ type: 'under', text: oneLine(check.script), tone: 'faint' });
  for (const found of check.tests ?? []) under.push({ type: 'under', text: w.tests(found) });
  if (outcome === 'failed' && check.exitCode !== null) under.push({ type: 'under', text: w.exit(check.exitCode) });
  if (outcome === 'timeout') under.push({ type: 'under', text: w.limit(w.time(check.timeoutMs)) });
  if (outcome === 'not-started') under.push({ type: 'under', text: w.notFound });
  if (outcome !== 'passed' && check.reasons) {
    for (const line of check.reasons.lines) under.push({ type: 'quote', text: cutTo(oneLine(line), 120) });
    if (check.reasons.more) under.push({ type: 'quote', text: w.more(check.reasons.more) });
  }
  return [
    { type: 'item', name: oneLine(check.command), time: ran ? w.time(check.durationMs) : '', result: setup && outcome === 'passed' ? w.installed : w.outcome[outcome], tone: TONE[outcome] ?? 'bad' },
    ...under,
  ];
}

/** One model's work, looked at by another: who wrote it, who checked it, and how many times it went back. */
const review = ({ title, author, checker, rounds, outcome }, w) => [
  { type: 'item', name: oneLine(title), time: '', result: w.outcome[outcome], tone: TONE[outcome] ?? 'bad' },
  { type: 'under', text: w.hands({ author: oneLine(author), checker: oneLine(checker), rounds }) },
];

/**
 * What was measured, beside the claim. In tests where they could be counted; a check that failed for another reason
 * is added. Where no tests could be counted it says so: "all passed" next to "214 tests pass" would sound like a yes.
 */
export function measured(record, w) {
  const good = check => ['passed', 'accepted'].includes(check.outcome);
  const found = record.checks.flatMap(check => check.tests ?? []).filter(tests => tests.unit !== 'packages');
  const sum = key => found.reduce((total, tests) => total + tests[key], 0);
  if (!found.length) return w.uncounted(record.checks.filter(good).length, record.checks.filter(check => !good(check)).length);
  const other = record.checks.filter(check => !good(check) && !check.tests?.some(tests => tests.failed)).length;
  // Two checks may run the same tests. Their numbers stand side by side; a sum would count them twice.
  const counted = record.checks.filter(check => check.tests?.some(tests => tests.unit !== 'packages'));
  if (counted.length > 1) return counted.map(check => `${oneLine(check.command)}: ${check.tests.map(w.tests).join(', ')}`).join('; ') + (other ? w.other(other) : '');
  return w.tests({ passed: sum('passed'), failed: sum('failed'), skipped: sum('skipped') }) + (other ? w.other(other) : '');
}

/** A note in words. A receipt from another version, or from anybody, may hold one that is not known here. */
const said = (mark, w) => {
  try { return (Object.hasOwn(w.notes, mark.kind) ? w.notes[mark.kind](mark) : [mark.kind]).map(oneLine); }
  catch { return [oneLine(mark.kind)]; }
};
const notes = (record, w) => record.marks.flatMap(mark => {
  const lines = said(mark, w);
  return [{ type: 'note', text: lines[0], tone: mark.level === 'doubt' ? 'warn' : undefined }, ...lines.slice(1).map(text => ({ type: 'quote', text: cutTo(text, 120) }))];
});

export function end(record, w) {
  const rows = [];
  if (record.marks.length) rows.push({ type: 'rule' }, ...notes(record, w));
  const passed = record.checks.filter(check => ['passed', 'accepted'].includes(check.outcome)).length;
  const bad = record.verdict === 'failed' || record.verdict === 'unfinished';
  rows.push({ type: 'rule', double: true });
  if (record.claim) {
    rows.push(pair(w.said, cutTo(noPictures(oneLine(record.claim)).replace(/[。.]$/, ''), 96)));
    rows.push(pair(w.measured, measured(record, w), { strong: true, tone: bad ? 'bad' : 'good' }));
  } else rows.push(pair(w.checks(record.checks.length), w.tally(passed, record.checks.length - passed), { strong: true }));
  rows.push({ type: 'stamp', text: w.stamp[record.verdict], tone: { passed: 'good', failed: 'bad', doubt: 'warn', unfinished: 'faint' }[record.verdict] });
  rows.push({ type: 'code', text: record.code.tree });
  const small = record.sample ? [w.sample] : record.run ? [w.smallRun, w.evidence(record.run.trace.slice(0, 12))] : [w.small, w.recheck(oneLine(record.tool))];
  rows.push(...small.map(text => ({ type: 'small', text })), { type: 'motto', text: w.motto });
  return rows;
}

export const slip = (record, w) => [
  ...head(record, w),
  ...record.setup.flatMap(check => item(check, w, true)),
  ...(record.reviews?.length ? [...record.reviews.flatMap(work => review(work, w)), { type: 'rule' }] : []),
  ...record.checks.flatMap(check => item(check, w)),
  ...end(record, w),
];

/** What somebody has to know who goes back to work: what ran, how it ended, and the notes. */
export const findings = (record, w) => [
  ...record.setup.filter(check => check.outcome !== 'passed').flatMap(check => item(check, w, true)),
  ...record.checks.flatMap(check => item(check, w)),
  ...notes(record, w),
];

/** The slip while the checks are still running: what has ended, what is running now, and nothing that is not known yet. */
export function soFar(record, w, elapsedMs) {
  const all = [...record.setup.map(check => [check, true]), ...record.checks.map(check => [check, false])];
  const next = all.findIndex(([check]) => check.outcome === 'not-run');
  return [
    ...head(record, w),
    ...all.slice(0, next < 0 ? all.length : next).flatMap(([check, setup]) => item(check, w, setup)),
    ...(next < 0 ? [] : [{ type: 'item', name: oneLine(all[next][0].command), time: w.clock(elapsedMs), result: w.running, tone: 'faint' }]),
  ];
}
