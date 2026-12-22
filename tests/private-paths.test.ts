/**
 * 私密文件无论怎么写都打不开：界面的读取接口、模型的文件工具、工作树的自动复制，走的是同一套规则。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { listWorkspaceDirectory, readWorkspaceTextFile } from '../src/chat/git-diff.js';
import { locatePlain, sameName, sensitivePath, unsafeWindowsSegment } from '../src/chat/private-paths.js';
import { WorkspaceRegistry } from '../src/chat/workspace.js';
import { createWorktree } from '../src/chat/worktree.js';
import { tempDir } from './helpers.js';

const SECRET = 'KEY=do-not-show-this';
const windows = process.platform === 'win32';

function fixture() {
  const root = tempDir('private-paths-');
  const project = path.join(root, 'project');
  mkdirSync(path.join(project, '.git', 'hooks'), { recursive: true });
  mkdirSync(path.join(project, 'src'));
  for (const name of ['.env', '.git/config', '.npmrc', 'credentials.json', 'src/.env.local']) writeFileSync(path.join(project, name), SECRET);
  writeFileSync(path.join(project, 'src', 'main.ts'), 'export {};\n');
  const registry = new WorkspaceRegistry(path.join(root, 'managed'));
  const id = registry.grantLocalDirectory(project).id;
  const readers: Record<string, (file: string) => unknown> = {
    '界面': file => readWorkspaceTextFile(registry, id, file),
    '模型读取': file => registry.read(id, file),
    '模型列目录': file => registry.listFiles(id, file),
    '程序读取哈希': file => { if (registry.fileHash(id, file) === null) throw new Error('不存在'); },
  };
  return { root, project, registry, id, readers };
}

function refusedEverywhere(f: ReturnType<typeof fixture>, spellings: readonly string[]) {
  for (const spelling of spellings) {
    for (const [reader, read] of Object.entries(f.readers)) {
      assert.throws(() => read(spelling), (error: Error) => !error.message.includes(SECRET), `${reader} 打开了 ${JSON.stringify(spelling)}`);
    }
  }
}

test('名单检查真实名字；会被 Windows 改写的写法不看文件也能认出来', () => {
  for (const name of ['.env', '.ENV', '.env.local', 'a/.git/config', 'a/ID_RSA', '.config/gh/hosts.yml', 'Credentials.JSON']) assert.equal(sensitivePath(name.split('/')), true, name);
  for (const name of ['env', 'environment.ts', '.github/workflows/ci.yml', '.gitignore', '.config/app.json', 'a.env.ts']) assert.equal(sensitivePath(name.split('/')), false, name);
  for (const name of ['', '.', '..', '.env.', '.env ', '.env::$DATA', '.git::$INDEX_ALLOCATION', 'a:b', 'nul', 'CON.txt', 'com1', 'LPT¹', 'a*', 'a\u0000', 'a\nb']) {
    assert.ok(unsafeWindowsSegment(name), JSON.stringify(name));
  }
  for (const name of ['main.ts', '.env', 'ENV~1', '说明 文档.md', 'console.ts', 'a..b', '.gitignore']) assert.equal(unsafeWindowsSegment(name), undefined, name);
  assert.equal(sameName('README.md', 'readme.MD'), true);
  assert.equal(sameName('cafe\u0301', 'caf\u00e9'), true);
  assert.equal(sameName('ENV~1', '.env'), false);
});

test('私密文件的各种写法在界面和模型工具里都被拒绝，普通文件照常可读', () => {
  const f = fixture();
  refusedEverywhere(f, [
    '.env', '.ENV', './.env', 'src/../.env', '.git/config', '.git\\config', 'src/.env.local', 'credentials.json', '/.env', path.join(f.project, '.env'),
    // 以下只在 Windows 上是同一个文件；别的系统上它们不存在，结果同样是打不开。
    '.env.', '.env ', '.env...', '.env::$DATA', '.env:other', '.git::$INDEX_ALLOCATION/config', '.git./config', '.git /config', 'credentials.json.', 'credentials.json::$DATA', '.npmrc.', '.npmrc::$DATA',
    'src/.env.local.', '//?/' + path.join(f.project, '.env'),
  ]);
  for (const dir of ['.git', '.GIT', '.git.', '.git::$INDEX_ALLOCATION', '.git/hooks', 'src/../.git']) assert.throws(() => listWorkspaceDirectory(f.registry, f.id, dir), Error, dir);
  assert.deepEqual(listWorkspaceDirectory(f.registry, f.id).entries.map(entry => entry.path), ['src']);
  assert.equal(readWorkspaceTextFile(f.registry, f.id, 'src/main.ts').content, 'export {};\n');
  assert.equal(readWorkspaceTextFile(f.registry, f.id, 'src\\main.ts').path, 'src/main.ts');
  assert.equal(f.registry.read(f.id, 'src/main.ts').text, 'export {};\n');
  if (windows) assert.equal(readWorkspaceTextFile(f.registry, f.id, 'SRC/Main.ts').content, 'export {};\n', '只有大小写不同的写法仍然可用');
});

test('短文件名（ENV~1、GIT~1）按真实名字检查', t => {
  const f = fixture();
  if (!existsSync(path.join(f.project, 'ENV~1'))) return t.skip('这个磁盘不生成短文件名');
  assert.equal(readFileSync(path.join(f.project, 'ENV~1'), 'utf8'), SECRET, '系统自己确实会打开它');
  refusedEverywhere(f, ['ENV~1', 'env~1', 'GIT~1/config', 'GIT~1/hooks', 'NPMRC~1', 'CREDEN~1.JSO', 'src/ENV~1.LOC']);
  assert.throws(() => listWorkspaceDirectory(f.registry, f.id, 'GIT~1'));
  // 写入同样如此：不能覆盖，也不能往 .git 里放新文件。
  const current = createHash('sha256').update(SECRET).digest('hex');
  assert.throws(() => f.registry.write(f.id, 'ENV~1', 'x', current), /凭证/);
  assert.throws(() => f.registry.write(f.id, 'GIT~1/hooks/post-checkout', 'x', null), /凭证/);
  assert.equal(existsSync(path.join(f.project, '.git', 'hooks', 'post-checkout')), false);
  assert.equal(readFileSync(path.join(f.project, '.env'), 'utf8'), SECRET);
  // 不私密的文件：告诉调用方真实名字，而不是说文件不存在。
  writeFileSync(path.join(f.project, 'a long file name.txt'), 'hello');
  assert.throws(() => f.registry.read(f.id, 'ALONGF~1.TXT'), /a long file name\.txt/);
});

test('仓库里的链接不能绕到私密文件或工作区之外', () => {
  const f = fixture();
  const outside = path.join(f.root, 'outside');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'notes.txt'), SECRET);
  symlinkSync(path.join(f.project, '.git'), path.join(f.project, 'meta'), windows ? 'junction' : 'dir');
  symlinkSync(outside, path.join(f.project, 'docs'), windows ? 'junction' : 'dir');
  refusedEverywhere(f, ['meta/config', 'docs/notes.txt']);
  assert.throws(() => listWorkspaceDirectory(f.registry, f.id, 'meta'));
  assert.throws(() => locatePlain(f.project, 'docs/notes.txt'), /链接/);
});

test('apex.yaml 的 include 不能把密钥复制进新工作树，没有复制的要说出来', async () => {
  const f = fixture();
  const repo = path.join(f.root, 'repo');
  const outside = path.join(f.root, 'outside');
  for (const dir of [repo, path.join(repo, 'config'), outside]) mkdirSync(dir);
  const git = (...args: string[]) => { const run = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true }); assert.equal(run.status, 0, run.stderr); };
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'apex.yaml'), `include:\n${['config/local.json', '.env', './.git/config', 'extra', 'link/notes.txt', '../outside/notes.txt', 'missing.txt'].map(item => `  - ${item}\n`).join('')}`);
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  writeFileSync(path.join(repo, 'config', 'local.json'), '{}');
  mkdirSync(path.join(repo, 'extra'));
  writeFileSync(path.join(repo, '.env'), SECRET);
  writeFileSync(path.join(outside, 'notes.txt'), SECRET);
  symlinkSync(outside, path.join(repo, 'link'), windows ? 'junction' : 'dir');

  const created = await createWorktree(f.registry, f.registry.grantLocalDirectory(repo).id, { name: 'one' });
  assert.deepEqual(created.setupImported, ['config/local.json']);
  assert.deepEqual(readdirSync(created.worktree.path).sort(), ['.git', 'apex.yaml', 'config']);
  const notice = created.notices?.find(text => text.includes('include')) ?? '';
  for (const name of ['.env', '.git/config', 'link/notes.txt', '../outside/notes.txt', 'extra（只复制文件']) assert.ok(notice.includes(name), `${name}: ${notice}`);
  assert.ok(!notice.includes('missing.txt'));
});
