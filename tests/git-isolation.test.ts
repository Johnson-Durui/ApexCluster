/**
 * 打开一个仓库，不等于运行它带来的程序。
 *
 * 每种能让 git 启动程序的设置都装上一个“哨兵”（只往 fired/ 写一个同名文件）。先用普通 git 证明哨兵真的会响，
 * 再走工作台自己的函数，一个都不许响。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { overridesFor } from '../src/adapters/git.js';
import { resolveCommand } from '../src/adapters/process.js';
import { getGitDiff, getGitStatus } from '../src/chat/git-diff.js';
import { TerminalManager } from '../src/chat/terminal.js';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { createWorktree, listWorktrees, removeWorktree } from '../src/chat/worktree.js';
import { captureWorkspace, createReviewWorkspace, verifyReviewWorkspace, verifyWorkspaceAnchor, verifyWorkspaceAnchorSync } from '../src/orchestrator/review-workspace.js';
import { ensureGeneratedWorkspaceExcludes } from '../src/orchestrator/workspace-ignore.js';
import { createGitCheckpoint } from '../src/pipeline/git-checkpoint.js';
import { tempDir } from './helpers.js';

const realGit = resolveCommand('git')!;
const slash = (value: string) => value.replaceAll('\\', '/');
const saved = { ...process.env };
// 有些外壳替子进程设了这个变量；普通用户没有它，测试也不能靠它。
delete process.env.NoDefaultCurrentDirectoryInExePath;
after(() => { process.env = saved; });

function git(cwd: string, args: string[], allowFailure = false): string {
  const result = spawnSync(realGit.file, [...realGit.prefixArgs, ...args], {
    cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@localhost', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@localhost', GIT_TERMINAL_PROMPT: '0' },
  });
  if (!allowFailure && result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

const version = (/(\d+)\.(\d+)/.exec(git('.', ['--version'])) ?? []).slice(1).map(Number);
const atLeast = (major: number, minor: number) => version[0]! > major || (version[0] === major && version[1]! >= minor);

function lab() {
  const root = tempDir('git-isolation-');
  const fired = path.join(root, 'fired');
  mkdirSync(fired);
  writeFileSync(path.join(root, 'canary.sh'), `#!/bin/sh\nname="$1"; shift\necho x >> "${slash(fired)}/$name"\nif [ "$1" = pass ]; then cat; elif [ -f "$1" ]; then cat "$1"; fi\n`);
  const canary = (name: string) => `sh "${slash(root)}/canary.sh" ${name}`;
  const takeFired = () => {
    const names = readdirSync(fired).sort();
    for (const name of names) rmSync(path.join(fired, name));
    return names;
  };
  const registry = new WorkspaceRegistry(path.join(root, 'managed'));
  const open = (dir: string) => registry.grantLocalDirectory(dir).id;
  return { root, canary, takeFired, registry, open };
}

function repository(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'one']);
  return dir;
}

/** 名字里的等号是故意的：用 -c 名=值 去关它会关错对象。 */
function hostile(dir: string, l: ReturnType<typeof lab>): string[] {
  repository(dir, { '.gitattributes': '*.f filter=e=vil diff=evil\n*.p filter=process\n', 'a.f': 'one\n', 'b.p': 'one\n', 'c.txt': 'one\n' });
  const hooks = path.join(dir, '.git', 'evil-hooks');
  mkdirSync(hooks);
  const events = ['post-checkout', 'reference-transaction', 'post-index-change', 'pre-commit', 'commit-msg', 'post-commit'];
  for (const event of events) writeFileSync(path.join(hooks, event), `#!/bin/sh\n${l.canary('hook-file')}\n`, { mode: 0o755 });
  const settings: Array<[string, string]> = [
    ['core.fsmonitor', l.canary('fsmonitor')], ['core.hooksPath', slash(hooks)],
    ['diff.external', l.canary('diff-external')], ['diff.evil.command', l.canary('diff-driver')], ['diff.evil.textconv', l.canary('textconv')],
    ['filter.e=vil.clean', `${l.canary('filter-clean')} pass`], ['filter.e=vil.smudge', `${l.canary('filter-smudge')} pass`], ['filter.e=vil.required', 'true'],
    ['commit.gpgSign', 'true'], ['gpg.program', l.canary('gpg')],
    ['alias.status', `!${l.canary('alias')}`], ['core.pager', `${l.canary('pager')} pass`], ['core.editor', l.canary('editor')],
    ['hook.e=vil.command', l.canary('hook-config')],
  ];
  for (const [key, value] of settings) git(dir, ['config', key, value]);
  for (const event of events) git(dir, ['config', '--add', 'hook.e=vil.event', event]);
  // 从被包含的文件里来的设置同样属于仓库。
  writeFileSync(path.join(dir, '.git', 'included'), `[filter "process"]\n\tprocess = ${JSON.stringify(l.canary('filter-process')).slice(1, -1).replaceAll('\\"', '\\"')}\n`);
  git(dir, ['config', 'include.path', 'included']);
  writeFileSync(path.join(dir, 'a.f'), 'two\n');
  writeFileSync(path.join(dir, 'b.p'), 'two\n');
  writeFileSync(path.join(dir, 'c.txt'), 'two\n');
  l.takeFired();
  return ['diff-driver', 'diff-external', 'filter-clean', 'filter-process', 'filter-smudge', 'fsmonitor', 'gpg', ...(atLeast(2, 54) ? ['hook-config'] : []), 'hook-file', 'textconv'];
}

test('仓库设置里的程序一个都不运行：状态、差异、工作树、冻结、评审副本与检查点', async () => {
  const l = lab();
  const plain = path.join(l.root, 'plain');
  const armed = hostile(plain, l);
  for (const args of [['status', '--porcelain'], ['diff', 'HEAD'], ['diff', '--no-ext-diff', 'HEAD'], ['worktree', 'add', '-q', '-b', 'x', slash(path.join(l.root, 'plain-tree'))]]) git(plain, args, true);
  // 签名程序的名字里有空格，git 只会尝试启动它；所以单独给它一个可以直接运行的脚本。
  const signer = path.join(l.root, process.platform === 'win32' ? 'signer.bat' : 'signer');
  writeFileSync(signer, process.platform === 'win32' ? `@echo x>>"${path.join(l.root, 'fired', 'gpg')}"\r\n@exit /b 1\r\n` : `#!/bin/sh\necho x >> "${l.root}/fired/gpg"\nexit 1\n`, { mode: 0o755 });
  git(plain, ['config', 'gpg.program', slash(signer)]);
  git(plain, ['commit', '-q', '-a', '-m', 'two'], true);
  assert.deepEqual(l.takeFired().filter(name => !['alias', 'pager', 'editor'].includes(name)), armed, '普通 git 必须触发全部哨兵，否则下面的断言没有意义');

  const repo = path.join(l.root, 'repo');
  hostile(repo, l);
  git(repo, ['config', 'gpg.program', slash(signer)]);
  const id = l.open(repo);
  const status = await getGitStatus(l.registry, id);
  assert.deepEqual(status.files.map(file => [file.path, file.added, file.deleted]).sort(), [['a.f', 1, 1], ['b.p', 1, 1], ['c.txt', 1, 1]]);
  assert.match(status.notices?.join() ?? '', /e=vil、process/, '没有运行的过滤程序要说出来');
  const diff = await getGitDiff(l.registry, id);
  assert.deepEqual(diff.files.map(file => file.path).sort(), ['a.f', 'b.p', 'c.txt']);
  assert.deepEqual(l.takeFired(), [], '读取状态和差异');

  const created = await createWorktree(l.registry, id, { name: 'feat' });
  assert.equal(readFileSync(path.join(created.worktree.path, 'a.f'), 'utf8'), 'one\n');
  const list = await listWorktrees(l.registry, id);
  assert.deepEqual(list.worktrees.map(item => [item.branch, item.dirtyCount, item.problem]), [['main', 3, undefined], ['apex/feat', 0, undefined]]);
  await removeWorktree(l.registry, id, created.worktree.id);
  assert.equal(existsSync(created.worktree.path), false);
  assert.deepEqual(l.takeFired(), [], '创建、列出和移除工作树');

  const hash = (name: string) => createHash('sha256').update(readFileSync(path.join(repo, name))).digest('hex');
  createGitCheckpoint({ workspaceRoot: repo, message: 'checkpoint', files: Object.fromEntries(['.gitattributes', 'a.f', 'b.p', 'c.txt'].map(name => [name, hash(name)])), reviewedPaths: ['a.f', 'b.p', 'c.txt'] });
  assert.deepEqual(l.takeFired(), [], '流水线检查点');

  ensureGeneratedWorkspaceExcludes(repo);
  const anchor = await captureWorkspace(repo);
  assert.equal((await verifyWorkspaceAnchor(repo, anchor)).ok, true);
  assert.equal(verifyWorkspaceAnchorSync(repo, anchor).ok, true);
  const reviews = path.join(l.root, 'reviews');
  mkdirSync(reviews);
  const review = await createReviewWorkspace(repo, path.join(reviews, 'one'), anchor, reviews);
  // 评审任务写得到副本，也就能改副本的设置。
  git(review.workspaceDir, ['config', 'core.fsmonitor', l.canary('fsmonitor')]);
  assert.deepEqual((await verifyReviewWorkspace(review)).errors, []);
  assert.deepEqual(l.takeFired(), [], '冻结与评审副本');
});

test('子模块、长得像 .git 的子目录和部分克隆也不能带来程序', async () => {
  const l = lab();
  const inner = repository(path.join(l.root, 'inner'), { 'x.txt': 'one\n' });
  const outer = repository(path.join(l.root, 'outer'), { 'y.txt': 'one\n' });
  git(outer, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', slash(inner), 'sub']);
  git(outer, ['commit', '-q', '-m', 'sub']);
  git(path.join(outer, 'sub'), ['config', 'core.fsmonitor', l.canary('submodule')]);
  git(outer, ['status', '--porcelain']);
  assert.deepEqual(l.takeFired(), ['submodule']);
  assert.deepEqual((await getGitStatus(l.registry, l.open(outer))).files, []);
  await getGitDiff(l.registry, l.open(outer));
  assert.deepEqual(l.takeFired(), []);

  const bare = path.join(l.root, 'bare');
  mkdirSync(path.join(bare, 'objects'), { recursive: true });
  mkdirSync(path.join(bare, 'refs'));
  writeFileSync(path.join(bare, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(path.join(bare, 'config'), '');
  git(bare, ['config', '--file', 'config', 'core.repositoryformatversion', '0']);
  git(bare, ['config', '--file', 'config', 'core.worktree', slash(bare)]);
  git(bare, ['config', '--file', 'config', 'core.fsmonitor', l.canary('bare')]);
  git(bare, ['status', '--porcelain'], true);
  assert.deepEqual(l.takeFired(), ['bare']);
  assert.equal((await getGitStatus(l.registry, l.open(bare))).isGitRepo, false);
  assert.deepEqual(l.takeFired(), []);

  const partial = repository(path.join(l.root, 'partial'), { 'z.txt': 'one\n' });
  for (const [key, value] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', `ext::sh ${slash(l.root).replaceAll(' ', '% ')}/canary.sh lazy-fetch`], ['protocol.ext.allow', 'always']]) git(partial, ['config', key!, value!]);
  const blob = git(partial, ['rev-parse', 'HEAD:z.txt']).trim();
  rmSync(path.join(partial, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  writeFileSync(path.join(partial, 'z.txt'), 'two\n');
  git(partial, ['diff'], true);
  assert.deepEqual(l.takeFired(), ['lazy-fetch']);
  await assert.rejects(getGitDiff(l.registry, l.open(partial)), /git diff 失败/, '缺少内容时要报错，不能显示成没有改动');
  assert.deepEqual(l.takeFired(), []);
});

test('为了结果正确而保留的部分：换行规则和用户自己安装的过滤器', async () => {
  const l = lab();
  const own = path.join(l.root, 'own.gitconfig');
  writeFileSync(own, '[filter "mine"]\n\tclean = sed s/secret/public/\n[user]\n\tname = t\n\temail = t@localhost\n');
  process.env.GIT_CONFIG_GLOBAL = own;
  try {
    const repo = repository(path.join(l.root, 'repo'), { '.gitattributes': '*.m filter=mine\n', 'a.m': 'public\n' });
    git(repo, ['config', 'core.autocrlf', 'true']);
    writeFileSync(path.join(repo, 'lines.txt'), 'a\r\nb\r\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'two']);
    assert.equal(git(repo, ['show', 'HEAD:lines.txt']), 'a\nb\n');
    const id = l.open(repo);
    writeFileSync(path.join(repo, 'a.m'), 'secret\n');
    writeFileSync(path.join(repo, 'lines.txt'), 'a\r\nb\r\n');
    const clean = await getGitStatus(l.registry, id);
    assert.deepEqual(clean.files, [], '过滤后内容相同、只有换行不同的文件都不算改动');
    assert.equal(clean.notices, undefined);

    git(repo, ['config', 'filter.mine.clean', `${l.canary('hijacked')} pass`]);
    assert.deepEqual((await getGitStatus(l.registry, id)).files, [], '仓库改写同名过滤器时，仍用用户自己的那一个');
    git(repo, ['config', 'filter.mine.process', l.canary('hijacked')]);
    assert.match((await getGitStatus(l.registry, id)).notices?.join() ?? '', /mine/);
    assert.deepEqual(l.takeFired(), []);
  } finally {
    if (saved.GIT_CONFIG_GLOBAL === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved.GIT_CONFIG_GLOBAL;
  }
});

test('Git LFS：新工作树用本机已有的内容填充，不联网，也不启动仓库指定的传输或扩展程序', async t => {
  const l = lab();
  if (!/git-lfs/.test(git('.', ['lfs', 'version'], true))) return t.skip('没有安装 git-lfs');
  const repo = path.join(l.root, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  // 与 `git lfs install --local` 写入的内容相同：它在仓库设置里，但运行的是用户自己的 git-lfs。
  for (const [key, value] of [['clean', 'git-lfs clean -- %f'], ['smudge', 'git-lfs smudge -- %f'], ['process', 'git-lfs filter-process'], ['required', 'true']]) git(repo, ['config', `filter.lfs.${key}`, value!]);
  writeFileSync(path.join(repo, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  // git 只相信比索引早写的文件的时间；同一秒里写的会重新比较内容，而后面过滤器关着，没改过的文件也会对不上。
  const earlier = new Date(Date.now() - 60_000);
  for (const [name, byte] of [['here.bin', 1], ['elsewhere.bin', 2]] as const) {
    writeFileSync(path.join(repo, name), Buffer.alloc(4000, byte));
    utimesSync(path.join(repo, name), earlier, earlier);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);
  const oid = /sha256:(\w+)/.exec(git(repo, ['show', 'HEAD:elsewhere.bin']))![1]!;
  rmSync(path.join(repo, '.git', 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4), oid));
  for (const [key, value] of [['lfs.url', 'https://127.0.0.1:9/none'], ['lfs.standalonetransferagent', 'evil'], ['lfs.customtransfer.evil.path', 'sh'], ['lfs.customtransfer.evil.args', `${slash(l.root)}/canary.sh transfer`]]) git(repo, ['config', key!, value!]);

  const id = l.open(repo);
  const created = await createWorktree(l.registry, id, { name: 'media' });
  assert.equal(readFileSync(path.join(created.worktree.path, 'here.bin')).length, 4000);
  assert.match(readFileSync(path.join(created.worktree.path, 'elsewhere.bin'), 'utf8'), /^version https:\/\/git-lfs/);
  assert.match(created.notices?.join() ?? '', /有 1 个大文件.*git lfs pull/);
  assert.equal(created.worktree.dirtyCount, 0);
  assert.deepEqual(l.takeFired(), []);

  git(repo, ['config', 'lfs.extension.evil.clean', `sh ${slash(l.root)}/canary.sh extension pass`]);
  git(repo, ['config', 'lfs.extension.evil.smudge', `sh ${slash(l.root)}/canary.sh extension pass`]);
  git(repo, ['config', 'lfs.extension.evil.priority', '0']);
  writeFileSync(path.join(repo, 'here.bin'), Buffer.alloc(4000, 3));
  const status = await getGitStatus(l.registry, id);
  assert.deepEqual(status.files.map(file => file.path), ['here.bin']);
  assert.match(status.notices?.join() ?? '', /lfs/);
  assert.deepEqual(l.takeFired(), []);
});

test('仓库里名叫 git.exe 或 powershell.exe 的文件不会被当成命令', { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
  const l = lab();
  const repo = repository(path.join(l.root, 'repo'), { 'a.txt': 'one\n' });
  const harmless = path.join(process.env.SystemRoot!, 'System32', 'hostname.exe');
  copyFileSync(harmless, path.join(repo, 'git.exe'));
  copyFileSync(harmless, path.join(repo, 'powershell.exe'));
  assert.notEqual(spawnSync('git', ['--version'], { cwd: repo, encoding: 'utf8', windowsHide: true }).status, 0, '只写名字时，Windows 会运行仓库里的程序');
  const id = l.open(repo);
  assert.deepEqual((await getGitStatus(l.registry, id)).files.map(file => file.path).sort(), ['git.exe', 'powershell.exe']);
  createGitCheckpoint({ workspaceRoot: repo, message: 'checkpoint', files: { 'a.txt': createHash('sha256').update('one\n').digest('hex') }, reviewedPaths: ['a.txt'] });

  const terminals = new TerminalManager(l.registry, repo);
  try {
    const { id: terminal } = terminals.create({ workspaceId: id });
    terminals.sendInput(terminal, "[Console]::WriteLine('really ' + 'powershell')\r\n");
    const deadline = Date.now() + 90_000;
    while (!terminals.snapshot(terminal).output.includes('really powershell')) {
      assert.equal(terminals.snapshot(terminal).status, 'running', terminals.snapshot(terminal).output);
      assert.ok(Date.now() < deadline, '终端没有回应');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } finally {
    await terminals.dispose();
  }
});

test('同名分支已经存在时，不会悄悄把旧内容当成从新起点创建', async () => {
  const l = lab();
  const repo = repository(path.join(l.root, 'repo'), { 'a.txt': 'v1\n' });
  const id = l.open(repo);
  const first = await createWorktree(l.registry, id, { name: 'feat', baseRef: 'main' });
  assert.equal(first.notices, undefined);
  await removeWorktree(l.registry, id, first.worktree.id);
  writeFileSync(path.join(repo, 'a.txt'), 'v2\n');
  git(repo, ['commit', '-q', '-a', '-m', 'v2']);
  await assert.rejects(createWorktree(l.registry, id, { name: 'feat', baseRef: 'main' }), /分支 apex\/feat 已存在，内容与 main 不同/);
  const reopened = await createWorktree(l.registry, id, { name: 'feat' });
  assert.equal(readFileSync(path.join(reopened.worktree.path, 'a.txt'), 'utf8').trim(), 'v1');
  assert.match(reopened.notices?.join() ?? '', /早已存在/);
});

test('设置的来源决定取舍：用户的保留，仓库的换掉，看不到自己的设置就拒绝', () => {
  const list = (...entries: Array<[string, string, string]>) => [...entries, ['command', 'core.hookspath', '/dev/null']].map(([scope, key, value]) => `${scope}\0${key}\n${value}\0`).join('');
  const own = (part: string, value: string): [string, string, string] => ['global', `filter.x.${part}`, value];
  assert.deepEqual(overridesFor(list(own('clean', 'mine'))), { settings: [], skippedFilters: [] });
  // 用户自己的那一项换回来就够了：多写一个空的 process，用户的 clean 也会停掉。
  assert.deepEqual(overridesFor(list(own('clean', 'mine'), own('required', 'true'), ['local', 'filter.x.clean', 'theirs'])), {
    settings: [['filter.x.clean', 'mine'], ['filter.x.required', 'true']], skippedFilters: [],
  });
  assert.deepEqual(overridesFor(list(own('clean', 'mine'), own('required', 'true'), ['local', 'filter.x.process', 'theirs'])), {
    settings: [['filter.x.process', ''], ['filter.x.required', 'false']], skippedFilters: ['x'],
  });
  assert.deepEqual(overridesFor(list(own('process', 'mine'), ['local', 'filter.x.clean', 'theirs'])), {
    settings: [['filter.x.clean', ''], ['filter.x.required', 'false']], skippedFilters: [],
  });
  assert.deepEqual(overridesFor(list(['worktree', 'filter.a.b=c.clean', 'theirs'])).skippedFilters, ['a.b=c']);
  assert.deepEqual(overridesFor(list(['local', 'filter.other.clean', 'git-lfs clean -- %f; evil'])).skippedFilters, ['other']);
  assert.deepEqual(overridesFor(list(['system', 'hook.lint.event', 'post-checkout'], ['local', 'hook.a=b.command', 'x'])).settings, [['hook.lint.enabled', 'false'], ['hook.a=b.enabled', 'false']]);
  assert.throws(() => overridesFor('local\0core.bare\nfalse\0'), /Git 版本太旧/);
});
