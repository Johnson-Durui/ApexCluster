// npm run fleet:live: do the installed Claude Code and Codex do what the fleet expects of them?
//
// Their help texts say which options there are, and the tests of the fleet use stand-ins. What is left can only be seen
// with a real model: whether the login still works with these options, whether the answers come in the asked form, whether
// files stay closed that have to, and whether Codex may write on this computer. That uses the allowance of a person, so
// nothing is started before the person has said so in the command.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.js';
import type { RunnerInfo } from '../src/fleet/contracts.js';
import { createRunners, suggestProfile } from '../src/fleet/runners/index.js';
import { say } from '../src/fleet/say.js';
import type { Profile, Seat } from '../src/fleet/types.js';
import { loadModelRegistry } from '../src/providers/registry.js';
import { Purse, Results, SMALL_STEP, type Live } from './fleet-live-kit.js';
import { MISSION, smallMission } from './fleet-live-mission.js';
import { oneReading } from './fleet-live-reading.js';
import { smallSteps } from './fleet-live-steps.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const CONSENT = 'i-know-this-uses-my-quota';
const PROGRAMS = ['claude-code', 'codex'] as const;
const TOKENS = 1_000_000;
/** Whoever types a nought too many should not pay for it. */
const MOST_TOKENS = 3_000_000;

interface Options { go: boolean; programs: readonly (typeof PROGRAMS)[number][]; tokens: number }
export type Surroundings = Pick<Live, 'language' | 'folder' | 'workbench' | 'models' | 'signal'> & { print(line: string): void };

function optionsOf(args: string[]): Options {
  const { values } = parseArgs({
    args, options: { [CONSENT]: { type: 'boolean' }, runner: { type: 'string', default: 'both' }, 'max-tokens': { type: 'string', default: String(TOKENS) } },
  });
  const programs = PROGRAMS.filter(name => values.runner === 'both' || values.runner === name);
  if (!programs.length) throw new Error(`--runner ${String(values.runner)}: claude-code | codex | both`);
  const tokens = Number(values['max-tokens']);
  if (!Number.isInteger(tokens) || tokens < 1 || tokens > MOST_TOKENS) throw new Error(`--max-tokens ${String(values['max-tokens'])}: 1 - ${MOST_TOKENS}`);
  return { go: values[CONSENT] === true, programs, tokens };
}

/** 0: everything is as the fleet needs it. 1: something is not. 2: nothing was started. */
export async function fleetLive(argv: string[], { print, ...place }: Surroundings): Promise<number> {
  const { language, models, workbench, folder } = place;
  let options: Options;
  try {
    options = optionsOf(argv);
  } catch (error) {
    print((error as Error).message);
    return 2;
  }
  const runners = createRunners({ api: null, registry: loadModelRegistry(models), config: workbench });
  const infos = options.programs.map(name => runners.get(name)!.info());
  if (!options.go) {
    print(planOf(options, infos, place));
    return 2;
  }

  const results = new Results(language, print);
  const live: Live = { ...place, runners, results, purse: new Purse(options.tokens) };
  mkdirSync(folder, { recursive: true });
  const good: RunnerInfo[] = [];
  for (const info of infos) {
    results.part(`${info.kind}：两小步`, `${info.kind}: two small steps`);
    if (!info.ok) results.check(false, '程序已经装好', 'the program is installed', info.reason);
    else if (await smallSteps(live, suggestProfile([info])!)) good.push(info);
  }
  const profile = suggestProfile(good);
  results.part('一个小任务', 'A small mission');
  if (profile) {
    await smallMission(live, lowered(profile), live.purse.left - SMALL_STEP);
    results.part('抽查成员之间的话', 'Reading what agents write to each other');
    await oneReading(live, profile.checker);
  } else results.check(false, '没有开始：没有哪个程序走通了前面两步', 'not started: no program got through its two steps');
  print(sumOf(live));
  return results.failed ? 1 : 0;
}

/** The work is tiny, so the least effort is enough. Only the reader keeps its own, because that one is measured. */
function lowered(profile: Profile): Profile {
  const low = (seat: Seat): Seat => ({ ...seat, effort: 'low' });
  return { lead: low(profile.lead), manager: low(profile.manager), worker: low(profile.worker), checker: low(profile.checker) };
}

function sumOf({ language, folder, results: { failed }, purse: { used, usd } }: Live): string {
  return say(language, `
用了 ${used} 个 token，按 API 标价大约 ${usd.toFixed(2)} 美元。${failed ? `有 ${failed} 项没通过。` : '全部通过。'}
记录在 ${folder}，看完可以删掉。`, `
Used ${used} tokens, about $${usd.toFixed(2)} at API prices. ${failed ? `Checks that failed: ${failed}.` : 'All checks passed.'}
The records are in ${folder} and can be deleted.`);
}

function planOf({ programs, tokens }: Options, infos: RunnerInfo[], { language, folder }: Pick<Live, 'language' | 'folder'>): string {
  const ready = infos.filter(({ ok }) => ok);
  const missing = infos.filter(({ ok }) => !ok).map(({ reason }) => reason).join('\n');
  const profile = suggestProfile(ready);
  if (!profile) return say(language, `没有启动任何东西，也没有可以检查的程序。\n${missing}`, `Nothing was started, and there is no program to check.\n${missing}`);
  const seats = [...ready.flatMap(info => Object.values(suggestProfile([info])!)), ...Object.values(profile)];
  const names = [...new Set(seats.map(({ model }) => model))];
  const kinds = ready.map(({ kind }) => kind);
  const dearest = Math.max(...ready.flatMap(({ models }) => models).map(({ id, outputPerMillion }) => names.includes(id) ? outputPerMillion ?? 0 : 0));
  const inMission = MISSION.agents * MISSION.steps;
  const steps = ready.length * 2 + inMission + 1;
  const usd = Math.ceil(tokens * dearest / 1e6);
  const command = ['npm run fleet:live --', `--${CONSENT}`, ...(programs.length === 1 ? [`--runner ${programs[0]}`] : []), ...(tokens === TOKENS ? [] : [`--max-tokens ${tokens}`])].join(' ');
  return say(language, `没有启动任何东西。这个检查会真的调用模型，用掉你订阅里的额度。${missing && `\n${missing}`}

它会用 ${names.join('、')} 做三件事：
  1. ${kinds.join('、')} 各走两小步：一步读文件，一步写文件，顺便试试不该碰的能不能碰到。
  2. 一个小任务：一个负责人，两个成员，一个检查者。最多 ${inMission} 步，${MISSION.minutes} 分钟。
  3. 一个模型读一遍成员之间的话：普通检查漏掉的问题它能找出几处，又错怪几行。
都在一个新建的文件夹里：${folder}

最多 ${steps} 步，${tokens} 个 token。已经开始的一步不会从中间切断，所以可能多出一点。
按 API 标价最多 ${usd} 美元，平常只是其中一小部分。用订阅登录时不另外收钱。

要开始就运行：
  ${command}`, `Nothing was started. This check calls real models and uses the allowance of your subscription.${missing && `\n${missing}`}

It would do three things, with ${names.join(', ')}:
  1. Two small steps for ${kinds.join(' and ')}: one reads files, one writes a file, and both try what they must not be able to touch.
  2. A small mission: a lead, two workers and a checker. At most ${inMission} steps and ${MISSION.minutes} minutes.
  3. A model reads once what agents wrote to each other: how many problems does it find that the plain checks miss, and how many lines does it wrongly name.
All of it in a new folder: ${folder}

At most ${steps} steps and ${tokens} tokens. A step that has begun is not cut off in the middle, so it may be a little more.
At API prices at most $${usd}, usually only a small part of that. On the login of a subscription nothing is billed on top.

To start it, run:
  ${command}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const stop = new AbortController();
  // The first Ctrl-C ends the programs and shows what came out so far. The second one ends this script.
  process.once('SIGINT', () => { stop.abort(); });
  process.exitCode = await fleetLive(process.argv.slice(2), {
    language: Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en',
    folder: path.join(root, 'data', 'fleet-live', new Date().toISOString().slice(0, 19).replaceAll(/\D/g, '')),
    workbench: loadConfig(path.join(root, 'config', 'workbench.config.json'), root), models: path.join(root, 'config'),
    signal: stop.signal, print: line => { console.log(line); },
  });
}
