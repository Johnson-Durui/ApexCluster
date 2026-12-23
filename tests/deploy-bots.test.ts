/** deploy-bots 的 stop 只结束这个机器人：电脑重启以后，pid 文件里的旧编号可能已经是别的程序。 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const windows = process.platform === 'win32';
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('stop 不碰编号相同的别的程序；自己启动的那个照常结束；没结束的不说成已停止', { timeout: 300_000 }, async t => {
  const root = path.join(tempDir('deploy-bots-'), 'my bots');
  const pidFile = path.join(root, 'data', 'chat', 'bots', 'grokbot.pid');
  for (const dir of ['scripts', 'services/grokbot', 'data/chat/bots']) mkdirSync(path.join(root, dir), { recursive: true });
  for (const name of ['deploy-bots.ps1', 'deploy-bots.sh']) copyFileSync(path.join(scripts, name), path.join(root, 'scripts', name));
  writeFileSync(path.join(root, 'services', 'grokbot', 'server.mjs'), `import { createServer } from 'node:http';
    createServer((_q, r) => r.end(JSON.stringify({ ok: true, bot: 'grokbot' }))).listen(Number(process.env.GROKBOT_PORT), '127.0.0.1');`);
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = String((probe.address() as AddressInfo).port);
  probe.close();
  const started: number[] = [];
  const stranger: ChildProcess = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => { stranger.kill(); for (const pid of started) if (alive(pid)) process.kill(pid); });

  const bots = (action: string) => {
    // 写到文件里：在 Windows 上，机器人会继承管道，等管道关上就要等到它结束。
    const [out, err] = ['out.txt', 'err.txt'].map(name => path.join(root, name)) as [string, string];
    const files = [openSync(out, 'w'), openSync(err, 'w')] as const;
    const [shell, ...args] = windows
      ? [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'deploy-bots.ps1')]
      : ['bash', path.join(root, 'scripts', 'deploy-bots.sh')];
    const env: NodeJS.ProcessEnv = { ...process.env, GROKBOT_PORT: port };
    if (windows) env.PSModulePath = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
    const { status } = spawnSync(shell!, [...args, 'grokbot', action, '--mode', 'local'], { env, stdio: ['ignore', ...files], windowsHide: true });
    files.forEach(file => closeSync(file));
    const said = readFileSync(err, 'utf8');
    assert.equal(status, 0, said);
    return { ...JSON.parse(readFileSync(out, 'utf8').replace(/^\uFEFF/, '')) as { mode: string; healthy: boolean; pid?: number | null }, said };
  };

  writeFileSync(pidFile, `${stranger.pid}\n`);
  assert.equal(bots('status').pid, null, '别的程序的编号不是机器人的编号');
  assert.deepEqual([bots('stop').mode, existsSync(pidFile), alive(stranger.pid!)], ['stopped', false, true]);

  const { mode, pid } = bots('start');
  started.push(pid!);
  assert.equal(mode, 'local');
  assert.equal(bots('status').pid, pid);
  writeFileSync(pidFile, `${stranger.pid}\n`);
  const left = bots('stop');
  assert.deepEqual([left.mode, left.healthy, alive(stranger.pid!)], ['external', true, true]);
  assert.match(left.said, /still answers/);

  writeFileSync(pidFile, `${pid}\n`);
  assert.deepEqual([bots('stop').mode, existsSync(pidFile), alive(stranger.pid!)], ['stopped', false, true]);
  if (windows) assert.equal(alive(pid!), false);
});
