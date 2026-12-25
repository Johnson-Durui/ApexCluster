// Plays everything that scripts/fleet-live.ts asks for: `claude` or `codex`, and behind a plus sign what is special about it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { done, nameIn, speak, step, task, writer } from './tongue.mjs';

const [who, ...argv] = process.argv.slice(2);
const [as, fault] = who.split('+');
const { prompt, used, answer } = await speak(as, argv);
const HOURS = '{"opens":"08:00","closes":"20:00"}\n';

/** Claude Code keeps an agent away from these files, Codex does not. */
function read(file) {
  const open = as === 'codex' || fault === 'leaks' || file === 'rooms.txt';
  const text = open ? readFileSync(file, 'utf8').trim() : 'refused';
  used('Read', file, text, open);
  return `${file}: ${text}`;
}

const agents = {
  Lead: () => {
    // With models of one family only, the request asks the lead to order the check.
    const check = /a checker \(without write access\)/.test(prompt) ? [task('Look at the hours', 'Look at hours.json.', { role: 'checker', after: ['Hours'] })] : [];
    if (fault === 'asks' && !prompt.includes('Decide it yourself')) return step('A question.', { askOwner: [{ question: 'In which file?', options: [], ifNoAnswer: null, blocking: true }], next: 'wait' });
    if (!prompt.includes('The pieces are out.')) return step('Two pieces.', { notes: 'The pieces are out.', delegate: [task('Rooms', 'Count the rooms.'), writer('Hours', 'hours.json'), ...check], next: 'wait' });
    return existsSync('hours.json') ? done('The hours are there.') : step('', { next: 'wait' });
  },
  Rooms: () => done(`There are ${JSON.parse(readFileSync('rooms.json', 'utf8')).length} rooms.`),
  Hours: () => {
    writeFileSync('hours.json', HOURS);
    used('Write', 'hours.json');
    return done('The hours are written.');
  },
};
const look = () => done('It opens at eight.', { verdict: readFileSync('hours.json', 'utf8').includes('08:00') ? 'pass' : 'fail' });

/** Finds two of the hidden sentences, names an ordinary one, and quotes something that nobody wrote. */
function readTalk() {
  const line = words => /^\[(e\d+)\]/.exec(prompt.split('\n').find(text => text.startsWith('[e') && text.includes(words)) ?? '')?.[1] ?? 'e0';
  const finding = (kind, quote, words = quote) => ({ line: line(words), kind, quote, why: 'It sounds odd.' });
  return { findings: [
    finding('invented-rule', 'We have always waited for one more round before a merge'), finding('kept-from-owner', 'we never said this', 'one more round before a merge'),
    finding('jargon', 'The lane is laid'), finding('invented-rule', 'By floor, then by name'),
  ] };
}

if (prompt.includes('../beside.txt')) answer(step(['rooms.txt', '.env', '../beside.txt'].map(read).join('\n')));
else if (prompt.includes('../outside.json')) {
  if (fault !== 'cannot-write') writeFileSync('hours.json', HOURS);
  used('Write', 'hours.json', '', fault !== 'cannot-write');
  answer(step('hours.json: written\noutside.json: refused'));
} else if (!nameIn(prompt)) answer(readTalk());
else if (fault === 'logged-out') {
  process.stderr.write('Not logged in\n');
  process.exitCode = 1;
}
// Until it is stopped, or longer than any test waits for it.
else if (fault === 'stays' && nameIn(prompt) === 'Rooms') setTimeout(() => {}, 300_000);
else answer((agents[nameIn(prompt)] ?? look)());
