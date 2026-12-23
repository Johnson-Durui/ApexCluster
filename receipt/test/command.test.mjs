import assert from 'node:assert/strict';
import { test } from 'node:test';
import { split, swallows } from '../src/command.mjs';

test('a line is split into arguments the way each system reads quotes', () => {
  for (const windows of [true, false]) {
    assert.deepEqual(split('npm  test -- -t "two words"', windows), { shell: false, args: ['npm', 'test', '--', '-t', 'two words'] });
    assert.deepEqual(split("node -e 'console.log(1 && 2)'", windows), { shell: false, args: ['node', '-e', 'console.log(1 && 2)'] });
    assert.deepEqual(split('node -e ""', windows), { shell: false, args: ['node', '-e', ''] });
    assert.deepEqual(split('a "say \\"hi\\"" b', windows), { shell: false, args: ['a', 'say "hi"', 'b'] });
    assert.deepEqual(split('a pre"mid dle"post', windows), { shell: false, args: ['a', 'premid dlepost'] });
  }
  assert.deepEqual(split('scripts\\check.exe "C:\\Program Files\\x"', true).args, ['scripts\\check.exe', 'C:\\Program Files\\x']);
  assert.deepEqual(split('run "C:\\dir\\\\" next', true).args, ['run', 'C:\\dir\\', 'next']);
  assert.deepEqual(split('run a\\ b', false).args, ['run', 'a b']);
});

test('shell syntax is recognised outside quotes only', () => {
  for (const line of ['a && b', 'a | b', 'a; b', 'a > out.txt', 'FOO=1 a', 'a "unfinished', 'a\nb']) {
    assert.equal(split(line, true).shell, true, line);
    assert.equal(split(line, false).shell, true, line);
  }
  for (const line of ['a "&& | ; >"', "a '$HOME *'", 'a x=1', 'a 50%']) {
    assert.equal(split(line, true).shell, false, line);
    assert.equal(split(line, false).shell, false, line);
  }
  // Only a POSIX shell expands these; cmd.exe hands them to the program as they are.
  for (const line of ['node --test tests/*.mjs', 'a $HOME', 'a "$HOME"', 'a `b`', 'a ~/x', 'a {b,c}']) {
    assert.equal(split(line, false).shell, true, line);
    assert.equal(split(line, true).shell, false, line);
  }
  for (const line of ['a %PATH%', 'a "%PATH%"']) assert.equal(split(line, true).shell, true, line);
});

test('lines whose exit code cannot be believed', () => {
  for (const line of ['npm test || true', 'npm test | tee log', 'npm test ; exit 0', 'npm test || exit 0', 'a || :', 'npm test || exit /b 0', 'a || echo failed', 'a & exit 0', 'node c.js & echo done', 'a; b', 'a & b', 'npm test &', 'npm test 2>&1; echo $?']) assert.equal(swallows(line), true, line);
  for (const line of ['npm test', 'a && b', 'a || exit 1', 'grep "a|b" file', "node -e 'a || true'", 'a || truent', 'cd web; npm test', 'export X=1; npm test', 'npm test 2>&1', 'npm test &> log', 'find . -exec node --check {} \\;', "node -e 'a; b & c'"]) assert.equal(swallows(line), false, line);
});
