import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createChatHttp } from '../src/chat/http.js';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { ReceiptDesk, type ReceiptOrder } from '../src/receipts/desk.js';
import type { ReceiptOverview, ReceiptRecord } from '../src/receipts/types.js';
import { createApp } from '../src/server/app.js';
import { keepIdleOpen, makeHarness, tempDir } from './helpers.js';

const order = (checks: string[], more: Partial<ReceiptOrder> = {}): ReceiptOrder => ({ checks, lang: 'en', ...more });

function repository(files: Record<string, string>, git = true): { id: string; path: string } {
  const folder = path.join(tempDir('apex-receipt-'), 'reading-room');
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(folder, name), text);
  if (git) for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'first']]) {
    const done = spawnSync('git', args, { cwd: folder, encoding: 'utf8', windowsHide: true });
    assert.equal(done.status, 0, done.stderr);
  }
  return { id: 'room', path: folder };
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function finished(desk: ReceiptDesk, workspace: { id: string; path: string }, id: string) {
  for (;;) {
    const now = desk.read(workspace, id);
    if (now.entry.state !== 'running') return now;
    await pause(100);
  }
}

test('a receipt from the workbench: suggested checks, printed as they end, kept in a pile', { timeout: 120_000 }, async () => {
  const workspace = repository({ 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node ok.mjs', lint: 'node bad.mjs', deploy: 'node ok.mjs' } }), 'ok.mjs': '', 'bad.mjs': "console.log('expected 409, got 201');\nprocess.exit(1);\n" });
  const desk = new ReceiptDesk(path.join(tempDir(), 'receipts'));
  assert.deepEqual(desk.overview(workspace), { checks: ['npm test', 'npm run lint'], setup: null, receipts: [] });

  const started = desk.start(workspace, order(['node ok.mjs', 'node bad.mjs'], { claim: 'Everything passes.', by: 'Claude Code' }));
  assert.equal(started.state, 'running');
  assert.throws(() => desk.start(workspace, order(['node ok.mjs'])), { status: 409 }, 'one at a time');

  const { entry, record, intact } = await finished(desk, workspace, started.id);
  assert.equal(entry.state, 'done', entry.problem);
  assert.equal(entry.verdict, 'failed');
  assert.ok(record && intact);
  assert.deepEqual(record.checks.map(check => [check.command, check.outcome]), [['node ok.mjs', 'passed'], ['node bad.mjs', 'failed']]);
  assert.deepEqual([record.claim, record.people.author], ['Everything passes.', 'Claude Code']);
  assert.match(desk.page(workspace, started.id).html.toString(), /SENT BACK/);
  assert.equal(existsSync(path.join(workspace.path, '.receipt')), false, 'nothing is left in the folder of the person');

  const pile = desk.overview(workspace).receipts;
  assert.deepEqual(pile.map(item => [item.id, item.source, item.verdict]), [[started.id, 'workbench', 'failed']]);
  assert.equal(new ReceiptDesk(path.join(tempDir(), 'other')).overview(workspace).receipts.length, 0);
});

test('stopping a receipt ends the check that is running and leaves an unfinished one, not a passed one', { timeout: 120_000 }, async () => {
  const workspace = repository({ 'slow.mjs': "import { writeFileSync } from 'node:fs';\nsetInterval(() => writeFileSync(process.argv[2], String(Date.now())), 50);\n" });
  const desk = new ReceiptDesk(path.join(tempDir(), 'receipts'));
  const sign = path.join(tempDir(), 'alive');
  const { id } = desk.start(workspace, order([`node slow.mjs "${sign.replaceAll('\\', '/')}"`, 'node later.mjs']));
  while (!existsSync(sign)) await pause(50);
  assert.equal(desk.read(workspace, id).record?.verdict, 'unfinished', 'the paper is there while the check runs');
  const asked = performance.now();
  await desk.stop(workspace.id, id);
  // Five seconds is how long the tool waits for a check that does not end. This one ends at once.
  assert.ok(performance.now() - asked < 5_000, 'nobody waits for a check that has ended');
  const last = readFileSync(sign, 'utf8');
  await pause(300);
  assert.equal(readFileSync(sign, 'utf8'), last, 'the check is still running');
  const { entry, record } = desk.read(workspace, id);
  assert.deepEqual([entry.state, entry.verdict, record?.checks.map(check => check.outcome)], ['done', 'unfinished', ['interrupted', 'not-run']]);
  await assert.rejects(desk.stop(workspace.id, id), { status: 409 });
});

test('closing the workbench ends a receipt that is still being printed', { timeout: 120_000 }, async () => {
  const workspace = repository({ 'slow.mjs': 'setInterval(() => {}, 1000);\n' });
  const desk = new ReceiptDesk(path.join(tempDir(), 'receipts'));
  const { id } = desk.start(workspace, order(['node slow.mjs']));
  while (!desk.read(workspace, id).record) await pause(50);
  await desk.dispose();
  assert.equal(desk.read(workspace, id).entry.verdict, 'unfinished');
});

test('when the workbench is killed, the check that it had begun ends too', { timeout: 120_000 }, async t => {
  const workspace = repository({ 'slow.mjs': "import { writeFileSync } from 'node:fs';\nsetInterval(() => writeFileSync(process.argv[2], String(Date.now())), 50);\n" });
  const sign = path.join(tempDir(), 'alive');
  const program = path.join(tempDir(), 'workbench.mts');
  const url = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
  writeFileSync(program, `import { ReceiptDesk } from ${url('../src/receipts/desk.ts')};
const [root, folder, check] = process.argv.slice(2);
new ReceiptDesk(root).start({ id: 'room', path: folder }, { checks: [check], lang: 'en' });
setInterval(() => {}, 1_000);
`);
  const workbench = spawn(process.execPath, ['--import', pathToFileURL(path.resolve('node_modules/tsx/dist/loader.mjs')).href, program, path.join(tempDir(), 'receipts'), workspace.path, `node slow.mjs "${sign.replaceAll('\\', '/')}"`], { stdio: 'inherit', windowsHide: true });
  t.after(() => workbench.kill('SIGKILL'));
  while (!existsSync(sign)) await pause(50);
  workbench.kill('SIGKILL');
  const beat = () => fs.statSync(sign).mtimeMs;
  for (let last = 0; last !== beat(); await pause(1_000)) last = beat(); // or the time of this test is over
});

test('a check whose note cannot be written does not begin', { timeout: 60_000 }, async t => {
  const workspace = repository({ 'mark.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[2], '');\n" });
  const sign = path.join(tempDir(), 'ran');
  const desk = new ReceiptDesk(path.join(tempDir(), 'receipts'));
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => desk.start(workspace, order([`node mark.mjs "${sign.replaceAll('\\', '/')}"`])), /ENOSPC/);
  await pause(3_000);
  assert.equal(existsSync(sign), false);
});

test('a folder without git, and a project that names no checks, are said plainly', { timeout: 60_000 }, async () => {
  const plain = repository({ 'package.json': JSON.stringify({ scripts: { test: 'node ok.mjs' } }) }, false);
  const desk = new ReceiptDesk(path.join(tempDir(), 'receipts'));
  assert.equal(desk.overview(plain).problem?.code, 'not-a-repository');
  const { id } = desk.start(plain, order(['node ok.mjs']));
  const { entry, record } = await finished(desk, plain, id);
  assert.equal(entry.state, 'none');
  assert.match(entry.problem ?? '', /not inside a git repository/);
  assert.equal(record, null);
  assert.deepEqual(desk.overview({ ...repository({ 'a.txt': 'a' }), id: 'another' }), { checks: [], setup: null, receipts: [] });
});

test('settings the workbench read from its own .env file do not reach the checks', { timeout: 60_000 }, async () => {
  const workspace = repository({ 'env.mjs': 'console.log(JSON.stringify([process.env.APEX_RECEIPT_PROBE ?? null]));\n' });
  process.env.APEX_RECEIPT_PROBE = 'only for the workbench';
  try {
    const root = path.join(tempDir(), 'receipts');
    const desk = new ReceiptDesk(root);
    const { id } = desk.start(workspace, order(['node env.mjs']));
    const { record } = await finished(desk, workspace, id);
    assert.deepEqual(record?.checks[0]?.output?.tail, ['[null]']);
  } finally { delete process.env.APEX_RECEIPT_PROBE; }
});

test('receipts printed by a terminal or a hook are in the pile too', { timeout: 60_000 }, () => {
  const workspace = repository({ 'ok.mjs': '' });
  const tool = path.join(import.meta.dirname, '..', 'receipt', 'receipt.mjs');
  const done = spawnSync(process.execPath, [tool, '--check', 'node ok.mjs'], { cwd: workspace.path, encoding: 'utf8', windowsHide: true });
  assert.equal(done.status, 0, done.stderr);
  const desk = new ReceiptDesk(path.join(tempDir(), 'receipts'));
  const [entry] = desk.overview(workspace).receipts;
  assert.deepEqual([entry?.id, entry?.source, entry?.verdict, entry?.checks], ['terminal', 'terminal', 'passed', ['node ok.mjs']]);
  assert.equal(desk.read(workspace, 'terminal').record?.verdict, 'passed');
  // A repository from somebody else may bring a file that only looks like a receipt. The others in the pile still show.
  const file = path.join(workspace.path, '.receipt', 'receipt.json');
  const good = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  for (const wrong of [{ issuedAt: 'x' }, { checks: [{ command: 5 }] }, { code: null }]) {
    writeFileSync(file, JSON.stringify({ ...good, ...wrong }));
    assert.deepEqual(desk.overview(workspace).receipts, [], JSON.stringify(wrong));
    const shown = spawnSync(process.execPath, [tool, 'show', '--lang', 'en'], { cwd: workspace.path, encoding: 'utf8', windowsHide: true });
    assert.equal(shown.status, 2);
    assert.match(shown.stderr, /^\S.* is not a receipt\.\n$/, 'one sentence, no stack trace');
  }
});

test('over HTTP: only with the token, only for granted folders, and no way out of the drawer', { timeout: 120_000 }, async t => {
  const root = tempDir('apex-receipt-http-');
  const legacy = makeHarness();
  const registry = new WorkspaceRegistry(path.join(root, 'work'));
  const workspace = repository({ 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node ok.mjs' } }), 'ok.mjs': '' });
  let handler: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>;
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  keepIdleOpen(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as { port: number }).port;
  legacy.config.port = port;
  const token = randomUUID();
  handler = createApp({ config: legacy.config, orchestrator: legacy.orch, bus: legacy.bus, token, staticDir: path.join(root, 'static'),
    chatHttp: createChatHttp({ registry, bridgeToken: randomUUID(), port, dataRoot: root }) });
  const ask = async <T>(url: string, body?: unknown, headers: Record<string, string> = { 'x-workbench-token': token }) => {
    const reply = await fetch(`http://127.0.0.1:${port}${url}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const text = await reply.text();
    return { status: reply.status, headers: reply.headers, text, json: () => JSON.parse(text) as T };
  };

  const { id: grant } = (await ask<{ workspace?: { id: string }; id: string }>('/api/workspaces/grant', { path: workspace.path })).json().workspace ?? { id: registry.list()[0]!.id };
  const at = `/api/workspaces/${grant}/receipts`;
  assert.deepEqual((await ask<ReceiptOverview>(at)).json().checks, ['npm test']);
  assert.equal((await ask(at, { checks: ['npm test'] }, {})).status, 403, 'a page from elsewhere cannot start a command');
  assert.equal((await ask(at, { checks: [] })).status, 400);
  assert.equal((await ask(at, { checks: ['npm test\nrm -rf .'] })).status, 400, 'one command, one line');
  assert.ok((await ask('/api/workspaces/unknown/receipts', { checks: ['npm test'] })).status >= 400);

  const started = await ask<{ id: string }>(at, { checks: ['node ok.mjs'], lang: 'zh' });
  assert.equal(started.status, 201);
  const { id } = started.json();
  let now: { entry: { state: string }; record: ReceiptRecord | null };
  do { await pause(150); now = (await ask<typeof now>(`${at}/${id}`)).json(); } while (now.entry.state === 'running');
  assert.equal(now.record?.verdict, 'passed');
  const page = await ask(`${at}/${id}/page`);
  assert.match(page.text, /通过/);
  assert.match(page.headers.get('content-disposition') ?? '', /^attachment; filename="receipt-[0-9a-f]{12}\.html"$/);
  assert.equal((await ask(`${at}/20260101T000000-abcdef`)).status, 404);
  for (const trick of ['..', '%2e%2e', '..%2f..%2fsecrets', 'terminal%2f..']) assert.ok((await ask(`${at}/${trick}`)).status >= 400 || trick === '..', trick);
  assert.ok(readdirSync(path.join(root, 'receipts', grant)).includes(id));
});
