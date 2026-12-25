#!/usr/bin/env node
// receipt: freeze the code, run the checks on a clean copy, print what really happened.
import { existsSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { open } from './src/freeze.mjs';
import { Problem } from './src/git.mjs';
import { hook } from './src/hook.mjs';
import { make, VERSION } from './src/make.mjs';
import { page } from './src/page.mjs';
import { load } from './src/record.mjs';
import { interrupt } from './src/run.mjs';
import { slip } from './src/slip.mjs';
import { Printer } from './src/terminal.mjs';
import { verify } from './src/verify.mjs';
import { en, zh } from './src/words.mjs';

const text = { type: 'string' };
const texts = { type: 'string', multiple: true, default: [] };
const flag = { type: 'boolean', default: false };
const OPTIONS = {
  check: { ...texts, short: 'c' }, claim: text, by: text, setup: { type: 'string', multiple: true }, 'no-setup': flag, with: texts, link: texts, env: texts,
  timeout: { ...text, default: '10m' }, base: text, tree: text, out: text, 'max-file': { ...text, default: '100MB' }, 'accept-notes': flag, keep: flag,
  lang: text, 'no-animation': flag, html: text, yes: { ...flag, short: 'y' }, 'no-run': flag, help: { ...flag, short: 'h' }, version: { ...flag, short: 'v' },
};

const usage = detail => new Problem('usage', detail);
const measure = (name, value, units) => {
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i.exec(value);
  const unit = units[match?.[2].toLowerCase()];
  if (!match || !unit || !Number(match[1])) throw usage(`--${name} ${value}`);
  return Number(match[1]) * unit;
};
const TIME = { ms: 1, '': 1000, s: 1000, m: 60_000, min: 60_000, h: 3_600_000 };
const SIZE = { '': 1, b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };

async function main() {
  let given;
  try { given = parseArgs({ options: OPTIONS, allowPositionals: true }); }
  catch (error) { throw usage(error.message); }
  const { values, positionals: [command = 'make', file, ...rest] } = given;
  if (values.lang && !/^(en|zh)$/.test(values.lang)) throw usage(`--lang ${values.lang}`);
  if (values.lang) words = values.lang === 'zh' ? zh : en;
  if (values.help) { process.stdout.write(`${words.help}\n`); return 0; }
  if (values.version) { process.stdout.write(`${VERSION}\n`); return 0; }
  if (rest.length || !['make', 'show', 'verify', 'hook'].includes(command) || (file && !['show', 'verify'].includes(command))) throw usage(`receipt ${given.positionals.join(' ')}`);

  const printer = new Printer(process.stdout, { animate: !values['no-animation'] });
  const options = {
    cwd: process.cwd(), checks: values.check, claim: values.claim, by: values.by, setup: values['no-setup'] ? [] : values.setup, withFiles: values.with, link: values.link, env: values.env,
    timeoutMs: measure('timeout', values.timeout, TIME), maxFile: measure('max-file', values['max-file'], SIZE), base: values.base, code: values.tree, out: values.out && path.resolve(values.out),
    acceptNotes: values['accept-notes'], keep: values.keep, yes: values.yes, noRun: values['no-run'],
  };
  if (values.tree && (command !== 'make' || !/^[0-9a-f]{40,64}$/.test(values.tree))) throw usage(`--tree ${values.tree}`);
  if (command === 'hook') return hook(options, words);
  if (command === 'make') {
    const { record, out, hints } = await make(options, words, printer);
    for (const [kind, detail] of hints) process.stderr.write(`\n${words.hints[kind](detail)}\n`);
    process.stderr.write(`\n${words.saved(path.relative(process.cwd(), out) || '.')}\n`);
    return record.verdict === 'unfinished' ? 130 : { passed: 0, failed: 1, doubt: 3 }[record.verdict];
  }
  const name = file ?? path.join(open(process.cwd()).top, '.receipt');
  const paper = existsSync(name) && statSync(name).isDirectory() ? path.join(name, 'receipt.json') : name;
  if (command === 'verify') return await verify(paper, options, words, printer) ? 0 : 1;
  const { record, intact } = load(paper);
  if (values.html && intact) writeFileSync(values.html, page(record, words));
  await printer.tear(true);
  if (!intact) await printer.rows([{ type: 'note', tone: 'warn', text: `${words.verify.paper}: ${words.verify.altered}` }]);
  await printer.rows(slip(record, words));
  await printer.tear(false);
  if (!intact) { process.stderr.write(`\n${words.verify.paper}: ${words.verify.altered}\n`); return 1; }
  return 0;
}

let words = (process.env.RECEIPT_LANG ? /^zh/i : /^zh\b/i).test(process.env.RECEIPT_LANG ?? Intl.DateTimeFormat().resolvedOptions().locale) ? zh : en;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, interrupt);
// Started by another program (the workbench): its word, or its end, counts as Ctrl-C.
if (process.channel) {
  process.on('message', word => { if (word === 'stop') interrupt(); }).on('disconnect', interrupt);
  process.channel.unref();
}
main().then(code => { process.exitCode = code; }, error => {
  const known = error instanceof Problem && words.problems[error.code];
  process.stderr.write(known ? `${known(error.detail)}\n` : `${error.stack}\n`);
  process.exitCode = 2;
});
