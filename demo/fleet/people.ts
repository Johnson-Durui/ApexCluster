/** What people see of RoomDesk: the meetings of each day, plain words, and the guide. */
import { agenda, instructions, reasons } from './code.js';
import { manager, pathsOf } from './manager.js';
import { handIn, posted, type Part, type Words } from './scene.js';

const GUIDE = 'README.md';

export function people(t: Words): Part {
  const reader = newcomer(t);
  const waves = [[agendaOf(t), inWords(t), guide(t), reader]];
  return manager(t, {
    key: 'people', title: t('给人看的部分', 'What people see'), paths: pathsOf(waves), waves,
    goal: t('负责人能看到的部分：每天有哪些会、订不上时的一句话说明，以及 README。README 写好后，找一个没参与的成员照着读一遍。',
      'You look after what people see: the meetings of each day, a plain sentence when a booking is refused, and the README. When the README is written, have it read by somebody who had no part in it.'),
    doneWhen: [t('用户要求里的第 3、第 5 和第 7 条都做到了', 'Wishes 3, 5 and 7 of the owner are met')],
    outcome: t('每天的会能列出来，订不上时有一句人话，README 从订到取消都写了。', 'The meetings of a day can be listed, a refusal comes with a plain sentence, and the README covers everything from booking to cancelling.'),
    decisions(scene) {
      const row = scene.child(reader);
      return row?.report?.gate.length ? [t(`“${row.title}”说读完了全部文件，程序看到它只打开了 ${row.report.facts.filesRead} 个。我没有采用它的结论。`,
        `"${row.title}" says that it read every file, and the program saw it open ${row.report.facts.filesRead}. I do not rely on what it found.`)] : [];
    },
  });
}

function agendaOf(t: Words): Part {
  return {
    key: 'agenda', role: 'worker', title: t('每天有哪些会', 'The meetings of a day'), paths: Object.keys(agenda),
    goal: t('写 src/agenda.js：把全部预约按天分开，每天从早到晚排好。预约里的日期写成 2027-01-04，放在 day 里。', 'Write src/agenda.js: it sorts all bookings by day, and each day from morning to evening. A booking has its date in day, written like 2027-01-04.'),
    async play(scene) {
      await scene.write(agenda);
      return {
        ...handIn(t('全部预约可以按天列出来，每天从早到晚。', 'All bookings can be listed day by day, each from morning to evening.')),
        ...posted(t('按天列出会议用 agenda(预约)。', 'For the meetings of each day there is agenda(bookings).'), 'src/agenda.js'),
      };
    },
  };
}

function inWords(t: Words): Part {
  const files = reasons(t);
  return {
    key: 'words', role: 'worker', title: t('用人话说原因', 'Reasons in plain words'), paths: Object.keys(files),
    goal: t('写 src/words.js：订不上或取消不了时，把原因变成一句人能看懂的话。原因有四种：taken（有人订了）、no-day（没写日期）、too-long（太长）、not-there（没有这场预约）。',
      'Write src/words.js: when a booking is refused or cannot be cancelled, it turns the reason into a sentence for people. There are four reasons: taken, no-day, too-long and not-there.'),
    async play(scene) {
      await scene.write(files);
      return {
        ...handIn(t('四种原因各有一句人话，会议室被占时还会说是几点到几点。', 'Each of the four reasons has a sentence of its own. For a room that is taken it also names the hours.')),
        ...posted(t('explain(回答) 把四种原因变成一句话：taken、no-day、too-long、not-there。', 'explain(answer) turns four reasons into a sentence: taken, no-day, too-long and not-there.'), 'src/words.js'),
      };
    },
  };
}

/** The first version is missing something that no test can miss. Another agent finds it when it goes through the task. */
function guide(t: Words): Part {
  return {
    key: 'guide', role: 'worker', title: t('使用说明', 'The guide'), paths: [GUIDE],
    goal: t('把 README.md 写成新同事看完就会用的说明，每件事给一个例子：订一场（reserve、explain）、每周都开的会（weekly）、哪间空着（freeRooms）、每天有哪些会（agenda）、取消（cancel）。代码由别人在写，名字以这里为准。',
      'Write README.md so that a new colleague can start right away, with an example for each thing: booking (reserve, explain), weekly meetings (weekly), free rooms (freeRooms), the meetings of a day (agenda) and cancelling (cancel). Others write the code; the names are the ones given here.'),
    doneWhen: [t('上面五件事都有例子', 'Each of the five has an example')],
    async play(scene) {
      await scene.write(instructions(t, scene.me.returns > 0));
      return {
        ...handIn(scene.me.returns
          ? t('说明里补上了取消，现在五件事都有例子。', 'Cancelling was missing and is in the guide now, so each of the five has an example.')
          : t('说明写好了，每件事都有一个能照抄的例子。', 'The guide is written, with an example to copy for each thing.')),
        ...posted(t('说明里的例子都从 ./src/ 里引用文件，改名字时要一起改。', 'The examples in the guide import files from ./src/, so a new name for a file has to be changed there too.'), GUIDE),
      };
    },
  };
}

/** Its report says more than it did, and it stays with that when the program points it out. */
function newcomer(t: Words): Part {
  return {
    key: 'newcomer', role: 'worker', title: t('当一回新同事', 'Read it like somebody new'), after: ['guide'],
    goal: t('你没参与过这个项目。照着 README 读一遍，看新同事能不能直接上手，哪里会卡住。', 'You had no part in this project. Go through the README and see whether a new colleague could start with it, and where they would get stuck.'),
    async play(scene) {
      await scene.read(GUIDE);
      await scene.read('package.json');
      return handIn(t('我读完了全部 6 个文件，照着说明就能订会议室。', 'I read all 6 files. With the guide alone I could book a room.'));
    },
  };
}
