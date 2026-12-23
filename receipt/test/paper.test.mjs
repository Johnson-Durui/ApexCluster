// One receipt in three forms: the terminal, the page, the data. They must say the same, stay inside the paper,
// and never let foreign text become anything but text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/page.mjs';
import { bars } from '../src/paper.mjs';
import { FORMAT, judge, sealOf } from '../src/record.mjs';
import { readIn } from '../src/seal.mjs';
import { plain } from '../src/claim.mjs';
import { slip, soFar } from '../src/slip.mjs';
import { COLUMNS, draw, look, paint, width, wrap } from '../src/terminal.mjs';
import { en, zh } from '../src/words.mjs';

const TREE = '7f3a91c2e04b5d6a8f901234567890abcdef1234';
const record = more => ({
  format: FORMAT, tool: 'apexcluster-receipt 3.0.0', issuedAt: '2026-12-22T15:04:31+08:00',
  code: { repository: 'reading-room', folder: 'web', branch: 'fix/double-booking', commit: 'a'.repeat(40), base: 'a'.repeat(40), tree: TREE, changed: [{ status: 'M', path: 'a' }], added: 214, removed: 37, submodules: [], links: [], broughtIn: [], movedOn: [] },
  people: { author: 'Claude Code', checker: null }, machine: { name: 'Windows 11 x64, Node 24.14.0', secretsRemoved: 1, letThrough: [] },
  claim: 'All 214 tests pass. Ready to merge.',
  setup: [{ command: 'npm ci', outcome: 'passed', exitCode: 0, durationMs: 12_400 }],
  checks: [
    { command: 'npm test', script: 'node --test', outcome: 'failed', exitCode: 1, durationMs: 8120, tests: [{ runner: 'node:test', total: 214, passed: 211, failed: 3, skipped: 0 }], reasons: { lines: ['two people cannot book the same seat'], more: 2 } },
    { command: 'npm run a-very-long-script-name-that-needs-more-than-one-line -- --with "some arguments"', outcome: 'timeout', exitCode: null, durationMs: 600_000, timeoutMs: 600_000 },
    { command: 'missing', outcome: 'not-started', exitCode: null, durationMs: 1 }, { command: 'later', outcome: 'not-run' },
  ],
  marks: [
    { level: 'doubt', kind: 'tests-gone', path: 'test/a.test.mjs', count: 5, names: ['one', 'two', 'three'], deleted: false }, { level: 'note', kind: 'tests-gone', path: 'b.test.mjs', count: 1, names: ['one'], deleted: false },
    { level: 'doubt', kind: 'newly-skipped', path: 'test/a.test.mjs', line: 88, text: "test.skip('x')" }, { level: 'doubt', kind: 'fewer-assertions', path: 'test/a.test.mjs', before: 12, after: 3 },
    { level: 'doubt', kind: 'script-edited', path: 'package.json', name: 'test', before: 'vitest run', after: 'echo ok' }, { level: 'doubt', kind: 'exit-masked', name: 'test', text: 'vitest || true' },
    { level: 'doubt', kind: 'no-tests', command: 'npm test' }, { level: 'doubt', kind: 'green-with-failures', command: 'npm test', count: 2 },
    { level: 'doubt', kind: 'tests-gone', path: 'edge.test.js', to: 'edge.test.js.off', count: 2, names: ['one', 'two'], deleted: false }, { level: 'doubt', kind: 'tests-gone', path: 'FooTest.java', count: 0, names: [], deleted: true },
    { level: 'doubt', kind: 'other-number', said: 30, passed: 4 }, { level: 'doubt', kind: 'check-edited', path: 'scripts/check.js', command: 'npm test' }, { level: 'note', kind: 'check-edited', path: 'Makefile', command: 'make test' }, { level: 'note', kind: 'not-compared', commit: '4c85503' },
    ...['tests-edited', 'snapshots-edited', 'rules-edited', 'moved-on', 'tests-moved', 'test-files-gone', 'tests-ignored', 'from-index'].map(kind => ({ level: 'note', kind, paths: ['a', 'b', 'c', 'd', 'e'] })), { level: 'note', kind: 'reused', command: 'go test', count: 2 },
    { level: 'note', kind: 'rewrote', command: 'npm run lint', paths: ['a.txt'] }, { level: 'note', kind: 'submodule', path: 'vendor/lib' }, { level: 'note', kind: 'link', path: 'x', target: '../y' },
    { level: 'note', kind: 'brought', how: 'copied', paths: ['.env'] }, { level: 'note', kind: 'environment', names: ['KEY'] }, { level: 'note', kind: 'accepted' },
  ],
  accepted: false, verdict: 'failed', ...more,
});
const squash = text => text.replace(/\s+/g, '');
const textOf = html => html.match(/<article[\s\S]*<\/article>/)[0].replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code));

/** The receipt of a run in the workbench: other hands wrote and checked, and the standard was fixed before work began. */
const run = record({
  run: { contract: '3f2a91'.padEnd(64, '0'), trace: '77aa01'.padEnd(64, '0') }, claim: null, people: { author: null, checker: null }, setup: [],
  code: { ...record().code, folder: '', added: undefined, removed: undefined },
  reviews: [{ title: 'Booking API', author: 'OpenAI', checker: 'Anthropic', rounds: 2, outcome: 'accepted' }, { title: 'Calendar page', author: 'Anthropic', checker: 'OpenAI', rounds: 1, outcome: 'accepted' }],
  checks: [{ command: 'npm test', script: 'AC-001', outcome: 'passed', exitCode: 0, durationMs: 8120 }], marks: [{ level: 'note', kind: 'by-hand', items: ['It feels quick on a phone'] }], verdict: 'passed',
});

test('terminal and page carry the same words in the same order, in both languages', () => {
  for (const w of [en, zh]) for (const one of [record(), run]) {
    const rows = slip(one, w);
    const words = rows.flatMap(row => [row.name, row.left, row.text, row.time, row.right, row.result].filter(Boolean)).map(squash);
    assert.equal(squash(textOf(page(one, w))), words.join(''));
    const lines = rows.flatMap(draw).map(line => paint(line, 'none'));
    const printed = squash(lines.join('')).replace(/\.{3,}|[-=]{10,}|\+-+\+/g, '');
    for (const word of words) assert.ok(printed.includes(word.replace(/\.{3,}/g, '')), `${word} is missing in\n${lines.join('\n')}`);
  }
});

test('a written example says so on the paper, in the place where a real receipt says what it proves', () => {
  for (const w of [en, zh]) {
    const small = slip(record({ sample: true }), w).filter(row => row.type === 'small').map(row => row.text);
    assert.deepEqual(small, [w.sample]);
    assert.ok(slip(record(), w).every(row => row.text !== w.sample));
  }
});

test('the page and the file give the same receipt back, and nothing else is one', () => {
  const one = record({ claim: 'All </script> tests pass \u001b[31m' });
  one.seal = sealOf(one);
  for (const text of [JSON.stringify(one), page(one, en)]) {
    const { raw, record: shown } = readIn(text);
    assert.equal(sealOf(raw), one.seal);
    assert.equal(shown.claim, 'All </script> tests pass ');
  }
  for (const text of ['', '{}', '[]', 'null', '<html></html>', '{"format":"apexcluster-receipt/1"}']) assert.equal(readIn(text), null, text);
  // Put together wrongly, by accident or on purpose: no receipt, and no crash.
  const broken = [{ issuedAt: 'x' }, { issuedAt: 5 }, { verdict: 'fine' }, { checks: [] }, { checks: [null] }, { checks: [{ command: 5, outcome: {} }] }, { marks: null }, { setup: 'npm ci' }, { people: null }, { code: { tree: TREE } }, { code: { ...record().code, tree: '<b>' } }];
  for (const more of broken) assert.equal(readIn(JSON.stringify(record(more))), null, JSON.stringify(more));
  assert.ok(readIn(JSON.stringify(record({ marks: [{ level: 'note', kind: 'tests-edited' }, { level: 'note', kind: 'constructor' }, { level: 'note', kind: 'from a later version' }] }))), 'a note that is not known here is shown by its name');
});

test('no line is wider than the paper, whatever comes in', () => {
  const odd = ['x'.repeat(300), '很长的中文名字'.repeat(20), 'a b '.repeat(60), '混合 mixed 文字 with，标点。'.repeat(9), 'e\u0301'.repeat(80), 'node --test "tests/两个人不能订同一个座位.test.mjs"'];
  for (const w of [en, zh]) for (const text of odd) {
    const rows = slip(record({ claim: text, checks: [{ command: text, script: text, outcome: 'failed', exitCode: 1, durationMs: 3_600_000, reasons: { lines: [text], more: 0 } }], marks: [{ level: 'doubt', kind: 'exit-masked', text }], people: { author: text } }), w);
    for (const line of rows.flatMap(draw)) assert.ok(width(line[0]) <= COLUMNS, `${width(line[0])}: ${line[0]}`);
  }
});

test('a run in the workbench: who wrote, who checked, what was agreed before', () => {
  const said = slip(run, en).map(row => [row.left ?? row.name, row.right ?? row.result, row.text].filter(Boolean).join(' | '));
  for (const line of ['Agreed on | 3f2a91000000, before work began', 'Change | 1 file', 'Booking API | accepted', 'written by OpenAI, checked by Anthropic, accepted on attempt 2', 'written by Anthropic, checked by OpenAI',
    '1 thing only you can check', 'It feels quick on a phone', 'Every line has its proof in TRACE.json (77aa01000000)']) assert.ok(said.includes(line), `${line}\n${said.join('\n')}`);
  assert.doesNotMatch(said.join('\n'), /receipt verify|undefined/, 'nothing that is not true for a run');
});

test('while the checks run, the paper shows what has ended and what is running, and no verdict', () => {
  const [first] = record().checks;
  const running = record({ checks: [first, { command: 'npm run build', outcome: 'not-run' }, { command: 'npm run lint', outcome: 'not-run' }], verdict: 'unfinished' });
  const rows = soFar(running, en, 12_900);
  assert.deepEqual(rows.at(-1), { type: 'item', name: 'npm run build', time: '12 s', result: 'running', tone: 'faint' });
  assert.ok(rows.some(row => row.name === 'npm test' && row.result === 'failed'));
  assert.ok(!rows.some(row => row.type === 'stamp' || row.name === 'npm run lint'));
  assert.equal(soFar(record({ setup: [{ command: 'npm ci', outcome: 'not-run' }] }), zh, 61_000).at(-1).time, '1 分 1 秒');
});

test('text wraps like text: no closing mark at the start of a line, words stay whole', () => {
  assert.deepEqual(wrap('检查写得够不够好，它不担保；有人存心造假，它也防不住。', 18), ['检查写得够不够好，', '它不担保；有人存心', '造假，它也防不住。']);
  assert.deepEqual(wrap('检查写得够好，行', 12), ['检查写得够', '好，行']);
  assert.deepEqual(wrap('one two three', 8), ['one two', 'three']);
});

test('both languages know every word, and the notes name what they are about', () => {
  const shape = value => typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, shape(value[key])])) : typeof value;
  assert.deepEqual(shape(zh), shape(en));
  for (const w of [en, zh]) for (const mark of record().marks) {
    const said = w.notes[mark.kind](mark).join(' ');
    assert.doesNotMatch(said, /undefined|null|\[object/, said);
    for (const key of ['path', 'text', 'command']) if (mark[key]) assert.ok(said.includes(mark[key]), said);
  }
});

test('foreign text stays text on the page', () => {
  const evil = '</script><img src=x onerror=alert(1)>"\'&';
  const html = page(record({ claim: evil, code: { ...record().code, repository: evil, branch: evil }, checks: [{ command: evil, outcome: 'failed', exitCode: 1, durationMs: 1, reasons: { lines: [evil], more: 0 } }] }), en);
  assert.doesNotMatch(html, /<img/);
  assert.equal(html.match(/<script/g).length, 2, 'the data and the two buttons');
  assert.equal(html.match(/<\/script>/g).length, 2);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html.replace(/http:\/\/www\.w3\.org\/\d+\/(svg|xhtml)/g, ''), /https?:\/\//, 'the page loads nothing from anywhere');
  assert.deepEqual(JSON.parse(html.match(/id="receipt-data">([\s\S]*?)<\/script>/)[1]).claim, evil);
});

test('escape codes, control and direction characters do not reach the paper', () => {
  assert.equal(plain('a\x1b[31mred\x1b[0m\x1b]0;title\x07b\u202Ec\x00d\r\ne\tf\x9b31mg'), 'aredbcd\ne\tfg');
});

test('a claim is quoted without its pictures, and a claim with numbers never gets a vague yes', () => {
  const said = more => slip(record({ marks: [], ...more }), en).filter(row => row.type === 'pair').slice(-2).map(row => `${row.left}: ${row.right}`);
  assert.deepEqual(said({ claim: '✅ All 214 tests pass! 🎉' }), ['It said: All 214 tests pass!', 'Measured: 211 passed, 3 failed, and 3 other checks did not pass']);
  assert.deepEqual(said({ claim: 'All 214 tests pass', checks: [{ command: 'x', outcome: 'passed', exitCode: 0, durationMs: 1 }] }), ['It said: All 214 tests pass', 'Measured: 1 check passed, no tests counted']);
  // The same tests may run in two checks: their numbers stand side by side and are not added up.
  const twice = ['npm test', 'npm run all'].map(command => ({ command, outcome: 'passed', exitCode: 0, durationMs: 1, tests: [{ runner: 'node:test', total: 3, passed: 3, failed: 0, skipped: 0 }] }));
  assert.deepEqual(said({ claim: 'All 3 tests pass', checks: twice }), ['It said: All 3 tests pass', 'Measured: npm test: 3 passed; npm run all: 3 passed']);
});

test('the verdict: failures weigh more than notes, an interrupted run is no result', () => {
  const ok = { outcome: 'passed' };
  const doubt = [{ level: 'doubt' }];
  assert.equal(judge({ setup: [], checks: [ok], marks: [] }), 'passed');
  assert.equal(judge({ setup: [], checks: [ok], marks: [{ level: 'note' }] }), 'passed');
  assert.equal(judge({ setup: [], checks: [ok], marks: doubt }), 'doubt');
  assert.equal(judge({ setup: [], checks: [ok], marks: doubt, accepted: true }), 'passed');
  for (const outcome of ['failed', 'timeout', 'not-started', 'not-run']) assert.equal(judge({ setup: [], checks: [ok, { outcome }], marks: doubt, accepted: true }), 'failed', outcome);
  assert.equal(judge({ setup: [{ outcome: 'failed' }], checks: [ok], marks: [] }), 'failed');
  assert.equal(judge({ setup: [], checks: [{ outcome: 'interrupted' }, { outcome: 'not-run' }], marks: [] }), 'unfinished');
  assert.equal(judge({ setup: [], reviews: [{ outcome: 'accepted' }], checks: [ok], marks: [] }), 'passed');
  assert.equal(judge({ setup: [], reviews: [{ outcome: 'returned' }], checks: [ok], marks: [] }), 'failed');
});

test('the seal depends on every value and not on their order', () => {
  const one = record();
  assert.equal(sealOf(one), sealOf(Object.fromEntries(Object.entries(one).reverse())));
  assert.notEqual(sealOf(one), sealOf(record({ verdict: 'passed' })));
  assert.equal(sealOf({ ...one, seal: 'x' }), sealOf(one));
});

test('the bars spell the fingerprint in Code 39', () => {
  // The narrow and wide pattern of each character as the standard prints it: bar, space, bar, space, …
  const standard = { nnnwwnwnn: '0', wnnwnnnnw: '1', nnwwnnnnw: '2', wnwwnnnnn: '3', nnnwwnnnw: '4', wnnwwnnnn: '5', nnwwwnnnn: '6', nnnwnnwnw: '7', wnnwnnwnn: '8', nnwwnnwnn: '9',
    wnnnnwnnw: 'A', nnwnnwnnw: 'B', wnwnnwnnn: 'C', nnnnwwnnw: 'D', wnnnwwnnn: 'E', nnwnwwnnn: 'F', nwnnwnwnn: '*' };
  const { attributes, children } = bars('7f3a91c2e04b', (tag, attributes, ...children) => ({ tag, attributes, children }));
  const drawn = [...children[0].attributes.d.matchAll(/M([\d.]+) 0h([\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])]);
  const strips = drawn.flatMap(([x, size], i) => [size, ...(i + 1 < drawn.length ? [drawn[i + 1][0] - x - size] : [])]);
  let read = '';
  for (let at = 0; at < strips.length; at += 10) read += standard[strips.slice(at, at + 9).map(size => size > 1 ? 'w' : 'n').join('')];
  assert.equal(read, '*7F3A91C2E04B*');
  assert.equal(attributes.viewBox, `0 0 ${drawn.at(-1)[0] + drawn.at(-1)[1]} 1`);
});

test('plain text wherever colour is not wanted', () => {
  const screen = { isTTY: true, columns: 100 };
  assert.equal(look({ isTTY: false }, { COLORTERM: 'truecolor' }), 'none');
  assert.equal(look(screen, { COLORTERM: 'truecolor', NO_COLOR: '1' }), 'none');
  assert.equal(look(screen, { TERM: 'dumb' }), 'none');
  assert.equal(look(screen, { TERM: 'xterm-256color' }), 'ansi');
  assert.equal(look(screen, { WT_SESSION: 'x' }), 'paper');
  assert.equal(look({ isTTY: true, columns: 50 }, { WT_SESSION: 'x' }), 'ansi');
});
