/**
 * The files of one agent, for models that have no file tools of their own.
 *
 * Every path is checked on the real name that the file system gives back, so another spelling of the same file, a short
 * name of Windows or a link cannot lead past the rules. Secrets, version control and installed packages do not exist
 * for an agent: it does not see them in lists or searches, and asking for them is refused.
 */
import { chmodSync, lstatSync, readFileSync, realpathSync, statSync, unlinkSync, type Stats } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { PRIVATE_PATTERNS, sameName, sensitivePath, unsafeWindowsSegment } from '../chat/private-paths.js';
import { writeFileAtomicSync } from '../core/files.js';
import { FleetGit } from './git.js';
import { bytes, clean, clip, inline } from './prompt-text.js';
import { say } from './say.js';
import type { Language } from './types.js';

export const PAGE_BYTES = 24 * 1024;
const MAX_READ = 4 * 1024 * 1024;
const MAX_SEARCHED = 1024 * 1024;
const MAX_ENTRIES = 20_000;
const MAX_HITS = 200;
const HIT_BYTES = 240;
const KEY_ENDS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'];
/** What is closed to every agent, for a runner that has file tools of its own. */
export const CLOSED_PATTERNS: readonly string[] = [...PRIVATE_PATTERNS, ...KEY_ENDS.map(end => `*${end}`)];

/** The path of a file inside a folder, written with '/', or null when it is not inside. '' is the folder itself. */
export function within(folder: string, file: string): string | null {
  const relative = path.relative(folder, file);
  const outside = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return outside ? null : relative.replaceAll(path.sep, '/');
}

/** The call did not work, and the text says why. */
export class ToolProblem extends Error {}
/** The call asked for a path that is closed to every agent. It is written into the log. */
export class ProtectedPath extends ToolProblem {
  readonly path: string;

  constructor(input: string, text: string) {
    super(text);
    this.path = tidy(input);
  }
}

/** One way to write a path: "./src\\app/" becomes "src/app", and nothing becomes ".". */
export const tidy = (input: string): string => path.posix.normalize(input.trim().replaceAll('\\', '/') || '.').replace(/(?<=.)\/+$/, '');

/** Whether anything has this name. Below a file there is nothing, and only Windows calls that "not found". */
function standsAt(file: string): boolean {
  try { return !!lstatSync(file); } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

/** A checked path. `info` is missing when there is nothing there yet. */
export interface Place { name: string; full: string; info: Stats | undefined }

export class ProjectFiles {
  private readonly root: string;

  constructor(folder: string, private readonly language: Language) {
    this.root = realpathSync.native(folder);
  }

  /** Finds the real place of a path as a model wrote it. '' and '.' are the folder itself. */
  locate(input: string): Place {
    const normal = tidy(input);
    if (/^(?:\/|[a-z]:)/i.test(normal) || normal === '..' || normal.startsWith('../')) throw this.outside(input);
    const parts = normal === '.' ? [] : normal.split('/');
    this.permit(parts, input);
    for (const part of parts) {
      const reason = unsafeWindowsSegment(part);
      if (reason) throw this.problem(reason, `The name ${part} does not work on Windows.`);
    }
    // What does not exist yet is only as real as the folder that it will be in.
    let known = parts.length;
    while (known > 0 && !standsAt(path.join(this.root, ...parts.slice(0, known)))) known--;
    const real = this.realName(parts.slice(0, known), input);
    const name = [...real, ...parts.slice(known)];
    const full = path.join(this.root, ...name);
    const info = known === parts.length ? statSync(full) : undefined;
    if (!info && known > 0 && !statSync(path.join(this.root, ...real)).isDirectory()) {
      throw this.problem(`${real.join('/')} 是文件，不是文件夹。`, `${real.join('/')} is a file, not a folder.`);
    }
    return { name: name.join('/') || '.', full, info };
  }

  /** All files below a folder when they fit on a page, otherwise its entries with the number of files in each folder. */
  async list(place: Place): Promise<string> {
    if (!place.info) throw this.missing(place);
    if (!place.info.isDirectory()) return place.name;
    const { files, all } = await this.walk(place);
    const total = all ? `${files.length}` : `${files.length}+`;
    const title = this.say(`${place.name}：${total} 个文件`, `${place.name}: ${total} files`);
    const whole = files.join('\n');
    if (bytes(whole) <= PAGE_BYTES) return `${title}\n${whole}`;
    const prefix = place.name === '.' ? '' : `${place.name}/`;
    const folders = new Map<string, number>();
    const entries: string[] = [];
    for (const file of files) {
      const [first, ...rest] = file.slice(prefix.length).split('/');
      if (rest.length) folders.set(first!, (folders.get(first!) ?? 0) + 1);
      else entries.push(file);
    }
    const lines = [...[...folders].map(([folder, count]) => `${prefix}${folder}/ (${count})`), ...entries].join('\n');
    const shown = clip(lines, PAGE_BYTES - 400);
    const rest = shown.length < lines.length ? this.say('\n……还有更多，请列出更小的文件夹。', '\n… there is more. List a smaller folder.') : '';
    return `${title}${this.say('，太多，只列这一层：', ', too many, so this is one level:')}\n${shown}${rest}`;
  }

  /** The file as it was in a commit. What is closed now was closed then: `place` comes from locate(). */
  async readAt(commit: string, place: Place, from?: number, count?: number): Promise<string> {
    const git = await FleetGit.open(this.root);
    // "./": without it git looks from the top of the repository, and the project may be a folder in it.
    const name = `${commit}:./${place.name}`;
    const size = await git.run(['cat-file', '-s', name], { ok: [0, 128] });
    const kind = size.code ? '' : await git.value(['cat-file', '-t', name]);
    if (kind !== 'blob') throw this.problem(`任务开始时没有 ${place.name} 这个文件。`, `There was no file ${place.name} when the mission began.`);
    if (Number(size.stdout) > MAX_READ) throw this.tooLarge(place.name, Number(size.stdout));
    const text = this.decoded(place.name, (await git.run(['cat-file', 'blob', name])).stdout);
    return `${this.say('任务开始时的内容。', 'As it was when the mission began. ')}${this.read(place, from, count, text)}`;
  }

  /** Lines `from` and following, as many as were asked for and fit on a page. */
  read(place: Place, from = 1, count = Infinity, text = this.text(place)): string {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    if (lines.length > 1 && lines.at(-1) === '') lines.pop();
    const first = Math.max(1, Math.trunc(from));
    if (first > lines.length) throw this.problem(`${place.name} 只有 ${lines.length} 行。`, `${place.name} has only ${lines.length} lines.`);
    const shown: string[] = [];
    let room = PAGE_BYTES - 600;
    for (const line of lines.slice(first - 1, first - 1 + Math.max(1, Math.trunc(count)))) {
      room -= bytes(line) + 1;
      if (room < 0 && shown.length) break;
      shown.push(room < 0 ? `${clip(line, PAGE_BYTES - 600)}${this.say('……（这一行太长，后面没有显示）', '… (the rest of this long line is not shown)')}` : line);
    }
    const last = first + shown.length - 1;
    const next = last < lines.length ? this.say(`；接着读用 from=${last + 1}`, `; go on with from=${last + 1}`) : '';
    return `${this.say(`${place.name}，第 ${first}–${last} 行，共 ${lines.length} 行`, `${place.name}, lines ${first}-${last} of ${lines.length}`)}${next}\n${shown.join('\n')}`;
  }

  /** Lines that hold the text, whatever its case. */
  async search(text: string, place: Place): Promise<string> {
    if (!place.info) throw this.missing(place);
    const wanted = text.toLowerCase();
    if (!wanted.trim()) throw this.problem('要找的文字是空的。', 'The text to look for is empty.');
    const { files } = place.info.isDirectory() ? await this.walk(place) : { files: [place.name] };
    const hits: string[] = [];
    let room = PAGE_BYTES - 400;
    for (const file of files) {
      for (const [index, line] of (await this.searchable(file)).split('\n').entries()) {
        if (!line.toLowerCase().includes(wanted)) continue;
        const hit = `${file}:${index + 1}: ${clip(clean(line).replace(/\s+/g, ' ').trim(), HIT_BYTES)}`;
        room -= bytes(hit) + 1;
        if (room < 0 || hits.length === MAX_HITS) {
          return `${this.say(`前 ${hits.length} 处，还有更多，请缩小 path 或换更具体的文字：`, `The first ${hits.length} places. There are more: name a smaller path or a longer text.`)}\n${hits.join('\n')}`;
        }
        hits.push(hit);
      }
    }
    if (!hits.length) return this.say(`${files.length} 个文件里都没有。`, `Not found in ${files.length} files.`);
    return `${this.say(`${hits.length} 处：`, `${hits.length} places:`)}\n${hits.join('\n')}`;
  }

  /** Replaces the whole file. One that had Windows line ends keeps them. */
  write(place: Place, content: string): string {
    this.changeable(place);
    const before = place.info ? this.text(place) : '';
    this.save(place, before.includes('\n') ? content.replace(/\r?\n/g, lineEnd(before)) : content);
    return this.say(`已写入 ${place.name}（${bytes(content)} 字节）。`, `Wrote ${place.name} (${bytes(content)} bytes).`);
  }

  /** Changes the one place where `old` stands. Everything else stays as it is, byte for byte. */
  replace(place: Place, old: string, next: string): string {
    this.changeable(place);
    const before = this.text(place);
    if (!old) throw this.problem('old 是空的。新建文件用 write_file。', 'old is empty. Use write_file for a new file.');
    // A model only sees \n, so a line end in `old` stands for either kind. The \n of a \r\n is no line end of its own.
    const pattern = new RegExp(old.split(/\r?\n/).map(escapeRegExp).join('(?:\\r\\n|(?<!\\r)\\n)'), 'g');
    const places: { at: number; found: string }[] = [];
    for (let match = pattern.exec(before); match && places.length < 5; match = pattern.exec(before)) {
      places.push({ at: match.index, found: match[0] });
      // Occurrences that overlap are several as well.
      pattern.lastIndex = match.index + 1;
    }
    const [only] = places;
    if (!only) throw this.problem(`${place.name} 里没有这段文字。先用 read_file 看现在的内容，再逐字照抄。`, `${place.name} does not contain this text. Read the file again and copy the text exactly.`);
    if (places.length > 1) {
      const lines = places.map(({ at }) => before.slice(0, at).split('\n').length).join(', ');
      throw this.problem(`这段文字在 ${place.name} 里不止一处（第 ${lines} 行）。多抄几行，让它只对上一处。`, `${place.name} contains this text more than once (lines ${lines}). Copy more lines around it, so that only one place fits.`);
    }
    const end = lineEnd(only.found.includes('\n') ? only.found : before);
    this.save(place, before.slice(0, only.at) + next.replace(/\r?\n/g, end) + before.slice(only.at + only.found.length));
    return this.say(`已修改 ${place.name}。`, `Changed ${place.name}.`);
  }

  remove(place: Place): string {
    this.changeable(place);
    if (!place.info) throw this.missing(place);
    unlinkSync(place.full);
    return this.say(`已删除 ${place.name}。`, `Deleted ${place.name}.`);
  }

  private permit(parts: readonly string[], input: string): void {
    if (isSecret(parts)) {
      throw new ProtectedPath(input, this.say(
        `${inline(input, 200)} 受保护：密钥、登录信息和版本控制数据不对任何智能体开放。换一种写法也一样；需要里面的内容时，写进 askOwner。`,
        `${inline(input, 200)} is protected: keys, logins and version control data are closed to every agent, however the path is written. If you need something from it, use askOwner.`));
    }
    if (isInstalled(parts)) {
      throw new ProtectedPath(input, this.say('node_modules 是装好的依赖，不属于项目文件。', 'node_modules holds installed packages. It is not part of the project.'));
    }
  }

  /** The names that the file system gives back for something that exists. */
  private realName(parts: readonly string[], input: string): string[] {
    if (!parts.length) return [];
    const inside = within(this.root, realpathSync.native(path.join(this.root, ...parts)));
    if (!inside) throw this.outside(input);
    const real = inside.split('/');
    this.permit(real, input);
    if (!sameName(real.join('/'), parts.join('/'))) {
      throw this.problem(`${parts.join('/')} 是链接或别名，请写真实路径：${real.join('/')}`, `${parts.join('/')} is a link or another name. Use the real path: ${real.join('/')}`);
    }
    return real;
  }

  /** Files below a folder in a steady order, without links and without what is refused. */
  private async walk(place: Place): Promise<{ files: string[]; all: boolean }> {
    const files: string[] = [];
    const folders = [place.name === '.' ? [] : place.name.split('/')];
    // The list grows while the loop runs over it.
    for (const folder of folders) {
      const entries = await readdir(path.join(this.root, ...folder), { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
        const parts = [...folder, entry.name];
        if (isSecret(parts) || isInstalled(parts)) continue;
        if (entry.isDirectory()) folders.push(parts);
        else if (entry.isFile()) files.push(parts.join('/'));
      }
      if (files.length >= MAX_ENTRIES) return { files: files.slice(0, MAX_ENTRIES).sort(), all: false };
    }
    return { files: files.sort(), all: true };
  }

  private async searchable(file: string): Promise<string> {
    const full = path.join(this.root, file);
    try {
      if ((await stat(full)).size > MAX_SEARCHED) return '';
      const data = await readFile(full);
      return data.includes(0) ? '' : data.toString('utf8');
    } catch {
      // It was deleted or locked while the search was running.
      return '';
    }
  }

  private text(place: Place): string {
    if (!place.info) throw this.missing(place);
    if (!place.info.isFile()) throw this.problem(`${place.name} 是文件夹，用 list_files 查看。`, `${place.name} is a folder. Use list_files.`);
    if (place.info.size > MAX_READ) throw this.tooLarge(place.name, place.info.size);
    return this.decoded(place.name, readFileSync(place.full));
  }

  private tooLarge(name: string, size: number): ToolProblem {
    return this.problem(`${name} 太大（${size} 字节）。用 search_files 找需要的部分。`, `${name} is too large (${size} bytes). Use search_files to find the part you need.`);
  }

  private decoded(name: string, data: Buffer): string {
    try {
      if (!data.includes(0)) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    } catch { /* Said below. */ }
    throw this.problem(`${name} 不是 UTF-8 文本。`, `${name} is not UTF-8 text.`);
  }

  private changeable(place: Place): void {
    if (place.info && !place.info.isFile()) throw this.problem(`${place.name} 是文件夹，不是文件。`, `${place.name} is a folder, not a file.`);
    if (place.name === '.') throw this.problem('缺少文件名。', 'The name of the file is missing.');
  }

  /** The new content takes the place of the file, so its rights, for example to be run, have to be given again. */
  private save(place: Place, text: string): void {
    writeFileAtomicSync(place.full, text);
    if (place.info) chmodSync(place.full, place.info.mode);
  }

  private missing(place: Place): ToolProblem {
    return this.problem(`没有 ${place.name}。用 list_files 可以查看有哪些文件。`, `There is no ${place.name}. Use list_files to see what there is.`);
  }

  private outside(input: string): ProtectedPath {
    return new ProtectedPath(input, this.say(
      `${inline(input, 200)} 不在项目文件夹里。路径从项目文件夹写起，例如 src/index.ts。`,
      `${inline(input, 200)} is not inside the project folder. Paths start at the project folder, for example src/index.ts.`));
  }

  private problem(zh: string, en: string): ToolProblem { return new ToolProblem(this.say(zh, en)); }
  private say(zh: string, en: string): string { return say(this.language, zh, en); }
}

const isSecret = (parts: readonly string[]) => sensitivePath(parts) || KEY_ENDS.some(end => parts.at(-1)?.toLowerCase().endsWith(end));
const isInstalled = (parts: readonly string[]) => parts.some(part => part.toLowerCase() === 'node_modules');
const lineEnd = (text: string) => /\r\n/.test(text) ? '\r\n' : '\n';
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
