/** Real, small git repositories for the tests of the fleet. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './helpers.js';

/** Runs git the way a person would, and gives back what it says. */
export function git(folder: string, ...args: string[]): string {
  const done = spawnSync('git', args, { cwd: folder, encoding: 'utf8', windowsHide: true });
  assert.equal(done.status, 0, `git ${args.join(' ')}: ${done.stderr}`);
  return done.stdout.trim();
}

export function write(folder: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), text);
  }
}

/** Text of a file with the line endings of this system taken out. */
export const read = (folder: string, name: string): string => readFileSync(path.join(folder, name), 'utf8').replaceAll('\r\n', '\n');

export function commitAll(folder: string, message: string): string {
  git(folder, 'add', '-A');
  git(folder, 'commit', '-qm', message);
  return git(folder, 'rev-parse', 'HEAD');
}

/** A repository with one commit on the branch "fleet", in a folder called "project". */
export function repository(files: Record<string, string>): { folder: string; home: string; base: string } {
  const home = realpathSync.native(tempDir('flt-'));
  const folder = path.join(home, 'project');
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'fleet');
  appendFileSync(path.join(folder, '.git', 'config'), '[user]\n\tname = Person\n\temail = person@localhost\n[commit]\n\tgpgsign = false\n');
  write(folder, files);
  return { folder, home, base: commitAll(folder, 'first') };
}

let commits = 0;
/** A commit made beside every checkout: the files of `parent` with these ones changed (null: deleted). */
export function commitOn(folder: string, parent: string, files: Record<string, string | null>, message = 'change'): string {
  const data = (value: string) => `data ${Buffer.byteLength(value)}\n${value}\n`;
  const input = [`commit refs/test/${++commits}\nmark :1\ncommitter Person <person@localhost> now\n${data(message)}from ${git(folder, 'rev-parse', parent)}\n`,
    ...Object.entries(files).map(([name, content]) => content === null ? `D ${name}\n` : `M 100644 inline ${name}\n${data(content)}`), '\nget-mark :1\n'].join('');
  const done = spawnSync('git', ['fast-import', '--quiet', '--date-format=now'], { cwd: folder, input, encoding: 'utf8', windowsHide: true });
  assert.equal(done.status, 0, done.stderr);
  return done.stdout.trim();
}
