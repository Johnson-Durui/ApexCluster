import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendLine, completeLines, cutBrokenTail, notice, writeFileAtomicSync as atomic } from '../core/files.js';
import { pendingPipelineGate, type PipelineGateId } from '../pipeline/state.js';
import { formatSharedMemoryContext } from './memory.js';
import type { AgentTask, ChatEvent, ChatMessage, ChatRecord } from './types.js';

interface EventSegment { file: string; first: number; last: number; count: number; bytes: number }
interface KeyedArrayPatch { key: string; remove: string[]; upsert: Record<string, unknown>[]; order?: string[] }
interface StatePatch { set: Record<string, unknown>; delete: string[]; arrays: Record<string, KeyedArrayPatch> }
interface StateEntry {
  version: 1; revision: number; previousHash: string; patch: StatePatch; event?: ChatEvent; afterHash: string; hash: string;
}
interface ChatStoreOptions { afterWriteAhead?: (event: ChatEvent) => void }
export interface ChatSummary {
  id: string; title: string; workspaceId?: string; team?: ChatRecord['team']; updatedAt: string;
  /** The state of the last turn; idle before the first message, waiting_user at an open gate. */
  status: string;
  gate?: PipelineGateId;
  /** How the last turn was checked, when it changed or produced something. */
  acceptance?: AgentTask['acceptance'];
  /** 打不开的原因。这样的聊天仍然列出来，文件都还在。 */
  problem?: string;
}

const MESSAGES_PER_FILE = 1000;

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const safe = (v: string) => { if (!/^[A-Za-z0-9._-]+$/.test(v) || v === '.' || v === '..') throw new Error('非法路径'); return v; };
const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const digest = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const json = (value: unknown) => JSON.stringify(value);
const clone = <T>(value: T): T => structuredClone(value);
const keyed = (value: unknown): value is Array<Record<string, unknown> & { id: string }> =>
  Array.isArray(value) && value.every(item => !!item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string')
  && new Set(value.map(item => (item as { id: string }).id)).size === value.length;

function statePatch(before: ChatRecord, after: ChatRecord): StatePatch {
  const patch: StatePatch = { set: {}, delete: [], arrays: {} };
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const left = (before as unknown as Record<string, unknown>)[key];
    const right = (after as unknown as Record<string, unknown>)[key];
    if (right === undefined) { if (left !== undefined) patch.delete.push(key); continue; }
    if (json(left) === json(right)) continue;
    if (keyed(left) && keyed(right)) {
      const old = new Map(left.map(item => [item.id, json(item)]));
      const nextIds = right.map(item => item.id);
      const nextSet = new Set(nextIds);
      const remove = left.filter(item => !nextSet.has(item.id)).map(item => item.id);
      const upsert = right.filter(item => old.get(item.id) !== json(item)).map(item => clone(item));
      const natural = [...left.filter(item => nextSet.has(item.id)).map(item => item.id), ...right.filter(item => !old.has(item.id)).map(item => item.id)];
      patch.arrays[key] = { key: 'id', remove, upsert, ...(json(natural) === json(nextIds) ? {} : { order: nextIds }) };
    } else patch.set[key] = clone(right);
  }
  return patch;
}

function applyStatePatch(chat: ChatRecord, patch: StatePatch): ChatRecord {
  const target = chat as unknown as Record<string, unknown>;
  for (const key of patch.delete) delete target[key];
  for (const [key, value] of Object.entries(patch.set)) target[key] = clone(value);
  for (const [field, change] of Object.entries(patch.arrays)) {
    const current = target[field];
    if (!keyed(current)) throw new Error('状态增量与基础快照不一致');
    const removed = new Set(change.remove);
    const replacements = new Map(change.upsert.map(item => [String(item[change.key]), item]));
    let next = current.filter(item => !removed.has(item.id)).map(item => replacements.get(item.id) ?? item);
    const present = new Set(next.map(item => item.id));
    for (const item of change.upsert) if (!present.has(String(item[change.key]))) next.push(clone(item) as typeof next[number]);
    if (change.order) {
      const byId = new Map(next.map(item => [item.id, item]));
      if (change.order.length !== next.length || change.order.some(id => !byId.has(id))) throw new Error('状态增量顺序无效');
      next = change.order.map(id => byId.get(id)!);
    }
    target[field] = next;
  }
  return chat;
}

/** 最后一行没写完时，取回已经写完的字段；正文没写完就算丢了。 */
function finishedFields(torn: string): Partial<ChatMessage> | undefined {
  for (let end = torn.lastIndexOf(',"'); end > 0; end = torn.lastIndexOf(',"', end - 1)) {
    try {
      const message = JSON.parse(`${torn.slice(0, end)}}`) as Partial<ChatMessage>;
      return message.role && typeof message.text === 'string' ? message : undefined;
    } catch { /* 再往前找一个完整的字段 */ }
  }
  return undefined;
}

export class ChatStore {
  private readonly root: string;
  private readonly eventIndexes = new Map<string, EventSegment[]>();
  private readonly stateCache = new Map<string, { chat: ChatRecord; revision: number; hash: string }>();
  private readonly messageSeq = new Map<string, number>();
  constructor(root: string, private readonly options: ChatStoreOptions = {}) { this.root = path.resolve(root); mkdirSync(this.root, { recursive: true }); }
  /** What the user wrote down for every model, in general and for this project. */
  notes(workspaceId?: string): string | undefined { return formatSharedMemoryContext(this.root, workspaceId); }
  private dir(chatId: string) { return path.join(this.root, 'chats', safe(chatId)); }
  private messagesDir(chatId: string) { const d = path.join(this.dir(chatId), 'messages'); mkdirSync(d, { recursive: true }); return d; }
  private eventsDir(chatId: string) { const d = path.join(this.dir(chatId), 'events'); mkdirSync(d, { recursive: true }); return d; }
  private eventIndex(chatId: string, revalidate = true): EventSegment[] {
    if (!revalidate) {
      const cached = this.eventIndexes.get(chatId);
      if (cached) return cached;
    }
    const dir = this.eventsDir(chatId); const f = path.join(dir, 'index.json');
    const files = this.eventFiles(chatId);
    const prior = this.savedEventIndex(chatId);
    if (prior && prior.some(entry => typeof entry?.file === 'string' && (!files.includes(entry.file) || (Number.isSafeInteger(entry.bytes) && statSync(path.join(dir, entry.file)).size < entry.bytes)))) throw new Error('已索引事件分段缺失或截断，需人工恢复');
    try {
      const index = prior!;
      let expected = 1;
      if (!Array.isArray(index) || index.length !== files.length || !index.every((entry, i) => {
        const valid = entry.file === files[i] && entry.first === expected && entry.count > 0 && entry.last === entry.first + entry.count - 1 && entry.bytes === statSync(path.join(dir, entry.file)).size;
        expected = entry.last + 1; return valid;
      })) throw new Error('事件索引不一致');
      this.eventIndexes.set(chatId, index); return index;
    } catch {
      const rebuilt: Array<{file:string;first:number;last:number;count:number;bytes:number}> = []; let expected = 1;
      for (const file of files) {
        const raw = readFileSync(path.join(dir, file), 'utf8');
        if (raw && !raw.endsWith('\n')) throw new Error('事件日志尾部不完整，需人工恢复');
        let first = expected; let count = 0;
        for (const line of raw.split('\n').filter(Boolean)) {
          const event = JSON.parse(line) as ChatEvent;
          if (event.chatId !== chatId || event.seq !== expected++) throw new Error('事件日志序号或身份不一致，需人工恢复');
          count++;
        }
        if (!count) throw new Error('事件日志包含空分段，需人工恢复');
        rebuilt.push({ file, first, last: expected - 1, count, bytes: Buffer.byteLength(raw) });
      }
      atomic(f, JSON.stringify(rebuilt)); this.eventIndexes.set(chatId, rebuilt); return rebuilt;
    }
  }
  private eventFiles(chatId: string) { return readdirSync(this.eventsDir(chatId)).filter(name => /^events-\d{6}\.jsonl$/.test(name)).sort(); }
  private savedEventIndex(chatId: string): EventSegment[] | undefined {
    try { const parsed: unknown = JSON.parse(readFileSync(path.join(this.eventsDir(chatId), 'index.json'), 'utf8')); return Array.isArray(parsed) ? parsed : undefined; }
    catch { return undefined; /* Rebuild a missing or malformed index. */ }
  }
  private messageFiles(chatId: string) { const dir = this.messagesDir(chatId); return readdirSync(dir).filter(name => /^messages-\d{6}\.jsonl$/.test(name)).sort().map(name => path.join(dir, name)); }
  private snapshot(chatId: string) { return path.join(this.dir(chatId), 'chat.json'); }
  private stateLog(chatId: string) { return path.join(this.dir(chatId), 'state.jsonl'); }
  private materializeEvent(event: ChatEvent): void {
    const d = this.eventsDir(event.chatId); const index = this.eventIndex(event.chatId, false);
    const last = index.at(-1)?.last ?? 0;
    if (event.seq !== last + 1) throw new Error('写前事件与事件日志序号不一致');
    const line = JSON.stringify(event); const bytes = Buffer.byteLength(line) + 1;
    if (bytes > 8 * 1024 * 1024) throw new Error('单个事件超过分段容量');
    let segment = index.at(-1);
    const created = !segment || segment.count >= 10_000 || segment.bytes + bytes > 8 * 1024 * 1024;
    if (created) {
      segment = { file: `events-${String(index.length + 1).padStart(6, '0')}.jsonl`, first: event.seq, last: event.seq - 1, count: 0, bytes: 0 };
      index.push(segment);
    }
    // 索引会先落盘；它提到的内容必须已经在硬盘上。
    const indexed = created || event.seq % 1000 === 0;
    appendLine(path.join(d, segment!.file), line, indexed);
    segment!.last = event.seq; segment!.count++; segment!.bytes += bytes;
    if (indexed) atomic(path.join(d, 'index.json'), JSON.stringify(index));
  }
  /** 事件逐条追加，不逐条落盘，断电后可能比状态短。这里把它接到状态已经走到的位置。 */
  private recoverEvents(chat: ChatRecord, committed: ChatEvent[]): void {
    const chatId = chat.id;
    this.recoverEventTail(chat);
    const index = this.eventIndex(chatId);
    const materializedLast = index.at(-1)?.last ?? 0;
    const expected = new Map(committed.filter(event => event.seq <= materializedLast).map(event => [event.seq, event]));
    if (expected.size) {
      let first = Number.POSITIVE_INFINITY; for (const seq of expected.keys()) first = Math.min(first, seq);
      for (const segment of index) {
        if (segment.last < first || segment.first > materializedLast) continue;
        for (const line of readFileSync(path.join(this.eventsDir(chatId), segment.file), 'utf8').split('\n').filter(Boolean)) {
          const event = JSON.parse(line) as ChatEvent; const wanted = expected.get(event.seq); if (!wanted) continue;
          if (json(event) !== json(wanted)) throw new Error('写前事件与已物化事件不一致，需人工恢复');
          expected.delete(event.seq);
        }
      }
      if (expected.size) throw new Error('写前事件未在日志中物化，需人工恢复');
    }
    // 序号不能倒退：打开着的页面只接收比它见过的更新的事件。找不回来的位置用 log_gap 占住。
    const last = () => index.at(-1)?.last ?? 0; let missing = 0;
    const reach = (seq: number) => { for (; last() < seq; missing++) this.materializeEvent({ seq: last() + 1, chatId, at: now(), type: 'log_gap', data: {} }); };
    for (const event of committed) if (event.seq > last()) { reach(event.seq - 1); this.materializeEvent(event); }
    reach(chat.seq);
    if (missing) this.report(chat, `运行记录少了 ${missing} 条，中断前还没有写进硬盘。只影响回看过程，对话和结果都在。`);
  }
  private recoverEventTail(chat: ChatRecord): void {
    const dir = this.eventsDir(chat.id); const name = this.eventFiles(chat.id).at(-1); if (!name) return;
    const file = path.join(dir, name); const cut = cutBrokenTail(file); const bytes = statSync(file).size;
    if (!cut && bytes >= (this.savedEventIndex(chat.id)?.find(item => item.file === name)?.bytes ?? 0)) return;
    rmSync(path.join(dir, 'index.json'), { force: true }); this.eventIndexes.delete(chat.id);
    if (!bytes) unlinkSync(file);
    if (cut) this.report(chat, `运行记录的末尾没有写完。没写完的部分另存为 ${cut.savedAs}`);
  }
  private report(chat: ChatRecord, text: string) { notice(`聊天「${chat.title}」：${text}`); }
  /** 快照加上逐条状态增量。只读：没写完的最后一条不算，其他任何不一致都报错。 */
  private replay(chatId: string) {
    const f = this.snapshot(chatId); if (!existsSync(f)) throw new Error('聊天不存在');
    let chat: ChatRecord;
    try { chat = JSON.parse(readFileSync(f, 'utf8')) as ChatRecord; if (!Array.isArray(chat.turns)) throw new Error('缺少轮次'); }
    catch (error) { throw new Error(`聊天文件 ${f} 损坏：${reasonOf(error)}`); }
    let revision = 0; let currentHash = digest(chat);
    const journal = this.stateLog(chatId);
    const committed: ChatEvent[] = [];
    if (existsSync(journal)) {
      for (const line of completeLines(journal)) {
        const entry = JSON.parse(line) as StateEntry;
        const unsigned = { version: entry.version, revision: entry.revision, previousHash: entry.previousHash, patch: entry.patch,
          ...(entry.event ? { event: entry.event } : {}), afterHash: entry.afterHash };
        if (entry.version !== 1 || entry.revision !== revision + 1 || entry.previousHash !== currentHash || entry.hash !== digest(unsigned)) throw new Error('状态增量序号或哈希不一致，需人工恢复');
        chat = applyStatePatch(chat, entry.patch);
        currentHash = digest({ previousHash: currentHash, patch: entry.patch, ...(entry.event ? { event: entry.event } : {}) });
        if (currentHash !== entry.afterHash) throw new Error('状态增量结果哈希不一致，需人工恢复');
        if (entry.event) committed.push(entry.event);
        revision = entry.revision;
      }
    }
    return { chat, revision, hash: currentHash, committed };
  }
  private load(chatId: string): { chat: ChatRecord; stateCut: boolean } {
    const journal = this.stateLog(chatId); const cut = existsSync(journal) ? cutBrokenTail(journal) : undefined;
    const { chat, revision, hash, committed } = this.replay(chatId);
    if (cut) this.report(chat, `状态记录的最后一条没有写完，已回到前一步。没写完的部分另存为 ${cut.savedAs}`);
    this.recoverEvents(chat, committed);
    this.stateCache.set(chatId, { chat: clone(chat), revision, hash });
    return { chat, stateCut: Boolean(cut) };
  }
  create(input: { title?: string; workspaceId?: string; apiRoster?: ChatRecord['apiRoster']; cliRoster?: ChatRecord['cliRoster']; team?: ChatRecord['team']; sceneProfile?: ChatRecord['sceneProfile']; fabelPlan?: ChatRecord['fabelPlan']; fabelKickoffContext?: ChatRecord['fabelKickoffContext']; pipeline?: ChatRecord['pipeline'] } = {}): ChatRecord {
    const t = now(); const chat: ChatRecord = { version: 1, id: id(), title: input.title?.trim() || '新聊天', createdAt: t, updatedAt: t, ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}), ...(input.apiRoster ? { apiRoster: input.apiRoster } : {}), ...(input.cliRoster ? { cliRoster: input.cliRoster } : {}), ...(input.team ? { team: input.team } : {}), ...(input.sceneProfile ? { sceneProfile: input.sceneProfile } : {}), ...(input.fabelPlan ? { fabelPlan: input.fabelPlan } : {}), ...(input.fabelKickoffContext ? { fabelKickoffContext: input.fabelKickoffContext } : {}), seq: 0, messageSeq: 0, turns: [], tasks: [], invocations: [], tickets: [], artifacts: [], checkpoints: [], constraintMessageIds: [] };
    if (input.pipeline) chat.pipeline = input.pipeline;
    mkdirSync(this.dir(chat.id), { recursive: true }); this.messagesDir(chat.id); this.eventsDir(chat.id); this.save(chat); this.messageSeq.set(chat.id, 0); return chat;
  }
  exists(chatId: string) { return /^[A-Za-z0-9_-]+$/.test(chatId) && existsSync(this.snapshot(chatId)); }
  ids(): string[] { const base = path.join(this.root, 'chats'); return existsSync(base) ? readdirSync(base).filter(name => this.exists(name)) : []; }
  list(): ChatSummary[] { return this.ids().map(id => this.summary(id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
  private summary(id: string): ChatSummary {
    try {
      const c = this.replay(id).chat; const last = c.turns.at(-1);
      const gate = c.pipeline && pendingPipelineGate(c.pipeline);
      const acceptance = c.tasks.find(task => task.id === last?.rootTaskId)?.acceptance;
      return { id, title: c.title, ...(c.workspaceId ? { workspaceId: c.workspaceId } : {}), ...(c.team ? { team: c.team } : {}), updatedAt: c.updatedAt,
        status: gate ? 'waiting_user' : last?.status ?? 'idle', ...(gate ? { gate } : {}), ...(acceptance ? { acceptance } : {}) };
    } catch (error) {
      const file = this.snapshot(id); let title = '打不开的聊天';
      try { title = String((JSON.parse(readFileSync(file, 'utf8')) as ChatRecord).title); } catch { /* 连标题也读不出来 */ }
      return { id, title, updatedAt: statSync(file).mtime.toISOString(), status: 'failed', problem: reasonOf(error) };
    }
  }
  get(id: string) {
    const { chat, stateCut } = this.load(id); const previousSeq = chat.seq; const previousMessageSeq = chat.messageSeq; const previousConstraints = JSON.stringify(chat.constraintMessageIds); const index = this.eventIndex(id); chat.seq = Math.max(chat.seq, index.at(-1)?.last ?? 0);
    // 状态的最后一条没写完时，它的事件可能已经写好。事件留着：恢复时要靠它知道哪些工具已经动手。
    if (chat.apiRoster && chat.seq > previousSeq && !stateCut) {
      for (let since = previousSeq;;) {
        const page = this.events(id, since, 500);
        if (page.items.some(event => event.type !== 'stream_delta')) throw new Error('API 事件日志包含没有对应状态提交的事件，需人工恢复');
        if (!page.hasMore) break; since = page.next;
      }
    }
    const messages = this.recoverMessages(chat); const constraints = messages.filter(message => message.role === 'user').map(message => message.id);
    chat.messageSeq = messages.length; this.messageSeq.set(id, chat.messageSeq); chat.constraintMessageIds = constraints;
    if (chat.seq !== previousSeq || chat.messageSeq !== previousMessageSeq || JSON.stringify(constraints) !== previousConstraints) this.save(chat);
    return chat;
  }
  /** 读回全部消息。最后一条没写完时，状态已经认下它就用写完的字段补全，否则它从来没有生效，去掉。 */
  private recoverMessages(chat: ChatRecord): ChatMessage[] {
    const files = this.messageFiles(chat.id); const last = files.at(-1);
    if (files.length < Math.ceil(chat.messageSeq / MESSAGES_PER_FILE)) throw new Error(`消息文件少了：${this.messagesDir(chat.id)} 里应有 ${Math.ceil(chat.messageSeq / MESSAGES_PER_FILE)} 个，只有 ${files.length} 个`);
    const cut = last ? cutBrokenTail(last) : undefined; const messages: ChatMessage[] = [];
    for (const file of files) for (const line of completeLines(file)) {
      const message = JSON.parse(line) as ChatMessage;
      if (message.seq !== messages.length + 1) throw new Error('消息日志序号不一致，需人工恢复');
      messages.push(message);
    }
    let lost = Math.max(0, chat.messageSeq - messages.length); const saved = cut && lost ? finishedFields(cut.text) : undefined;
    if (saved) {
      const known = new Set(messages.map(message => message.id));
      const message = { ...saved, id: saved.id ?? chat.acceptedMessageIds?.find(item => !known.has(item)) ?? id(), seq: messages.length + 1, createdAt: saved.createdAt ?? chat.updatedAt } as ChatMessage;
      appendLine(last!, JSON.stringify(message), true); messages.push(message); lost--;
    }
    const kept = cut ? `没写完的部分另存为 ${cut.savedAs}` : '';
    if (lost) this.report(chat, `最后 ${lost} 条消息没有保存下来。${kept}`);
    else if (cut) this.report(chat, `最后一条消息没有写完，${saved ? '已经补全' : '它还没有生效，已经去掉'}。${kept}`);
    return messages;
  }
  save(chat: ChatRecord) {
    mkdirSync(this.dir(chat.id), { recursive: true }); chat.updatedAt = now();
    const snapshot = this.snapshot(chat.id);
    if (!chat.apiRoster || !existsSync(snapshot)) {
      atomic(snapshot, JSON.stringify(chat, null, 2) + '\n');
      if (chat.apiRoster) this.stateCache.set(chat.id, { chat: clone(chat), revision: 0, hash: digest(chat) });
      return;
    }
    const state = this.stateCache.get(chat.id) ?? (() => { this.load(chat.id); return this.stateCache.get(chat.id)!; })();
    const patch = statePatch(state.chat, chat);
    if (!Object.keys(patch.set).length && !patch.delete.length && !Object.keys(patch.arrays).length) return;
    const revision = state.revision + 1; const previousHash = state.hash; const afterHash = digest({ previousHash, patch });
    const unsigned = { version: 1 as const, revision, previousHash, patch, afterHash };
    const entry: StateEntry = { ...unsigned, hash: digest(unsigned) };
    appendLine(this.stateLog(chat.id), JSON.stringify(entry));
    this.stateCache.set(chat.id, { chat: applyStatePatch(state.chat, patch), revision, hash: afterHash });
  }
  /** Atomically bind an API state mutation to its exact event through the state write-ahead log. */
  commitEvent(chat: ChatRecord, input: Omit<ChatEvent, 'seq' | 'chatId' | 'at'>): ChatEvent {
    if (!chat.apiRoster) { const event = this.appendEvent(chat, input); this.save(chat); return event; }
    const index = this.eventIndex(chat.id, false);
    if (chat.seq !== (index.at(-1)?.last ?? 0)) throw new Error('事件序号与日志不一致');
    const event = { ...input, seq: chat.seq + 1, chatId: chat.id, at: now() } as ChatEvent;
    if (Buffer.byteLength(JSON.stringify(event) + '\n') > 8 * 1024 * 1024) throw new Error('单个事件超过分段容量');
    const next = { ...chat, seq: event.seq, updatedAt: now() };
    const state = this.stateCache.get(chat.id) ?? (() => { this.load(chat.id); return this.stateCache.get(chat.id)!; })();
    const patch = statePatch(state.chat, next);
    const revision = state.revision + 1; const previousHash = state.hash;
    const afterHash = digest({ previousHash, patch, event });
    const unsigned = { version: 1 as const, revision, previousHash, patch, event, afterHash };
    const entry: StateEntry = { ...unsigned, hash: digest(unsigned) };
    // 状态先落盘，事件才能写：断电后只会少事件，不会出现没有状态的事件。
    appendLine(this.stateLog(chat.id), JSON.stringify(entry), true);
    chat.seq = next.seq; chat.updatedAt = next.updatedAt;
    this.stateCache.set(chat.id, { chat: applyStatePatch(state.chat, patch), revision, hash: afterHash });
    this.options.afterWriteAhead?.(event);
    this.materializeEvent(event);
    return event;
  }
  appendMessage(chat: ChatRecord, input: Omit<ChatMessage,'id'|'seq'|'createdAt'>) {
    const m = { ...input, id: id(), seq: chat.messageSeq + 1, createdAt: now() } as ChatMessage;
    // 写下的话先落盘，状态才认下它。
    appendLine(path.join(this.messagesDir(chat.id), `messages-${String(Math.floor((m.seq - 1) / MESSAGES_PER_FILE) + 1).padStart(6,'0')}.jsonl`), JSON.stringify(m), true);
    chat.messageSeq = m.seq; this.messageSeq.set(chat.id, m.seq);
    if (m.role === 'user' && !chat.constraintMessageIds.includes(m.id)) chat.constraintMessageIds.push(m.id);
    this.save(chat); return m;
  }
  private latestMessageSeq(chatId: string): number {
    if (!existsSync(this.snapshot(chatId))) throw new Error('聊天不存在');
    const cached = this.messageSeq.get(chatId); if (cached !== undefined) return cached;
    const last = this.messageFiles(chatId).at(-1); if (!last) return 0;
    const lines = completeLines(last);
    const seq = lines.length ? (JSON.parse(lines.at(-1)!) as ChatMessage).seq : 0; this.messageSeq.set(chatId, seq); return seq;
  }
  messages(chatId: string, opts: { before?: number; limit?: number } = {}) { const limit = Math.min(Math.max(opts.limit ?? 50, 1), 50); const before = opts.before ?? this.latestMessageSeq(chatId) + 1; const out: ChatMessage[] = []; for (const f of this.messageFiles(chatId).reverse()) { for (const line of completeLines(f).reverse()) { const m = JSON.parse(line) as ChatMessage; if (m.seq < before) out.push(m); if (out.length >= limit) break; } if (out.length >= limit) break; } out.sort((a,b)=>a.seq-b.seq); return { items: out, ...(out.length && out[0]!.seq > 1 ? { nextBefore: out[0]!.seq } : {}) }; }
  message(chatId: string, messageId: string) { if (!existsSync(this.snapshot(chatId))) throw new Error('聊天不存在'); for (const f of this.messageFiles(chatId)) for (const line of completeLines(f)) { const m = JSON.parse(line) as ChatMessage; if (m.id === messageId) return m; } throw new Error('消息不存在'); }
  appendEvent(chat: ChatRecord, input: Omit<ChatEvent,'seq'|'chatId'|'at'>) {
    if (chat.seq !== (this.eventIndex(chat.id, false).at(-1)?.last ?? 0)) throw new Error('事件序号与日志不一致');
    const event = { ...input, seq: chat.seq + 1, chatId: chat.id, at: now() } as ChatEvent;
    this.materializeEvent(event); chat.seq = event.seq; return event;
  }
  events(chatId: string, since=0, limit=500) { const d=this.eventsDir(chatId), max=Math.min(limit,500), out:ChatEvent[]=[]; const index=this.eventIndex(chatId); for(const seg of index){if(seg.last<=since)continue;let expected=seg.first;for(const line of readFileSync(path.join(d,seg.file),'utf8').split('\n').filter(Boolean)){const e=JSON.parse(line) as ChatEvent;if(e.chatId!==chatId||e.seq!==expected++)throw new Error('事件日志序号或身份不一致，需人工恢复');if(e.seq>since)out.push(e);if(out.length>=max)break}if(out.length>=max)break}const next=out.at(-1)?.seq??since;return {items:out,hasMore:next<(index.at(-1)?.last??0),next}; }
  putBlob(chatId: string, name: string, text: string) { const rel = `blobs/${safe(name)}`; const file=path.join(this.dir(chatId),rel); if (existsSync(file)) throw Object.assign(new Error(`EEXIST: ${rel} 已经登记，不能覆盖`), { code: 'EEXIST' }); const b=Buffer.from(text); atomic(file,b); return {relativePath:rel,hash:crypto.createHash('sha256').update(b).digest('hex'),bytes:b.length}; }
  readBlob(chatId: string, relativePath: string) { const parts=relativePath.replaceAll('\\','/').split('/'); if(parts.length!==2||parts[0]!=='blobs') throw new Error('非法 blob 路径'); return readFileSync(path.join(this.dir(chatId), 'blobs', safe(parts[1]!))); }
  invocationDirectory(chatId: string, invocationId: string) { const d=path.join(this.dir(chatId),'invocations',safe(invocationId)); mkdirSync(d,{recursive:true}); return d; }
  sessionDirectory(chatId: string) { const d = path.join(this.dir(chatId), 'files'); mkdirSync(d, { recursive: true }); return d; }
  appendStream(chatId: string, invocationId: string, delta: string) { appendFileSync(path.join(this.invocationDirectory(chatId, invocationId), 'stream.txt'), delta, 'utf8'); }
  readStream(chatId: string, invocationId: string): string {
    const file = path.join(this.dir(chatId), 'invocations', safe(invocationId), 'stream.txt');
    if (!existsSync(file)) return '';
    if (statSync(file).size > 8_000_000) throw new Error('流式记录大小异常');
    return readFileSync(file, 'utf8');
  }
}
