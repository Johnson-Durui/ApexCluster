import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { editableText, editText, type FileChange } from '../src/chat/file-changes.js';
import { CHAT_LIMITS } from '../src/chat/types.js';
import { WorkspaceRegistry, type WorkspaceSnapshot } from '../src/chat/workspace.js';
import type { ToolResultInput } from '../src/providers/types.js';
import { ask, bench, builder, say, use } from './fixtures/scripted-chat.js';
import { tempDir } from './helpers.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const index = 'import { Button } from "./ui/button";\nexport const answer = 41;\n';
const button = 'export const Button = () => null;\n';
const readme = '# Demo\n';

/** A small project in which the folder src/ui holds a single file. */
function fixture() {
  const base = tempDir('dmw-file-tools-');
  const folder = path.join(base, 'project');
  mkdirSync(path.join(folder, 'src', 'ui'), { recursive: true });
  writeFileSync(path.join(folder, 'README.md'), readme);
  writeFileSync(path.join(folder, 'src', 'index.ts'), index);
  writeFileSync(path.join(folder, 'src', 'ui', 'button.ts'), button);
  const registry = new WorkspaceRegistry(path.join(base, 'work'));
  const { id } = registry.grantLocalDirectory(folder);
  const read = (file: string) => readFileSync(path.join(folder, file), 'utf8');
  const has = (file: string) => existsSync(path.join(folder, file));
  return { base, folder, registry, id, read, has };
}

function editCopy(fx: ReturnType<typeof fixture>) {
  const baseline = fx.registry.freeze(fx.id, 'task-1');
  const copy = fx.registry.createEditCopy(baseline);
  return { baseline, copy, change: (value: FileChange) => fx.registry.snapshotChangeFile(copy, value) };
}

/** Brings everything that changed in the isolated copy back into the project. */
function integrate(fx: ReturnType<typeof fixture>, baseline: WorkspaceSnapshot, copy: WorkspaceSnapshot) {
  const frozen = fx.registry.freezeCopy(copy);
  return fx.registry.integrateEdit(fx.id, baseline, frozen, Object.values(fx.registry.snapshotChanges(baseline, frozen)).flat());
}

test('a new file brings the folders it needs: in the project, in a copy and through an integration', () => {
  const fx = fixture();
  assert.equal(fx.registry.write(fx.id, 'src/components/forms/Input.tsx', 'input\n', null).created, true);
  assert.equal(fx.read('src/components/forms/Input.tsx'), 'input\n');

  const { baseline, copy, change } = editCopy(fx);
  const target = 'src/pages/home/Hero.tsx';
  assert.equal(change({ kind: 'write', path: target, text: 'hero\n', expectedHash: null }).created, true);
  assert.equal(fx.has(target), false);
  assert.deepEqual(integrate(fx, baseline, copy).created, [target]);
  assert.equal(fx.read(target), 'hero\n');

  assert.throws(() => fx.registry.write(fx.id, 'README.md/notes.md', 'x', null), /README\.md 是文件，不是文件夹/);
  for (const file of ['../outside/x.md', '.git/hooks/pre-commit', 'src/.env.local', 'agent-outputs/x/y.md']) {
    assert.throws(() => fx.registry.write(fx.id, file, 'x', null));
  }
  assert.equal(existsSync(path.join(fx.base, 'outside')), false);
});

test('a link in the path stops new folders as well', t => {
  const fx = fixture();
  const outside = path.join(fx.base, 'elsewhere');
  mkdirSync(outside);
  try { symlinkSync(outside, path.join(fx.folder, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch { t.skip('this system does not allow links'); return; }
  assert.throws(() => fx.registry.write(fx.id, 'linked/new/file.txt', 'x', null), /链接/);
  assert.throws(() => fx.registry.changeFile(fx.id, { kind: 'rename', path: 'README.md', newPath: 'linked/README.md', expectedHash: digest(readme) }), /链接/);
  assert.deepEqual(readdirSync(outside), []);
});

test('one file can be edited in part, renamed and deleted, always from a known version', () => {
  const fx = fixture();
  const change = (value: FileChange) => fx.registry.changeFile(fx.id, value);

  const after = index.replace('41', '42');
  assert.deepEqual(change({ kind: 'edit', path: 'src/index.ts', expectedHash: digest(index), edits: [{ oldText: 'answer = 41', newText: 'answer = 42' }] }),
    { hash: digest(after), created: false, replaced: 1 });
  assert.equal(fx.read('src/index.ts'), after);
  const old = { path: 'src/index.ts', expectedHash: digest(index) };
  for (const stale of [{ kind: 'edit', ...old, edits: [{ oldText: 'a', newText: 'b' }] }, { kind: 'delete', ...old }, { kind: 'rename', ...old, newPath: 'src/main.ts' }] satisfies FileChange[]) {
    assert.throws(() => change(stale), /已被其他操作修改，拒绝覆盖.*重新用 file_read/);
  }

  assert.deepEqual(change({ kind: 'rename', path: 'src/ui/button.ts', newPath: 'src/components/button.ts', expectedHash: digest(button) }),
    { path: 'src/components/button.ts', hash: digest(button) });
  assert.equal(fx.read('src/components/button.ts'), button);
  assert.equal(fx.has('src/ui'), false, 'the folder goes with its last file');
  assert.throws(() => change({ kind: 'rename', path: 'README.md', newPath: 'src/index.ts', expectedHash: digest(readme) }), /src\/index\.ts 已经存在，拒绝覆盖/);
  assert.equal(fx.read('src/index.ts'), after);

  assert.deepEqual(change({ kind: 'delete', path: 'README.md', expectedHash: digest(readme) }), { deleted: true });
  assert.equal(fx.has('README.md'), false);
  assert.throws(() => change({ kind: 'delete', path: 'src', expectedHash: digest('') }), /这是文件夹/);
  assert.throws(() => change({ kind: 'rename', path: 'src/index.ts', newPath: '../index.ts', expectedHash: digest(after) }), /不安全的路径段/);
  assert.throws(() => change({ kind: 'rename', path: 'src/index.ts', newPath: 'src/.env', expectedHash: digest(after) }), /凭证/);
  assert.throws(() => change({ kind: 'delete', path: 'src/none.ts', expectedHash: digest('') }), /不存在/);
});

test('a script stays executable when its text changes', { skip: process.platform === 'win32' && 'Windows has no such permission' }, () => {
  const fx = fixture();
  const script = path.join(fx.folder, 'run.sh');
  writeFileSync(script, 'echo 1\n');
  chmodSync(script, 0o755);
  fx.registry.changeFile(fx.id, { kind: 'edit', path: 'run.sh', expectedHash: digest('echo 1\n'), edits: [{ oldText: '1', newText: '2' }] });
  assert.equal(fx.read('run.sh'), 'echo 2\n');
  assert.equal(statSync(script).mode & 0o777, 0o755);
});

test('a write that Windows refuses leaves the old file and nothing beside it', { skip: process.platform !== 'win32' && 'elsewhere a read-only file can be replaced' }, t => {
  const fx = fixture();
  mkdirSync(path.join(fx.folder, 'locked'));
  const file = path.join(fx.folder, 'locked', 'notes.txt');
  writeFileSync(file, 'old\n');
  chmodSync(file, 0o444);
  t.after(() => chmodSync(file, 0o666));
  assert.throws(() => fx.registry.changeFile(fx.id, { kind: 'write', path: 'locked/notes.txt', expectedHash: digest('old\n'), text: 'new\n' }), /EPERM/);
  assert.deepEqual(readdirSync(path.join(fx.folder, 'locked')), ['notes.txt']);
  assert.equal(fx.read('locked/notes.txt'), 'old\n');
});

test('an integration deletes and renames what the copy deleted and renamed', () => {
  const fx = fixture();
  const { baseline, copy, change } = editCopy(fx);
  change({ kind: 'delete', path: 'README.md', expectedHash: digest(readme) });
  change({ kind: 'rename', path: 'src/ui/button.ts', newPath: 'src/button.ts', expectedHash: digest(button) });
  assert.ok(fx.has('README.md') && fx.has('src/ui/button.ts'), 'the project stays as it is until the integration');

  const frozen = fx.registry.freezeCopy(copy);
  assert.deepEqual(fx.registry.snapshotDiff(baseline, frozen).files.map(file => [file.path, file.status]),
    [['README.md', 'deleted'], ['src/button.ts', 'added'], ['src/ui/button.ts', 'deleted']]);
  assert.throws(() => fx.registry.integrateEdit(fx.id, baseline, frozen, ['src/button.ts']), /清单外的变化：README\.md, src\/ui\/button\.ts/);
  assert.ok(fx.has('README.md'));

  const allowed = ['README.md', 'src/button.ts', 'src/ui/button.ts'];
  const result = fx.registry.integrateEdit(fx.id, baseline, frozen, allowed);
  assert.deepEqual([result.changed, result.created, result.deleted], [['src/button.ts'], ['src/button.ts'], ['README.md', 'src/ui/button.ts']]);
  assert.deepEqual([fx.has('README.md'), fx.has('src/ui'), fx.read('src/button.ts')], [false, false, button]);
  assert.deepEqual(fx.registry.integrateEdit(fx.id, baseline, frozen, allowed), result, 'the same integration does not happen twice');
});

test('changing only upper and lower case in a name works, also through an integration', () => {
  const fx = fixture();
  const { baseline, copy, change } = editCopy(fx);
  const names = (root: string) => readdirSync(path.join(root, 'src', 'ui'));
  assert.equal(change({ kind: 'rename', path: 'src/ui/button.ts', newPath: 'src/ui/Button.ts', expectedHash: digest(button) }).path, 'src/ui/Button.ts');
  assert.deepEqual(names(copy.path), ['Button.ts']);
  const result = integrate(fx, baseline, copy);
  assert.deepEqual([result.created, result.deleted], [['src/ui/Button.ts'], ['src/ui/button.ts']]);
  assert.deepEqual(names(fx.folder), ['Button.ts']);
  assert.equal(fx.read('src/ui/Button.ts'), button);
});

test('a deleted file that somebody else changed in the meantime stays', () => {
  const fx = fixture();
  const { baseline, copy, change } = editCopy(fx);
  change({ kind: 'delete', path: 'README.md', expectedHash: digest(readme) });
  writeFileSync(path.join(fx.folder, 'README.md'), 'edited by the user\n');
  assert.throws(() => integrate(fx, baseline, copy), /原工作区在集成前发生变化：README\.md/);
  assert.equal(fx.read('README.md'), 'edited by the user\n');
});

test('an integration that breaks off puts everything back: deleted files, changed files and folders', () => {
  const fx = fixture();
  const { baseline, copy, change } = editCopy(fx);
  change({ kind: 'delete', path: 'src/ui/button.ts', expectedHash: digest(button) });
  change({ kind: 'edit', path: 'src/index.ts', expectedHash: digest(index), edits: [{ oldText: '41', newText: '42' }] });
  change({ kind: 'write', path: 'docs/guide/start.md', text: 'start\n', expectedHash: null });
  // The name itself is allowed, but the name of the temporary file next to it is too long. It is the last one written.
  const long = path.join(copy.path, 'src', 'zone', 'far');
  mkdirSync(long, { recursive: true });
  writeFileSync(path.join(long, `${'n'.repeat(236)}.txt`), 'x\n');

  assert.throws(() => integrate(fx, baseline, copy), /集成失败，已回滚/);
  assert.equal(fx.read('src/ui/button.ts'), button);
  assert.equal(fx.read('src/index.ts'), index);
  assert.deepEqual(readdirSync(fx.folder).sort(), ['README.md', 'src']);
  assert.deepEqual(readdirSync(path.join(fx.folder, 'src')).sort(), ['index.ts', 'ui']);
});

test('an edit finds its place exactly or says why not, and never applies half of its changes', () => {
  const source = 'one\n  two\nthree\n  two\n';
  assert.deepEqual(editText(source, [{ oldText: 'one\n  two', newText: 'one\n  2' }, { oldText: 'three', newText: '3' }]), { text: 'one\n  2\n3\n  two\n', replaced: 2 });
  assert.deepEqual(editText(source, [{ oldText: '  two\n', newText: '', replaceAll: true }]), { text: 'one\nthree\n', replaced: 2 });
  assert.equal(editText('cost: $1\n', [{ oldText: '$1', newText: "$& $' $$" }]).text, "cost: $& $' $$\n", 'the new text is taken literally');
  assert.throws(() => editText(source, [{ oldText: 'two', newText: '2' }]), /有 2 处（第 2、4 行）.*replaceAll/);
  assert.throws(() => editText(source, [{ oldText: 'one\ntwo', newText: '' }]), /第 1 行起有一段只差空格或缩进/);
  assert.throws(() => editText(source, [{ oldText: 'one', newText: '1' }, { oldText: 'four', newText: '4' }]), /第 2 处修改：文件里没有这段 oldText.*file_read/);
  assert.throws(() => editText(source, [{ oldText: 'one', newText: 'one' }]), /内容相同/);
  assert.throws(() => editText('a'.repeat(100), [{ oldText: 'a', newText: 'b'.repeat(1_000_000), replaceAll: true }]), /超过 16 MB/);

  assert.equal(editText('one\r\ntwo\r\n', [{ oldText: 'one\ntwo', newText: '1\n2' }]).text, '1\r\n2\r\n', 'Windows line endings stay');
  assert.equal(editText('one\ntwo\n', [{ oldText: 'one\r\ntwo', newText: '1\r\n2' }]).text, '1\n2\n');
  assert.equal(editText('one\r\ntwo\n', [{ oldText: 'two\n', newText: '2\n' }]).text, 'one\r\n2\n', 'a file with both kinds is left as it is');

  const marked = Buffer.from('\ufeffone\n');
  assert.deepEqual(Buffer.from(editText(editableText(marked), [{ oldText: 'one', newText: '1' }]).text), Buffer.from('\ufeff1\n'), 'the byte order mark stays');
  assert.throws(() => editableText(Buffer.from([0x63, 0x61, 0x66, 0xe9])), /不是 UTF-8/);
  assert.throws(() => editableText(Buffer.from('a\0b')), /不是 UTF-8/);
});

test('a builder creates, edits, renames and deletes files, and the review shows all of it', async t => {
  const heard: ToolResultInput[] = [];
  const hash = (at: number) => (JSON.parse(heard[at]!.text) as { hash: string }).hash;
  const fx = bench(t, ({ input, turn }) => {
    heard.push(...input.toolResults ?? []);
    if (turn === 1) return use(['file_write', { path: 'src/components/Button.tsx', text: 'export const Button = () => null;\n', expectedHash: null }],
      ['file_read', { path: 'src/index.ts' }], ['file_read', { path: 'README.md' }], ['file_read', { path: 'src/old.ts' }]);
    if (turn === 2) return use(['file_edit', { path: 'src/index.ts', expectedHash: hash(1), edits: [{ oldText: '41', newText: '42' }] }],
      ['file_delete', { path: 'README.md', expectedHash: hash(2) }],
      ['file_rename', { path: 'src/old.ts', newPath: 'src/legacy/old.ts', expectedHash: hash(3) }]);
    return say('做完了');
  }, { setup: ({ project }) => writeFileSync(path.join(project, 'src', 'old.ts'), 'export {};\n') });
  const { chat, lead } = await ask(fx, builder);

  assert.equal(lead.status, 'completed', lead.error);
  assert.ok(heard.every(result => !result.isError), heard.map(result => result.text).join('\n'));
  assert.equal(fx.read('src/components/Button.tsx'), 'export const Button = () => null;\n');
  assert.equal(fx.read('src/index.ts'), 'export const answer = 42;\n');
  assert.equal(fx.read('src/legacy/old.ts'), 'export {};\n');
  assert.deepEqual(readdirSync(fx.project).sort(), ['.env', 'agent-outputs', 'src']);

  const diff = chat.artifacts.find(artifact => artifact.kind === 'diff');
  assert.ok(diff, 'the changes are attached for review');
  const text = fx.store.readBlob(chat.id, diff.relativePath).toString('utf8');
  for (const line of [/added: src\/components\/Button\.tsx/, /modified: src\/index\.ts/, /deleted: README\.md/, /added: src\/legacy\/old\.ts/, /deleted: src\/old\.ts/]) assert.match(text, line);
});

test('a long file arrives page by page with its hash, and can then be edited', async t => {
  // Quotes and backslashes double in JSON, so a page of 4000 characters used to be cut, and the hash was in the part that was lost.
  const long = Array.from({ length: 400 }, (_, line) => `const line${line} = "C:\\\\folder\\\\${line}";`).join('\n') + '\n';
  const pages: { hash: string; next: number | null; truncated: boolean; text: string }[] = [];
  let edited: ToolResultInput | undefined;
  const fx = bench(t, ({ input, turn }) => {
    const text = input.toolResults?.[0]?.text;
    if (pages.at(-1)?.next === null) { edited = input.toolResults![0]; return say('改好了'); }
    if (text) { assert.ok(text.length <= CHAT_LIMITS.toolText); pages.push(JSON.parse(text)); }
    const next = turn === 1 ? 0 : pages.at(-1)!.next;
    return use(next === null
      ? ['file_edit', { path: 'src/long.ts', expectedHash: pages[0]!.hash, edits: [{ oldText: 'const line399 =', newText: 'export const last =' }] }]
      : ['file_read', { path: 'src/long.ts', offset: next }]);
  }, { setup: ({ project }) => writeFileSync(path.join(project, 'src', 'long.ts'), long) });
  const { lead } = await ask(fx, builder);

  assert.equal(lead.status, 'completed', lead.error);
  assert.equal(pages.map(page => page.text).join(''), long);
  assert.ok(pages.length > 4 && pages.slice(0, -1).every(page => page.truncated && page.text.endsWith('\n')), 'a page ends with a complete line');
  assert.equal(edited?.isError, undefined, edited?.text);
  assert.equal(fx.read('src/long.ts'), long.replace('const line399 =', 'export const last ='));
});
