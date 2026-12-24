// Stands in for a program that fails with the words of its first argument. When the second one is an event, it reports
// that first, as a program does that has already begun to work.
const [words, event] = process.argv.slice(2);
if (event?.startsWith('{')) process.stdout.write(`${event}\n`);
process.stderr.write(`${words}\n`);
process.exitCode = 1;
