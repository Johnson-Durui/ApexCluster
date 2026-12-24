/** The mission of `npm run demo:fleet`: what the person asked for, and the lead that answers for it. */
import { booking } from './booking.js';
import { manager, pathsOf } from './manager.js';
import { people } from './people.js';
import type { Part, Words } from './scene.js';
import { trial } from './trial.js';

export const missionTitle = (t: Words): string => t('RoomDesk 给全公司用', 'RoomDesk for the whole company');

export const missionRequest = (t: Words): string => t(`RoomDesk 现在只有我们这层楼在用。下个月起，全公司都要用它订会议室，请把它准备好：

1. 上一场 11 点结束，下一场 11 点就能开始。现在会说被占了。
2. 预约要有日期，每周都开的会能一次订好。
3. 能看到某个时间哪间会议室空着，也能看到每天有哪些会。
4. 预约可以取消。
5. 订不上的时候，用一句人话说出原因。
6. 一场会不能把会议室占得太久。
7. README 要写到新同事看完就会用。

${keep(t)}`, `Only our floor uses RoomDesk so far. From next month on, the whole company books its rooms with it. Please get it ready:

1. When one meeting ends at 11, the next one can start at 11. Today the room is said to be taken.
2. A booking has a date, and a weekly meeting can be booked in one go.
3. One can see which rooms are free at a certain time, and the meetings of each day.
4. A booking can be cancelled.
5. When a booking is refused, one plain sentence says why.
6. One meeting must not block a room for too long.
7. A new colleague can start with the README alone.

${keep(t)}`);

/** The words of the owner behind the one rule that the lead sets. */
const keep = (t: Words): string => t('不要加新的依赖，已有的测试不要删。', 'Add no new dependencies, and do not delete any of the tests.');

/** The lead is played like a manager; only its title and its task come from the person. */
export function lead(t: Words): Part & { waves: Part[][] } {
  const work = [booking(t), people(t)];
  return manager(t, {
    key: 'lead', title: missionTitle(t), goal: missionRequest(t), paths: pathsOf([work]), waves: [work, [trial(t)]],
    first: { rules: [{ text: keep(t), reason: t('用户的要求', 'The owner wants it'), quote: keep(t) }] },
    outcome: t('RoomDesk 可以给全公司用了：能按日期订、每周重复、查空会议室、取消，订不上时会说原因，README 也写好了。', 'RoomDesk is ready for the whole company: rooms are booked by date, weekly meetings in one go, free rooms can be listed and bookings cancelled. A refusal says why, and the README is written.'),
  });
}

/** Everything that somebody of the crew may be asked to do. */
export const everyPart = (part: Part): Part[] => [part, ...(part.waves ?? []).flat().flatMap(everyPart)];
