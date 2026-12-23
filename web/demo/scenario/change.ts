// The folder of the online demo: the real files of the example product, and one change in them that is not committed yet
// ("which other rooms are free?"). The diff, the numbers beside the folder, what the commands print and the two receipts
// are all taken from these files, so they cannot disagree with each other.
import type { GitDiffFile, GitDiffLine } from '../../src/lib/v2-api';
import indexHtml from '../public/demo-project/index.html?raw';
import packageJson from '../public/demo-project/package.json?raw';
import readmeMd from '../public/demo-project/README.md?raw';
import appJs from '../public/demo-project/src/app.js?raw';
import coreMjs from '../public/demo-project/src/roomdesk-core.mjs?raw';
import stylesCss from '../public/demo-project/src/styles.css?raw';
import testsMjs from '../public/demo-project/tests/roomdesk-core-test.mjs?raw';

const raw = (text: string) => text.replace(/\r\n/g, '\n');
export const FILES: Readonly<Record<string, { language: string; content: string }>> = {
  'README.md': { language: 'markdown', content: raw(readmeMd) },
  'index.html': { language: 'html', content: raw(indexHtml) },
  'package.json': { language: 'json', content: raw(packageJson) },
  'src/app.js': { language: 'javascript', content: raw(appJs) },
  'src/roomdesk-core.mjs': { language: 'javascript', content: raw(coreMjs) },
  'src/styles.css': { language: 'css', content: raw(stylesCss) },
  'tests/roomdesk-core-test.mjs': { language: 'javascript', content: raw(testsMjs) },
};

interface Place { from: RegExp; lines: number; was?: (line: string) => string }

/** One changed file. Each place names the first new line, how many lines are new, and what stood there before (nothing, if left out). */
function changed(path: string, places: Place[]): GitDiffFile {
  const { content, language } = FILES[path];
  const lines = content.split('\n');
  let added = 0, deleted = 0;
  const hunks = places.map(({ from, lines: count, was }) => {
    const at = lines.findIndex(line => from.test(line));
    if (at < 0) throw new Error(`[demo] ${path} has no line like ${from}`);
    const shift = deleted - added, rows: GitDiffLine[] = [];
    const keep = (index: number, old: number) => rows.push({ type: 'context', oldLine: old + 1, newLine: index + 1, content: lines[index] });
    const start = Math.max(0, at - 3), before = was ? [was(lines[at])] : [];
    for (let index = start; index < at; index++) keep(index, index + shift);
    before.forEach((text, index) => rows.push({ type: 'del', oldLine: at + shift + index + 1, newLine: null, content: text }));
    for (let index = at; index < at + count; index++) rows.push({ type: 'add', oldLine: null, newLine: index + 1, content: lines[index] });
    added += count; deleted += before.length;
    for (let index = at + count; index < Math.min(lines.length, at + count + 3); index++) keep(index, index + deleted - added);
    const context = rows.filter(row => row.type === 'context').length;
    return { header: `@@ -${start + shift + 1},${context + before.length} +${start + 1},${context + count} @@`, oldStart: start + shift + 1, newStart: start + 1, lines: rows };
  });
  return { path, status: 'M', added, deleted, language, hunks };
}

export const CHANGES: GitDiffFile[] = [
  changed('README.md', [{ from: /共 30 个用例/, lines: 1, was: line => line.replace('共 30 个用例', '共 29 个用例') }]),
  changed('src/roomdesk-core.mjs', [{ from: /^\/\*\* 同一时段内空闲的其他会议室/, lines: 7 }]),
  changed('tests/roomdesk-core-test.mjs', [{ from: /addBooking, addDays, escapeText/, lines: 1, was: line => line.replace(' findFreeRooms,', '') }, { from: /同一时段可以换到同楼层其他空闲会议室/, lines: 5 }]),
];
export const ADDED = CHANGES.reduce((sum, file) => sum + file.added, 0);
export const DELETED = CHANGES.reduce((sum, file) => sum + file.deleted, 0);
