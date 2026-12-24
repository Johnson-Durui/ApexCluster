/** The runners of this computer and a first suggestion which model sits where. */
import type { WorkbenchConfig } from '../../config.js';
import type { ApiChatBinding } from '../../chat/roster.js';
import type { ModelSpec } from '../../providers/types.js';
import type { ModelChoice, RunnerInfo, StepRunner } from '../contracts.js';
import type { Profile, RunnerKind, Seat } from '../types.js';
import { ApiRunner } from './api.js';
import { ClaudeCodeRunner } from './claude-code.js';
import { CodexRunner } from './codex.js';

export interface RunnerDeps {
  /** null: this installation has no API models at all. */
  api: ApiChatBinding | null;
  registry: ReadonlyMap<string, ModelSpec>;
  /** Where the programs are, if not on the PATH, and the models that are already used with these logins. */
  config: Pick<WorkbenchConfig, 'adapters' | 'models'>;
  concurrency?: Partial<Record<RunnerKind, number>>;
}

/** Each CLI step is a whole program with its own memory, an API step is only a request that waits. */
const PLACES = { api: 32, 'claude-code': 3, codex: 3 };

/** A program that is not installed is in the map as well: the page then says what is missing. Nothing is started here. */
export function createRunners({ api, registry, config, concurrency }: RunnerDeps): Map<RunnerKind, StepRunner> {
  const { adapters, models } = config;
  const places = { ...PLACES, ...concurrency };
  const runners: StepRunner[] = [
    new ClaudeCodeRunner(registry, [models.claude.model], adapters.claude.command, places['claude-code']),
    new CodexRunner(registry, [models.astra.model, models.sol.model], adapters.codex.command, places.codex),
    ...api ? [new ApiRunner(api, places.api)] : [],
  ];
  return new Map(runners.map(runner => [runner.kind, runner]));
}

/** What costs nothing extra comes first. A scripted runner is only taken when there is nothing else, in the demo. */
const ORDER: RunnerInfo['paidBy'][] = ['subscription', 'api-key', 'nothing'];
/** A model at less than this part of the price writes code that mostly comes back from the checks. */
const CHEAPEST = 0.1;

/**
 * Lead and managers think for everybody below them, so they get the strong model. Workers use most of the tokens and get
 * the cheapest model of the same vendor that is not a class apart. The checker is of another vendor if there is one,
 * because models of one family overlook the same things.
 */
export function suggestProfile(infos: RunnerInfo[]): Profile | null {
  const ready = infos.filter(info => info.ok && info.models.length).sort((a, b) => ORDER.indexOf(a.paidBy) - ORDER.indexOf(b.paidBy));
  const [first] = ready;
  if (!first) return null;
  const strong = first.models[0]!;
  const price = (model: ModelChoice) => model.outputPerMillion ?? 0;
  const cheap = first.models.filter(model => model.family === strong.family && price(model) >= price(strong) * CHEAPEST)
    .reduce((best, model) => price(model) < price(best) ? model : best, strong);
  const others = ready.flatMap(info => info.models.filter(model => model.family !== strong.family).map(model => ({ info, model })));
  const lead = seat(first, strong);
  return {
    lead, manager: { ...lead },
    worker: seat(first, cheap, cheap.efforts.includes('medium') ? 'medium' : undefined),
    checker: others[0] ? seat(others[0].info, others[0].model) : { ...lead },
  };
}

const seat = ({ kind }: RunnerInfo, model: ModelChoice, effort = model.defaultEffort): Seat => ({ runner: kind, model: model.id, effort, family: model.family });
