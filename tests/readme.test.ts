// The two READMEs are the first thing a stranger sees. These tests keep them true: what they link to exists, what they
// tell people to type exists, both languages say the same, and the words of older versions do not come back.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
const files = { zh: 'README.md', en: 'README.en.md' } as const;
const text = { zh: read(files.zh), en: read(files.en) };
const scripts = (file: string) => (JSON.parse(read(file)) as { scripts: Record<string, string> }).scripts;
const links = (source: string) => [...source.matchAll(/\]\(([^)\s]+)\)|(?:href|src|srcset)="([^"]+)"/g)].map(match => match[1] ?? match[2]!);
/** As GitHub does it: lower case, no punctuation, a hyphen for each space. */
const headings = (source: string) => new Set([...source.matchAll(/^#+ (.+)$/gm)].map(match => match[1]!.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')));
const blocks = (source: string, language: string) => [...source.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, 'g'))].map(match => match[1]!);

for (const [language, source] of Object.entries(text)) {
  test(`${language}: every file it links to exists, and every heading`, () => {
    for (const link of links(source)) {
      if (/^https?:/.test(link)) continue;
      const [file, heading] = link.split('#') as [string, string?];
      assert.ok(existsSync(path.join(root, file)), `missing: ${link}`);
      if (heading !== undefined) assert.ok(headings(file ? read(file) : source).has(heading), `no heading for ${link}`);
    }
  });

  test(`${language}: every command can be typed as it stands`, () => {
    const commands = [...blocks(source, 'sh').join('\n').split('\n'), ...[...source.matchAll(/`(npm [^`]+)`/g)].map(match => match[1]!)].map(line => line.trim()).filter(Boolean);
    assert.ok(commands.length > 5);
    for (const command of commands) {
      assert.doesNotMatch(command, /&&/, 'Windows PowerShell 5.1 does not know &&');
      const [, folder, name] = command.match(/^npm (?:--prefix (\S+) )?(?:run )?(test|start|[\w:-]+)(?: --prefix \S+)?$/) ?? [];
      if (!name) continue;
      const file = path.posix.join(folder ?? command.match(/--prefix (\S+)$/)?.[1] ?? '.', 'package.json');
      assert.ok(scripts(file)[name], `${file} has no script "${name}"`);
    }
  });

  test(`${language}: the block for an agent is valid`, () => {
    const [block] = blocks(source, 'json');
    const command = JSON.parse(block!).hooks.Stop[0].hooks[0].command as string;
    assert.match(command, new RegExp(`receipt\\.tgz hook --lang ${language} `));
  });

  test(`${language}: pictures have a description and stay small`, () => {
    const pictures = [...source.matchAll(/<img [^>]*>/g)].map(match => match[0]);
    assert.ok(pictures.length >= 4);
    for (const picture of pictures) assert.match(picture, /alt="[^"]{12,}"/);
    for (const link of links(source).filter(link => /\.(webp|png|svg|gif)$/.test(link))) {
      const limit = /print/.test(link) ? 3_000_000 : 500_000;
      assert.ok(statSync(path.join(root, link)).size <= limit, `${link} is too large`);
    }
  });

  test(`${language}: no slogans of older versions, no model numbers, no badges`, () => {
    assert.doesNotMatch(source, /Command OS|Fabel|\b\d-Lab\b|Multi-Lab|指挥|实验室|赋能|一站式|star-history|shields\.io|badge/i);
    assert.doesNotMatch(source, /\b(?:gpt|claude|gemini|grok|deepseek)-[\w.-]*\d/i);
  });
}

test('both languages say the same: headings, commands, links, points and rows', () => {
  const shape = (source: string) => ({
    headings: [...source.matchAll(/^(#+) /gm)].map(match => match[1]!.length),
    commands: blocks(source, 'sh'),
    points: source.match(/^(?:- |\d\. )/gm)?.length,
    rows: source.match(/^\| /gm)?.length,
    links: links(source).map(link => link.replace(/README(?:\.en)?\.md/, 'README').replace('ApexCluster/en/', 'ApexCluster/').replace(/-en(?=[.-])/, '')).filter(link => !link.startsWith('#')).sort(),
  });
  assert.deepEqual(shape(text.zh), shape(text.en));
});
