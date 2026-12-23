/** 启动不了时，终端里应该是一句说得清原因和办法的话，不是一页堆栈；窗口被关掉时，启动过的东西要一起停下。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ConfigError, loadConfig } from '../src/config.js';
import { startProblem } from '../src/server/start-problem.js';
import { makeHarness, runInput, tempDir } from './helpers.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(projectRoot, 'src', 'server', 'main.ts');
const loader = pathToFileURL(path.join(projectRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const { PATH, Path, SystemRoot, TEMP, TMP } = process.env;

/** 和 `npm start` 一样启动，但在自己的文件夹里。 */
function launch(t: TestContext, root: string, config: string | object, args = [entry]) {
  mkdirSync(path.join(root, 'config'), { recursive: true });
  writeFileSync(path.join(root, 'config', 'workbench.config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  const child = spawn(process.execPath, ['--import', loader, ...args], { cwd: root, env: { PATH: PATH ?? Path, SystemRoot, TEMP, TMP }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { child.kill(); });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const ended = new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => child.once('close', code => resolve({ code, stdout, stderr })));
  const said = async (text: string) => { while (!stdout.includes(text)) { assert.equal(child.exitCode, null, stderr); await delay(50); } };
  return { child, ended, said };
}

/** 启动后等它自己结束。 */
const start = (...args: Parameters<typeof launch>) => launch(...args).ended;

async function occupied(t: TestContext, answer: RequestListener): Promise<number> {
  const server = createServer(answer);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return (server.address() as AddressInfo).port;
}

/** 一个刚刚用过又放开的端口。不能用“别人的端口加一”：系统接下来发给别的测试的正是那一个。 */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

const mock = { adapter: 'mock', model: 'fixture-model', effort: 'low' };
const settings = (port: number) => ({ port, dataDir: 'data', workspacesRoot: 'ws', models: { claude: mock, astra: mock, sol: mock } });

test('端口被别的程序占用：一句话说清，退出码不为 0，正在运行的任务记录不动', { timeout: 120_000 }, async t => {
  const h = makeHarness({ delayMs: 60_000 }); const run = h.orch.createRun(runInput('preference'));
  t.after(() => h.orch.shutdown());
  while (!h.orch.getRun(run.id).tasks.every(task => task.status === 'running' && task.lastProgress)) await delay(20);
  const record = path.join(h.config.dataDir, 'runs', run.id, 'run.json'), before = readFileSync(record, 'utf8');
  const port = await occupied(t, (_req, res) => res.end('<h1>别的网站</h1>'));
  const { code, stdout, stderr } = await start(t, h.dir, settings(port));
  assert.equal(code, 1);
  assert.match(stderr, new RegExp(`端口 ${port} 正被另一个程序使用.*"port"`, 's'));
  assert.doesNotMatch(stderr + stdout, /^\s+at |EADDRINUSE|http:\/\/127/m);
  assert.equal(readFileSync(record, 'utf8'), before);
});

test('工作台已经在运行：给出它的地址，不建议另开一个', { timeout: 120_000 }, async t => {
  const port = await occupied(t, (req, res) => res.end(JSON.stringify(req.url === '/api/health' ? { ok: true, mode: 'local', time: '' } : {})));
  const { code, stderr } = await start(t, tempDir('start-twice-'), settings(port));
  assert.equal(code, 1);
  assert.match(stderr, new RegExp(`已经在运行.*http://127\\.0\\.0\\.1:${port}`));
  assert.doesNotMatch(stderr, /config|^\s+at /m);
});

test('两个工作台不能共用一个数据文件夹：后来的说出前一个在哪里，什么都不动；前一个崩溃以后照常启动', { timeout: 400_000 }, async t => {
  const root = tempDir('start-shared-'), data = path.join(root, 'data');
  const ports = [];
  for (let i = 0; i < 2; i++) { const probe = createServer(); await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve)); ports.push((probe.address() as AddressInfo).port); probe.close(); }
  const [first, second] = ports as [number, number];
  const one = launch(t, root, settings(first));
  await one.said(`http://127.0.0.1:${first}`);
  const files = () => readdirSync(data, { recursive: true, encoding: 'utf8' }).sort().map(name => `${name} ${statSync(path.join(data, name)).mtimeMs}`);
  const before = files();

  const refused = (name: string, args?: string[]) => {
    const other = launch(t, tempDir(name), { ...settings(second), dataDir: data }, args);
    // 真的启动了就马上结束它，让下面的断言来说。
    other.said(`http://127.0.0.1:${second}`).then(() => other.child.kill(), () => undefined);
    return other.ended;
  };
  const two = await refused('start-second-');
  assert.equal(two.code, 1);
  assert.match(two.stderr, new RegExp(`已经在运行.*http://127\\.0\\.0\\.1:${first} .*不能共用一个数据文件夹.*"dataDir"`, 's'));
  assert.doesNotMatch(two.stderr, /^\s+at /m);
  const desktop = await refused('start-desktop-', [path.join(projectRoot, 'src', 'server', 'desktop.ts')]);
  assert.match(desktop.stdout, new RegExp(`"type":"error","message":"ApexCluster 已经在运行.*http://127\\.0\\.0\\.1:${first} `));
  assert.deepEqual(files(), before);

  one.child.kill('SIGKILL');
  await one.ended;
  const again = launch(t, root, settings(first));
  await again.said(`http://127.0.0.1:${first}`);
  again.child.kill('SIGKILL');
  await again.ended;
});

test('配置写错了：指出文件和那一项，不打印堆栈', { timeout: 120_000 }, async t => {
  const root = tempDir('start-config-');
  const { code, stderr } = await start(t, root, '{ "port": 5170, }');
  assert.equal(code, 1);
  assert.ok(stderr.includes(path.join('config', 'workbench.config.json')));
  assert.match(stderr, /不是合法的 JSON/);
  assert.doesNotMatch(stderr, /^\s+at /m);
  assert.equal(existsSync(path.join(root, 'data')), false);

  const file = path.join(root, 'config', 'workbench.config.json');
  const problem = (text: string) => { writeFileSync(file, text); try { loadConfig(file, root); } catch (error) { assert.ok(error instanceof ConfigError); return error.message; } return null; };
  assert.match(problem('{ "prot": 5170 }')!, /workbench\.config\.json.*prot/);
  assert.match(problem('{ "limits": { "rounds": "many" } }')!, /limits\.rounds：/);
  assert.equal(problem('\uFEFF{ "port": 5171 }'), null, '记事本写在文件开头的标记不算错误');
});

test('系统保留的端口另有说法；不认识的错误保留原样', async () => {
  assert.match((await startProblem(Object.assign(new Error('listen EACCES'), { code: 'EACCES', address: '127.0.0.1', port: 5170 })))!, /系统不允许使用端口 5170.*"port"/s);
  assert.equal(await startProblem(new TypeError('x is not a function')), null);
  assert.equal(await startProblem(Object.assign(new Error('EACCES: open'), { code: 'EACCES' })), null, '打不开文件不是端口的问题');
});

test('关掉终端窗口和按 Ctrl-C 一样会停下来', { timeout: 120_000 }, async t => {
  const script = path.join(tempDir('start-hangup-'), 'hangup.mjs');
  writeFileSync(script, `process.stdout.isTTY = true;
    const { startWorkbench } = await import(${JSON.stringify(pathToFileURL(entry).href)});
    startWorkbench().server.once('listening', () => process.emit('SIGHUP', 'SIGHUP'));`);
  const { code, stdout, stderr } = await start(t, path.dirname(script), settings(await freePort()), [script]);
  assert.match(stdout, /工作台已停止/, stderr);
  assert.equal(code, 0);
});
