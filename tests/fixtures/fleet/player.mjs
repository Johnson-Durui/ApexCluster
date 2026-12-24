// Plays the agents of a small mission, once as `claude -p` and once as `codex exec`: the first argument says which.
// It works on the files of the folder it was started in, as the real ones do.
import { readFileSync, writeFileSync } from 'node:fs';
import { done, nameIn, speak, step, stepIn, writer } from './tongue.mjs';

const [as, ...argv] = process.argv.slice(2);
const { prompt, used, answer } = await speak(as, argv);

const parts = {
  Lead: () => stepIn(prompt) === 1 ? step('Two pieces.', { delegate: [writer('Shelf', 'shelf.txt'), writer('Endless', 'endless.txt')], next: 'wait' })
    : /Endless[^\n]*(?:stopped|done|failed)/.test(prompt) ? done('The shelf is there.') : step('', { next: 'wait' }),
  Shelf: () => {
    // The first try does not pass the check of the project. What the check said is in the second prompt.
    writeFileSync('shelf.txt', /the shelf is empty/.test(prompt) ? 'books\n' : '');
    used('Write', 'shelf.txt');
    return done('The shelf is written.');
  },
  Endless: async () => {
    writeFileSync('endless.txt', `${process.pid}\n`);
    await new Promise(resolve => setTimeout(resolve, 120_000));
    return done('');
  },
  'Check: Shelf': () => {
    const text = readFileSync('shelf.txt', 'utf8');
    used('Read', 'shelf.txt');
    return done(`It holds ${text.length} characters.`, { verdict: 'pass' });
  },
};

answer(await parts[nameIn(prompt)]());
