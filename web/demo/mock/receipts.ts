// Receipts of a folder in the online demo: two earlier ones, and a new one that takes three seconds to print.
import type { ReceiptEntry, ReceiptOverview } from '../../../src/receipts/types';
import type { ReceiptOrder, ReceiptReading } from '../../src/lib/receipts';
import { DEMO_CHECKS, folderReceipt, printing } from '../scenario/receipts';
import { fail, json, route } from './router';

const PRINTING_MS = 3000;
interface Printed { entry: ReceiptEntry; claim: string | null; by: string | null; readyAt: number }
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const earlier = (id: string, minutes: number, verdict: 'passed' | 'failed', claim: string): Printed =>
  ({ entry: { id, source: 'workbench', state: 'done', startedAt: ago(minutes), verdict, checks: DEMO_CHECKS }, claim, by: null, readyAt: 0 });
const pile: Printed[] = [earlier('demo-2', 42, 'passed', '所有测试都通过'), earlier('demo-1', 51, 'failed', '所有测试都通过')];

function now(item: Printed): Printed {
  if (item.entry.state === 'running' && Date.now() >= item.readyAt) item.entry = { ...item.entry, state: 'done', verdict: 'passed' };
  return item;
}

function read(id: string): ReceiptReading | null {
  const item = pile.find(({ entry }) => entry.id === id);
  if (!item) return null;
  const { entry, claim, by } = now(item);
  return entry.state === 'running'
    ? { entry, record: printing(entry.startedAt), intact: true, since: entry.startedAt }
    : { entry, record: folderReceipt(entry.startedAt, entry.verdict as 'passed' | 'failed', claim, by), intact: true };
}

export function install(): void {
  route('GET', '/api/workspaces/:id/receipts', () => json({ checks: DEMO_CHECKS, setup: null, receipts: pile.map(item => now(item).entry) } satisfies ReceiptOverview));
  route('POST', '/api/workspaces/:id/receipts', req => {
    const order = req.body as ReceiptOrder;
    if (order.checks.some(check => !DEMO_CHECKS.includes(check))) return fail(409, '在线演示不会真的运行命令，只能演示 npm test。装到自己的电脑上，就能检查你自己的代码。');
    const entry: ReceiptEntry = { id: `demo-${pile.length + 1}`, source: 'workbench', state: 'running', startedAt: ago(0), checks: order.checks };
    pile.unshift({ entry, claim: order.claim ?? null, by: order.by ?? null, readyAt: Date.now() + PRINTING_MS });
    return json(entry, 201);
  });
  route('GET', '/api/workspaces/:id/receipts/:rid', req => { const found = read(req.params.rid); return found ? json(found) : fail(404, '没有这张收据'); });
  route('POST', '/api/workspaces/:id/receipts/:rid/stop', req => {
    const index = pile.findIndex(({ entry }) => entry.id === req.params.rid);
    if (index < 0) return fail(404, '没有这张收据');
    pile[index].entry = { ...pile[index].entry, state: 'none', problem: '打印中途停了。' };
    return json({ entry: pile[index].entry, record: null, intact: false } satisfies ReceiptReading);
  });
  route('GET', '/api/workspaces/:id/receipts/:rid/page', () => fail(409, '在线演示不保存文件。'));
}
