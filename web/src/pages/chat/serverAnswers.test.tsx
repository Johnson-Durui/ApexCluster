// @vitest-environment happy-dom
// What the server says about lost, skipped and ended things has to reach the person, in the place where they look.
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import RunPage from '../run/RunPage';
import { useChatStream } from './hooks/useChatStream';
import { DiffReviewPane } from './surfaces/DiffReviewPane';
import { FolderPickerModal } from './surfaces/FolderPickerModal';
import { TerminalPane } from './surfaces/TerminalPane';
import { ServerNotices } from './thread/ServerNotices';
import { Thread } from './thread/Thread';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
/** A number refuses with that status and the text; anything else is the answer. */
let answers: Record<string, unknown>;
let asked: { call: string; body?: Record<string, unknown> }[];

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); asked = [];
  answers = { 'GET /api/session': { token: 't' } };
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const call = `${init.method ?? 'GET'} ${path}`;
    asked.push({ call, ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    const answer = answers[call] ?? [404, `unexpected ${call}`];
    return Array.isArray(answer) ? new Response(JSON.stringify({ error: answer[1] }), { status: answer[0] as number }) : new Response(JSON.stringify(answer));
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const show = async (page: ReactElement) => { await act(async () => root.render(page)); await settle(); };
const button = (name: string) => [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === name)!;
const press = async (name: string) => { await act(async () => button(name).click()); await settle(); };
const type = async (label: string, value: string) => {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
};

it('says at the top of the page what the program repaired, until somebody has read it', async () => {
  const lost = '聊天「周报」：最后一条记录没有写完，已经去掉。';
  answers['GET /api/health'] = { ok: true, notices: [lost] };
  await show(<ServerNotices />);
  expect(host.querySelector('[role=status]')?.textContent).toContain(lost);
  await press('知道了');
  expect(host.textContent).toBe('');

  // The same sentence stays away, a new one comes when the window is used again.
  answers['GET /api/health'] = { ok: true, notices: [lost, '日志没有写成：磁盘已满'] };
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await settle();
  expect([...host.querySelectorAll('p')].map(item => item.textContent)).toEqual(['日志没有写成：磁盘已满']);
});

it('gives the reason when a damaged chat or review run cannot be opened', async () => {
  answers['GET /api/chats/c1'] = [409, '这个聊天的记录读不出来：chat.json 已损坏。'];
  answers['GET /api/runs/r1'] = [409, '这次审查的记录读不出来：run.json 已损坏。'];
  const handoff = { current: '' };
  const Chat = () => {
    const stream = useChatStream({ chatId: 'c1', fresh: false }, handoff);
    return <Thread state={stream.state} chat={null} model={null} demo={false} loading={stream.loading} loadError={stream.loadError} onRetryLoad={stream.retryLoad} notice="" backfill={false}
      band={null} mapCollapsed onExpandMap={() => {}} welcome={null} question={null} gate={null} gateCard={null} onGate={() => {}} onOpenInspector={() => {}} older={{ available: false, loading: false, error: '', onLoad: () => {} }} composer={null} />;
  };
  await show(<Chat />);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('这个聊天的记录读不出来：chat.json 已损坏。');
  await show(<RunPage id="r1" />);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('这次审查的记录读不出来：run.json 已损坏。');
});

it('keeps the command and offers a new terminal when the old one has ended', async () => {
  const terminal = { id: 't1', label: 'Shell 1', cwd: 'C:/w', status: 'running' };
  answers['GET /api/terminals'] = { terminals: [terminal] };
  answers['GET /api/terminals/t1/snapshot'] = { ...terminal, output: '$ ' };
  answers['POST /api/terminals/t1/input'] = [409, '这个终端已经结束，不能再输入。请新开一个终端。'];
  answers['POST /api/terminals'] = { terminal: { ...terminal, id: 't2', label: 'Shell 2' } };
  await show(<TerminalPane workspaceId="w1" />);
  expect(button('再开一个')).toBeUndefined();
  const line = await type('命令', 'npm test');
  await press('运行');
  expect(host.textContent).toContain('这个终端已经结束，不能再输入。');
  expect(line.value).toBe('npm test');

  await press('再开一个');
  expect(asked.filter(item => item.call === 'POST /api/terminals')).toHaveLength(1);
  expect(button('再开一个')).toBeUndefined();
  expect(line.value).toBe('npm test');
});

it('takes the folder that stands in the box, opened or not, and offers separate copies as well', async () => {
  answers['GET /api/workspaces/browse'] = { currentDir: 'C:/work', parentDir: null, roots: [], entries: [] };
  answers['POST /api/workspaces/grant'] = { workspace: { id: 'w2', path: 'C:/else/shop', label: 'shop' } };
  const granted: string[] = [];
  const paths = () => asked.filter(item => item.call === 'POST /api/workspaces/grant').map(item => (item.body as { path: string }).path);
  await show(<FolderPickerModal workspaces={[]} onGranted={item => granted.push(item.id)} onSelectWorkspace={() => {}} onClose={() => {}} />);
  expect([...document.querySelectorAll('.fp-modal [role=tab]')].map(item => item.textContent!.trim())).toEqual(['文件夹', '工作副本']);
  await press('就用这个文件夹');
  await type('现在的文件夹', ' C:/else/shop ');
  await press('就用这个文件夹');
  // An empty box means the folder that is open.
  await type('现在的文件夹', '');
  await press('就用这个文件夹');
  expect(paths()).toEqual(['C:/work', 'C:/else/shop', 'C:/work']);
  expect(granted).toHaveLength(3);
});

it('begins with the project that was used last, names all it knows, and does not mind that the folder is gone', async () => {
  const grant = (id: string, grantedAt: string, more = {}) => ({ id, path: `C:/${id}`, name: id, version: 1, active: true, grantedAt, ...more });
  const known = [grant('old', '2026-12-01'), grant('new', '2026-12-20'), grant('closed', '2026-12-24', { active: false })];
  const looked = () => asked.filter(item => item.call.startsWith('GET /api/workspaces/browse')).map(item => decodeURIComponent(item.call.split('?')[1] ?? ''));
  const names = () => [...document.querySelectorAll('.fp-projects button')].map(item => item.textContent);
  answers['GET /api/workspaces/browse?dir=C%3A%2Fnew'] = { currentDir: 'C:/new', parentDir: 'C:/', roots: [], entries: [] };
  answers['GET /api/workspaces/browse'] = { currentDir: 'C:/program', parentDir: null, roots: [], entries: [] };
  const taken: string[] = [];
  await show(<FolderPickerModal key="a" workspaces={known} onGranted={() => {}} onSelectWorkspace={id => taken.push(id)} onClose={() => {}} />);
  expect([looked(), names()]).toEqual([['dir=C:/new'], ['newC:/new', 'oldC:/old']]);
  await act(async () => document.querySelectorAll<HTMLButtonElement>('.fp-projects button')[1]!.click());
  expect(taken).toEqual(['old']);
  // Used since, so it stands first now. Its folder cannot be opened any more, and the window opens all the same.
  localStorage.setItem('workbench:last-project', 'old');
  await show(<FolderPickerModal key="b" workspaces={known} onGranted={() => {}} onSelectWorkspace={() => {}} onClose={() => {}} />);
  expect([looked().slice(1), names()[0]]).toEqual([['dir=C:/old', ''], 'oldC:/old']);
  expect(document.querySelector<HTMLInputElement>('.fp-path-bar input')!.value).toBe('C:/program');
  expect(document.querySelector('.fp-modal [role=alert]')).toBeNull();
});

it('shows why the list of changes or a new worktree may not be what git shows elsewhere', async () => {
  const filter = '这个仓库的设置要求用它自己指定的程序处理部分文件（lfs）。工作台没有运行这些程序。';
  answers['GET /api/workspaces/w1/git/status'] = { isGitRepo: true, branch: 'main', ahead: 0, behind: 0, totalAdded: 0, totalDeleted: 0, files: [], notices: [filter] };
  answers['GET /api/workspaces/w1/git/diff'] = { files: [] };
  await show(<DiffReviewPane workspaceId="w1" />);
  expect(host.querySelector('.quiet-notice')?.textContent).toBe(filter);

  const old = '分支 try 早已存在，这个工作树打开的是它原来的内容。';
  const worktree = { id: 'x', path: 'C:/x', branch: 'try', head: 'a', isMain: false, dirtyCount: 0, added: 0, deleted: 0 };
  answers['GET /api/workspaces/w1/worktrees'] = { supported: true, worktrees: [worktree] };
  answers['POST /api/workspaces/w1/worktrees'] = { worktree, notices: [old] };
  await show(<FolderPickerModal workspaces={[{ id: 'w1', path: 'C:/w', name: 'w', version: 1, active: true, grantedAt: '' }]} selectedWorkspaceId="w1" initialTab="worktrees" onGranted={() => {}} onSelectWorkspace={() => {}} onClose={() => {}} />);
  await type('副本的名字', 'try');
  await act(async () => document.querySelector<HTMLFormElement>('.fp-wt-form')!.requestSubmit());
  await settle();
  expect(document.querySelector('.fp-wt-form')).toBeTruthy();
  expect([...document.querySelectorAll('.quiet-notice')].map(item => item.textContent)).toEqual([old]);
});
