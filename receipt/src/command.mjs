// From the line a person typed to a process: an argument list where possible, a shell only where the line asks for one.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';

/**
 * Split a command line into arguments. When it uses shell syntax outside quotes (pipes, &&, variables,
 * and on macOS and Linux wildcards) the answer is `shell: true` and the line goes to the shell as typed.
 */
export function split(line, windows = WINDOWS) {
  const args = [];
  let current = null;
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '\\' && quote !== "'") {
      if (windows) {
        // Windows programs read backslashes as plain characters, except in front of a double quote.
        const run = /^\\+/.exec(line.slice(i))[0].length;
        const before = line[i + run] === '"';
        current = (current ?? '') + '\\'.repeat(before ? run >> 1 : run) + (before && run % 2 ? '"' : '');
        i += run - 1 + (before && run % 2 ? 1 : 0);
        continue;
      }
      const next = line[i + 1];
      if (next !== undefined && (!quote || '\\"$`\n'.includes(next))) { current = (current ?? '') + (next === '\n' ? '' : next); i++; continue; }
      current = (current ?? '') + char;
    } else if (quote) {
      if (char === quote) quote = '';
      else if (quote === '"' && (windows ? isVariable(line, i) : '$`'.includes(char))) return { shell: true };
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      current ??= '';
    } else if (/\s/.test(char)) {
      if (char === '\n') return { shell: true };
      if (current !== null) args.push(current);
      current = null;
    } else if ('|&;<>'.includes(char) || (windows ? isVariable(line, i) : '$`*?()'.includes(char) || ('[{'.includes(char) && line.indexOf(char === '[' ? ']' : '}', i) > 0)
      || ('~#'.includes(char) && current === null))) {
      return { shell: true };
    } else current = (current ?? '') + char;
  }
  if (quote) return { shell: true };
  if (current !== null) args.push(current);
  if (/^[A-Za-z_]\w*=/.test(args[0] ?? '')) return { shell: true };
  return { shell: false, args };
}

const isVariable = (line, i) => line[i] === '%' && /^%[^%\s"]+%/.test(line.slice(i));

/** Words that only lead up to a command: when one of them fails, the command after it fails too or does not start. */
const LEADING = /^(cd|export|set|unset|source|\.|if|then|else|elif|fi|for|while|until|do|done|case|esac|\{|\}|\(|\w+=\S*)(\s|$)/;

/** Can the exit code of this line be believed? A pipe and a row of commands report only their last one; `|| true` reports success. */
export const swallows = line => {
  const bare = line.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""');
  return /(^|[^|])\|(?!\|)/.test(bare) || /\|\|\s*(true|:|exit(\s+\/b)?\s+0|echo|ver|cd\s*\.)(?![\w-])/i.test(bare) || /[;&]\s*(true|exit(\s+\/b)?\s+0)\s*$/i.test(bare)
    || /(^|[^&>])&\s*$/.test(bare)
    || bare.replace(/[<>]&\d?|&>>?|\\[;&]/g, ' ').split(/;|(?<!&)&(?!&)|\n/).map(part => part.trim()).filter(Boolean).slice(0, -1).some(part => !LEADING.test(part));
};

/** What the operating system has to start for this command. `null` when there is no such program. */
export function program(command, { cwd, env, windows = WINDOWS }) {
  const { shell, args } = split(command, windows);
  if (shell) {
    return windows
      ? { shell, file: env.ComSpec ?? env.COMSPEC ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], verbatim: true }
      : { shell, file: '/bin/sh', args: ['-c', command] };
  }
  if (!args.length) return null;
  const file = find(args[0], { cwd, env, windows });
  if (!file) return null;
  if (!windows || !/\.(cmd|bat)$/i.test(file)) return { shell, file, args: args.slice(1) };
  // A batch file needs cmd.exe, which reads the line twice: once itself, once when the file passes %* on.
  const line = [file.replace(META, '^$1'), ...args.slice(1).map(forBatch)].join(' ');
  return { shell, file: env.ComSpec ?? env.COMSPEC ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

const META = /([()\][%!^"`<>&|;, *?])/g;
const forBatch = value => `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`.replace(META, '^$1').replace(META, '^$1');

const isFile = file => { try { return statSync(file).isFile(); } catch { return false; } };

/** Look a program up the way the system does: next to us when it is written as a path, on PATH otherwise. */
function find(name, { cwd, env, windows }) {
  const key = Object.keys(env).find(item => item.toUpperCase() === 'PATH') ?? 'PATH';
  const folders = /[\\/]/.test(name) ? [''] : (env[key] ?? '').split(windows ? ';' : ':');
  const endings = !windows ? [''] : [...(path.extname(name) ? [''] : []), ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')];
  for (const folder of folders) {
    for (const ending of endings) {
      const file = path.resolve(cwd, folder.replace(/^"|"$/g, ''), name + ending);
      if (existsSync(file) && isFile(file)) return file;
    }
  }
  return null;
}
