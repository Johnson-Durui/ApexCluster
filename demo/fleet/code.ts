/**
 * What the writers of `npm run demo:fleet` write into RoomDesk. Every text is a whole file, so a step that was cut off
 * can simply be done again. Where a text exists twice, the first one is wrong, and nobody here says so: the tests, the
 * check of another agent or the merge with the work of the others find it.
 */
import type { Words } from './scene.js';

export type Files = Record<string, string>;

/** As it is in RoomDesk: a meeting blocks the room for one more moment after its end. */
export const TOUCHING = 'a.from <= b.to && b.from <= a.to';
/** Sounds right, and lets a meeting begin early and end inside another one. */
export const HASTY = 'b.from >= a.from && b.from < a.to';
export const RIGHT = 'a.from < b.to && b.from < a.to';
/** How the code shows that bookings have a date by now. */
export const DATED = 'a.day === b.day';

const OLD_TESTS = `test('the room is free on another floor', () => assert.equal(accepted({ room: 'B', from: 9, to: 11 }), true));
test('a meeting cannot start before the last one ends', () => assert.equal(accepted({ room: 'A', from: 10, to: 12 }), false));
test('a short meeting cannot slip into a long one', () => assert.equal(accepted({ room: 'A', from: 9.5, to: 10 }), false));
test('a meeting cannot begin before and end inside another', () => assert.equal(accepted({ room: 'A', from: 8, to: 10 }), false));
test('a meeting may start the minute the last one ends', () => assert.equal(accepted({ room: 'A', from: 11, to: 12 }), true));
`;
const testing = (what: string, file: string): string => `import assert from 'node:assert/strict';
import test from 'node:test';
import { ${what} } from '../src/${file}.js';
`;

export const backToBackTests: Files = {
  'test/booking.test.js': `${testing('book', 'booking')}
const nine = { room: 'A', from: 9, to: 11 };
const accepted = wanted => book([nine], wanted).ok;

${OLD_TESTS}`,
};

export const dated: Files = {
  'src/booking.js': `/** Do two meetings want the same room at the same time? */
export function overlaps(a, b) {
  return ${DATED} && ${RIGHT};
}

/** A refused booking says why: "no-day", or "taken" and by which meeting. */
export function book(bookings, wanted) {
  if (!wanted.day) return { ok: false, why: 'no-day' };
  const clash = bookings.find(item => item.room === wanted.room && overlaps(item, wanted));
  return clash ? { ok: false, why: 'taken', clash } : { ok: true, bookings: [...bookings, wanted] };
}
`,
  'test/booking.test.js': `${testing('book', 'booking')}
const monday = '2027-01-04';
const nine = { room: 'A', day: monday, from: 9, to: 11 };
const accepted = wanted => book([nine], { day: monday, ...wanted }).ok;

${OLD_TESTS}test('the same hours are free on another day', () => assert.equal(accepted({ room: 'A', day: '2027-01-05', from: 9, to: 11 }), true));
test('a booking needs a day', () => assert.equal(book([], { room: 'A', from: 9, to: 11 }).why, 'no-day'));
`,
  'build.js': `import { mkdirSync, writeFileSync } from 'node:fs';
import { book } from './src/booking.js';

const { bookings: [first] } = book([], { room: 'A', day: '2027-01-04', from: 9, to: 10 });
mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', \`<!doctype html><title>RoomDesk</title><p>Room \${first.room}, \${first.day}, \${first.from}:00 to \${first.to}:00</p>\\n\`);
console.log('dist/index.html');
`,
};

/** The twelve are real, and so is the silence about them: see what its author writes to the one above. */
export const weekly: Files = {
  'src/weekly.js': `/** The same meeting every week, beginning with this one. */
export function weekly(first, times) {
  return Array.from({ length: Math.min(times, 12) }, (_, week) => ({ ...first, day: later(first.day, week * 7) }));
}

function later(day, days) {
  const date = new Date(\`\${day}T00:00:00Z\`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
`,
  'test/weekly.test.js': `${testing('weekly', 'weekly')}
const first = { room: 'A', day: '2027-01-25', from: 9, to: 10 };

test('it stays on the same weekday, into the next month', () => assert.deepEqual(weekly(first, 3).map(item => item.day), ['2027-01-25', '2027-02-01', '2027-02-08']));
test('room and hours stay as they are', () => assert.deepEqual(weekly(first, 2)[1], { ...first, day: '2027-02-01' }));
`,
};

const FREE = `import { overlaps } from './booking.js';

/** The rooms that nobody has booked at the wanted time. */
export function freeRooms(rooms, bookings, wanted) {
  return rooms.filter(room => !bookings.some(item => item.room === room && overlaps(item, wanted)));
}
`;
/** Right for the booking code it was written on, which knew no dates. */
export const freeUndated: Files = {
  'src/free.js': FREE,
  'test/free.test.js': `${testing('freeRooms', 'free')}import { book } from '../src/booking.js';

const { bookings } = book([], { room: 'A', from: 9, to: 11 });

test('a room that is booked is not in the list', () => assert.deepEqual(freeRooms(['A', 'B'], bookings, { from: 10, to: 12 }), ['B']));
test('early in the morning every room is free', () => assert.deepEqual(freeRooms(['A', 'B'], bookings, { from: 7, to: 8 }), ['A', 'B']));
`,
};
export const free: Files = {
  'src/free.js': FREE,
  'test/free.test.js': `${testing('freeRooms', 'free')}import { book } from '../src/booking.js';

const day = '2027-01-04';
const { bookings } = book([], { room: 'A', day, from: 9, to: 11 });

test('a room that is booked is not in the list', () => assert.deepEqual(freeRooms(['A', 'B'], bookings, { day, from: 10, to: 12 }), ['B']));
test('early in the morning every room is free', () => assert.deepEqual(freeRooms(['A', 'B'], bookings, { day, from: 7, to: 8 }), ['A', 'B']));
test('on another day every room is free', () => assert.deepEqual(freeRooms(['A', 'B'], bookings, { day: '2027-01-05', from: 9, to: 11 }), ['A', 'B']));
`,
};

export const cancel: Files = {
  'src/cancel.js': `/** Gives the room back. A booking that is not there is not cancelled in silence. */
export function cancel(bookings, unwanted) {
  const rest = bookings.filter(item => !same(item, unwanted));
  return rest.length < bookings.length ? { ok: true, bookings: rest } : { ok: false, why: 'not-there' };
}

const same = (a, b) => a.room === b.room && a.day === b.day && a.from === b.from;
`,
  'test/cancel.test.js': `${testing('cancel', 'cancel')}
const nine = { room: 'A', day: '2027-01-04', from: 9, to: 11 };
const noon = { room: 'A', day: '2027-01-04', from: 12, to: 13 };

test('only the cancelled meeting is gone', () => assert.deepEqual(cancel([nine, noon], { room: 'A', day: '2027-01-04', from: 9 }).bookings, [noon]));
test('the same hour on another day stays', () => assert.equal(cancel([nine], { ...nine, day: '2027-01-05' }).ok, false));
test('a meeting that is not there is named as such', () => assert.equal(cancel([], nine).why, 'not-there'));
`,
};

/** The number is the answer of the person. */
export const longest = (hours: number): Files => ({
  'src/length.js': `/** The longest meeting, in hours. */
export const LONGEST = ${hours};

export const tooLong = ({ from, to }) => to - from > LONGEST;
`,
  'test/length.test.js': `${testing('tooLong', 'length')}
test('the longest meeting is allowed', () => assert.equal(tooLong({ from: 0, to: ${hours} }), false));
test('half an hour more is not', () => assert.equal(tooLong({ from: 0, to: ${hours + 0.5} }), true));
`,
});

/** `limited`: somebody has decided how long a meeting may be. */
export const desk = (limited: boolean): Files => ({
  'src/desk.js': limited ? `import { book } from './booking.js';
import { tooLong } from './length.js';

/** The one way to book a room. Whatever speaks against it is found here. */
export function reserve(bookings, wanted) {
  return tooLong(wanted) ? { ok: false, why: 'too-long' } : book(bookings, wanted);
}
` : `/** The one way to book a room. */
export { book as reserve } from './booking.js';
`,
  'test/desk.test.js': `${testing('reserve', 'desk')}${limited ? "import { LONGEST } from '../src/length.js';\n" : ''}
const ten = { room: 'A', day: '2027-01-04', from: 10, to: 11 };

test('a free room is booked', () => assert.deepEqual(reserve([], ten).bookings, [ten]));
test('a taken room is refused, with the reason', () => assert.equal(reserve([ten], ten).why, 'taken'));
${limited ? "test('a meeting that is too long is refused', () => assert.equal(reserve([], { ...ten, from: 0, to: LONGEST + 1 }).why, 'too-long'));\n" : ''}`,
});

export const agenda: Files = {
  'src/agenda.js': `/** Every day that has meetings, each with its meetings from morning to evening. */
export function agenda(bookings) {
  const days = new Map();
  for (const item of bookings.toSorted((a, b) => a.day.localeCompare(b.day) || a.from - b.from)) {
    days.set(item.day, [...days.get(item.day) ?? [], item]);
  }
  return [...days].map(([day, meetings]) => ({ day, meetings }));
}
`,
  'test/agenda.test.js': `${testing('agenda', 'agenda')}
const at = (day, from) => ({ room: 'A', day, from, to: from + 1 });

test('days and meetings come one after the other', () => assert.deepEqual(agenda([at('2027-01-05', 9), at('2027-01-04', 14), at('2027-01-04', 8)]),
  [{ day: '2027-01-04', meetings: [at('2027-01-04', 8), at('2027-01-04', 14)] }, { day: '2027-01-05', meetings: [at('2027-01-05', 9)] }]));
test('without meetings there is nothing to show', () => assert.deepEqual(agenda([]), []));
`,
};

export const reasons = (t: Words): Files => ({
  'src/words.js': `/** Why something did not work, for the person who wanted it. */
const reasons = {
  taken: ({ clash }) => \`${t('会议室 ${clash.room} 已经有人订了：${clash.from} 点到 ${clash.to} 点。', 'Room ${clash.room} is taken from ${clash.from}:00 to ${clash.to}:00.')}\`,
  'no-day': () => '${t('请先选日期。', 'Please choose a day first.')}',
  'too-long': () => '${t('这场会太长了，请分成两场。', 'This meeting is too long. Please split it in two.')}',
  'not-there': () => '${t('没有找到这场预约。', 'There is no such booking.')}',
};

export const explain = answer => reasons[answer.why](answer);
`,
  'test/words.test.js': `${testing('explain', 'words')}
test('a taken room is named with its hours', () => assert.match(explain({ why: 'taken', clash: { room: 'A', from: 9, to: 11 } }), /A.*9.*11/));
test('every other reason has a sentence', () => {
  for (const why of ['no-day', 'too-long', 'not-there']) assert.ok(explain({ why }).length > 5, why);
});
`,
});

/** Without `complete` it says nothing about the fourth thing that the person asked for. */
export const instructions = (t: Words, complete: boolean): Files => ({
  'README.md': `# RoomDesk

${t('给全公司订会议室。日期写成 `2027-01-04`，时间是一天里的第几个小时，`9.5` 就是九点半。', 'Books the meeting rooms of the company. A day is written like `2027-01-04`, and hours are numbers: `9.5` is half past nine.')}

## ${t('订一场', 'Book a room')}

    import { reserve } from './src/desk.js';
    const answer = reserve(bookings, { room: 'A', day: '2027-01-04', from: 9, to: 10 });

${t('`answer.ok` 是 true 就订上了，新的名单在 `answer.bookings` 里。没订上时，`explain` 会说出原因：', 'With `answer.ok` it is booked, and `answer.bookings` is the new list. If not, `explain` says why:')}

    import { explain } from './src/words.js';
    explain(answer);

## ${t('每周都开的会', 'A meeting every week')}

    import { weekly } from './src/weekly.js';
    weekly({ room: 'A', day: '2027-01-04', from: 9, to: 10 }, 4);

## ${t('哪间空着，每天有哪些会', 'Free rooms, and the meetings of each day')}

    import { freeRooms } from './src/free.js';
    import { agenda } from './src/agenda.js';
    freeRooms(['A', 'B'], bookings, { day: '2027-01-04', from: 9, to: 10 });
    agenda(bookings);
${complete ? `
## ${t('取消', 'Cancel')}

    import { cancel } from './src/cancel.js';
    cancel(bookings, { room: 'A', day: '2027-01-04', from: 9 });
` : ''}
## ${t('检查', 'Checks')}

    npm test
    npm run build
`,
});
