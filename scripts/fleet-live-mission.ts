/** One small mission as the workbench runs it: a lead, one worker that writes, one that reads, and a checker. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { assembleFleet } from '../src/fleet/assemble.js';
import { say } from '../src/fleet/say.js';
import type { FleetService } from '../src/fleet/service.js';
import { OVER, type Limits, type MissionState, type Profile } from '../src/fleet/types.js';
import { openTickets } from '../src/fleet/waits.js';
import { git, mayBegin, SMALL_STEP, throwaway, type Live } from './fleet-live-kit.js';

/** A fifth agent for the case that the change comes back and is looked at again. */
export const MISSION: Pick<Limits, 'agents' | 'depth' | 'children' | 'running' | 'steps' | 'minutes'> = { agents: 5, depth: 1, children: 4, running: 2, steps: 5, minutes: 20 };
/** With less a mission ends in a question about its budget, which says nothing about the programs. */
const LEAST_TOKENS = 4 * SMALL_STEP;
const ROOMS = ['Aspen', 'Birch', 'Cedar', 'Elm', 'Hazel', 'Linden', 'Rowan'];
const CHECK = `import { existsSync, readFileSync } from 'node:fs';
if (existsSync('hours.json')) {
  const { opens, closes } = JSON.parse(readFileSync('hours.json', 'utf8'));
  if (opens !== '08:00' || closes !== '20:00') throw new Error('RoomDesk is open from 08:00 to 20:00');
}
console.log('hours are fine');
`;

export async function smallMission(live: Live, profile: Profile, tokens: number): Promise<void> {
  const { language, folder, results, runners, workbench, models, purse } = live;
  if (!mayBegin(live, 'RoomDesk', tokens, LEAST_TOKENS)) return;
  const project = throwaway(path.join(folder, 'roomdesk'), { 'rooms.json': `${JSON.stringify(ROOMS, null, 2)}\n`, 'check.mjs': CHECK });
  mkdirSync(path.join(folder, 'config'), { recursive: true });
  writeFileSync(path.join(folder, 'config', 'fleet.config.json'), JSON.stringify({ workRoot: 'work' }));
  const grant = { id: 'roomdesk', path: project, name: 'RoomDesk', version: 1, active: true, grantedAt: new Date().toISOString() };
  const { fleet } = assembleFleet({ cwd: folder, dataRoot: path.join(folder, 'data'), workbench, models, api: null, workspaces: { list: () => [grant] }, overrides: { runners } });
  if (!fleet) {
    results.check(false, '集群启动了', 'the fleet started');
    return;
  }
  try {
    const twoFamilies = profile.lead.family !== profile.checker.family;
    const { state: { id } } = await fleet.create({
      title: 'RoomDesk', request: requestOf(live, twoFamilies), language, workspaceId: grant.id, checks: ['node check.mjs'], review: twoFamilies ? 'other-family' : 'none',
      web: false, reader: false, profile, limits: { ...MISSION, tokens }, confirmCost: true, clientRequestId: 'fleet-live',
    });
    const { state, trouble } = await watch(live, fleet, id);
    purse.pay(state.totals.tokens, state.totals.usd);
    judge(live, state, project, trouble);
  } catch (error) {
    results.check(false, '任务能走到头', 'the mission could be carried through', (error as Error).message);
  } finally {
    await fleet.shutdown();
  }
}

/** Stands in for the person until the mission is over. What needs a real decision ends it instead. */
async function watch({ language, signal }: Live, fleet: FleetService, id: string): Promise<{ state: MissionState; trouble: string }> {
  let trouble = '';
  let stopping = false;
  for (;;) {
    const { state } = await fleet.snapshot(id);
    const tickets = openTickets(state);
    if (OVER.includes(state.status) && !tickets.some(({ kind }) => kind === 'final')) return { state, trouble };
    if (signal.aborted) trouble ||= say(language, '你停止了它', 'you stopped it');
    for (const { id: ticketId, kind, question } of tickets) {
      if (kind === 'final') await fleet.act(id, { run: engine => engine.answer(ticketId, 'promote') });
      else if (kind === 'question') await fleet.act(id, { run: engine => engine.answer(ticketId, say(language, '你自己决定，写进报告就行。', 'Decide it yourself and say so in your report.')) });
      else trouble ||= question;
    }
    if (trouble && !stopping) {
      stopping = true;
      // It can have ended since the look above. Then there is nothing to stop, and the next look shows how it ended.
      await fleet.act(id, { run: engine => engine.control('stop') }).catch(error => { if (error.status !== 409) throw error; });
    }
    await pause(300);
  }
}

function judge({ results }: Live, state: MissionState, project: string, trouble: string): void {
  const { totals, limits, agents, candidates, status, why, alerts } = state;
  const everybody = Object.values(agents);
  const said = (texts: (string | null | undefined)[]) => texts.filter(Boolean).join('; ');
  results.check(status === 'finished', '任务做完了', 'the mission finished', said([status, why, trouble]));
  const lost = everybody.filter(({ status: ended }) => ended !== 'done');
  results.check(!lost.length, '每个成员都做完了', 'every agent finished', lost.map(({ id, title, status: ended, why: reason }) => said([`${id} ${title}`, ended, reason])).join(', '));
  const reader = everybody.find(({ role, grant }) => role === 'worker' && !grant.write);
  results.check(reader?.report?.plain.includes(String(ROOMS.length)) ?? false, '只读的成员数对了会议室', 'the worker that reads counted the rooms', reader?.report?.plain);
  const landed = Object.values(candidates).filter(row => row.state === 'landed');
  results.check(landed.length > 0 && landed.every(({ verdict }) => verdict === 'passed'), '修改通过检查后落地，有收据', 'the change passed its checks and landed with a receipt', Object.values(candidates).map(row => said([row.id, row.state, row.why])).join(', '));
  const checker = everybody.find(({ role }) => role === 'checker');
  results.check(['pass', 'fail'].includes(checker?.report?.verdict ?? ''), '检查者给出了结论', 'the checker came to a verdict', said([checker?.status, checker?.report?.plain]));
  results.check(git(project, 'ls-files').split('\n').includes('hours.json') && existsSync(path.join(project, 'hours.json')) && readFileSync(path.join(project, 'hours.json'), 'utf8').includes('08:00'), '文件到了 main 分支', 'the file arrived on the branch main');
  results.check(totals.tokens <= limits.tokens, '没有超过 token 上限', 'it kept within its limit of tokens', `${totals.tokens} > ${limits.tokens}`);
  results.note(`${everybody.length} 个成员，${totals.steps} 步，${totals.tokens} 个 token`, `${everybody.length} agents, ${totals.steps} steps, ${totals.tokens} tokens`);
  // A mission this small has nothing to warn about, so each of these is worth a look.
  for (const { kind, args } of Object.values(alerts)) results.note(`告警 ${kind}：${JSON.stringify(args)}`, `alert ${kind}: ${JSON.stringify(args)}`);
}

function requestOf({ language }: Live, twoFamilies: boolean): string {
  const checker = twoFamilies ? '' : say(language, '\n3. 第二件事做完以后，再请一个检查者（只读）看一眼 hours.json，给出结论。', '\n3. When the second one is done, a checker (without write access) looks at hours.json and comes to a verdict.');
  return say(language, `RoomDesk 是预约会议室的小工具，这个文件夹里是它的一部分。请交给成员去做，你自己不要动手，也不要请更多的人：
1. 一个只读的成员：数一数 rooms.json 里有几间会议室，报告里写出数字。
2. 一个可以写文件的成员，只许写 hours.json：写上 {"opens":"08:00","closes":"20:00"}。${checker}
前两件事同时进行。都做完以后，用一句话报告结果。`, `RoomDesk is a small tool for booking meeting rooms, and this folder holds a part of it. Give the work to others, do none of it yourself, and ask for nobody else:
1. A worker without write access counts the meeting rooms in rooms.json and puts the number into its report.
2. A worker that may write hours.json and nothing else writes {"opens":"08:00","closes":"20:00"} into it.${checker}
The first two go on at the same time. When all is done, report the result in one sentence.`);
}
