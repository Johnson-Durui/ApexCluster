/**
 * 状态文件的写法和读法。
 *
 * 进程随时可能被结束，机器随时可能断电。整份写的文件先写在旁边、落盘、再改名：以后读到的
 * 不是旧的就是新的。逐行追加的文件最多坏掉末尾：读之前先把没写完的部分挪开，只损失那一行。
 * 坏掉的内容不删除，以 .damaged-<时间> 留在原处；发生过什么用一句话说清楚。
 */
import { randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const NEWLINE = 0x0a;

/** 目标被别的程序占用时最多再试 `retries` 次，其间整个进程都在等；写给 0，占用的错误立刻抛给调用者。 */
export function writeFileAtomicSync(file: string, data: string | Uint8Array, retries = 10): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const handle = openSync(temp, 'wx');
    // 不先落盘，断电后可能留下名字正确、内容全是空字节的文件。
    try { writeFileSync(handle, data); fsyncSync(handle); } finally { closeSync(handle); }
    for (let attempt = 0; ; attempt++) {
      try { renameSync(temp, file); return; } catch (error) {
        // Windows 上杀毒软件和索引器会短暂占用文件。
        if (attempt >= retries || !isHeld(error)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30 * (attempt + 1));
      }
    }
  } catch (error) {
    try { unlinkSync(temp); } catch { /* 没有建成 */ }
    throw error;
  }
}

/** 文件一时被别的程序占用，过一会儿再试就好。 */
export function isHeld(error: unknown): boolean {
  return ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException | undefined)?.code ?? '');
}

/** 复制并落盘，保留权限位。只读文件打不开来落盘，由系统稍后写入。 */
export function copyFileFlushedSync(source: string, target: string): void {
  copyFileSync(source, target);
  let handle: number;
  try { handle = openSync(target, 'r+'); } catch { return; }
  try { fsyncSync(handle); } finally { closeSync(handle); }
}

/** 追加一行。中途失败（例如磁盘满）就退回原来的长度，否则下一行会接在半行后面，两行都读不出来。 */
export function appendLine(file: string, line: string, flush = false): void {
  const handle = openSync(file, 'a');
  let size = 0;
  let failed = true;
  try {
    size = fstatSync(handle).size;
    writeFileSync(handle, `${line}\n`);
    if (flush) fsyncSync(handle);
    failed = false;
  } finally {
    closeSync(handle);
    if (failed) try { truncateSync(file, size); } catch { /* 交给下次打开时处理 */ }
  }
}

/** 完整的行一共占多少字节。空字节是断电留下的：文件长度已经记下，内容还没写。 */
function completeBytes(data: Buffer): number {
  const hole = data.indexOf(0);
  return (hole < 0 ? data : data.subarray(0, hole)).lastIndexOf(NEWLINE) + 1;
}

/** 完整写入的行；末尾没写完的部分不算。 */
export function completeLines(file: string): string[] {
  const data = readFileSync(file);
  return data.toString('utf8', 0, completeBytes(data)).split('\n').filter(Boolean);
}

export interface BrokenTail { text: string; savedAs: string }

/** 挪开末尾没写完的部分，以后的行才能接着写。 */
export function cutBrokenTail(file: string): BrokenTail | undefined {
  const data = readFileSync(file);
  const keep = completeBytes(data);
  if (keep === data.length) return undefined;
  const savedAs = asideName(file);
  writeFileAtomicSync(savedAs, data.subarray(keep));
  truncateSync(file, keep);
  return { text: data.toString('utf8', keep).replace(/\0[\s\S]*$/u, ''), savedAs };
}

/** 整份读不出来的文件改名留着，原来的名字空出来。 */
export function setAside(file: string): string {
  const savedAs = asideName(file);
  renameSync(file, savedAs);
  return savedAs;
}

function asideName(file: string): string {
  return `${file}.damaged-${new Date().toISOString().replace(/\D/gu, '').slice(0, 14)}-${randomUUID().slice(0, 4)}`;
}

/** 启动以来修复过、跳过了什么。健康接口会带上，界面可以直接显示。 */
export const notices: string[] = [];

export function notice(text: string): void {
  if (notices.includes(text)) return;
  if (notices.length < 50) notices.push(text);
  console.warn(text);
}
