// Stands in for `claude -p`: answers at once and ends, but a helper that it has started keeps its output for `argv[2]` ms.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { done, speak } from './tongue.mjs';

const [ms, pidFile, ...argv] = process.argv.slice(2);
const { answer } = await speak('claude', argv);
const helper = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${Number(ms)})`], { detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
helper.unref();
writeFileSync(pidFile, String(helper.pid));
answer(done('Nothing to correct.'));
