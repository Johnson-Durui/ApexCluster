// What cannot be taken back is asked once more, and this is what the question says: once for every act, wherever its
// button stands. A question names what changes, for how long, and what is left.
import { ended, subtree } from '../../../../src/fleet/state';
import type { CandidateRow, MissionState, TicketRow } from '../../../../src/fleet/types';
import { many, ownBranch, quotedName, type Pair } from './fleetWords';
import { atLimit, standstill } from './pulse';

/** good: what comes of a yes is what the person came for, so it is not drawn as a danger. */
export interface Ask { button: Pair; question: Pair; yes: Pair; good?: true }
const joined = (...parts: Pair[]): Pair => [parts.map(part => part[0]).join(''), parts.map(part => part[1]).join(' ')];

const FOR_GOOD: Pair = ['永久停止', 'Stop for good'];
const KEPT: Pair = ['落地的改动和记录留着，没落地的留在各自的分支上。', 'Landed changes and the record stay; the rest stays on its branches.'];
/** Where nothing can be written there are no changes to speak of. */
const keptBy = ({ workspace }: MissionState): Pair => workspace?.base ? KEPT : ['记录留着。', 'The record stays.'];

/** While a mission stands still already, "stop" alone would sound like a pause. At a limit it is one of the ways on, beside others. */
export const stopAsk = (mission: MissionState): Ask => ({
  button: standstill(mission) && !atLimit(mission) ? FOR_GOOD : ['停止', 'Stop'],
  question: joined(['所有成员马上停下，不能再继续。', 'Every agent stops at once, and the mission cannot go on.'], keptBy(mission)),
  yes: FOR_GOOD,
});

const NAMED = 5;
/** "3 missions: ...". Of a long list the first few by name, and how many more there are. */
export function missionsByName(titles: readonly string[]): Pair {
  const [shown, more] = [titles.slice(0, NAMED), Math.max(0, titles.length - NAMED)];
  return [`${titles.length} 个任务：${shown.map(title => `「${title}」`).join('、')}${more ? `，还有 ${more} 个` : ''}`,
    `${many(titles.length, 'mission')}: ${shown.map(title => `“${title}”`).join(', ')}${more ? ` and ${more} more` : ''}`];
}
/** titles: what it stops. interrupted: there are missions that this leaves as they are. */
export function haltAsk(titles: readonly string[], interrupted: boolean): Ask {
  const [zh, en] = missionsByName(titles);
  return {
    button: ['全部停止', 'Stop everything'],
    question: joined([`停止 ${zh}。马上停，不能再继续。`, `This stops ${en}. At once, and for good.`],
      ...(interrupted ? [['中断了的不算，以后还能继续。', 'Interrupted ones are left as they are and can still go on.'] as const] : []), KEPT),
    yes: ['全部停止', 'Stop everything'],
  };
}

export const WRAP_UP: Ask = {
  button: ['收尾并结束', 'Wrap up and end'],
  question: ['没开始的不做了，其余的再做一步就交。任务到此结束，不能再继续。', 'Work that has not begun is dropped, the others hand in after one more step. Then the mission is over for good.'],
  yes: ['收尾并结束', 'Wrap up and end'],
};

const SET_ASIDE: Ask = {
  button: ['不落地', 'Do not land them'],
  question: ['做这些改动的成员停下，不能再继续，等它们的成员也停下。写好的留在各自的分支上。以后这样的改动也照此处理。',
    'The agents that made them stop for good, and so do agents that wait for them. Their work stays on its branches. Later changes of this kind are treated the same.'],
  yes: ['不落地', 'Do not land them'],
};

/** Who ends with an agent that is stopped: those below it, and elsewhere those that wait for one of them. */
export function endsWith(mission: MissionState, id: string): { below: number; elsewhere: number } {
  const working = (root: string) => subtree(mission, root).filter(one => !ended(mission.agents[one]!));
  const gone = new Set(working(id));
  const below = gone.size - 1;
  for (let before = 0; before < gone.size;) {
    before = gone.size;
    for (const { id: other, wait, after } of Object.values(mission.agents)) if (wait?.for === 'siblings' && after.some(one => gone.has(one))) working(other).forEach(one => gone.add(one));
  }
  return { below, elsewhere: gone.size - 1 - below };
}

export function stopAgentAsk(mission: MissionState, id: string): Ask {
  const { below, elsewhere } = endsWith(mission, id);
  const [zh, en] = [quotedName(mission, id, 'zh'), quotedName(mission, id, 'en')];
  const writes = !!mission.workspace?.base;
  const others: Pair[] = elsewhere ? [[`等${below ? '它们' : '它'}的 ${elsewhere} 个成员也会停下。`, `${many(elsewhere, 'agent')} that ${elsewhere === 1 ? 'waits' : 'wait'} for ${below ? 'them' : 'it'} ${elsewhere === 1 ? 'stops' : 'stop'} too.`]] : [];
  return below ? {
    button: ['停掉这一组', 'Stop this crew'],
    question: joined([`${zh}和下面没做完的 ${below} 个成员停下，不能再继续。`, `${en} and ${below === 1 ? 'the unfinished agent' : `the ${below} unfinished agents`} below it stop and cannot go on.`], ...others,
      ...(writes ? [['落地的改动留着，没落地的留在各自的分支上。', 'Landed changes stay; the rest stays on its branches.'] as const] : [])),
    yes: [`停掉这 ${below + 1} 个`, `Stop these ${below + 1}`],
  } : {
    button: ['停掉它', 'Stop this agent'],
    question: joined([`${zh}停下，不能再继续。`, `${en} stops and cannot go on.`], ...others,
      ...(writes ? [['落地的改动留着，没落地的留在它的分支上。', 'Landed changes stay; the rest stays on its branch.'] as const] : [])),
    yes: ['停掉它', 'Stop it'],
  };
}

/** The only act that moves the branch of the person. */
export function bringAsk(mission: MissionState): Ask {
  const { promoted, totals: { landed }, checks } = mission;
  const [zh, mine] = ownBranch(mission);
  const bring = `合进${zh}`.trim();
  const files: Pair = ['你文件夹里的文件也跟着变。', 'and the files in your folder change with it.'];
  const oneByOne: Pair = ['以后在这里只能一处一处撤回。', 'Here changes can only be taken back one at a time.'];
  const parts: Pair[] = !promoted ? [[`${landed} 处改动会${bring}，${files[0]}`, `${many(landed, 'change')} ${landed === 1 ? 'goes' : 'go'} into ${mine}, ${files[1]}`], ...(landed > 1 ? [oneByOne] : [])]
    : !landed ? [[`撤回的改动会从${zh}里去掉，${files[0]}`, `What was taken back leaves ${mine} too, ${files[1]}`]]
      : [[`上次以后落地的和撤回的都会${bring}，${files[0]}`, `What landed or was taken back since the last time goes into ${mine}, ${files[1]}`], oneByOne];
  const untested: Pair[] = landed && !checks.length ? [['它们没有测试过。', 'None of them was tested.']] : [];
  return { button: [bring, `Bring it into ${mine}`], question: joined(...parts, ...untested), yes: ['合进去', 'Bring it in'], good: true };
}

export function takeBackAsk(mission: MissionState, { title }: CandidateRow): Ask {
  const [zh, mine] = ownBranch(mission);
  return {
    button: ['撤回', 'Take back'],
    question: joined([`「${title}」会从任务的分支里去掉，不能反悔。`, `“${title}” is taken out of the branch of the mission. This cannot be undone.`],
      ...(mission.checks.length ? [['先跑检查，没通过就不撤，会告诉你。', 'The checks run first; if they fail, nothing changes and you are told.'] as const] : []),
      ...(mission.promoted ? [[`${zh}里的要再合一次才会去掉。`.trim(), `It leaves ${mine} when you bring the branch in again.`] as const] : [])),
    yes: ['撤回', 'Take back'],
  };
}

/** What the program asks before it takes this answer to one of its own questions. null: it is taken at once. */
export function askBefore(mission: MissionState, ticket: Pick<TicketRow, 'kind' | 'about'>, option: string): Ask | null {
  switch (`${ticket.kind} ${option}`) {
    case 'budget finish': return WRAP_UP;
    case 'budget stop': return stopAsk(mission);
    case 'doubt set aside': return SET_ASIDE;
    // After a failure the person has said yes already, and first of all it is only checked again.
    case 'final promote': return ticket.about === 'own' ? null : bringAsk(mission);
    default: return null;
  }
}
