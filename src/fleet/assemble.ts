/** Puts the fleet of a workbench together. Whatever is wrong with it switches off the fleet, never the workbench. */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { ApiChatBinding } from '../chat/roster.js';
import type { WorkspaceRegistry } from '../chat/workspace.js';
import type { WorkbenchConfig } from '../config.js';
import { notice } from '../core/files.js';
import { loadModelRegistry } from '../providers/registry.js';
import { ENVIRONMENT, ReceiptDesk } from '../receipts/desk.js';
import { loadFleetConfig } from './config.js';
import type { StepRunner } from './contracts.js';
import { MissionEngine } from './engine.js';
import { Gate } from './heavy.js';
import { createFleetHttp } from './http.js';
import { createMonitors } from './monitors/index.js';
import { createRunners } from './runners/index.js';
import { FleetService } from './service.js';
import type { RunnerKind } from './types.js';
import { createFleetWorkspace, describeSource } from './workspace.js';

/** Runners that are given replace all others, so that a demonstration never calls a model. */
export interface FleetOverrides { runners: ReadonlyMap<RunnerKind, StepRunner> }
export interface FleetOptions {
  cwd: string;
  dataRoot: string;
  workbench: Pick<WorkbenchConfig, 'adapters' | 'models'>;
  /** The folder of models.registry.json. */
  models: string;
  /** null: the workbench runs without API keys. */
  api: ApiChatBinding | null;
  workspaces: Pick<WorkspaceRegistry, 'list'>;
  overrides?: FleetOverrides;
}

export function assembleFleet(options: FleetOptions): { fleet: FleetService | undefined; fleetHttp: ReturnType<typeof createFleetHttp> } {
  try {
    const fleet = createFleet(options);
    return { fleet, fleetHttp: createFleetHttp({ fleet }) };
  } catch (error) {
    const unavailableReason = `集群没有启动：${error instanceof Error ? error.message : String(error)}`;
    notice(unavailableReason);
    return { fleet: undefined, fleetHttp: createFleetHttp({ unavailableReason }) };
  }
}

function createFleet({ cwd, dataRoot, workbench, models, api, workspaces, overrides }: FleetOptions): FleetService {
  const config = loadFleetConfig(cwd, dataRoot);
  const runners = overrides?.runners
    ?? createRunners({ api, registry: api?.registry ?? loadModelRegistry(models), config: workbench, concurrency: config.concurrency });
  const { temp } = config;
  const receipts = new ReceiptDesk(path.join(config.root, 'receipts'), { ...ENVIRONMENT, ...(temp ? { TEMP: temp, TMP: temp, TMPDIR: temp } : {}) });
  const heavy = new Gate(config.heavy);
  return new FleetService({
    config, runners, createMonitors, describe: describeSource,
    workspaces: () => workspaces.list().filter(({ active }) => active).map(({ id, name, path: folder }) => ({ id, label: name, path: folder })),
    openWorkspace: ({ missionId, source, checks, language }) => {
      if (temp) mkdirSync(temp, { recursive: true });
      return createFleetWorkspace({ missionId, root: config.workRoot, source, receipts, checks, language, heavy });
    },
    createEngine: deps => new MissionEngine(deps),
    dispose: () => receipts.dispose(),
  });
}
