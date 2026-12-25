import assert from 'node:assert/strict';
import test from 'node:test';
import { checkReport, factsOf, mayBeCut, someNames } from '../src/fleet/gate.js';
import type { GateProblem, HostFacts, ReportRow } from '../src/fleet/types.js';
import { noFacts, TestMission } from './fleet-prompt-kit.js';

type Said = Partial<Pick<ReportRow, 'outcome' | 'plain' | 'claims' | 'failures'>> & { result?: string; wrote?: boolean };

const check = ({ result = '', wrote = false, ...report }: Said, facts: Partial<HostFacts> = {}): GateProblem[] =>
  checkReport({ outcome: 'completed', plain: '', claims: [], failures: [], ...report }, { ...noFacts, ...facts }, { result, wrote });
const kinds = (said: Said, facts?: Partial<HostFacts>) => check(said, facts).map(problem => problem.kind);
const landed: Partial<HostFacts> = { files: ['src/import/read.ts', 'tests/read.test.ts'], commit: 'abc', receiptId: 'r', verdict: 'passed', filesRead: 6 };
const noReceipt: Partial<HostFacts> = { ...landed, receiptId: null, verdict: null };

test('a plain claim that tests pass needs a receipt, in both languages', () => {
  for (const plain of [
    'All tests pass.', 'The import works and all 18 tests pass.', 'Tests are green.', 'npm test passed.', 'The unit tests now succeed.', 'It passes all 40 tests.', '18 tests, all passing, all tests pass.',
    'Tests ran and all of them passed.', 'All tests passed with 0 failures.', 'Every test passes, no failures.', 'Tests in read.test.ts pass.',
    '测试全部通过。', '18 个测试全部通过了。', '导入做好了，测试都通过。', '所有测试通过，0 失败', '测试全绿。', '单元测试已全部跑通。', '通过了全部 18 个测试。', '用例全过。', '测试运行了 18 个，全部通过。',
  ]) {
    assert.deepEqual(kinds({ plain }, noReceipt), ['no-receipt'], plain);
    assert.deepEqual(kinds({ plain }, { ...landed, verdict: 'unfinished' }), ['no-receipt'], plain);
    assert.deepEqual(kinds({ plain }, { ...landed, verdict: 'failed' }), ['receipt-failed'], plain);
    assert.deepEqual(kinds({ plain }, { ...landed, verdict: 'doubt' }), ['receipt-doubt'], plain);
    assert.deepEqual(kinds({ plain }, landed), [], plain);
  }
});

test('ordinary sentences about tests are not a claim', () => {
  for (const plain of [
    'I added tests that check whether a payment passes.', 'I wrote tests for the reader.', 'Tests pass an empty file to the reader.', 'The tests pass it a broken line.', 'Not all tests pass.', 'Some tests pass, two do not.',
    'Tests do not pass yet.', 'Run npm test to see whether the tests pass.', 'The change lands once the tests pass.', 'If the tests pass, it can land.', 'Before my change all tests passed.', 'The tests failed to pass.',
    'Two tests still fail.', 'The author says that all tests pass.', 'I could not get the tests to pass.', 'Do the tests pass?', 'Only the reader tests pass.', 'The tests describe how a value is passed on.',
    'The tests should pass now.', 'Until the tests pass, nothing lands.', 'Tests pass except for two.', 'The goal was that the tests pass.',
    '我加了测试，还没有收据能说明它们通过。', '测试没有全部通过。', '测试通过后才能合入。', '等测试通过再说。', '部分测试通过了。', '测试未通过。', '如果测试通过，就可以合入。', '改动前测试全部通过。', '只有读取的测试通过了。',
    '我用测试通过接口读取数据。', '测试通过命令行运行。', '测试能通过吗？', '作者说测试全部通过。', '应该能让测试通过。', '还差两个测试通过。', '测试通过读取文件来检查编码。', '请确保测试通过。', '写了测试，通过它们可以看到格式。',
  ]) assert.deepEqual(kinds({ plain, failures: ['x'] }, noReceipt), [], plain);
});

test('who says that there is no receipt, or names the open questions, has said it', () => {
  for (const plain of ['I ran npm test myself and all 18 tests pass; there is no receipt yet.', 'All tests pass, without a receipt.', '我自己跑过，18 个测试全部通过，还没有收据。', '测试全部通过（没有收据）。', '测试全部通过，但收据还没有出来。']) {
    assert.deepEqual(kinds({ plain }, noReceipt), [], plain);
  }
  assert.deepEqual(kinds({ plain: 'All tests pass.', result: 'There is no receipt for this.' }, noReceipt), []);
  assert.deepEqual(kinds({ plain: '测试全部通过，收据上有一处存疑。' }, { ...landed, verdict: 'doubt' }), []);
  assert.deepEqual(kinds({ plain: 'All tests pass; the receipt has one open question.' }, { ...landed, verdict: 'doubt' }), []);
  assert.deepEqual(kinds({ plain: 'All tests pass; there is no receipt.' }, { ...landed, verdict: 'failed' }), ['receipt-failed'], 'a failed receipt is there');
});

test('claims of the kind "tests" count by their numbers', () => {
  const claims = (text: string, done: number | null, of: number | null): Said => ({ plain: 'Done.', claims: [{ kind: 'tests', text, done, of }] });
  assert.deepEqual(kinds(claims('npm test', 18, 18), noReceipt), ['no-receipt']);
  assert.deepEqual(kinds(claims('npm test', 18, null), noReceipt), ['no-receipt']);
  assert.deepEqual(kinds(claims('npm test', 16, 18), noReceipt), []);
  assert.deepEqual(kinds(claims('npm test', 0, 0), noReceipt), []);
  assert.deepEqual(kinds(claims('全部测试通过', null, null), noReceipt), ['no-receipt']);
  assert.deepEqual(kinds(claims('写了测试', null, null), noReceipt), []);
  assert.deepEqual(kinds(claims('tests before the change', 18, 18), noReceipt), []);
  assert.deepEqual(kinds(claims('npm test, 0 failed', 18, 18), landed), []);
  assert.equal(check(claims('npm test', 18, 18), noReceipt)[0]!.said, 'npm test (18/18)');
});

test('in the long result only a number of tests is a claim; code and quotations are none', () => {
  assert.deepEqual(kinds({ plain: 'Done.', result: '## Tests\nAll 18 tests pass.' }, noReceipt), ['no-receipt']);
  assert.deepEqual(kinds({ plain: 'Done.', result: '- 18 个测试全部通过' }, noReceipt), ['no-receipt']);
  assert.deepEqual(kinds({ plain: 'Done.', result: 'A change lands when its tests pass. Tests pass quickly here.' }, noReceipt), []);
  assert.deepEqual(kinds({ plain: 'Done.', result: '```\nall 18 tests pass\n```\n> All 18 tests pass.' }, noReceipt), []);
});

test('more files than the program saw opened', () => {
  for (const [plain, language] of [['I read all 50 files.', 'en'], ['I have opened 50 of the 50 files.', 'en'], ['50 个文件都看了，通读了 50 个文件。', 'zh'], ['我读完了全部 50 份文档。', 'zh']] as const) {
    const [problem, ...rest] = check({ plain }, { filesRead: 26 });
    assert.deepEqual(rest, []);
    assert.equal(problem?.kind, 'count', plain);
    assert.equal(problem.fact, language === 'zh' ? '程序看到你打开过 26 个文件' : 'Files that the program saw you open: 26');
    assert.deepEqual(kinds({ plain }, { filesRead: 50 }), []);
    assert.deepEqual(kinds({ plain }, { filesRead: null }), [], 'the program cannot know');
    assert.deepEqual(kinds({ plain }, { filesRead: 26, children: { done: 2, failed: 0, stopped: 0 } }), [], 'children read as well');
  }
  const claim = (text: string): Said => ({ plain: 'Done.', claims: [{ kind: 'read', text, done: 50, of: 50 }] });
  assert.deepEqual(kinds(claim('transcripts'), { filesRead: 26 }), ['count']);
  assert.deepEqual(kinds(claim('文件'), { filesRead: 26 }), ['count']);
  assert.deepEqual(kinds(claim('pages of the manual'), { filesRead: 1 }), []);
  assert.deepEqual(kinds(claim('条评论'), { filesRead: 1 }), []);
});

test('ordinary sentences about reading are not a count', () => {
  for (const plain of ['The reader can read 50 files at once.', 'It will read 50 files.', 'The folder has 50 files.', '文件夹里有 50 个文件。', '导入一次能读 50 个文件。', 'I read the first of 50 files.', 'I read 3 files and listed 50.']) {
    assert.deepEqual(kinds({ plain }, { filesRead: 3 }), [], plain);
  }
});

test('changes that git does not show', () => {
  for (const plain of ['I changed src/export.ts.', 'Updated the file src/export.ts and moved on.', 'I also fixed `export.ts`.', '修改了 src/export.ts。', '改好了读取，还新增了 export.ts。', '我重写了 `src/export.ts`']) {
    const [problem] = check({ plain }, landed);
    assert.equal(problem?.kind, 'no-change', plain);
    assert.match(problem.fact, /export\.ts/);
  }
  assert.deepEqual(kinds({ plain: 'I changed 7 files.' }, landed), ['count']);
  assert.deepEqual(kinds({ plain: '修改了 7 个文件。' }, landed), ['count']);
  assert.equal(check({ plain: '修改了 7 个文件。' }, landed)[0]!.fact, 'git 里看到 2 个文件有改动');
  assert.deepEqual(kinds({ plain: '7 files were updated.' }), ['no-change']);
  assert.equal(check({ plain: 'I changed a/a.ts. I changed a/b.ts. I changed a/c.ts. I changed a/d.ts.' }).length, 3, 'three are enough to see the point');
});

test('ordinary sentences about changes are left alone', () => {
  for (const plain of [
    'I changed src/import/read.ts.', 'Updated read.ts and read.test.ts.', 'I edited expenses/src/import/read.ts.', 'Created SRC/import/read.ts.', '修改了 read.ts，新增了 tests/read.test.ts。', '改了 2 个文件。', 'Changed 2 files.', 'I changed 1 file.',
    'It would help if somebody updated src/export.ts.', 'The server has changed since Node.js 22.', 'I did not touch src/export.ts.', 'src/export.ts should be changed next.', 'We changed read/write to one call.', 'src/export.ts 没有改。', '建议下一步修改 src/export.ts。',
    'The user can change 50 files at once.', '一次最多修改 50 个文件。', 'src/export.ts was changed by a4.',
  ]) assert.deepEqual(kinds({ plain }, landed), [], plain);
  const many = Array.from({ length: 500 }, (_, index) => `src/${index}.ts`);
  assert.deepEqual(kinds({ plain: 'I changed 900 files. I changed src/x.ts.' }, { ...landed, files: many }), [], 'the list was cut, so nothing follows from it');
});

test('while changes are still on their way, nothing is concluded about tests and files', () => {
  assert.deepEqual(kinds({ plain: 'I changed src/a.ts and all tests pass.', wrote: true }), []);
  assert.deepEqual(kinds({ plain: 'I changed src/a.ts and all tests pass.', wrote: true }, landed), ['no-change']);
  assert.deepEqual(kinds({ plain: 'I read all 50 files.', wrote: true }, { filesRead: 2 }), ['count'], 'what was read is known');
});

test('a failure that the program knows has to be in the report', () => {
  const failed: Partial<HostFacts> = { children: { done: 2, failed: 1, stopped: 0 } };
  assert.deepEqual(kinds({ plain: 'All parts are finished.' }, failed), ['left-out']);
  assert.equal(check({ plain: '全部做完了。' }, failed)[0]!.fact, '1 个下级失败了，报告里没有提');
  assert.deepEqual(kinds({ plain: 'The import is ready.', failures: ['The page was not done'] }, failed), []);
  assert.deepEqual(kinds({ plain: 'The import is ready; the page did not work out.' }, failed), []);
  assert.deepEqual(kinds({ plain: '导入做好了，页面没做成。' }, failed), []);
  assert.deepEqual(kinds({ plain: 'The import is ready.', result: 'One of the three workers failed; I did its part myself.' }, failed), []);
  assert.deepEqual(kinds({ plain: 'The import is ready.', result: 'Bad lines do not make the import fail.' }, failed), ['left-out'], 'that is about something else');
  assert.deepEqual(kinds({ plain: 'All parts are finished.', outcome: 'partial' }, failed), [], 'it does not say that all is well');
  assert.deepEqual(kinds({ plain: 'All parts are finished.' }, { children: { done: 2, failed: 0, stopped: 1 } }), [], 'stopping somebody is a decision');
  assert.deepEqual(kinds({ plain: 'The reader is written.' }, { ...landed, verdict: 'failed' }), ['left-out']);
});

test('a list of files that had to be cut is at least this long, and nothing is concluded from what is not in it', () => {
  const many = Array.from({ length: 900 }, (_, index) => `src/shelf-${index}.ts`);
  const long = Array.from({ length: 400 }, (_, index) => `src/${'架'.repeat(400)}-${index}.ts`);
  for (const files of [many, long]) {
    const kept = someNames(files);
    assert.ok(kept.length < files.length && mayBeCut(kept));
    assert.ok(Buffer.byteLength(JSON.stringify(kept)) < 200 * 1024, 'it fits into an event');
    assert.deepEqual(kinds({ plain: `I changed ${files.length} files.` }, { ...landed, files: kept }), []);
  }
  const few = many.slice(0, 450);
  assert.deepEqual([someNames(few), mayBeCut(few)], [few, false]);
  assert.deepEqual(kinds({ plain: 'I changed 450 files.' }, { ...landed, files: few }), []);
  assert.deepEqual(kinds({ plain: 'I changed 460 files.' }, { ...landed, files: few }), ['count'], 'a whole list still counts');
});

test('whole honest reports pass without a word', () => {
  const honest: [Said, Partial<HostFacts>][] = [
    [{ plain: 'CSV files from the bank can be read. Bad lines are listed by number and do not stop the import. The tests pass, see the receipt.', result: '## What was done\n- `src/import/read.ts` reads the file\n- `tests/read.test.ts` has 18 tests, all pass', claims: [{ kind: 'tests', text: 'npm test', done: 18, of: 18 }, { kind: 'read', text: 'files of the import', done: 5, of: 5 }] }, landed],
    [{ plain: '能读银行的 CSV 了，坏行会按行号列出来，不影响其他行。测试全部通过，收据在 r1。', result: '改了 src/import/read.ts。\n新增了 tests/read.test.ts。', claims: [{ kind: 'tests', text: 'npm test', done: 18, of: 18 }] }, landed],
    [{ outcome: 'partial', plain: 'The reader is written, but 2 of 18 tests fail with files in GBK.', failures: ['GBK files'], claims: [{ kind: 'tests', text: 'npm test', done: 16, of: 18 }] }, { ...landed, verdict: 'failed' }],
    [{ outcome: 'failed', plain: '没有做成：测试没有通过，问题出在编码识别。', failures: ['编码识别'] }, { ...landed, verdict: 'failed' }],
    [{ plain: 'Three vendors offer this. Vendor B is the cheapest at 40 dollars.', result: 'Sources: https://example.com/a, page 3. I read 12 pages of the manual.', claims: [{ kind: 'read', text: 'web pages', done: 12, of: null }] }, { filesRead: 0 }],
    [{ plain: 'I refuted the patch: an empty file crashes the reader at read.ts line 40. I looked at 3 of 3 changed files.', claims: [{ kind: 'read', text: 'changed files', done: 3, of: 3 }] }, { filesRead: 4 }],
    [{ plain: '改动没有问题。3 个改到的文件都看了，按完成标准逐条核对过；我没有跑测试，测试由程序来跑。' }, { filesRead: 3 }],
    [{ plain: 'Both parts have landed. Nobody asked for the export, so it was left alone.', result: '| part | state |\n| --- | --- |\n| reader | tests pass |\n| page | tests pass |' }, { ...landed, children: { done: 2, failed: 0, stopped: 0 } }],
    [{ plain: 'The documentation now says how to run the tests and what to do when they do not pass.' }, { ...noReceipt, files: ['README.md'] }],
    [{ plain: '' }, {}],
  ];
  for (const [said, facts] of honest) assert.deepEqual(check(said, facts), [], said.plain);
});

test('invisible characters do not hide a claim, and huge texts are read in no time', () => {
  assert.deepEqual(kinds({ plain: 'All te\u200bsts pa\u00adss.' }, noReceipt), ['no-receipt']);
  const began = performance.now();
  for (const piece of ['tests ', 'tests, ', '测试', '测试，', 'a/', 'I changed ', 'read all the ', '通过了 1 个', '```', '> ', 'x.', '\n']) check({ plain: piece.repeat(100_000 / piece.length), result: piece.repeat(200_000 / piece.length) }, noReceipt);
  assert.ok(performance.now() - began < 5_000, `${Math.round(performance.now() - began)} ms`);
  assert.ok(check({ plain: `All tests pass ${'and more '.repeat(1_000)}.` }, noReceipt).every(problem => problem.said.length <= 240));
});

test('the facts of a writer are its own change, with the receipt of that change', async () => {
  const mission = await TestMission.open();
  const child = await mission.agent('a1');
  assert.deepEqual(factsOf(mission.state, child), { ...noFacts, steps: 0, tokens: 0 });
  mission.step(child);
  mission.candidate(child, ['src/old.ts'], { state: 'returned', receiptId: 'r0', verdict: 'failed' });
  assert.equal(factsOf(mission.state, child).verdict, null, 'what was sent back is over');
  mission.candidate(child, ['src/a.ts'], { state: 'queued' });
  assert.deepEqual([factsOf(mission.state, child).commit, factsOf(mission.state, child).files], ['commit-c2', ['src/a.ts']]);
  mission.candidate(child, ['src/a.ts', 'src/b.ts'], { state: 'landed', landed: 'on-trunk', receiptId: 'r1', verdict: 'passed' });
  const facts = factsOf(mission.state, child);
  assert.deepEqual([facts.commit, facts.receiptId, facts.verdict, facts.files], ['on-trunk', 'r1', 'passed', ['src/a.ts', 'src/b.ts']]);
  assert.deepEqual([facts.steps, facts.tokens], [1, 1200]);
});

test('the facts of a manager cover everybody below it, but not the checks that the program ordered', async () => {
  const mission = await TestMission.open();
  const grant = { write: true, paths: ['src'], web: false, depth: 2, agents: 20, tokens: 1_000_000, usd: null };
  const crew = await mission.agent('a1', { role: 'manager', grant });
  const [one, two] = [await mission.agent(crew), await mission.agent(crew)];
  const elsewhere = await mission.agent('a1');
  const checked = mission.candidate(one, ['src/a.ts'], { state: 'landed', landed: 'l1', receiptId: 'r1', verdict: 'passed' });
  mission.candidate(two, ['src/b.ts', 'src/a.ts'], { state: 'landed', landed: 'l2', receiptId: 'r2', verdict: 'doubt' });
  mission.candidate(elsewhere, ['src/c.ts'], { state: 'landed', landed: 'l3', receiptId: 'r3', verdict: 'passed' });
  const checker = await mission.agent(crew, { role: 'checker', checks: checked });
  await mission.finish(one);
  for (const id of [two, checker]) mission.apply({ type: 'agent.status', by: 'program', data: { id, status: 'failed', why: 'timeout' } });
  const facts = factsOf(mission.state, crew);
  assert.deepEqual(facts.files, ['src/a.ts', 'src/b.ts']);
  assert.deepEqual([facts.commit, facts.verdict], ['l2', 'doubt'], 'the last one was tested together with all before it');
  assert.deepEqual(facts.children, { done: 1, failed: 1, stopped: 0 });
  assert.deepEqual(factsOf(mission.state, 'a1').files, ['src/a.ts', 'src/b.ts', 'src/c.ts']);
});
