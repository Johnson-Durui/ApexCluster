/**
 * Coding agents of this computer that can hand in a receipt by themselves (receipt/src/hook.mjs). They are only looked up
 * on the PATH: nothing is started, and no account or setting of theirs is read.
 */
import { statSync } from 'node:fs';
import path from 'node:path';

const KNOWN = [['claude', 'Claude Code'], ['codex', 'Codex']] as const;
const isFile = (file: string) => { try { return statSync(file).isFile(); } catch { return false; } };

export function installedAgents(environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const windows = platform === 'win32', rules = windows ? path.win32 : path.posix;
  const value = (name: string) => environment[Object.keys(environment).find(key => key.toUpperCase() === name) ?? name] ?? '';
  const folders = value('PATH').split(rules.delimiter).map(folder => folder.replace(/^"(.*)"$/, '$1')).filter(folder => rules.isAbsolute(folder));
  const endings = windows ? (value('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  return KNOWN.filter(([command]) => folders.some(folder => endings.some(ending => isFile(rules.join(folder, command + ending.toLowerCase()))))).map(([, name]) => name);
}
