/** The last look at the whole. Nothing here is written in advance: what is reported is what the files on the trunk say. */
import { DATED, RIGHT } from './code.js';
import { manager } from './manager.js';
import { handIn, type Hand, type Part, type Scene, type Words } from './scene.js';

export function trial(t: Words): Part {
  return manager(t, {
    key: 'trial', title: t('整体看一遍', 'A look at the whole'), waves: [[wishes(t), everyExample(t), everyTest(t)]],
    goal: t('所有修改都合到一起之后，再看一遍整体：用户要求的每一条、说明里提到的每个文件、每个文件的测试。只读，不改。',
      'Now that all changes are together, look at the whole: every wish of the owner, every file that the guide names, and a test for every file. Read only.'),
    outcome: t('合在一起的结果从三个方面看过了，每一项的结果写在下面。', 'The whole has been looked at from three sides. What each of them found is written below.'),
  });
}

function wishes(t: Words): Part {
  /** Number of the wish, file, and what must be in it. */
  const signs: [wish: number, file: string, text: string][] = [
    [1, 'src/booking.js', RIGHT], [2, 'src/booking.js', DATED], [2, 'src/weekly.js', 'function weekly('], [3, 'src/free.js', 'function freeRooms('],
    [3, 'src/agenda.js', 'function agenda('], [4, 'src/cancel.js', 'function cancel('], [5, 'src/words.js', 'explain ='], [6, 'src/desk.js', 'tooLong('], [7, 'README.md', 'cancel('],
  ];
  return {
    key: 'wishes', role: 'checker', title: t('逐条对照要求', 'Wish by wish'),
    goal: t('把用户要求的七条逐条对照代码：每一条在哪个文件里，缺哪一条。', 'Hold the seven wishes of the owner against the code, one by one: which file has it, and which one is missing.'),
    async play(scene) {
      const missing: string[] = [];
      for (const [wish, file, text] of signs) if (!(await scene.read(file))?.includes(text)) missing.push(t(`第 ${wish} 条：${file} 里没有`, `Wish ${wish}: not in ${file}`));
      return verdict(missing, t('七条要求在代码里都有对应的地方。', 'Each of the seven wishes has its place in the code.'), t('有的要求还没有做到。', 'Not every wish is met yet.'));
    },
  };
}

function everyExample(t: Words): Part {
  return {
    key: 'examples', role: 'checker', title: t('说明里写的都在吗', 'Is everything in the guide there?'),
    goal: t('README 的例子里用到的每个文件，去看它在不在。', 'For every file that an example in the README uses, look whether it is there.'),
    async play(scene) {
      const named = [...new Set([...(await scene.read('README.md') ?? '').matchAll(/\.\/(src\/\w+\.js)/g)].map(match => match[1]!))];
      return verdict(await absent(scene, named), t(`README 的例子用到 ${named.length} 个文件，都在。`, `The examples in the README use ${named.length} files, and all are there.`), t('README 提到了不存在的文件。', 'The README names files that are not there.'));
    },
  };
}

function everyTest(t: Words): Part {
  return {
    key: 'tested', role: 'checker', title: t('每个文件都有测试吗', 'Has every file a test?'),
    goal: t('src 里的每个文件，在 test 里都应该有对应的测试文件。找出没有的。', 'Every file in src should have a test file of the same name in test. Find those that have none.'),
    async play(scene) {
      const names = [...(await scene.use('list_files', { path: 'src' })).matchAll(/^src\/(\w+)\.js$/gm)].map(match => match[1]!);
      return verdict(await absent(scene, names.map(name => `test/${name}.test.js`)), t(`src 里有 ${names.length} 个文件，每个都有自己的测试文件。`, `There are ${names.length} files in src, and each has a test file of its own.`), t('有的文件没有测试。', 'Some files have no test.'));
    },
  };
}

async function absent(scene: Scene, files: string[]): Promise<string[]> {
  const found = await Promise.all(files.map(async file => await scene.read(file) !== null));
  return files.filter((_, index) => !found[index]);
}

const verdict = (missing: string[], good: string, bad: string): Hand => handIn(missing.length ? bad : good, { verdict: missing.length ? 'fail' : 'pass', failures: missing });
