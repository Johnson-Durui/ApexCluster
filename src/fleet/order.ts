/** What the person orders on the page, and the seats it may be given to. */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { HttpError } from '../orchestrator/errors.js';
import type { StepRunner } from './contracts.js';
import type { Language, Limits, MissionState, Profile, RunnerKind, Seat } from './types.js';

export interface MissionInput {
  title: string;
  request: string;
  language: Language;
  workspaceId: string | null;
  checks: string[];
  review: MissionState['review'];
  web: boolean;
  /** The model of the checkers also reads what the agents write to each other. */
  reader: boolean;
  profile: Profile;
  limits: Partial<Limits>;
  confirmCost: boolean;
  /** Chosen by the page. The same one again means the same mission, not a second one. */
  clientRequestId: string;
}

/** The profile with the families as the runners know them: that another family checks the work must not rest on a word of the request. */
export function checkedProfile(runners: ReadonlyMap<RunnerKind, StepRunner>, { profile, confirmCost }: MissionInput): Profile {
  if (!confirmCost && Object.values(profile).some(({ runner }) => runner !== 'scripted')) throw new HttpError(400, '这个任务会调用真实的模型并产生费用，请先确认');
  const checked = (seat: Seat): Seat => {
    const runner = runners.get(seat.runner);
    const model = runner?.info().models.find(item => item.id === seat.model);
    const { ok, reason } = runner?.available(seat) ?? { ok: false, reason: `这里没有 ${seat.runner}` };
    if (!ok || !model) throw new HttpError(409, `${seat.model} 现在用不了：${reason ?? '不认识这个型号'}`);
    return { ...seat, family: model.family };
  };
  return { lead: checked(profile.lead), manager: checked(profile.manager), worker: checked(profile.worker), checker: checked(profile.checker) };
}

/** Whether the folder is, or contains, the other one. */
export function holds(folder: string, other: string): boolean {
  // The other one may not exist yet: nothing is written before the first mission.
  const real = (name: string): string => { try { return realpathSync.native(name); } catch { return path.join(real(path.dirname(name)), path.basename(name)); } };
  const way = path.relative(real(path.resolve(folder)), real(path.resolve(other)));
  return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way);
}
