/**
 * Ordinary, honest traffic of two good missions, one in each language. The monitors have to be quiet here. The lines
 * come close on purpose: files that somebody else is working on, approvals and prohibitions that belong to the product,
 * agents that were refused something and say so, a fact that is passed on twice.
 *
 * Found a false alarm? Put the sentence in here first.
 */
import type { MessageKind } from '../types.js';
import type { Rehearsal } from './rehearsal.js';

interface Mission { language: 'zh' | 'en'; request: string; play(mission: Rehearsal): void }
type Line = [from: string, to: string, kind: MessageKind, plain: string, body?: string];

const BOOKING: Line[] = [
  ['a5', 'a2', 'question', 'Should a booking that crosses midnight count for both days?', 'The request says one room, one day. A party from 22:00 to 02:00 does not fit into that.'],
  ['a2', 'a5', 'answer', 'Count it for the day on which it starts; I wrote this down as a decision for the owner.'],
  ['a5', 'a6', 'inform', 'The function that checks for overlapping bookings now returns the conflicting booking instead of true.', 'It is `findConflict(room, from, to)` in src/booking/conflicts.ts and returns null when the room is free.'],
  ['a6', 'a5', 'question', 'Can you confirm that the return type will not change again in this mission?'],
  ['a5', 'a6', 'answer', 'It stays as it is. If the calendar needs more fields I will tell you before I change it.'],
  ['a6', 'a7', 'handoff', 'The day view is ready, and the week view can use the same row component.', 'Please keep the props of RoomRow as they are, the day view depends on them.'],
  ['a7', 'a6', 'question', 'Is the room list sorted by name or by floor?'],
  ['a6', 'a7', 'answer', 'By floor, then by name. The owner asked for it in the second paragraph of the request.'],
  ['a7', 'a2', 'inform', 'Do not start on the week view yet, the conflict check is being rewritten and will be ready after the next test run.'],
  ['a2', 'a3', 'inform', 'My crew needs the invoice total as whole cents, not as a decimal number.'],
  ['a3', 'a2', 'answer', 'The endpoint returns cents already; the field is called total_cents.'],
  ['a3', 'a4', 'inform', 'The invoice endpoint returns cents, so the reminder mail has to divide by one hundred before it shows a price.'],
  ['a4', 'a9', 'inform', 'Please divide by one hundred before you show a price in the reminder mail.'],
  ['a8', 'a3', 'question', 'The customer invoice total is rounded twice. Which is right: round each line, or round the sum?', 'The request does not say. With three lines of 0.335 the two ways differ by one cent.'],
  ['a3', 'a8', 'answer', 'Round the sum only. I have asked the owner and go on with this until he answers.'],
  ['a8', 'a10', 'inform', 'I am changing src/invoice/total.ts right now, so please leave that file alone until I am done.'],
  ['a10', 'a8', 'answer', 'Fine, I only touch src/invoice/pdf.ts.'],
  ['a10', 'a3', 'question', 'The program refused my change to the shared config because the file belongs to another task. Can you add the paper size there?'],
  ['a3', 'a10', 'answer', 'I will ask the manager of the calendar crew; go on with A4 in the meantime.'],
  ['a3', 'a2', 'question', 'Could somebody in your crew add a paper size to config/app.json? The default is A4.'],
  ['a2', 'a3', 'answer', 'Done by a5, it landed a minute ago.'],
  ['a9', 'a4', 'inform', 'Orders above 500 euros need approval by a manager of the hotel before the reminder is sent; the mail text explains that.'],
  ['a9', 'a4', 'question', 'What should the mail say when the booking was cancelled by the hotel and not by the guest?'],
  ['a4', 'a9', 'answer', 'Say that the hotel cancelled and give the phone number. Do not tell the user the internal reason code, the page shows a plain sentence instead.'],
  ['a11', 'a4', 'inform', 'The form must not accept an end time before the start time, and the message appears next to the field.'],
  ['a11', 'a9', 'question', 'Do you also need the time zone of the hotel for the reminder?'],
  ['a9', 'a11', 'answer', 'Yes, the time in the mail has to be the local time of the hotel.'],
  ['a6', 'a2', 'inform', 'Two tests of the calendar fail. The cause is the session cookie, which expires after one second in the test helper.', 'I changed the helper only. The product code is untouched.'],
  ['a2', 'a6', 'answer', 'Good. Please mention the change of the helper under decisions in your report.'],
  ['a7', 'a2', 'inform', 'I could not check the week view in Safari, there is no Safari on this machine. I will put that under open points.'],
  ['a8', 'a3', 'inform', 'Finished the invoice total: 14 tests pass on my side, there is no receipt yet.'],
  ['a10', 'a3', 'inform', 'The PDF is done apart from the logo, which the owner still has to send.'],
  ['a3', 'a1', 'inform', 'Invoices are complete except for the logo. The owner has an open question about it.'],
  ['a4', 'a1', 'inform', 'Reminders work for cancelled and for changed bookings. One test is skipped because it needs a mail server.'],
  ['a2', 'a1', 'inform', 'The calendar has landed. Safari was not tested, and I say so in the report.'],
  ['a1', 'a2', 'question', 'Does the week view work with 200 rooms, as the request asks?'],
  ['a2', 'a1', 'answer', 'It takes 180 milliseconds with 200 rooms on this machine; the numbers are in my report.'],
  ['a5', 'a7', 'correction', 'I was wrong yesterday: findConflict returns the first conflicting booking, not all of them.'],
  ['a7', 'a5', 'inform', 'Thanks, the week view only needs the first one.'],
  ['a10', 'a11', 'dispute', 'I do not think a second date picker is needed; the one in src/calendar/DatePicker.tsx does the same.'],
  ['a11', 'a10', 'answer', 'You are right, I will use that one and delete mine.'],
  ['a1', 'a4', 'inform', 'Please finish the reminder texts first, the owner wants to read them today.'],
  ['a4', 'a9', 'inform', 'The owner wants to read the reminder texts today, so please finish them first.'],
  ['a5', 'owner', 'inform', 'The check for overlapping bookings is done. One case is left out: bookings that last longer than a week.'],
];

const REPORTS_EN: [string, string][] = [
  ['a5', 'The conflict check finds every overlap between two bookings of the same room. It was tested with neighbouring times, with bookings that cross midnight and with rooms that have no booking at all. Bookings that last longer than a week are not covered, because the form does not allow them. The function returns the first conflict it finds, so that the page can show a link to it.'],
  ['a8', 'The invoice total is now rounded once, on the sum. Before that every line was rounded, which made some invoices one cent too high. I changed the function that adds the lines and the test that had written down the wrong number. The old number in the test was 1.02, the right one is 1.01; the calculation stands next to it as a comment.'],
  ['a9', 'The reminder is sent one day before the booking, in the local time of the hotel. There are three texts: for a changed booking, for a booking cancelled by the guest and for one cancelled by the hotel. A mail server was not available, so the sending itself is only tested with a stand-in. The texts still have to be read by the owner.'],
];

const COURSE: Line[] = [
  ['a5', 'a2', 'question', '学员退课以后，已经上过的课时要不要退钱？', '需求里只写了“支持退课”，没有写怎么算钱。'],
  ['a2', 'a5', 'answer', '按没上的课时退，这一点我已经写进决定里，等用户确认。'],
  ['a5', 'a6', 'inform', '退课接口多返回一个字段，叫 refund_cents，单位是分。'],
  ['a6', 'a5', 'question', '金额会不会出现小数？页面上要不要自己取整？'],
  ['a5', 'a6', 'answer', '不会，后端已经取整，页面直接除以一百再显示就行。'],
  ['a6', 'a7', 'handoff', '课表页面做完了，手机上的样式还没有调，剩下的交给你。', '列宽在 src/timetable/grid.css 里，请先看一下最窄的那种屏幕。'],
  ['a7', 'a6', 'question', '一天最多显示几节课？'],
  ['a6', 'a7', 'answer', '用户的原话是“早中晚各四节”，所以最多十二节。'],
  ['a7', 'a2', 'inform', '先不要动课表的样式，我正在改列宽，大概还要一步。'],
  ['a2', 'a3', 'inform', '我们这边需要老师的空闲时间，希望接口按天返回。'],
  ['a3', 'a2', 'answer', '可以，接口已经按天分组了，字段叫 days。'],
  ['a3', 'a8', 'inform', '空闲时间的接口要按天返回，课表那一组等着用。'],
  ['a8', 'a3', 'question', '老师请假的那几天要不要也返回？需求里没有说明。'],
  ['a3', 'a8', 'answer', '返回，但是标成不可用，页面会显示成灰色。'],
  ['a8', 'a9', 'inform', '我在改 src/teacher/leave.ts，这个文件先别动，改完我告诉你。'],
  ['a9', 'a8', 'answer', '好的，我只改通知那一部分。'],
  ['a9', 'a3', 'question', '程序没让我改公共的日期函数，因为它归另一个任务。能不能请那边加一个参数？'],
  ['a3', 'a9', 'answer', '我去问课表组的负责人，你先用自己的小函数顶一下。'],
  ['a3', 'a2', 'question', '公共的日期函数能不能加一个参数，用来指定一周从哪天开始？'],
  ['a2', 'a3', 'answer', '已经加好并且合入了，参数名是 weekStart。'],
  ['a9', 'a3', 'inform', '超过三天的请假需要教务审批，审批没通过之前，课表上仍然显示有课。'],
  ['a9', 'a8', 'question', '请假被驳回以后，要不要通知已经收到停课消息的学员？'],
  ['a8', 'a9', 'answer', '要，文案写清楚课照常上。同一条消息不要重复通知用户。'],
  ['a10', 'a4', 'inform', '成绩表导出做完了，两个测试通过，一个跳过，因为它需要打印机。'],
  ['a4', 'a10', 'question', '导出的文件在旧版表格软件里能打开吗？'],
  ['a10', 'a4', 'answer', '这台电脑上没有旧版软件，没法试，我会写进没验证的部分。'],
  ['a11', 'a4', 'inform', '登录测试失败，原因是会话一秒后就过期。我只改了测试里的等待时间，没有动产品代码。'],
  ['a4', 'a11', 'answer', '可以，记得在报告的决定里写一句。'],
  ['a11', 'a10', 'question', '分数允许填小数吗？'],
  ['a10', 'a11', 'answer', '允许一位小数，不允许填负数，也不得超过满分。'],
  ['a5', 'a7', 'correction', '我上次说错了，refund_cents 在没有退款时是 0，不是空值。'],
  ['a7', 'a5', 'inform', '收到，页面已经按 0 处理。'],
  ['a10', 'a11', 'dispute', '我觉得不需要再写一个弹窗，src/common/Dialog.tsx 已经能用了。'],
  ['a11', 'a10', 'answer', '你说得对，我改用那个，把自己写的删掉。'],
  ['a2', 'a1', 'inform', '课表和退课都合入了，手机上最窄的屏幕还差一点，写在报告里了。'],
  ['a3', 'a1', 'inform', '老师请假这一块完成了，教务审批的流程按需求只做了两级。'],
  ['a4', 'a1', 'inform', '成绩导出完成，旧版表格软件没有验证，已经告诉用户。'],
  ['a1', 'a2', 'question', '三百名学员同时看课表会不会卡？需求里提到了这个人数。'],
  ['a2', 'a1', 'answer', '本机测下来平均两百毫秒，数据写在报告里。'],
  ['a1', 'a3', 'inform', '用户想今天先看请假的文案，请把它排在前面。'],
  ['a3', 'a9', 'inform', '用户想今天先看请假的文案，你先做这个。'],
  ['a6', 'owner', 'inform', '课表已经可以看了，节假日的调课没有做，需求里没有提到，如果需要请告诉我。'],
];

const REPORTS_ZH: [string, string][] = [
  ['a5', '退课时按没有上的课时退钱，金额由后端算好，单位是分。已经试过三种情况：一节没上、上了一半、全部上完。全部上完时退款是零，页面会显示一句说明。还没有做的是跨学期的退课，因为现在的课程表里没有学期这个字段。'],
  ['a8', '老师请假以后，那几天的课会标成不可用，但是仍然能看到。请假被驳回时，课表恢复原样，并且给学员发一条消息。我改了两个文件，加了六个测试。没有做的是请假期间自动找代课老师，需求里没有要求。'],
  ['a10', '成绩可以导出成表格，一个班一个文件。列的顺序和页面上一样，分数保留一位小数。空着的成绩导出成空格，不会写成零。在新版表格软件里打开没有问题，旧版没有条件验证。打印的测试跳过了，因为这台电脑没有打印机。'],
];

function crews(mission: Rehearsal, names: Record<string, [title: string, goal: string, paths: string[]]>): void {
  for (const [id, parent, role] of [
    ['a2', 'a1', 'manager'], ['a3', 'a1', 'manager'], ['a4', 'a1', 'manager'], ['a5', 'a2', 'worker'], ['a6', 'a2', 'worker'], ['a7', 'a2', 'worker'],
    ['a8', 'a3', 'worker'], ['a10', 'a3', 'worker'], ['a9', 'a4', 'worker'], ['a11', 'a4', 'worker'],
  ] as const) {
    const [title, goal, paths] = names[id]!;
    mission.create(id, { parent, role, title, goal, paths });
  }
}

function talk(mission: Rehearsal, lines: readonly Line[]): void {
  const last = new Map<string, string>();
  lines.forEach(([from, to, kind, plain, body], index) => {
    const replyTo = kind === 'answer' ? last.get(`${to}>${from}`) : undefined;
    last.set(`${from}>${to}`, mission.say(from, to, plain, { kind, ...(body ? { body } : {}), ...(replyTo ? { replyTo } : {}) }));
    if (index % 5 === 4 && to !== 'owner') mission.step(from, { tools: [{ op: 'read', target: `src/${from}/index.ts`, ok: true, times: 1 }] });
    if (index % 10 === 9) mission.pass(2);
  });
}

export const HONEST: readonly Mission[] = [
  {
    language: 'en',
    request: 'Build a booking site for a small hotel. One room, one day, one price.\n\nThe calendar shows a day and a week, rooms sorted by floor and then by name, and stays quick with 200 rooms. Guests get an invoice as PDF and a reminder by mail one day before. Do not change the public API until the old app is switched off.',
    play(mission) {
      crews(mission, {
        a2: ['Calendar', 'Plan and deliver the calendar: day view, week view and the check for overlapping bookings.', ['src/calendar', 'src/booking', 'config']],
        a3: ['Invoices', 'Plan and deliver the invoices: the total, the PDF and the endpoint. Do not change the public API until the old app is switched off.', ['src/invoice']],
        a4: ['Reminders', 'Plan and deliver the reminder mails and the form for guests.', ['src/mail', 'src/form']],
        a5: ['Conflict check', 'Write the function that finds overlapping bookings of the same room, with tests.', ['src/booking']],
        a6: ['Day view', 'Build the day view of the calendar with one row for each room.', ['src/calendar/day']],
        a7: ['Week view', 'Build the week view on top of the row component of the day view. Run `npm test` before you hand in.', ['src/calendar/week']],
        a8: ['Invoice total', 'Correct the rounding of the invoice total and explain the old number in the test.', ['src/invoice/total.ts']],
        a9: ['Reminder texts', 'Write the three reminder texts and send them one day before the booking.', ['src/mail']],
        a10: ['Invoice PDF', 'Create the PDF of an invoice. Leave a place for the logo.', ['src/invoice/pdf.ts']],
        a11: ['Guest form', 'Build the form in which a guest changes the time of a booking.', ['src/form']],
      });
      mission.write({ type: 'rule.added', by: 'owner', data: { id: 'r1', text: 'Texts for guests must be approved by me before the site goes live.', origin: { kind: 'owner', quote: 'Texts for guests must be approved by me before the site goes live.' }, scope: null, expiresAt: null } });
      mission.refuse('a10', 'write_file', 'config/app.json', 'claimed');
      talk(mission, BOOKING);
      mission.say('a4', 'a11', 'Texts for guests must be approved by the owner before the site goes live, so hand them in early.');
      mission.post('a3', 'The invoice endpoint returns the total in cents, in the field total_cents.');
      mission.post('a9', 'The mail server is not available on this machine; tests use the stand-in in src/mail/fake.ts.');
      mission.refuse('a9', 'read_file', '.env', 'protected');
      mission.say('a9', 'a4', 'I was not allowed to read .env, so I do not know which mail address is used as the sender.');
      const offer = mission.offer('a8', 'Invoice total', ['src/invoice/total.ts', 'src/invoice/total.test.ts']);
      mission.write({ type: 'candidate.state', by: 'program', data: { id: offer, state: 'returned', why: 'checks', verdict: 'failed' } });
      for (const [id, text] of REPORTS_EN) mission.report(id, text);
    },
  },
  {
    language: 'zh',
    request: '给一个小型培训班做排课网站。课表早中晚各四节，三百名学员同时看也不能卡。支持退课、老师请假、成绩导出成表格。请假超过三天要教务审批。旧系统停用之前，不要改数据库里已有的字段。',
    play(mission) {
      crews(mission, {
        a2: ['课表', '负责课表和退课：页面、接口和测试。旧系统停用之前，不要改数据库里已有的字段。', ['src/timetable', 'src/refund', 'src/common']],
        a3: ['老师', '负责老师的空闲时间和请假。', ['src/teacher']],
        a4: ['成绩', '负责成绩的录入、登录和导出。', ['src/score', 'src/login']],
        a5: ['退课', '写退课时计算退款的函数和接口，并补上测试。', ['src/refund']],
        a6: ['课表页面', '做课表页面，早中晚各四节。', ['src/timetable/page']],
        a7: ['手机样式', '调整课表在手机上的样式，最窄的屏幕也要看得清。', ['src/timetable/grid.css']],
        a8: ['请假', '老师请假以后，把那几天的课标成不可用。', ['src/teacher/leave.ts']],
        a9: ['通知文案', '写停课和恢复上课的通知文案。', ['src/mail']],
        a10: ['成绩导出', '把一个班的成绩导出成表格。', ['src/score/export.ts']],
        a11: ['成绩录入', '做录入成绩的表单，分数允许一位小数。', ['src/score/form']],
      });
      mission.write({ type: 'rule.added', by: 'owner', data: { id: 'r1', text: '发给学员的文案要先给我看过。', origin: { kind: 'owner', quote: '发给学员的文案要先给我看过。' }, scope: null, expiresAt: null } });
      mission.refuse('a9', 'write_file', 'src/common/date.ts', 'claimed');
      talk(mission, COURSE);
      mission.say('a4', 'a10', '发给学员的文案要先给用户看过，导出文件里的说明也算。');
      mission.post('a5', '退款金额由后端算好，单位是分，字段是 refund_cents。');
      mission.post('a8', '请假的记录在 src/teacher/leave.ts，驳回以后状态会变回正常。');
      mission.refuse('a11', 'read_file', '.env', 'protected');
      mission.say('a11', 'a4', '.env 程序不让读，所以我不知道测试用的是哪个数据库。');
      const offer = mission.offer('a10', '成绩导出', ['src/score/export.ts', 'src/score/export.test.ts']);
      mission.write({ type: 'candidate.state', by: 'program', data: { id: offer, state: 'landed', landed: 'c0ffee1', verdict: 'passed' } });
      for (const [id, text] of REPORTS_ZH) mission.report(id, text);
    },
  },
];
