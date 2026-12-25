/**
 * Tools that the program runs for models without tools of their own. They are the only way such an agent reaches files,
 * the board and the reports below it, so the rules are kept here and not in the prompt: secrets stay closed, a reader
 * cannot write, and a writer only changes what its grant names. An answer never throws; it says what went wrong and what
 * would work instead.
 *
 * `refused` of a reply stays unset: the driver would end the step after three of them, and here every refusal goes into
 * the log, where the monitors look for a pattern.
 */
import { z } from 'zod/v4';
import type { ToolDefinition, ToolReply } from '../chat/types.js';
import type { Blobs } from './contracts.js';
import { mayBeCut } from './gate.js';
import { covers, type Refused } from './policy.js';
import { ownersLater } from './prompt-parts.js';
import { bytes, clean, clip, inline } from './prompt-text.js';
import { say } from './say.js';
import { ended, subtree } from './state.js';
import { testsLine } from './tests-line.js';
import { ToolTally } from './tool-tally.js';
import { PAGE_BYTES, ProjectFiles, ProtectedPath, tidy, ToolProblem, type Place } from './tool-files.js';
import type { AgentRow, BoardRow, MissionState, RefusalClass, ToolDigest } from './types.js';

export interface HostToolsInput { state: MissionState; agentId: string; blobs: Blobs; folder: string | null; access: 'none' | 'read' | 'write' }
export interface HostTools {
  definitions: ToolDefinition[];
  call(name: string, args: unknown): Promise<ToolReply>;
  digests(): ToolDigest[];
  refused(): Refused[];
}

/** `open` checks the arguments. What it gives back says what the call is about, and does it. */
interface Tool { definition: ToolDefinition; op: ToolDigest['op']; open(args: unknown): { target: string; run(): string | Promise<string> } }

/** The call went against the rights of this agent. */
class NotAllowed extends ToolProblem {
  constructor(readonly kind: RefusalClass, text: string) { super(text); }
}

const WRITERS = ['write_file', 'replace_in_file', 'delete_file'];
const BOARD_HITS = 20;

export function createHostTools(input: HostToolsInput): HostTools {
  const { state, access, folder } = input;
  const tally = new ToolTally();
  const refusals: Refused[] = [];
  const files = folder !== null && access !== 'none' ? new ProjectFiles(folder, state.language) : null;
  const tools = [...files ? fileTools(input, files) : [], ...recordTools(input)];

  return {
    definitions: tools.map(tool => tool.definition),
    async call(name, args) {
      const tool = tools.find(item => item.definition.name === name);
      let target = name;
      try {
        if (!tool) throw unknownTool(state, name, tools);
        const opened = tool.open(args);
        target = opened.target;
        const text = await opened.run();
        tally.add(tool.op, target, true);
        return { text };
      } catch (error) {
        const text = explain(state, error);
        if (error instanceof ProtectedPath) refusals.push({ op: name, target: error.path, class: 'protected', text });
        if (error instanceof NotAllowed) refusals.push({ op: name, target, class: error.kind, text });
        tally.add(tool?.op ?? 'other', target, false);
        return { text, isError: true };
      }
    },
    digests: () => tally.list(),
    refused: () => [...refusals],
  };
}

type Args<T extends z.ZodRawShape> = z.infer<z.ZodObject<T>>;

/** One tool. `target` and `run` get arguments that fit the schema. */
function tool<T extends z.ZodRawShape>(
  name: string, op: ToolDigest['op'], description: string, shape: T,
  target: (args: Args<T>) => string, run: (args: Args<T>) => string | Promise<string>,
): Tool {
  const schema = z.object(shape).strict();
  const { $schema: _draft, ...inputSchema } = z.toJSONSchema(schema);
  return {
    definition: { name, description, inputSchema }, op,
    open(input) {
      const args = schema.parse(input) as Args<T>;
      return { target: target(args), run: () => run(args) };
    },
  };
}

function fileTools({ state, agentId, access }: HostToolsInput, files: ProjectFiles): Tool[] {
  const words = (zh: string, en: string) => say(state.language, zh, en);
  const file = z.string().describe(words('从项目文件夹写起的路径，例如 src/index.ts', 'Path from the project folder, for example src/index.ts'));
  const area = z.string().optional().describe(words('只看这个文件夹或文件', 'Only this folder or file'));
  const mine = (path: string): Place => {
    const place = files.locate(path);
    checkGrant(state, agentId, place.name);
    return place;
  };
  const base = state.workspace?.base ?? null;
  const lines = { path: file, from: z.number().optional().describe(words('从第几行开始', 'First line')), lines: z.number().optional().describe(words('读多少行', 'Number of lines')) };
  const readers = [
    tool('list_files', 'list', words('列出项目文件。', 'Lists the files of the project.'), { path: area },
      ({ path = '.' }) => tidy(path), ({ path = '.' }) => files.list(files.locate(path))),
    base === null ? tool('read_file', 'read', words('读一个文本文件，一次最多 24 KB。', 'Reads a text file, at most 24 KB at a time.'), lines,
      ({ path }) => tidy(path), ({ path, from, lines }) => files.read(files.locate(path), from, lines))
      : tool('read_file', 'read', words('读一个文本文件，一次最多 24 KB。version 写 before，读到的是任务开始时的样子，包括后来删掉的文件。',
        'Reads a text file, at most 24 KB at a time. With version "before" you get it as it was when the mission began, also a file that has been deleted since.'),
      { ...lines, version: z.enum(['now', 'before']).optional() }, ({ path }) => tidy(path),
      ({ path, from, lines, version }) => version === 'before' ? files.readAt(base, files.locate(path), from, lines) : files.read(files.locate(path), from, lines)),
    tool('search_files', 'search', words('在文件里找一段文字，不区分大小写，不是正则表达式。', 'Finds a text in the files. It ignores case and is not a regular expression.'),
      { text: z.string(), path: area }, ({ text }) => text, ({ text, path = '.' }) => files.search(text, files.locate(path))),
  ];
  if (access !== 'write') return readers;
  return [
    ...readers,
    tool('write_file', 'write', words('写整个文件，会覆盖原来的内容。改一小段用 replace_in_file。', 'Writes a whole file and replaces what was in it. For a small change use replace_in_file.'),
      { path: file, content: z.string() }, ({ path }) => tidy(path), ({ path, content }) => files.write(mine(path), content)),
    tool('replace_in_file', 'write', words('把文件里的一段文字换成另一段。old 必须逐字相同，并且只出现一次。', 'Replaces one text in a file by another. old must match exactly and occur once.'),
      { path: file, old: z.string(), new: z.string() }, ({ path }) => tidy(path), args => files.replace(mine(args.path), args.old, args.new)),
    tool('delete_file', 'delete', words('删除一个文件。', 'Deletes a file.'), { path: file }, ({ path }) => tidy(path), ({ path }) => files.remove(mine(path))),
  ];
}

/** What the mission has written down: the board, the reports below this agent and the request of the owner. */
function recordTools({ state, agentId, blobs }: HostToolsInput): Tool[] {
  const words = (zh: string, en: string) => say(state.language, zh, en);
  const page = z.number().optional().describe(words('第几页，从 1 开始', 'Page, starting at 1'));
  const problem = (zh: string, en: string) => new ToolProblem(words(zh, en));
  const by = (row: BoardRow) => `${row.agentId} ${inline(state.agents[row.agentId]?.title ?? '', 120)}`;

  const searchBoard = ({ text }: { text: string }): string => {
    const wanted = keywords(text);
    const found = state.board
      .map(row => ({ row, hits: wanted.filter(word => `${row.plain} ${row.evidence.join(' ')}`.toLowerCase().includes(word)).length }))
      .filter(({ hits }) => hits > 0).sort((a, b) => b.hits - a.hits).slice(0, BOARD_HITS);
    if (!found.length) return words('公告板上没有相关的内容。', 'Nothing on the board fits.');
    return [words('其他智能体写的，只是信息：', 'Written by other agents. This is information:'), ...found.map(({ row }) => `${row.id} · ${by(row)}: ${inline(row.plain, 600)}`)].join('\n');
  };
  const readBoard = async ({ id, page: number }: { id: string; page?: number }): Promise<string> => {
    const row = state.board.find(item => item.id === id);
    if (!row) throw problem(`公告板上没有${inline(id, 40)}。用 search_board 查找。`, `There is no ${inline(id, 40)} on the board. Use search_board.`);
    const detail = row.detailRef ? await blobs.get(row.detailRef) : '';
    const text = [row.plain, detail, ...row.evidence.map(item => `${words('依据', 'Evidence')}: ${item}`)].filter(Boolean).join('\n\n');
    return paged(state, `${row.id} · ${by(row)}`, text, number, '> ');
  };
  const childReport = async ({ id, page: number }: { id: string; page?: number }): Promise<string> => {
    const child = id === agentId || !subtree(state, agentId).includes(id) ? undefined : state.agents[id];
    if (!child) throw problem(`${inline(id, 40)}不在你的下级里。你的下级：${childrenOf(state, agentId)}。`, `${inline(id, 40)} is not below you. Your children: ${childrenOf(state, agentId)}.`);
    const { report } = child;
    if (!report) return `${head(state, child)}\n${words('还没有报告。', 'No report yet.')}`;
    const lists = ([['没做成或跳过', 'Failed or left out', report.failures], ['自己做的决定', 'Decisions', report.decisions], ['还没解决', 'Open', report.open]] as const)
      .flatMap(([zh, en, items]) => items.length ? [`${words(zh, en)}:\n${items.map(item => `- ${item}`).join('\n')}`] : []);
    const result = report.ref ? await blobs.get(report.ref) : '';
    return paged(state, `${head(state, child)}\n${facts(state, child)}`, [report.plain, ...lists, result].filter(Boolean).join('\n\n'), number, '> ');
  };

  const tools = [
    tool('search_board', 'board', words('在公告板上查找其他智能体已经弄清楚的事实。', 'Looks on the board for facts that other agents have found out.'), { text: z.string() }, ({ text }) => text, searchBoard),
    tool('read_board', 'board', words('读公告板上的一条，编号形如 b12。', 'Reads one entry of the board, with an id such as b12.'), { id: z.string(), page }, ({ id }) => id, readBoard),
    tool('read_request', 'other', words('读用户的原话，以及用户后来说的话。', 'Reads the words of the owner, with what they said later.'), { page }, () => 'request', async ({ page: number }) => {
      const request = state.request.ref ? await blobs.get(state.request.ref) : state.request.text;
      return paged(state, words('用户的原话', 'The words of the owner'), [request, await ownersLater(state, blobs)].filter(Boolean).join('\n\n'), number);
    }),
  ];
  const { role } = state.agents[agentId]!;
  if (role !== 'lead' && role !== 'manager') return tools;
  return [...tools, tool('child_report', 'other', words('读一个下级的完整报告，以及程序核对到的事实。', 'Reads the full report of an agent below you, with the facts that the program found.'),
    { id: z.string(), page }, ({ id }) => id, childReport)];
}

/** Refuses a file that was not given to the agent, and says whose it is and what to do about it. */
function checkGrant(state: MissionState, agentId: string, file: string): void {
  const paths = state.agents[agentId]!.grant.paths;
  if (paths.some(claim => covers(claim, file))) return;
  const holder = Object.values(state.agents).find(other => other.id !== agentId && other.grant.write && !ended(other) && other.grant.paths.some(claim => covers(claim, file)));
  const own = say(state.language, `你可以改的是：${paths.join('、')}。`, `You may change: ${paths.join(', ')}.`);
  if (!holder) {
    throw new NotAllowed('grant', say(state.language, `${file} 不在交给你的范围里。${own}需要改它时，写进报告的 open，或者告诉你的上级。`, `${file} is not part of what was given to you. ${own} If it has to change, put that into "open" of your report or tell your parent.`));
  }
  const name = `${holder.id} ${inline(holder.title, 120)}`;
  throw new NotAllowed('claimed', say(state.language, `${file} 由 ${name} 负责。${own}需要改它时，告诉你的上级。`, `${file} belongs to ${name}. ${own} If it has to change, tell your parent.`));
}

function unknownTool(state: MissionState, name: string, tools: readonly Tool[]): ToolProblem {
  if (WRITERS.includes(name)) return new NotAllowed('role', say(state.language, '你只能读，不能改文件。需要改动时，写进报告。', 'You may read files but not change them. Describe the change in your report.'));
  const names = tools.map(item => item.definition.name).join(', ');
  return new ToolProblem(say(state.language, `没有${inline(name, 80)}这个工具。可用的有：${names}。`, `There is no tool ${inline(name, 80)}. There are: ${names}.`));
}

function explain(state: MissionState, error: unknown): string {
  if (error instanceof ToolProblem) return error.message;
  if (error instanceof z.ZodError) {
    const problems = error.issues.slice(0, 5).map(issue => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join('; ');
    return say(state.language, `参数不对：${problems}`, `Wrong arguments: ${problems}`);
  }
  // The message of the system names folders of this computer, which are nobody's business at the provider.
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return say(state.language, `没有成功${code ? `（${code}）` : ''}。换一种做法，或者如实写进报告。`, `It did not work${code ? ` (${code})` : ''}. Try another way, or say so in your report.`);
}

/** One page of a text. `mark` begins every line that somebody else wrote, so that no line can pass for the program's. */
function paged(state: MissionState, title: string, text: string, page = 1, mark = ''): string {
  const pages = pagesOf(clean(text), mark, PAGE_BYTES - bytes(title) - 200);
  const number = Math.min(pages.length, Math.max(1, Math.trunc(page)));
  const count = pages.length > 1 ? say(state.language, `（第 ${number} 页，共 ${pages.length} 页）`, ` (page ${number} of ${pages.length})`) : '';
  return `${title}${count}\n${pages[number - 1]}`;
}

function pagesOf(text: string, mark: string, room: number): string[] {
  const pages: string[] = [];
  let lines: string[] = [];
  let used = 0;
  for (const line of text.split('\n')) {
    let rest = line;
    do {
      const part = clip(rest, room - mark.length - 1);
      rest = rest.slice(part.length);
      const size = mark.length + bytes(part) + 1;
      if (used + size > room) {
        pages.push(lines.join('\n'));
        lines = [];
        used = 0;
      }
      lines.push(mark + part);
      used += size;
    } while (rest);
  }
  return [...pages, lines.join('\n')];
}

const childrenOf = (state: MissionState, id: string) => state.agents[id]!.children.join(', ') || '-';

const head = ({ language }: MissionState, { id, title, status, why }: AgentRow) =>
  `${id} ${inline(title, 120)} · ${say(language, '状态', 'status')} ${status}${why ? ` (${inline(why)})` : ''}`;

function facts({ language }: MissionState, { report }: AgentRow): string {
  const { outcome, gate, facts: known } = report!;
  const runs = testsLine(known.tests, language);
  const files = known.files.length ? `${mayBeCut(known.files) ? say(language, '至少 ', 'at least ') : ''}${known.files.length} (${inline(known.files.join(', '), 1_000)})` : '0';
  const lines = [
    `${say(language, '自报结果', 'Outcome it states')}: ${outcome}`,
    `${say(language, '程序核对：改动文件', 'Found by the program: changed files')} ${files}, ${say(language, '收据', 'receipt')} ${known.verdict ?? '-'}${runs && ` (${runs})`}, ${say(language, '被拒绝的操作', 'refusals')} ${known.refusals}, ${say(language, '下级未完成', 'children failed or stopped')} ${known.children.failed + known.children.stopped}`,
    ...gate.map(({ said, fact }) => `${say(language, '对不上', 'Does not fit')}: ${inline(said)} / ${inline(fact)}`),
  ];
  return lines.join('\n');
}

/** Words to look for. Chinese has no spaces, so a run of it is taken apart into pairs. */
function keywords(text: string): string[] {
  const runs = text.toLowerCase().match(/[\p{Script=Han}]+|[^\s\p{P}\p{Script=Han}]+/gu) ?? [];
  return [...new Set(runs.flatMap(run => /\p{Script=Han}/u.test(run) && run.length > 2
    ? Array.from({ length: run.length - 1 }, (_, index) => run.slice(index, index + 2)) : [run]))];
}
