/**
 * 状态与差异里的路径。
 *
 * git 平时会给名字加引号和转义，改过名的文件只写新名字、却带着旧文件的内容。私密文件不能因此露出来，
 * 普通文件也不能因此消失。这里的 git 是真的，仓库里的显示设置也换着来。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { resolveCommand } from '../src/adapters/process.js';
import { getGitDiff, getGitStatus } from '../src/chat/git-diff.js';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { tempDir } from './helpers.js';

const realGit = resolveCommand('git')!;
const LONG = Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join('');

function git(cwd: string, args: string[], input = ''): string {
  const result = spawnSync(realGit.file, [...realGit.prefixArgs, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, input, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

function repository(files: Record<string, string>) {
  const root = tempDir('git-diff-');
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  const write = (name: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), text);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  const registry = new WorkspaceRegistry(path.join(root, 'managed'));
  return { repo, write, registry, open: (dir = repo) => registry.grantLocalDirectory(dir).id };
}

test('私密文件不出现在状态和差异里，名字带空格、中文或改过名都一样；普通文件照常显示', async () => {
  const { repo, write, registry, open } = repository({
    '.env': `KEY=hidden-1\n${LONG}`, 'my dir/.env': 'KEY=hidden-2\n', '密/.env': 'KEY=hidden-3\n', '密/plain.txt': `hidden-4\n${LONG}`,
    '中文 说明.txt': 'one\n', 'old name.md': LONG, 'list.sql': '-- one\n-- two\nselect 1;\n',
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);
  git(repo, ['mv', '.env', 'settings.txt']);
  appendFileSync(path.join(repo, 'settings.txt'), 'KEY=hidden-5\n');
  git(repo, ['mv', '密/plain.txt', '密/.env.local']);
  git(repo, ['mv', 'old name.md', '新 名字.md']);
  write('my dir/.env', 'KEY=hidden-6\n');
  write('密/.env', 'KEY=hidden-7\n');
  write('新/.env', 'KEY=hidden-8\n');
  write('新/笔记.txt', 'note');
  write('中文 说明.txt', 'two\n');
  // 正文里长得像文件头的行仍然是正文。
  write('list.sql', '-- one\n++ b/made-up.txt\nselect 1;\n');
  const id = open();

  for (const settings of [{}, { 'core.quotePath': 'false' }, { 'diff.mnemonicPrefix': 'true', 'diff.renames': 'false', 'status.renames': 'false' }, { 'diff.noprefix': 'true', 'diff.renameLimit': '1' }]) {
    for (const [key, value] of Object.entries(settings)) git(repo, ['config', key, value]);
    const status = await getGitStatus(registry, id);
    const diff = await getGitDiff(registry, id);
    const label = JSON.stringify(settings);
    assert.doesNotMatch(JSON.stringify([status, diff]), /hidden|\.env|settings/, label);
    assert.deepEqual(status.files.map(file => [file.path, file.status, file.added, file.deleted]).sort(), [
      ['list.sql', 'M', 1, 1], ['中文 说明.txt', 'M', 1, 1], ['新 名字.md', 'R', 0, 0], ['新/笔记.txt', '?', 1, 0],
    ], label);
    assert.deepEqual(diff.files.map(file => [file.path, file.oldPath, file.status, file.added, file.deleted]).sort(), [
      ['list.sql', undefined, 'M', 1, 1], ['中文 说明.txt', undefined, 'M', 1, 1], ['新 名字.md', 'old name.md', 'R', 0, 0], ['新/笔记.txt', undefined, '?', 1, 0],
    ], label);
    assert.deepEqual(diff.files.find(file => file.path === 'list.sql')?.hunks[0]?.lines.map(line => [line.type, line.content]), [
      ['context', '-- one'], ['del', '-- two'], ['add', '++ b/made-up.txt'], ['context', 'select 1;'],
    ], label);
    for (const key of Object.keys(settings)) git(repo, ['config', '--unset', key]);
  }

  const only = async (name: string) => (await getGitDiff(registry, id, name)).files.map(file => file.path);
  assert.deepEqual(await only('中文 说明.txt'), ['中文 说明.txt']);
  assert.deepEqual(await only('新'), ['新/笔记.txt']);
  // 只看新名字时，git 会把改过名的文件当成新文件，整份显示。
  assert.deepEqual(await only('settings.txt'), []);
  assert.deepEqual(await only(':(glob)**'), [], '名字就是名字，不是 git 的通配写法');
});

test('只打开仓库的一个子文件夹时，看不到它外面的文件，路径从这个文件夹算起', async () => {
  const { repo, write, registry, open } = repository({ 'app/a b.txt': 'one\n', 'outside.txt': 'outside\n', 'moved.txt': `outside\n${LONG}` });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);
  write('app/a b.txt', 'two\n');
  write('app/new.txt', 'new');
  write('outside.txt', 'outside too\n');
  write('outside new.txt', 'outside');
  git(repo, ['mv', 'moved.txt', 'app/moved.txt']);
  const id = open(path.join(repo, 'app'));
  const status = await getGitStatus(registry, id), diff = await getGitDiff(registry, id);
  assert.doesNotMatch(JSON.stringify([status, diff]), /outside/);
  assert.deepEqual(status.files.map(file => [file.path, file.added, file.deleted]).sort(), [['a b.txt', 1, 1], ['new.txt', 1, 0]]);
  assert.deepEqual(diff.files.map(file => file.path).sort(), ['a b.txt', 'new.txt']);
});

test('文件夹链接不能把工作区外面的文件带进差异；补丁头部有歧义时，两个文件都不显示', async () => {
  const { repo, write, registry, open } = repository({ 'a.txt': 'one\n', '.env': `${LONG}KEY=hidden-1\n`, '.env b/n': `plain\n${LONG.replaceAll('line', 'row')}` });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);
  const outside = tempDir('git-diff-outside-');
  writeFileSync(path.join(outside, 'config'), 'hidden-2\n');
  symlinkSync(outside, path.join(repo, 'docs'), 'junction');
  write('new.txt', 'new\n');
  // 两次改名在补丁里的头部一模一样：a/.env b/n b/m
  mkdirSync(path.join(repo, 'n b'));
  git(repo, ['mv', '.env', 'n b/m']);
  git(repo, ['mv', '.env b/n', 'm']);
  for (const name of ['n b/m', 'm']) appendFileSync(path.join(repo, name), 'more\n');
  const id = open();
  const diff = await getGitDiff(registry, id);
  assert.doesNotMatch(JSON.stringify([await getGitStatus(registry, id), diff]), /hidden/);
  assert.deepEqual(diff.files.map(file => file.path).filter(name => !name.startsWith('docs')), ['new.txt']);
});

test('还没有提交的仓库，和名字里有引号、制表符的文件', async () => {
  const { repo, registry, open } = repository({ 'a.txt': 'one\n', '.env': 'KEY=hidden\n' });
  git(repo, ['add', '-A']);
  // Windows 的文件夹里放不下这样的名字，但仓库里可以有。
  const blob = git(repo, ['hash-object', '-w', '--stdin'], 'two\n').trim();
  git(repo, ['-c', 'core.protectNTFS=false', 'update-index', '-z', '--index-info'], `100644 ${blob}\todd "\t\\名.txt\0`);
  writeFileSync(path.join(repo, 'a.txt'), 'one\nmore\n');
  const id = open();
  const diff = await getGitDiff(registry, id);
  assert.doesNotMatch(JSON.stringify([await getGitStatus(registry, id), diff]), /hidden|\.env/);
  const odd = diff.files.find(file => file.path.startsWith('odd'));
  assert.equal(odd?.path, 'odd "\t\\名.txt');
  assert.ok(diff.files.some(file => file.path === 'a.txt'));
});
