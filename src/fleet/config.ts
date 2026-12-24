/**
 * Settings of the fleet: config/fleet.config.json over the defaults below. The file is optional and separate from
 * chat.config.json, so that a mistake in it switches off the fleet and nothing else.
 */
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod/v4';
import { ConfigError } from '../config.js';
import { DEFAULT_LIMITS, HARD_LIMITS, type Limits, type RunnerKind } from './types.js';

export interface FleetConfig {
  /** The records of all missions. Nothing is written here before the first mission. */
  root: string;
  /** Checkouts of the agents. A short path helps on Windows, where long ones fail. */
  workRoot: string;
  /** For the clean copies that checks run in. null: the usual one of the system. */
  temp: string | null;
  /** What the form for a new mission starts with, and what holds for whatever a request leaves out. */
  limits: Limits;
  /** Steps of one runner at the same time, over all missions. Runners that are left out keep their own number. */
  concurrency: Partial<Record<RunnerKind, number>>;
  /** Installs and test runs at the same time, over all missions. */
  heavy: number;
}

const whole = (key: keyof Limits) => z.number().int().min(1).max(HARD_LIMITS[key]!).optional();
export const limitsSchema = z.object({
  agents: whole('agents'), depth: whole('depth'), children: whole('children'), running: whole('running'), steps: whole('steps'),
  tokens: whole('tokens'), usd: z.number().positive().max(HARD_LIMITS.usd!).nullable().optional(), minutes: whole('minutes'),
  messages: whole('messages'), returns: whole('returns'),
}).strict();
const steps = z.number().int().min(1).max(64).optional();
const fileSchema = z.object({
  workRoot: z.string().trim().min(1).optional(),
  limits: limitsSchema.optional(),
  concurrency: z.object({ api: steps, 'claude-code': steps, codex: steps }).strict().optional(),
  heavy: z.number().int().min(1).max(16).optional(),
}).strict();

const given = <T extends object>(values: T | undefined) => Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value !== undefined));

export function loadFleetConfig(cwd: string, dataRoot: string): FleetConfig {
  const file = path.join(cwd, 'config', 'fleet.config.json');
  const settings = existsSync(file) ? read(file) : {};
  const root = path.join(dataRoot, 'fleet');
  const chosen = settings.workRoot ? path.resolve(cwd, settings.workRoot.replace(/^~(?=$|[\\/])/, homedir())) : null;
  return {
    root,
    workRoot: chosen ?? path.join(root, 'work'),
    // Not beside the records: those may lie inside a repository, and a check in there would find the packages of that one.
    temp: chosen && path.join(chosen, 'tmp'),
    limits: { ...DEFAULT_LIMITS, ...given(settings.limits) },
    concurrency: given(settings.concurrency),
    heavy: settings.heavy ?? Math.min(4, Math.max(1, Math.floor(availableParallelism() / 4))),
  };
}

function read(file: string): z.infer<typeof fileSchema> {
  try {
    return fileSchema.parse(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
  } catch (error) {
    const reason = error instanceof z.ZodError ? error.issues.map(issue => [issue.path.join('.'), issue.message].filter(Boolean).join('：')).join('；')
      : error instanceof SyntaxError ? `不是合法的 JSON（${error.message}）` : (error as Error).message;
    throw new ConfigError(`配置文件 ${file} 有错误：${reason}`, { cause: error });
  }
}
