/**
 * 一个数据文件夹同时只给一个工作台用。两个都以为记录归自己管：同一个任务会做两遍，后写的盖掉先写的。
 *
 * 占用的标记是一个本机管道，名字由文件夹算出。它随进程一起消失，崩溃或断电以后没有要清理的锁；
 * 后来的工作台连上它，读到的就是正在使用的地址。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ConfigError } from '../config.js';

const WINDOWS = process.platform === 'win32';

/** 必须在碰数据之前调用。文件夹已被占用时抛出 ConfigError，说明在哪里。返回的管道关上，文件夹就放开了。 */
export async function claimDataFolder(dataDir: string, address: string): Promise<Server | null> {
  mkdirSync(dataDir, { recursive: true });
  const folder = realpathSync.native(dataDir);
  const id = `apexcluster-${createHash('sha256').update(folder).digest('hex').slice(0, 16)}`;
  const name = WINDOWS ? `\\\\.\\pipe\\${id}` : path.join(tmpdir(), `${id}.sock`);
  for (let attempt = 1; ; attempt++) {
    const claim = createServer(socket => { socket.on('error', () => undefined).unref().end(address); });
    const problem = await new Promise<string | null>(resolve => {
      claim.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message)).listen(name, () => resolve(null));
    });
    if (!problem) return claim.on('error', () => undefined).unref();
    // 这台电脑建不了这种管道，只是少一层保护，不是不能启动的理由。
    if (problem !== 'EADDRINUSE') return null;
    const other = await ask(name);
    if (other !== null || attempt === 3) {
      const running = /^http:\/\/\S+$/.test(other ?? '') ? `ApexCluster 已经在运行，在浏览器里打开 ${other} 就行。` : '另一个 ApexCluster 正在运行，只是没有回答它的地址。';
      // 地址相同，就是同一个工作台启动了两次，不必教人怎样另开一个。
      throw new ConfigError(other === address ? running : `${running}\n两个工作台不能共用一个数据文件夹（${folder}）。想同时开两个，请在这一个的 config/workbench.config.json 里写上另外的 "dataDir"。`);
    }
    // 没有人接听。Linux 和 macOS 上，崩溃的进程会留下一个空的套接字文件。（两个工作台恰好在同一瞬间清掉它，仍会都以为自己是第一个；为这几毫秒再加一把锁不值得。）
    if (!WINDOWS) rmSync(name, { force: true });
  }
}

/** 占用者说的话；没有人接听时是 null，接了却不说话时是空字符串。 */
function ask(name: string): Promise<string | null> {
  return new Promise(resolve => {
    let text: string | null = null;
    const socket = connect(name, () => { text = ''; });
    socket.setEncoding('utf8').setTimeout(5000, () => socket.destroy());
    socket.on('data', chunk => { text = `${text ?? ''}${chunk}`.slice(0, 200); }).on('error', () => undefined).on('close', () => resolve(text));
  });
}
