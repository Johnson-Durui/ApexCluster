import { ConfigError } from '../config.js';

/** 预料之中的启动失败：说清原因和办法。不认识的错误返回 null，那时需要的是完整的堆栈。 */
export async function startProblem(error: unknown): Promise<string | null> {
  if (error instanceof ConfigError) return error.message;
  const { code, address, port } = error as { code?: string; address?: string; port?: number };
  if (!port || (code !== 'EADDRINUSE' && code !== 'EACCES')) return null;
  const other = port === 5171 ? 5172 : 5171;
  const change = `在 config/workbench.config.json 里写上 "port": ${other}（没有这个文件就新建，内容是 {"port": ${other}}），再启动一次。`;
  if (code === 'EACCES') return `系统不允许使用端口 ${port}，多半是系统自己保留了它。请换一个端口：${change}`;
  const url = `http://${address}:${port}`;
  return await isWorkbench(url) ? `ApexCluster 已经在运行，在浏览器里打开 ${url} 就行。`
    : `端口 ${port} 正被另一个程序使用，工作台没有启动。请关掉那个程序，或者换一个端口：${change}`;
}

async function isWorkbench(url: string): Promise<boolean> {
  try {
    const health = await (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) })).json() as { ok?: unknown; mode?: unknown } | null;
    return health?.ok === true && health.mode === 'local';
  } catch { return false; }
}
