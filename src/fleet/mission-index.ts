/**
 * What the list of missions needs, without opening a log: ten thousand events must not be read to draw one line.
 *
 *   <root>/missions/<id>/mission.json   written when the status, the open questions or the alerts change; the log beside it decides when they differ
 *   <root>/halted.json                  missions that "stop everything" caught and that have not ended yet
 *
 * Read once and then kept in memory, because one workbench owns the folder. Nothing is created before the first mission.
 */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { isHeld, notice, writeFileAtomicSync } from '../core/files.js';
import { lastOnDisk } from './log.js';
import type { MissionSummary } from './types.js';

const ID = /^m-\d{8}-[0-9a-f]{8}$/;

/** Another program, usually a virus scanner, holds the file. Everything else goes on meanwhile. */
const HELD_MS = 2_000;
const TRIES = 5;

/**
 * order: what was asked for with this id, as a hash. The same id with another order is not the same order twice.
 * seq: the event up to which the summary counts. Missing while something of a mission that is over is still to be done.
 * Entries from before these two were written down have neither.
 */
export interface MissionEntry { clientRequestId: string | null; order?: string; summary: MissionSummary; seq?: number }

export class MissionIndex {
  private readonly missions: string;
  private readonly haltedFile: string;
  private read: { entries: Map<string, MissionEntry>; halted: Set<string> } | undefined;
  /** By file: what is written as soon as nobody holds it any more. */
  private readonly late = new Map<string, NodeJS.Timeout>();

  constructor(private readonly root: string) {
    this.missions = path.join(root, 'missions');
    this.haltedFile = path.join(root, 'halted.json');
  }

  get entries(): ReadonlyMap<string, MissionEntry> { return this.load().entries; }
  /** After a restart these are over, not interrupted. */
  get halted(): ReadonlySet<string> { return this.load().halted; }

  folder(id: string): string { return path.join(this.missions, id); }

  /** `last`: the program ends, so there is no later. */
  save(entry: MissionEntry, last = false): void {
    const { id } = entry.summary;
    this.load().entries.set(id, entry);
    this.write(path.join(this.folder(id), 'mission.json'), entry, last ? 0 : TRIES);
  }

  /** The record has events that the entry does not know, or it cannot be told: after a crash, or when the entry could not be written. */
  isBehind(id: string): boolean {
    return this.entries.get(id)?.seq !== lastOnDisk(this.folder(id));
  }

  setHalted(ids: Iterable<string>): void {
    const halted = new Set(ids);
    this.load().halted = halted;
    this.write(this.haltedFile, halted.size ? [...halted] : null, 0);
  }

  /**
   * What was to be written also stands in memory, so a full disk keeps nobody from reading or stopping a mission. null: no file.
   * later: how often it may be put off. At 0 the whole program waits for the file, for less than two seconds.
   */
  private write(file: string, value: unknown, later: number): void {
    clearTimeout(this.late.get(file)); // this is newer
    this.late.delete(file);
    try {
      if (value === null) rmSync(file, { force: true });
      else writeFileAtomicSync(file, `${JSON.stringify(value)}\n`, later ? 0 : undefined);
    } catch (error) {
      if (later && isHeld(error)) this.late.set(file, setTimeout(() => this.write(file, value, later - 1), HELD_MS).unref());
      else notice(`集群的 ${path.basename(file)} 没有写成：${(error as Error).message}`);
    }
  }

  private load() {
    return this.read ??= { entries: new Map(this.ids().map(id => [id, this.entry(id)])), halted: new Set(this.readHalted()) };
  }

  private ids(): string[] {
    if (!existsSync(this.missions)) return [];
    // One without any record never came into being: the program ended while the folder was made.
    return readdirSync(this.missions).filter(id => ID.test(id)
      && (existsSync(path.join(this.folder(id), 'mission.json')) || readable(path.join(this.folder(id), 'events')).length > 0));
  }

  private entry(id: string): MissionEntry {
    try {
      const entry = JSON.parse(readFileSync(path.join(this.folder(id), 'mission.json'), 'utf8')) as MissionEntry;
      if (entry.summary.id === id) return entry;
    } catch { /* the log has everything; the next start reads it */ }
    const summary: MissionSummary = {
      id, title: id, status: 'interrupted', createdAt: '', updatedAt: '', agents: 0, running: 0, done: 0, failed: 0,
      tickets: 0, alerts: 0, tokens: 0, usd: 0, usdKnown: true, simulated: false, costsNothing: false, outcome: null, problem: '正在从记录里读出这个任务',
    };
    return { clientRequestId: null, summary };
  }

  private readHalted(): string[] {
    if (!existsSync(this.haltedFile)) return [];
    try {
      return (JSON.parse(readFileSync(this.haltedFile, 'utf8')) as string[]).filter(id => ID.test(id));
    } catch (error) {
      notice(`“全部停止”的记录读不出来：${(error as Error).message}`);
      return [];
    }
  }
}

const readable = (folder: string): string[] => { try { return readdirSync(folder); } catch { return []; } };
