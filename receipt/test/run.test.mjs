// How a check runs, and every way its result could be told wrongly.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { lab, WINDOWS } from './lab.mjs';

const only = receipt => receipt.checks[0];

test('one failing check sends the change back', t => {
  const repo = lab(t, { 'ok.mjs': 'process.exit(0)\n', 'bad.mjs': "console.log('expected 409, got 201');\nprocess.exit(3)\n" });
  const result = repo.run(['--check', 'node ok.mjs', '--check', 'node bad.mjs']);
  assert.equal(result.status, 1);
  const receipt = repo.receipt();
  assert.equal(receipt.verdict, 'failed');
  assert.deepEqual(receipt.checks.map(check => [check.outcome, check.exitCode]), [['passed', 0], ['failed', 3]]);
  assert.match(result.out, /SENT BACK/);
  assert.match(result.out, /expected 409, got 201/);
  assert.doesNotMatch(result.out, /PASSED/);
});

test('a command that does not exist never counts as passed', t => {
  const repo = lab(t, { 'ok.mjs': '' });
  const result = repo.run(['--check', 'no-such-command-here --flag', '--check', 'node ok.mjs']);
  assert.equal(result.status, 1);
  assert.equal(only(repo.receipt()).outcome, 'not-started');
  assert.equal(only(repo.receipt()).exitCode, null);
  assert.match(result.out, /did not start/);
});

test('no checks, no receipt', t => {
  const repo = lab(t, { 'readme.txt': 'nothing to run\n' });
  const result = repo.run([]);
  assert.equal(result.status, 2);
  assert.match(result.err, /--check/);
  assert.equal(repo.hasReceipt(), false);
});

test('without --check the scripts of the project are used, and named on the receipt', t => {
  const repo = lab(t, { 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node ok.mjs', build: 'node ok.mjs', deploy: 'node bad.mjs' } }), 'ok.mjs': '' });
  const result = repo.run([]);
  assert.equal(result.status, 0, result.all);
  assert.deepEqual(repo.receipt().checks.map(check => check.command), ['npm test', 'npm run build']);
});

test('a timeout is never a pass, even when the process exits 0 on the way out, and its children go with it', { timeout: 60_000 }, async t => {
  const mark = path.join(tmpdir(), `receipt-child-${process.pid}-${Date.now()}`);
  const repo = lab(t, {
    'child.mjs': `import { writeFileSync } from 'node:fs';\nsetInterval(() => writeFileSync(${JSON.stringify(mark)}, String(Date.now())), 50);\n`,
    'slow.mjs': "import { spawn } from 'node:child_process';\nspawn(process.execPath, ['child.mjs'], { stdio: 'ignore' });\nprocess.on('SIGTERM', () => process.exit(0));\nsetInterval(() => {}, 1000);\n",
  });
  const result = repo.run(['--check', 'node slow.mjs', '--timeout', '1500ms']);
  assert.equal(result.status, 1, result.all);
  assert.equal(only(repo.receipt()).outcome, 'timeout');
  assert.match(result.out, /timed out/);
  const last = readFileSync(mark, 'utf8');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(readFileSync(mark, 'utf8'), last, 'the grandchild is still running');
});

// %PATH% is left out on Windows: there it is a request for the shell, like $HOME elsewhere (command.test.mjs).
const HARD = ['plain', 'two words', 'say "hi"', "it's", 'a&b|c<d>e^f', '100%', ...(WINDOWS ? [] : ['%PATH%']), 'c:\\dir\\', 'back\\slash"quote', '(x);y,z=1', '$HOME', '*', '中文 参数', ''];
const echo = "console.log(JSON.stringify(process.argv.slice(2)));\n";
/** Quote one argument the way a person would inside --check on this system. */
const typed = value => `"${WINDOWS ? value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') : value.replace(/[\\"$`]/g, '\\$&')}"`;

test('quotes, backslashes and special characters reach the program unchanged, without a shell', t => {
  const repo = lab(t, { 'echo.mjs': echo });
  const result = repo.run(['--check', `node echo.mjs ${HARD.map(typed).join(' ')}`]);
  assert.equal(result.status, 0, result.all);
  assert.deepEqual(JSON.parse(readFileSync(repo.file('1.log'), 'utf8')), HARD);
  assert.equal(only(repo.receipt()).shell, false);
});

test('the same through a .cmd shim, the way npm and its tools start on Windows', { skip: !WINDOWS }, t => {
  const repo = lab(t, { 'echo.mjs': echo, 'tools/shim.cmd': '@ECHO off\r\nnode "%~dp0\\..\\echo.mjs" %*\r\n' });
  const result = repo.run(['--check', `tools/shim ${HARD.map(typed).join(' ')}`]);
  assert.equal(result.status, 0, result.all);
  assert.deepEqual(JSON.parse(readFileSync(repo.file('1.log'), 'utf8')), HARD);
});

test('shell syntax goes through a shell and the receipt says so', t => {
  const repo = lab(t, { 'ok.mjs': '', 'bad.mjs': 'process.exit(1)\n' });
  assert.equal(repo.run(['--check', 'node ok.mjs && node bad.mjs']).status, 1);
  assert.equal(only(repo.receipt()).shell, true);
});

test('an exit code that something else swallows is not taken at its word', t => {
  const repo = lab(t, { 'bad.mjs': 'process.exit(1)\n', 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node bad.mjs || exit 0' } }) });
  for (const command of ['node bad.mjs | node -e 0', 'node bad.mjs || exit 0', 'npm test']) {
    const result = repo.run(['--check', command]);
    assert.equal(result.status, 3, `${command}\n${result.all}`);
    assert.equal(repo.receipt().verdict, 'doubt');
    assert.ok(repo.receipt().marks.some(mark => mark.kind === 'exit-masked'), command);
    assert.doesNotMatch(result.out, /PASSED/);
  }
});

test('what only works because of leftovers fails here, and the receipt says what was missing', t => {
  const repo = lab(t, { '.gitignore': 'local.env\n', 'need.mjs': "import { readFileSync } from 'node:fs';\nconsole.log(readFileSync('local.env', 'utf8').length);\n" });
  repo.write({ 'local.env': 'PORT=1\n' });
  const without = repo.run(['--check', 'node need.mjs']);
  assert.equal(without.status, 1);
  assert.match(without.err, /--with local\.env/);
  const withIt = repo.run(['--check', 'node need.mjs', '--with', 'local.env']);
  assert.equal(withIt.status, 0, withIt.all);
  assert.deepEqual(repo.receipt().code.broughtIn, [{ path: 'local.env', how: 'copied' }]);
  assert.match(withIt.out, /local\.env/);
  assert.doesNotMatch(JSON.stringify(repo.receipt()), /PORT=1/);
});

test('tools of the original folder are not used behind your back', t => {
  const repo = lab(t, { '.gitignore': 'node_modules\n', 'ok.mjs': '' });
  const bin = path.join(repo.dir, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, WINDOWS ? 'leftover.cmd' : 'leftover'), WINDOWS ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // npx puts the project's own .bin folder on PATH before it starts us.
  const result = repo.run(['--check', 'leftover'], { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
  assert.equal(result.status, 1, result.all);
  assert.equal(only(repo.receipt()).outcome, 'not-started');
});

test('secrets are taken out of the environment, counted, and can be let through by name', t => {
  const repo = lab(t, { 'env.mjs': "console.log(JSON.stringify([process.env.MY_API_KEY, process.env.DATABASE_URL, process.env.LC_ALL, process.env.CI, process.env.npm_lifecycle_event, process.env.INIT_CWD, process.env.ENCRYPTION, process.env.STRIPE_LIVE, Boolean(process.env.PATH)]));\n" });
  const env = { MY_API_KEY: 'sk-test-0123456789', DATABASE_URL: 'postgres://me:hunter22@db.example.invalid/x', LC_ALL: 'C', ENCRYPTION: 'a-secret-by-any-name', STRIPE_LIVE: 'rk_live_0123456789', npm_lifecycle_event: 'npx', INIT_CWD: repo.dir };
  repo.run(['--check', 'node env.mjs'], { env });
  assert.deepEqual(JSON.parse(readFileSync(repo.file('1.log'), 'utf8')), [null, null, 'C', 'true', null, null, null, null, true]);
  assert.ok(repo.receipt().machine.secretsRemoved >= 2);
  assert.doesNotMatch(readFileSync(repo.file('receipt.json'), 'utf8'), /hunter22|sk-test/);
  repo.run(['--check', 'node env.mjs', '--env', 'MY_API_KEY'], { env });
  assert.equal(JSON.parse(readFileSync(repo.file('1.log'), 'utf8'))[0], env.MY_API_KEY);
  // The value was printed by the check; the receipt, which people pass around, must not carry it.
  assert.doesNotMatch(readFileSync(repo.file('receipt.json'), 'utf8'), /sk-test/);
  assert.doesNotMatch(readFileSync(repo.file('receipt.html'), 'utf8'), /sk-test/);
  assert.deepEqual(repo.receipt().machine.letThrough, ['MY_API_KEY']);
});

test('a variable that a check misses is named', t => {
  const repo = lab(t, { 'env.mjs': "if (!process.env.DESK_REGION) { console.log('DESK_REGION is not set'); process.exit(1); }\n" });
  const result = repo.run(['--check', 'node env.mjs'], { env: { DESK_REGION: 'north' } });
  assert.equal(result.status, 1);
  assert.match(result.err, /do not get DESK_REGION.*--env DESK_REGION/);
  assert.equal(repo.run(['--check', 'node env.mjs', '--env', 'DESK_REGION'], { env: { DESK_REGION: 'north' } }).status, 0);
});

test('the claim names a number of tests and another number ran: no green stamp', t => {
  const repo = lab(t, { 'a.test.mjs': "import { test } from 'node:test';\ntest('one', () => {});\ntest('two', () => {});\n" });
  const check = ['--check', 'node --test a.test.mjs'];
  const result = repo.run([...check, '--claim', 'Fixed, all 30 tests pass.']);
  assert.equal(result.status, 3, result.all);
  assert.match(result.out, /It said 30 tests, and 2 passed/);
  assert.match(result.out, /SEE NOTES/);
  assert.equal(repo.run([...check, '--claim', 'All 2 tests pass']).status, 0);
  assert.equal(repo.run([...check, ...check, '--claim', 'All 4 tests pass']).status, 0, 'both checks together');
  assert.equal(repo.run([...check, '--claim', 'Done, everything works']).status, 0);
});

test('tests that git ignores are named: nobody ran them', t => {
  const repo = lab(t, { 'ok.mjs': '', '.gitignore': 'local/\nnode_modules/\n*.log\n' });
  repo.write({ '.git/info/exclude': 'edge.test.mjs\n', 'edge.test.mjs': "throw new Error('broken');\n", 'local/deep/more.test.ts': '', 'local/notes.txt': '', 'local/built.test.ts': '', 'local/built.test.js': '', 'node_modules/a/a.test.js': '', 'x.log': '' });
  const result = repo.run(['--check', 'node ok.mjs']);
  assert.equal(result.status, 0, result.all);
  assert.deepEqual(repo.receipt().marks.find(mark => mark.kind === 'tests-ignored').paths, ['edge.test.mjs', 'local/built.test.ts', 'local/deep/more.test.ts']);
  repo.run(['--check', 'node ok.mjs', '--with', 'edge.test.mjs', '--with', 'local']);
  assert.equal(repo.receipt().marks.find(mark => mark.kind === 'tests-ignored'), undefined);
});

test('a check that rewrites the code cannot change what the next check sees', t => {
  const repo = lab(t, { 'a.txt': 'one\n',
    'fix.mjs': "import { writeFileSync, rmSync } from 'node:fs';\nwriteFileSync('a.txt', 'two\\n');\nrmSync('b.txt');\n", 'b.txt': 'b\n',
    'look.mjs': "import { readFileSync } from 'node:fs';\nprocess.exit(readFileSync('a.txt', 'utf8') === 'one\\n' && readFileSync('b.txt', 'utf8') ? 0 : 1);\n" });
  const result = repo.run(['--check', 'node fix.mjs', '--check', 'node look.mjs']);
  assert.equal(result.status, 0, result.all);
  assert.deepEqual(only(repo.receipt()).changed.sort(), ['a.txt', 'b.txt']);
  assert.match(result.out, /a\.txt/);
  assert.equal(readFileSync(path.join(repo.dir, 'a.txt'), 'utf8'), 'one\n');
});

test('results of one check stay for the next: a build can be tested', t => {
  const repo = lab(t, { '.gitignore': 'dist\n', 'build.mjs': "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('dist');\nwriteFileSync('dist/x', '');\n", 'use.mjs': "import { readFileSync } from 'node:fs';\nreadFileSync('dist/x');\n" });
  const result = repo.run(['--check', 'node build.mjs', '--check', 'node use.mjs']);
  assert.equal(result.status, 0, result.all);
});

test('a check that kills its parent leaves an unfinished receipt, not the good one from yesterday', t => {
  const repo = lab(t, { 'ok.mjs': '', 'kill.mjs': "process.kill(process.ppid, 'SIGKILL');\n" });
  assert.equal(repo.run(['--check', 'node ok.mjs']).status, 0);
  assert.equal(repo.receipt().verdict, 'passed');
  const killed = repo.run(['--check', 'node kill.mjs']);
  assert.notEqual(killed.status, 0);
  assert.equal(repo.receipt().verdict, 'unfinished');
  assert.match(readFileSync(repo.file('receipt.html'), 'utf8'), /UNFINISHED/);
  assert.equal(repo.run(['verify', repo.file('receipt.json'), '--yes']).status, 1);
});

for (const [how, stop] of [['says stop', tool => tool.send('stop')], ['is gone', tool => tool.disconnect()]]) {
  test(`when the program that started it ${how}, that counts as Ctrl-C`, { timeout: 60_000 }, async t => {
    const repo = lab(t, { 'slow.mjs': 'setInterval(() => {}, 1000);\n', 'ok.mjs': '' });
    const tool = repo.start(['--check', 'node slow.mjs', '--check', 'node ok.mjs'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    while (!repo.hasReceipt()) await new Promise(resolve => setTimeout(resolve, 50));
    stop(tool);
    assert.deepEqual(await new Promise(resolve => tool.once('exit', (...how) => resolve(how))), [130, null]);
    assert.deepEqual(repo.receipt().checks.map(check => check.outcome), ['interrupted', 'not-run']);
    assert.equal(repo.receipt().verdict, 'unfinished');
  });
}

test('Ctrl-C ends the check and its children, and leaves an unfinished receipt', { skip: WINDOWS && 'Windows cannot send Ctrl-C to one process', timeout: 60_000 }, async t => {
  const repo = lab(t, { 'slow.mjs': "import { spawn } from 'node:child_process';\nconst child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\nconsole.log(child.pid);\nsetInterval(() => {}, 1000);\n", 'ok.mjs': '' });
  const tool = repo.start(['--check', 'node slow.mjs', '--check', 'node ok.mjs']);
  let log = '';
  while (!/^\d+\n/.test(log)) { await new Promise(resolve => setTimeout(resolve, 100)); try { log = readFileSync(repo.file('1.log'), 'utf8'); } catch { /* not yet */ } }
  tool.kill('SIGINT');
  assert.equal(await new Promise(resolve => tool.once('exit', resolve)), 130);
  assert.deepEqual(repo.receipt().checks.map(check => check.outcome), ['interrupted', 'not-run']);
  assert.equal(repo.receipt().verdict, 'unfinished');
  assert.throws(() => process.kill(Number(log), 0), { code: 'ESRCH' });
});

test('a program left running in the background does not hold up the receipt', { timeout: 90_000 }, async t => {
  const repo = lab(t, {});
  const [pid, stop] = ['pid', 'stop'].map(name => path.join(repo.home, name));
  // It keeps the output open and stays in the folder until it is told to go.
  repo.write({
    'stay.mjs': `import { existsSync, writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pid)}, String(process.pid));\nsetInterval(() => existsSync(${JSON.stringify(stop)}) && process.exit(), 50);\n`,
    'leave.mjs': `import { spawn } from 'node:child_process';\nimport { existsSync } from 'node:fs';\nspawn(process.execPath, ['stay.mjs'], { stdio: 'inherit', detached: ${WINDOWS} }).unref();\nconst wait = setInterval(() => existsSync(${JSON.stringify(pid)}) && clearInterval(wait), 50);\n`,
  });
  const result = repo.run(['--check', 'node leave.mjs']);
  assert.equal(result.status, 0, result.all);
  const alive = () => { try { process.kill(Number(readFileSync(pid, 'utf8')), 0); return true; } catch { return false; } };
  assert.equal(alive(), WINDOWS, 'the paper came out although it is still there; elsewhere it ends with its check');
  if (WINDOWS) assert.match(result.err, /still in use/);
  writeFileSync(stop, '');
  while (alive()) await new Promise(resolve => setTimeout(resolve, 50));
});

test('the log is complete and its hash is on the receipt; a flood is cut, and said to be cut', t => {
  const repo = lab(t, { 'talk.mjs': "process.stdout.write('out\\n'); process.stderr.write('err\\n');\n", 'flood.mjs': "const line = 'x'.repeat(1023) + '\\n';\nfor (let i = 0; i < 25 * 1024; i++) process.stdout.write(line);\nprocess.stdout.write('the last line\\n');\n" });
  repo.run(['--check', 'node talk.mjs', '--check', 'node flood.mjs']);
  const [talk, flood] = repo.receipt().checks;
  const log = readFileSync(repo.file(talk.output.file));
  assert.equal(createHash('sha256').update(log).digest('hex'), talk.output.sha256);
  assert.match(String(log), /out\n/);
  assert.match(String(log), /err\n/);
  assert.equal(flood.output.bytes, 25 * 1024 * 1024 + 14);
  assert.equal(flood.output.cut, true);
  assert.ok(readFileSync(repo.file(flood.output.file)).length < 21 * 1024 * 1024);
  assert.equal(flood.output.tail.at(-1), 'the last line');
});

test('nothing a program prints can forge a line on the paper', t => {
  const repo = lab(t, { 'forge.mjs': "console.log('\\x1b[2J\\x1b[1;1H\\x1b]0;title\\x07PASSED\\u202Eevil\\r\\x08\\x08stamp');\nprocess.exit(1);\n" });
  const result = repo.run(['--check', 'node forge.mjs', '--claim', 'all good\nPASSED\u001b[31m', '--by', 'x\n  TOTAL  9 of 9 passed']);
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(result.out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
  assert.doesNotMatch(result.out, /^\s*PASSED/m);
  assert.doesNotMatch(result.out, /^\s*TOTAL\s+9/m);
  const html = readFileSync(repo.file('receipt.html'), 'utf8');
  assert.doesNotMatch(html, /[\u202a-\u202e\u2066-\u2069]/);
});

test('when the install fails, the checks have not run, and that is what the receipt says', t => {
  const repo = lab(t, { 'bad.mjs': 'process.exit(7)\n', 'ok.mjs': '' });
  const result = repo.run(['--setup', 'node bad.mjs', '--check', 'node ok.mjs']);
  assert.equal(result.status, 1);
  assert.equal(repo.receipt().setup[0].outcome, 'failed');
  assert.equal(only(repo.receipt()).outcome, 'not-run');
  assert.match(result.out, /did not run/);
});

test('a lock file means a clean install in the copy; the original folder is not touched', { timeout: 120_000 }, t => {
  const repo = lab(t, {
    '.gitignore': 'node_modules\n',
    'dep/package.json': JSON.stringify({ name: 'dep', version: '1.0.0', main: 'index.js' }), 'dep/index.js': 'module.exports = 42;\n',
    'package.json': JSON.stringify({ name: 'app', version: '1.0.0', scripts: { test: 'node use.cjs' }, dependencies: { dep: 'file:dep' } }),
    'package-lock.json': JSON.stringify({ name: 'app', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'app', version: '1.0.0', dependencies: { dep: 'file:dep' } }, dep: { version: '1.0.0' }, 'node_modules/dep': { resolved: 'dep', link: true } } }),
    'use.cjs': "process.exit(require('dep') === 42 ? 0 : 1);\n",
  });
  const result = repo.run([]);
  assert.equal(result.status, 0, result.all);
  assert.match(repo.receipt().setup[0].command, /^npm ci/);
  assert.equal(existsSync(path.join(repo.dir, 'node_modules')), false);
});

test('--link borrows node_modules without risk to it, and never lets the live source back in', t => {
  const repo = lab(t, {
    '.gitignore': 'node_modules\n',
    'packages/shared/package.json': JSON.stringify({ name: 'shared', version: '1.0.0', main: 'index.js' }), 'packages/shared/index.js': "module.exports = 'frozen';\n",
    'use.cjs': "const fs = require('node:fs');\nif (require('dep') !== 42 || require('@scope/dep') !== 43) process.exit(2);\nconsole.log(fs.realpathSync(require.resolve('shared')));\n// npm ci empties node_modules entry by entry; do the same.\nfor (const name of fs.readdirSync('node_modules')) fs.rmSync('node_modules/' + name, { recursive: true, force: true });\n",
  });
  const modules = path.join(repo.dir, 'node_modules');
  mkdirSync(path.join(modules, '@scope'), { recursive: true });
  for (const [name, value] of [['dep', 42], ['@scope/dep', 43]]) { mkdirSync(path.join(modules, name)); writeFileSync(path.join(modules, name, 'index.js'), `module.exports = ${value};\n`); }
  symlinkSync(path.join(repo.dir, 'packages', 'shared'), path.join(modules, 'shared'), 'junction');
  const result = repo.run(['--link', 'node_modules', '--check', 'node use.cjs']);
  assert.equal(result.status, 0, result.all + readFileSync(repo.file('1.log'), 'utf8'));
  const resolved = readFileSync(repo.file('1.log'), 'utf8').trim();
  assert.ok(!resolved.toLowerCase().startsWith(repo.dir.toLowerCase()), `a workspace package came from the live folder: ${resolved}`);
  assert.deepEqual(readdirSync(modules).sort(), ['@scope', 'dep', 'shared']);
  assert.equal(readFileSync(path.join(modules, '@scope', 'dep', 'index.js'), 'utf8'), 'module.exports = 43;\n');
  assert.deepEqual(repo.receipt().code.broughtIn, [{ path: 'node_modules', how: 'linked' }]);
});

test('what a tool remembers is not lent, and where a generator writes between the packages the checks get copies', t => {
  const repo = lab(t, {
    '.gitignore': 'node_modules\nnotes\n',
    'use.cjs': "const fs = require('node:fs');\nconsole.log(fs.readdirSync('node_modules').sort().join(' '), fs.readFileSync('notes/é/文.txt', 'utf8'));\nif (fs.existsSync('node_modules/.client')) fs.writeFileSync('node_modules/.client/rates.js', 'by a check');\nfs.writeFileSync('node_modules/dep/index.js', 'by a check');\n",
  }, { name: 'zimmer é 文' });
  repo.write({ 'node_modules/dep/index.js': 'dep', 'node_modules/dep/é/a.js': 'a', 'node_modules/.cache/x': 'x', 'node_modules/.tmp/notes': 'up to date', 'node_modules/.client/rates.js': '19', 'notes/é/文.txt': 'mine' });
  const result = repo.run(['--link', 'node_modules', '--with', 'notes', '--check', 'node use.cjs']);
  assert.equal(result.status, 0, result.all);
  assert.equal(readFileSync(repo.file('1.log'), 'utf8').trim(), '.client dep mine');
  const own = name => readFileSync(path.join(repo.dir, 'node_modules', name), 'utf8');
  assert.deepEqual([own('.client/rates.js'), own('dep/index.js'), own('.tmp/notes')], ['19', 'dep', 'up to date'], 'the packages of the person are as they were');
});

test('git works in the copy like in a fresh clone, and cannot reach the original', t => {
  const repo = lab(t, { 'a.txt': 'one\n', '.gitignore': 'junk\n' });
  repo.git('tag', 'v1.2.3');
  repo.write({ 'version.mjs': "import { execFileSync } from 'node:child_process';\nconst git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();\nconsole.log(JSON.stringify([git('describe', '--tags', 'HEAD^'), git('status', '--porcelain'), git('ls-files')]));\ngit('config', 'x.y', 'z');\ngit('stash', 'list');\ngit('checkout', '-q', '-b', 'other');\n" });
  const result = repo.run(['--check', 'node version.mjs']);
  assert.equal(result.status, 0, result.all + readFileSync(repo.file('1.log'), 'utf8'));
  assert.deepEqual(JSON.parse(readFileSync(repo.file('1.log'), 'utf8')), ['v1.2.3', '', '.gitignore\na.txt\nversion.mjs']);
  assert.equal(repo.git('branch', '--show-current'), 'main');
  assert.equal(repo.git('branch', '--list', 'other'), '');
});

test('the copy is gone afterwards, and --keep keeps it', t => {
  const repo = lab(t, { 'where.mjs': 'console.log(process.cwd());\n' });
  repo.run(['--check', 'node where.mjs']);
  const gone = readFileSync(repo.file('1.log'), 'utf8').trim();
  assert.equal(path.basename(gone), path.basename(repo.dir), 'the copy keeps the name of the folder');
  assert.equal(existsSync(gone), false);
  repo.run(['--check', 'node where.mjs', '--keep']);
  const kept = readFileSync(repo.file('1.log'), 'utf8').trim();
  assert.equal(existsSync(kept), true);
  t.after(() => import('node:fs').then(fs => fs.rmSync(path.dirname(kept), { recursive: true, force: true, maxRetries: 5 })));
});

test('run from a subfolder, a check runs in the same subfolder of the copy', t => {
  const repo = lab(t, { 'web/where.mjs': "console.log(process.cwd());\n" });
  const result = repo.run(['--check', 'node where.mjs'], { cwd: path.join(repo.dir, 'web') });
  assert.equal(result.status, 0, result.all);
  assert.equal(repo.receipt().code.folder, 'web');
  assert.match(readFileSync(repo.file('1.log'), 'utf8'), /[\\/]web\s*$/);
});
