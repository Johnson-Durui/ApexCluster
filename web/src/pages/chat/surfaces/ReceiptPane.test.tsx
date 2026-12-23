// @vitest-environment happy-dom
// The till, used the way a person uses it: against a small stand-in for the server.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { slip } from '../../../../../receipt/src/slip.mjs';
import { zh } from '../../../../../receipt/src/words.mjs';
import { Receipt } from '../../../components/receipt/Receipt';
import { hookSettings } from '../../../lib/hook';
import type { ReceiptEntry, ReceiptReading, ReceiptRecord } from '../../../lib/receipts';
import { ReceiptPane, type ReceiptPaneProps } from './ReceiptPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const record = (more: Partial<ReceiptRecord> = {}): ReceiptRecord => ({
  format: 'apexcluster-receipt/1', tool: 'apexcluster-receipt 3.0.0', issuedAt: '2026-12-22T15:04:31+08:00',
  code: { repository: 'reading-room', folder: '', branch: 'fix/double-booking', commit: 'a'.repeat(40), base: 'a'.repeat(40), tree: '7f3a91c2e04b5d6a8f901234567890abcdef1234', changed: [{ status: 'M', path: 'a' }], added: 21, removed: 3, submodules: [], links: [], broughtIn: [], movedOn: [] },
  people: { author: 'Claude Code', checker: null }, machine: { name: 'Windows 11 x64, Node 24.14.0' }, claim: '测试全部通过', setup: [],
  checks: [
    { command: 'npm test', script: 'node --test', outcome: 'failed', exitCode: 1, durationMs: 1900, tests: [{ runner: 'node:test', total: 3, passed: 2, failed: 1, skipped: 0 }], reasons: { lines: ['a meeting may start when the last one ends'], more: 0 } },
    { command: 'npm run build', script: 'node build.js', outcome: 'passed', exitCode: 0, durationMs: 340 },
  ],
  marks: [], accepted: false, verdict: 'failed', ...more,
});
const passed = record({ verdict: 'passed', checks: record().checks.map(check => ({ ...check, outcome: 'passed' as const, exitCode: 0, reasons: undefined, tests: check.tests?.map(item => ({ ...item, passed: 3, failed: 0 })) })) });
const entry = (id: string, more: Partial<ReceiptEntry> = {}): ReceiptEntry => ({ id, source: 'workbench', state: 'done', startedAt: '2026-12-22T07:04:31.000Z', verdict: 'failed', checks: ['npm test', 'npm run build'], ...more });

let root: Root;
let host: HTMLElement;
let answers: Record<string, unknown>;
let asked: { method: string; path: string; body?: unknown }[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  localStorage.clear();
  asked = [];
  answers = { 'GET /api/session': { token: 't' } };
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    asked.push({ method, path, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const answer = answers[`${method} ${path}`];
    return answer === undefined ? new Response('{"error":"unexpected"}', { status: 404 }) : new Response(JSON.stringify(answer), { status: 200 });
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = async (ms = 0) => { for (let i = 0; i < 6; i++) await act(async () => { await vi.advanceTimersByTimeAsync(i ? 0 : ms); }); };
const show = async (props: ReceiptPaneProps) => { await act(async () => root.render(<ReceiptPane {...props} />)); await settle(); };
const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.includes(name))!;
const press = async (name: string) => { await act(async () => button(name).click()); await settle(); };
const base = '/api/workspaces/w1/receipts';

describe('the receipt pane', () => {
  it('says the same as the terminal and the saved page, row by row', () => {
    const html = renderToStaticMarkup(<Receipt record={record()} />);
    const text = html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, '');
    const words = slip(record(), zh).flatMap((row: Record<string, string>) => [row.name, row.left, row.text, row.time, row.right, row.result].filter(Boolean)).join('').replace(/\s+/g, '');
    expect(text).toBe(words);
    expect(html).toContain('data-verdict="failed"');
  });

  it('asks for a folder first, and says that nothing else is needed', async () => {
    const asks = vi.fn();
    window.addEventListener('apex:open-folder-picker', asks, { once: true });
    await show({});
    expect(host.textContent).toContain('不需要密钥');
    expect(asked).toEqual([]);
    await press('选文件夹');
    expect(asks).toHaveBeenCalledTimes(1);
  });

  it('orders the ticked checks, shows the paper while it prints, and sends a failed one back to the agent', async () => {
    answers[`GET ${base}`] = { checks: ['npm test', 'npm run build', 'npm run lint'], setup: 'npm ci', receipts: [] };
    answers[`POST ${base}`] = entry('r1', { state: 'running', verdict: undefined });
    answers[`GET ${base}/r1`] = { entry: entry('r1', { state: 'running', verdict: undefined }), record: record({ verdict: 'unfinished', checks: [{ command: 'npm test', outcome: 'interrupted' }] }), intact: true, since: new Date().toISOString() } satisfies ReceiptReading;
    const status = vi.fn();
    await show({ workspaceId: 'w1', workspaceName: 'reading-room', lastWords: '我改好了。\n\n所有 3 个测试都通过了，可以合并。', onStatus: status });

    expect(host.textContent).toContain('npm ci');
    expect(host.querySelector<HTMLInputElement>('.till-line input')!.value).toContain('测试都通过');
    await act(async () => host.querySelectorAll<HTMLInputElement>('.till-check input')[2]!.click());
    await press('开收据');
    expect(asked.find(item => item.method === 'POST')).toMatchObject({ path: base, body: { checks: ['npm test', 'npm run build'], lang: 'zh' } });
    expect(JSON.parse(localStorage.getItem('apex.receipt.order.w1')!)).toMatchObject({ off: ['npm run lint'] });

    expect(host.querySelector('.receipt')!.getAttribute('data-verdict')).toBe('running');
    expect(host.querySelector('.receipt-stamp')).toBeNull();
    expect(host.textContent).toContain('正在打印');
    expect(status).toHaveBeenLastCalledWith('running');

    answers[`GET ${base}/r1`] = { entry: entry('r1'), record: record(), intact: true };
    answers[`GET ${base}`] = { checks: ['npm test'], setup: null, receipts: [entry('r1')] };
    await settle(800);
    expect(host.querySelector('.is-fresh .receipt-stamp')!.textContent).toContain('退回');
    expect(status).toHaveBeenLastCalledWith('failed');

    const sent = vi.fn();
    window.addEventListener('apex:inject-prompt', event => sent((event as CustomEvent).detail), { once: true });
    await press('交给 AI 去改');
    expect(sent.mock.calls[0]![0].text).toContain('a meeting may start when the last one ends');
    expect(sent.mock.calls[0]![0].text).toMatch(/npm test \.+ 1\.9 秒 {2}没过/);
    const looks = asked.length;
    await settle(5000);
    expect(asked.length).toBe(looks);
  });

  it('does not hide that a receipt was edited after it was printed', async () => {
    answers[`GET ${base}`] = { checks: ['npm test'], setup: null, receipts: [entry('terminal', { source: 'terminal', verdict: 'passed' })] };
    answers[`GET ${base}/terminal`] = { entry: entry('terminal', { source: 'terminal', verdict: 'passed' }), record: passed, intact: false };
    await show({ workspaceId: 'w1' });
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('有人改过它');
    expect(button('交给 AI 去改')).toBeUndefined();
    expect(button('再开一张')).toBeDefined();
  });

  it('starts with a new order when the agent has spoken since the last receipt', async () => {
    answers[`GET ${base}`] = { checks: ['npm test'], setup: null, receipts: [entry('r1')] };
    await show({ workspaceId: 'w1', lastWords: 'Done. All tests pass.', lastWordsAt: '2026-12-22T08:00:00.000Z' });
    expect(button('开收据')).toBeDefined();
    expect(host.querySelector<HTMLInputElement>('.till-line input')!.value).toContain('All tests pass');
  });

  it('takes up what the agent says while the order is open, and never overwrites the person', async () => {
    answers[`GET ${base}`] = { checks: ['npm test'], setup: null, receipts: [] };
    const field = () => host.querySelector<HTMLInputElement>('.till-line input')!;
    await show({ workspaceId: 'w1', lastWords: '我先看看代码。' });
    expect(field().value).toBe('');
    await show({ workspaceId: 'w1', lastWords: '改好了，所有测试都通过。' });
    expect(field().value).toContain('所有测试都通过');
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), '构建也过了'); field().dispatchEvent(new Event('input', { bubbles: true })); });
    await show({ workspaceId: 'w1', lastWords: '又改了一处，测试都通过。' });
    expect(field().value).toBe('构建也过了');
  });

  it('explains in plain words why a folder can not have a receipt', async () => {
    answers[`GET ${base}`] = { problem: { code: 'not-a-repository', detail: 'F:\\notes' }, checks: [], setup: null, receipts: [] };
    await show({ workspaceId: 'w1' });
    expect(host.textContent).toContain('F:\\notes');
    expect(host.textContent).toContain('git init');
    expect(button('开一张')).toBeUndefined();
  });

  it('shows the receipt of the run first, without offering to order it again', async () => {
    answers['GET /api/chats/c1/artifacts/a1'] = { ...passed, run: { contract: '3'.repeat(64), trace: '7'.repeat(64) } };
    await show({ runUrl: '/api/chats/c1/artifacts/a1' });
    expect(host.querySelector('.receipt-stamp')!.textContent).toContain('通过');
    expect(button('再开一张')).toBeUndefined();
    expect(button('这次任务')!.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('the setting for a receipt every time', () => {
  it('is valid JSON and keeps quotes inside a check', () => {
    const settings = JSON.parse(hookSettings('Codex', ['npm test', 'node -e "1"']));
    const { command, timeout } = settings.hooks.Stop[0].hooks[0];
    expect(command).toContain('receipt.tgz hook --by "Codex" --check "npm test" --check "node -e \\"1\\""');
    expect(timeout).toBeGreaterThanOrEqual(600);
  });
});
