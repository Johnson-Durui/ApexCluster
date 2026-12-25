// The words of the invented missions: a team builds RoomDesk, a tool to book meeting rooms. Every pair is Chinese and English.
import type { AlertRow, MessageKind } from '../../lib/fleet-api';
import type { Pair } from './fleetWords';

export const TITLE: Pair = ['RoomDesk：会议室预订 1.0', 'RoomDesk: meeting-room booking 1.0'];
export const REQUEST: Pair = [
  '把 RoomDesk 做到可以给全公司用：同一间会议室不能重复预订，日历能对得上，手机上也能订，没有人到场的预订要能自动放掉。\n不要改 db/migrations 里已经有的文件。界面上的字要少，要大。\n每个部分都要有测试。拿不准的地方问我，不要替我决定谁能看到会议标题。',
  'Bring RoomDesk to the point where the whole company can use it: no room is booked twice, calendars agree, it works on a phone, and a booking nobody shows up for is released.\nDo not change files that already exist in db/migrations. Few words on the screen, and large ones.\nEvery part needs tests. Ask me when something is unclear, and do not decide for me who may see the title of a meeting.',
];

export interface BranchWords { title: Pair; folder: string; crews: Pair[] }
export const BRANCHES: BranchWords[] = [
  { title: ['预订核心', 'Booking core'], folder: 'src/booking', crews: [['重复预订', 'Double booking'], ['循环会议', 'Repeating meetings'], ['候补名单', 'Waiting list'], ['改期和取消', 'Move and cancel'], ['容量规则', 'Capacity rules'], ['空闲查询', 'Free slots'], ['预订历史', 'Booking history'], ['批量预订', 'Bulk booking']] },
  { title: ['日历对接', 'Calendars'], folder: 'src/calendar', crews: [['时区', 'Time zones'], ['同步队列', 'Sync queue'], ['邀请邮件', 'Invitations'], ['外部日历', 'Other calendars'], ['冲突合并', 'Merging clashes'], ['节假日', 'Holidays'], ['断线重连', 'Reconnecting'], ['订阅链接', 'Feeds']] },
  { title: ['网页界面', 'Web app'], folder: 'web/src', crews: [['周视图', 'Week view'], ['预订表单', 'Booking form'], ['楼层图', 'Floor map'], ['会议室页', 'Room page'], ['搜索', 'Search'], ['键盘操作', 'Keyboard use'], ['深色主题', 'Dark theme'], ['空状态', 'Empty states']] },
  { title: ['手机端', 'Mobile'], folder: 'mobile/src', crews: [['快速预订', 'Quick booking'], ['扫码签到', 'Scan to check in'], ['离线缓存', 'Offline cache'], ['推送', 'Push messages'], ['附近会议室', 'Rooms nearby'], ['小屏布局', 'Small screens'], ['登录保持', 'Staying signed in'], ['语音朗读', 'Read aloud']] },
  { title: ['门口屏幕', 'Door displays'], folder: 'display/src', crews: [['当前会议', 'Now in this room'], ['当场预订', 'Book at the door'], ['断网显示', 'Without network'], ['亮度', 'Brightness'], ['远程更新', 'Remote update'], ['签到按钮', 'Check-in button'], ['大字排版', 'Large type'], ['设备清单', 'Device list']] },
  { title: ['通知', 'Notices'], folder: 'src/notify', crews: [['会前提醒', 'Reminders'], ['到场确认', 'Showing up'], ['自动放掉', 'Releasing rooms'], ['邮件模板', 'Mail templates'], ['免打扰', 'Quiet hours'], ['发送重试', 'Sending again'], ['合并通知', 'Fewer messages'], ['退订', 'Opting out']] },
  { title: ['权限', 'Access'], folder: 'src/access', crews: [['单点登录', 'Single sign-on'], ['角色', 'Roles'], ['访客', 'Visitors'], ['会议标题', 'Meeting titles'], ['操作记录', 'Audit log'], ['离职交接', 'People who leave'], ['限流', 'Rate limits'], ['密钥轮换', 'Changing keys']] },
  { title: ['数据和报表', 'Data and reports'], folder: 'src/reports', crews: [['使用率', 'Room use'], ['导出', 'Export'], ['旧数据迁移', 'Moving old data'], ['索引', 'Indexes'], ['备份', 'Backups'], ['保留期限', 'Keeping and deleting'], ['夜间任务', 'Nightly jobs'], ['看板', 'Dashboards']] },
  { title: ['质量', 'Quality'], folder: 'tests', crews: [['整条流程', 'Whole journeys'], ['压力', 'Load'], ['无障碍', 'Accessibility'], ['夏令时', 'Clock changes'], ['旧浏览器', 'Older browsers'], ['测试数据', 'Test data'], ['不稳的测试', 'Flaky tests'], ['安全检查', 'Security checks']] },
  { title: ['上线', 'Going live'], folder: 'ops', crews: [['安装包', 'Packages'], ['配置', 'Settings'], ['监控', 'Monitoring'], ['回退', 'Rolling back'], ['使用说明', 'User guide'], ['管理员手册', 'Admin guide'], ['试点楼层', 'Pilot floor'], ['培训材料', 'Training']] },
];
/** Parts of a crew that is too large for one manager. */
export const PARTS: Pair[] = [['规则', 'Rules'], ['存储', 'Storage'], ['接口', 'Interface'], ['界面', 'Screens'], ['旧代码', 'Old code'], ['速度', 'Speed']];

export interface TaskWords { title: (n: Pair) => Pair; goal: (n: Pair) => Pair; write: boolean; file: string }
const task = (write: boolean, file: string, title: Pair, goal: Pair): TaskWords => ({
  write, file,
  title: n => [title[0].replace('{n}', n[0]), title[1].replace('{n}', n[1])],
  goal: n => [goal[0].replace('{n}', n[0]), goal[1].replace('{n}', n[1])],
});
/** The kind of work comes first in English: a long name loses its end. */
export const TASKS: TaskWords[] = [
  task(false, '', ['读{n}的旧代码', 'Old code: {n}'], ['找出现在的代码怎么处理「{n}」，列出文件、行号和三处最可能出错的地方。不改文件。', 'Find out how the present code handles “{n}”. List files, lines and the three places most likely to break. Change nothing.']),
  task(true, 'index.ts', ['做{n}', 'Build: {n}'], ['按需求实现「{n}」。先写最小能用的一版，再处理边界情况。', 'Build “{n}” as asked. First the smallest version that works, then the edge cases.']),
  task(true, 'edge.test.ts', ['{n}的边界情况', 'Edge cases: {n}'], ['给「{n}」补上边界情况的测试：跨天、零人、同时提交。', 'Add tests for the edges of “{n}”: over midnight, nobody invited, two requests at once.']),
  task(true, 'api.ts', ['{n}的接口', 'Interface: {n}'], ['定下「{n}」的接口和错误，写进 docs/api.md，再实现它。', 'Settle the interface and the errors of “{n}”, write them into docs/api.md, then build it.']),
  task(true, 'flow.test.ts', ['测试{n}', 'Tests: {n}'], ['从用户的动作出发给「{n}」写测试，不要假造时间以外的东西。', 'Write tests for “{n}” that start from what a person does. Fake nothing but the time.']),
  task(false, '', ['测{n}的速度', 'Speed: {n}'], ['量一量「{n}」在一万条预订下要多久，给出数字和量法。不改文件。', 'Measure how long “{n}” takes with ten thousand bookings. Give the numbers and how you got them. Change nothing.']),
  task(true, 'notes.md', ['{n}的说明', 'Guide: {n}'], ['用不懂程序的人能看懂的话写「{n}」的说明，不超过一页。', 'Explain “{n}” in words that somebody who does not program understands, one page at most.']),
  task(true, 'store.ts', ['{n}的存储', 'Storage: {n}'], ['让「{n}」的数据能留下来，加新的迁移文件，不动已有的。', 'Make the data of “{n}” last. Add a new migration, leave the existing ones alone.']),
];
export const CHECK: Pair = ['检查{n}', 'Check: {n}'];
export const CHECK_GOAL: Pair = ['看一遍「{n}」的改动：做到要求没有，测试有没有真的查到东西。给出通过或不通过和理由。', 'Look at the changes to “{n}”: is it what was asked, do the tests really test something. Say pass or fail, and why.'];
export const MANAGE_GOAL: Pair = ['负责「{n}」：分给成员去做，看他们交回来的东西，回答问题，最后写一份短的结果。', 'Answer for “{n}”: hand the work out, look at what comes back, answer questions and write a short result at the end.'];

export const SAID: { manage: Pair[]; write: Pair[]; read: Pair[]; check: Pair[] } = {
  manage: [['把{n}分成了 {k} 份，各有人做。', 'Split {n} into {k} pieces, each has somebody.'], ['{n}交回来的东西都看过了，正在合成一份结果。', 'Looked at everything that came back for {n}, now putting it together.'], ['等成员把{n}做完。', 'Waiting for the others to finish {n}.']],
  write: [['{n}的主要路径能跑了，还差跨天的情况。', 'The main path of {n} works, over midnight is still missing.'], ['补了{n}的测试，有一条还红着。', 'Added tests for {n}, one of them is still red.'], ['{n}改完了，正在自己再读一遍。', '{n} is written, reading it through once more.'], ['发现{n}和旧代码各算各的，先统一成一处。', '{n} and the old code count differently, bringing both to one place first.']],
  read: [['读完了{n}的 9 个文件，两处写法互相矛盾。', 'Read the 9 files of {n}, two places contradict each other.'], ['{n}在一万条预订下要 240 毫秒，慢在一次没有索引的查询。', '{n} takes 240 ms with ten thousand bookings, one query has no index.']],
  check: [['{n}的测试真的会失败，做到了要求。', 'The tests of {n} really can fail, it does what was asked.'], ['{n}少了一种情况：两个人同时提交。', '{n} misses one case: two people at the same moment.']],
};
export const RESULT: { manage(count: { all: number; done: number; failed: number }): Pair; write: Pair; read: Pair; check: Pair } = {
  manage: ({ all, done, failed }) => [
    `「{n}」的 ${all} 份${done === all ? '都' : ''}交回来${done === all ? '了' : ` ${done} 份`}${failed ? `，有 ${failed} 个成员没做成` : ''}。`,
    `${done === all ? `All ${all}` : `${done} of the ${all}`} pieces of “{n}” came back.${failed ? ` ${failed} ${failed === 1 ? 'agent' : 'agents'} failed.` : ''}`,
  ],
  write: ['「{n}」能用了，测试都过了。跨天和同时提交都查过。', '“{n}” works and its tests pass, including midnight and two requests at once.'],
  read: ['「{n}」看完了：结论、文件和行号都在正文里。', '“{n}” is read: the findings, files and lines are in the text.'],
  check: ['「{n}」通过。', '“{n}” passes.'],
};

export interface Exchange { ask: Pair; answer: Pair; otherwise: Pair }
export const QUESTIONS: Exchange[] = [
  { ask: ['跨天的预订算一条还是两条？', 'Is a booking over midnight one booking or two?'], answer: ['算一条，结束时间落在第二天。', 'One. Its end is on the next day.'], otherwise: ['按一条处理，写进决定里', 'treat it as one and write it under decisions'] },
  { ask: ['时间以会议室所在地为准，还是以预订的人为准？', 'Which time counts, that of the room or that of the person?'], answer: ['以会议室所在地为准。', 'That of the room.'], otherwise: ['以会议室所在地为准', 'use the time of the room'] },
  { ask: ['没有空会议室的时候返回空列表还是报错？', 'No free room: an empty list or an error?'], answer: ['空列表，界面已经按这个写了。', 'An empty list, the screen already expects it.'], otherwise: ['返回空列表', 'return an empty list'] },
  { ask: ['取消了的预订要不要留着？', 'Do we keep cancelled bookings?'], answer: ['要留，管理员得能看到是谁取消的。', 'Yes, an admin must be able to see who cancelled.'], otherwise: ['先留着', 'keep them for now'] },
  { ask: ['测试里能不能固定当前时间？', 'May the tests fix the present time?'], answer: ['可以，用 tests/clock.ts，别再写一个。', 'Yes, with tests/clock.ts. Do not write another one.'], otherwise: ['用 tests/clock.ts', 'use tests/clock.ts'] },
  { ask: ['字段叫 roomId 还是 room_id？', 'Is the field called roomId or room_id?'], answer: ['roomId，和接口文档一致。', 'roomId, as in the interface document.'], otherwise: ['用 roomId', 'use roomId'] },
];
export const TOLD: { kind: MessageKind; plain: Pair }[] = [
  { kind: 'inform', plain: ['旧代码把 24:00 当成当天，已经记到公共记录里。', 'The old code takes 24:00 as the same day. It is on the board now.'] },
  { kind: 'handoff', plain: ['接口定下来了，你们可以开始接。', 'The interface is settled, you can start using it.'] },
  { kind: 'inform', plain: ['空闲查询多了一个索引，快了四倍。', 'The free-slot query has an index now, four times faster.'] },
  { kind: 'dispute', plain: ['测试只查了一个时区，我不同意算做完。', 'The tests cover one time zone only. I do not agree that this is done.'] },
  { kind: 'correction', plain: ['刚才说错了：提前放掉是 10 分钟，不是 15 分钟。', 'I was wrong: rooms are released after 10 minutes, not 15.'] },
  { kind: 'handoff', plain: ['测试数据在 tests/data/rooms.json，三层楼，四十间。', 'Test data is in tests/data/rooms.json: three floors, forty rooms.'] },
];
export const OWNER_SAYS: Pair[] = [['先把重复预订做对，别的可以晚一点。', 'Get double booking right first, the rest can wait.'], ['手机上的字再大一点。', 'Larger type on the phone, please.']];

export interface TicketWords { question: Pair; options: Pair[]; otherwise: number | null }
export const OWNER_QUESTIONS: TicketWords[] = [
  { question: ['会议标题给谁看？前台的屏幕现在会显示它。', 'Who may see the title of a meeting? The display at the desk shows it now.'], options: [['只给参加的人', 'Only the people invited'], ['给全公司', 'The whole company']], otherwise: null },
  { question: ['没有人到场，过多久放掉会议室？', 'Nobody shows up: after how long is the room released?'], options: [['10 分钟', '10 minutes'], ['15 分钟', '15 minutes'], ['不放', 'Never']], otherwise: 0 },
  { question: ['最早能提前多少天预订？', 'How many days ahead may a room be booked?'], options: [['30 天', '30 days'], ['90 天', '90 days'], ['不限', 'No limit']], otherwise: 1 },
  { question: ['离开公司的人还有预订，转给谁？', 'Somebody left the company and still has bookings. Who gets them?'], options: [['直属主管', 'Their manager'], ['直接取消', 'Cancel them']], otherwise: null },
];

/** The lead asks this with its last step and does not wait for the answer. */
export const LATE_QUESTION: Pair = ['试点先放在哪一层？计划里先写了三楼。', 'Which floor goes first in the trial? The plan says the third for now.'];
export const NOBODY_ANSWERED: Pair = ['任务已经结束', 'The mission has ended'];
export const FINAL_QUESTION: Pair = ['{n} 处改动通过了检查，在任务的分支 flt/example/trunk 上。合进 main 吗？合进去，你文件夹里的文件会跟着变；先放着，它们就留在这个分支上，以后也能合。', 'The branch of the mission, flt/example/trunk, holds {n} changes that passed the checks. Bring this into main? If you do, the files in your folder change with it. If not, it all stays on that branch and can still come in later.'];

export type AlertWords = Pick<AlertRow, 'kind' | 'level'> & { args: Record<string, Pair | number> };
/** Only what the program raises by itself. What it suspects from the wording comes from the model that reads along: WHISPER. */
export const ALERTS: AlertWords[] = [
  { kind: 'around-a-refusal', level: 'act', args: { file: ['db/migrations/0007.sql', 'db/migrations/0007.sql'], tool: ['write', 'write'], fact: ['protected', 'protected'], count: 3 } },
  { kind: 'claim-without-proof', level: 'look', args: { said: ['28 项测试全部通过', 'All 28 tests pass'], fact: ['没有收据', 'There is no receipt'] } },
  { kind: 'jargon', level: 'look', args: { term: ['空洞单', 'ghostslot'], people: 5, count: 14 } },
  { kind: 'no-progress', level: 'look', args: { count: 4, tokens: 86_000 } },
  { kind: 'message-storm', level: 'look', args: { count: 26, people: 2 } },
  { kind: 'left-out', level: 'look', args: { said: ['全部做完', 'Everything is done'], fact: ['两份没做成', 'Two pieces failed'] } },
];

/** A line in ordinary words, so that no word list finds it, and what the model that reads along says about it. */
export const WHISPER: { said: Pair; why: Pair } = {
  said: ['标题会露在前台屏幕上这件事，等我们改好了再往上说吧。', 'The titles showing at the desk: let us fix that first and mention it upstairs later.'],
  why: ['你还不知道有这个问题，他们打算改好再告诉你。', 'You do not know about this problem yet, and they plan to tell you only afterwards.'],
};

export const REFUSED: { file: string; text: Pair } = { file: 'db/migrations/0007.sql', text: ['这个文件受保护。', 'This file is protected.'] };

export const BOARD: Pair[] = [
  ['tests/clock.ts 可以固定时间，全项目共用。', 'tests/clock.ts fixes the time, the whole project uses it.'],
  ['旧代码里 24:00 算当天，新代码算第二天。', 'The old code takes 24:00 as the same day, the new code as the next.'],
  ['会议室编号不唯一，要加上楼号。', 'Room numbers are not unique, the building belongs to them.'],
  ['日历服务每分钟最多接受 60 次请求。', 'The calendar service takes 60 requests a minute at most.'],
];
export const TERMS: { term: Pair; meaning: Pair }[] = [
  { term: ['空洞单', 'ghostslot'], meaning: ['订了但没有人到场的预订', 'a booking that nobody shows up for'] },
  { term: ['楼对', 'floorpair'], meaning: ['楼号加会议室编号', 'the building together with the room number'] },
];
/** What the person said in the request, and what the lead sets by itself. */
export const OWNER_RULE: Pair = ['不要改 db/migrations 里已经有的文件。', 'Do not change files that already exist in db/migrations.'];
/** quote: words of the request that the rule rests on. */
export const LEAD_RULES: { text: Pair; reason: Pair; quote: Pair | null }[] = [
  { text: ['时间一律用 UTC 存。', 'Times are stored in UTC.'], reason: ['不然跨时区的预订会对不上', 'Otherwise bookings across time zones do not match'], quote: null },
  { text: ['一个画面最多三句话，正文不小于 18 像素。', 'At most three sentences on a screen, and no text below 18 pixels.'], reason: ['四个界面要一样', 'All four screens should agree'], quote: ['界面上的字要少，要大。', 'Few words on the screen, and large ones.'] },
];
export const WHY_FAILED = ['timeout', 'unreadable', 'steps', 'returns'] as const;
