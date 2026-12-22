import { z } from 'zod/v4';
import type { ToolDefinition } from './types.js';

export interface TextEdit { oldText: string; newText: string; replaceAll?: boolean }
export type FileChange =
  | { kind: 'write'; path: string; text: string; expectedHash: string | null }
  | { kind: 'edit'; path: string; edits: TextEdit[]; expectedHash: string }
  | { kind: 'delete'; path: string; expectedHash: string }
  | { kind: 'rename'; path: string; newPath: string; expectedHash: string };
/** The hash is missing only after a deletion. */
export interface FileChangeResult { hash?: string; created?: boolean; replaced?: number; path?: string; deleted?: true }

const file = z.string().min(1).max(2_000);
const version = z.string().toLowerCase().regex(/^[0-9a-f]{64}$/, '要填 file_read 返回的 hash');
const schemas = {
  file_write: z.object({ path: file, text: z.string().max(2_000_000), expectedHash: version.nullable() }).strict()
    .transform((input): FileChange => ({ kind: 'write', ...input })),
  file_edit: z.object({
    path: file, expectedHash: version,
    edits: z.array(z.object({ oldText: z.string().min(1).max(200_000), newText: z.string().max(2_000_000), replaceAll: z.boolean().optional() }).strict()).min(1).max(50),
  }).strict().transform((input): FileChange => ({ kind: 'edit', ...input })),
  file_delete: z.object({ path: file, expectedHash: version }).strict()
    .transform((input): FileChange => ({ kind: 'delete', ...input })),
  file_rename: z.object({ path: file, newPath: file, expectedHash: version }).strict()
    .transform((input): FileChange => ({ kind: 'rename', ...input })),
};

/** The tools that change one file. All of them name the version they are based on and stay within the scope of the task. */
export const FILE_CHANGE_TOOLS: ReadonlySet<string> = new Set(Object.keys(schemas));

export function parseFileChange(name: string, raw: unknown): FileChange {
  return schemas[name as keyof typeof schemas].parse(raw);
}

const text = { type: 'string' };
const tool = (name: string, description: string, properties: Record<string, unknown>, required = Object.keys(properties)): ToolDefinition =>
  ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });

export const fileChangeDefinitions: ToolDefinition[] = [
  tool('file_write', '写入整个文件，缺少的文件夹会一并创建。expectedHash 填 file_read 返回的 hash，新文件填 null。Sol 写原工作区；Grok edit 只写独立副本。',
    { path: text, text, expectedHash: { type: ['string', 'null'] } }),
  tool('file_edit', '只修改文件的一部分。每处修改给出原文 oldText 和新文 newText；oldText 须与文件逐字相同，并且只对应一处，要全部替换时把 replaceAll 设为 true。多处修改依次进行，有一处不成立就都不写入。返回新的 hash。', {
    path: text, expectedHash: text,
    edits: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', properties: { oldText: text, newText: text, replaceAll: { type: 'boolean' } }, required: ['oldText', 'newText'], additionalProperties: false } },
  }),
  tool('file_delete', '删除一个文件。expectedHash 填 file_read 返回的 hash。', { path: text, expectedHash: text }),
  tool('file_rename', '给一个文件改名，或把它移到别的文件夹；newPath 不能已有文件，缺少的文件夹会一并创建。', { path: text, newPath: text, expectedHash: text }),
];

const MAX_TEXT = 16 * 1024 * 1024;

/** Models answer with \n, whatever the file uses. A file with mixed line endings is taken as it is. */
function sameLineEndings(source: string): (value: string) => string {
  const windows = source.split('\r\n').length - 1;
  const all = source.split('\n').length - 1;
  if (windows && windows === all) return value => value.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n');
  return windows ? value => value : value => value.replaceAll('\r\n', '\n');
}

function placesOf(source: string, wanted: string): number[] {
  const places: number[] = [];
  for (let at = source.indexOf(wanted); at >= 0; at = source.indexOf(wanted, at + wanted.length)) places.push(at);
  return places;
}

const lineOf = (source: string, at: number) => source.slice(0, at).split('\n').length;
const spaceless = (value: string) => value.split('\n').map(line => line.replace(/\s+/gu, ''));

/** Most misses are only a matter of indentation. */
function similarLine(source: string, wanted: string): number | undefined {
  const lines = spaceless(source);
  const search = spaceless(wanted.trim());
  if (!search.join('')) return undefined;
  const at = lines.findIndex((_, start) => search.every((line, index) => lines[start + index] === line));
  return at < 0 ? undefined : at + 1;
}

/** Applies all edits in order or none of them. The errors tell the model how to find the right place. */
export function editText(source: string, edits: readonly TextEdit[]): { text: string; replaced: number } {
  const adapt = sameLineEndings(source);
  let result = source;
  let replaced = 0;
  edits.forEach((edit, index) => {
    const oldText = adapt(edit.oldText);
    const newText = adapt(edit.newText);
    const which = edits.length > 1 ? `第 ${index + 1} 处修改：` : '';
    const places = placesOf(result, oldText);
    if (!places.length) {
      const similar = similarLine(result, oldText);
      throw new Error(`${which}文件里没有这段 oldText。${similar
        ? `第 ${similar} 行起有一段只差空格或缩进的文字，请照原样抄写。`
        : '请重新用 file_read 读取，照原样抄写，包括空格、缩进和换行。'}文件没有改动。`);
    }
    if (places.length > 1 && !edit.replaceAll) {
      const lines = places.slice(0, 10).map(at => lineOf(result, at)).join('、');
      throw new Error(`${which}oldText 在文件里有 ${places.length} 处（第 ${lines} 行${places.length > 10 ? '等' : ''}）。多带几行上下文，让它只对应一处；要全部替换时把 replaceAll 设为 true。文件没有改动。`);
    }
    if (result.length + places.length * (newText.length - oldText.length) > MAX_TEXT) throw new Error(`${which}修改后的文件超过 16 MB。文件没有改动。`);
    result = result.split(oldText).join(newText);
    replaced += places.length;
  });
  if (result === source) throw new Error('修改前后的内容相同，文件没有改动。');
  return { text: result, replaced };
}

/** Editing rewrites the whole file, so a wrong guess about its encoding would destroy it. */
export function editableText(data: Buffer): string {
  try {
    if (!data.includes(0)) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch { /* Not UTF-8. */ }
  throw new Error('这个文件不是 UTF-8 文本，不能部分修改。');
}
