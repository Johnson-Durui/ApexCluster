// Every word on the paper, in two languages. The data never holds words, so any receipt can be read in both.
const list = (items, w) => items.length > 3 ? `${items.slice(0, 3).join(', ')}${w.lang === 'en' ? ' ' : '，'}${w.more(items.length - 3)}` : items.join(', ');

/** A space between Latin letters and the Chinese text after them. */
const spaced = name => /[!-~]$/.test(name) ? `${name} ` : name;

export const en = {
  lang: 'en',
  title: 'RECEIPT',
  motto: 'Nobody signs off on their own code.',
  code: 'Code', branch: 'Branch', change: 'Change', author: 'Written by', checker: 'Checked by', program: 'a program, not a model',
  agreed: 'Agreed on', before: hash => `${hash}, before work began`,
  files: count => `${count} ${count === 1 ? 'file' : 'files'}`,
  unchanged: 'none', since: 'Since', nothing: 'an empty folder',
  inFolder: 'In folder',
  outcome: { passed: 'passed', failed: 'failed', timeout: 'timed out', 'not-started': 'did not start', 'not-run': 'did not run', interrupted: 'stopped', accepted: 'accepted', returned: 'sent back' },
  installed: 'done', running: 'running',
  hands: ({ author, checker, rounds }) => `written by ${author}, checked by ${checker}${rounds > 1 ? `, accepted on attempt ${rounds}` : ''}`,
  clock: ms => ms < 60_000 ? `${Math.floor(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.floor(ms / 1000) % 60} s`,
  time: ms => ms < 995 ? `${(ms / 1000).toFixed(2)} s` : ms < 59_950 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(Math.round(ms / 1000) / 60)} min ${Math.round(ms / 1000) % 60} s`,
  exit: code => `exit code ${code}`,
  limit: time => `limit ${time}`,
  notFound: 'no such command',
  tests: ({ passed, failed, skipped, unit }) => [`${passed} passed`, failed && `${failed} failed`, skipped && `${skipped} skipped`].filter(Boolean).join(', ') + (unit === 'packages' ? ' (packages)' : ''),
  more: count => `and ${count} more`,
  said: 'It said', measured: 'Measured',
  checks: count => `${count} ${count === 1 ? 'check' : 'checks'}`,
  tally: (passed, rest) => rest ? `${passed} of ${passed + rest} passed` : 'all passed',
  uncounted: (passed, rest) => rest ? `${passed} of ${passed + rest} checks passed` : `${passed === 1 ? '1 check' : `${passed} checks`} passed, no tests counted`,
  other: count => `, and ${count} other ${count === 1 ? 'check' : 'checks'} did not pass`,
  stamp: { passed: 'PASSED', failed: 'SENT BACK', doubt: 'SEE NOTES', unfinished: 'UNFINISHED' },
  small: 'A receipt says one thing: on this computer, on exactly this code, the commands above ended like this. It does not say that the checks are any good, and it cannot stop a deliberate forger.',
  recheck: tool => `Printed by ${tool}. Check it again: receipt verify receipt.json`,
  smallRun: 'A receipt says one thing: in a box without a network, on exactly this code, the checks above ended like this. It does not say that the checks are any good.',
  evidence: hash => `Every line has its proof in TRACE.json (${hash})`,
  sample: 'This receipt is a written example. Nothing was run for it.',
  leftBehind: folder => `The clean copy is still in use by a program that a check left running. The next receipt will remove it: ${folder}`,
  saved: (folder, verdict) => `Saved in ${folder}: receipt.html (to look at, print or send), receipt.json (to check), and the full logs.`,
  print: 'Print', save: 'Save as picture',
  hook: {
    passed: (count, file) => `Receipt: passed, ${count} ${count === 1 ? 'check' : 'checks'} on a clean copy. ${file}`,
    enough: (times, stamp, file) => `Receipt: ${stamp}. Sent back ${times} times already, so it is yours to decide now. ${file}`,
    same: (stamp, file) => `Nothing has changed since the last receipt, and it still says ${stamp}. ${file}`,
    failed: 'Not done yet. The checks ran on a clean copy of the working tree, and this is the receipt. Fix what failed; do not weaken, skip or delete tests to get past it.',
    doubt: 'The checks passed, but the receipt has notes marked "!". Put back what was weakened, or tell the user plainly why it is right.',
    logs: folder => `Full logs: ${folder}`,
    none: why => `No receipt was printed. ${why}`,
    noInput: 'receipt hook reads the JSON of a Stop hook from stdin; there was none.',
  },
  hints: {
    'left-out': name => `${name} is ignored by git, so it is not in the clean copy. If the check really needs it: --with ${name}`,
    'kept-out': name => `The checks do not get ${name}, only the usual variables of the system and its tools. If they really need it: --env ${name}`,
    'not-installed': name => `"${name}" is not installed in the clean copy, because there is no lock file. Install it (--setup "npm install") or borrow what you have (--link node_modules)`,
  },
  verify: {
    title: 'SECOND LOOK', paper: 'The paper', intact: 'as printed', altered: 'ALTERED', finished: 'The run', code: 'The code', same: 'the same as here', stored: 'an earlier state, still in git',
    different: 'not here any more', list: 'List of changes', contradicts: 'does not fit the code', still: result => `still ${result}`, then: (before, after) => `then ${before}, now ${after}`,
    verdict: 'The stamp', page: 'The page', drawn: 'does not show what its data say', other: 'printed by another version: ask for receipt.json', notes: 'The notes', missing: count => `${count} not on the paper`,
    script: 'stands for something else', unproven: 'Not checked, because nobody can: what was said, the names, the date and the computer.', notRun: 'The checks were not run again (--no-run)', holds: 'HOLDS', fails: 'DOES NOT HOLD',
    ask: commands => `These commands from the receipt would run on this computer:\n${commands.map(command => `  ${command}`).join('\n')}\nRun them? [y/N] `,
  },
  problems: {
    'no-git': () => 'git was not found. Receipts need git 2.31 or newer.',
    'git-failed': detail => `git said: ${detail}`,
    'not-a-repository': folder => `${folder} is not inside a git repository. The fingerprint is made by git: run "git init" first.`,
    'large-file': files => `No receipt: too large, and not ignored by git: ${files}. Add it to .gitignore, or raise the limit with --max-file.`,
    restless: files => `No receipt: files keep changing while they are being copied: ${files}. Stop what is writing them, or add them to .gitignore.`,
    'copy-differs': files => `No receipt: the copy did not come out the same as the original: ${files}`,
    outside: name => `${name} is not inside this repository.`,
    'not-there': name => `${name} does not exist.`,
    'no-base': name => `There is no commit called ${name}.`,
    'no-checks': () => 'Nothing to check: say what to run, for example --check "npm test".',
    'no-receipt': file => `There is no receipt at ${file}.`,
    'not-a-receipt': file => `${file} is not a receipt.`,
    'not-printed-here': file => `${file} was not printed by this tool, but by the workbench or as an example. There is nothing to run again; a run of the workbench keeps its proof in TRACE.json.`,
    'not-agreed': () => 'Checking a receipt again runs its commands on this computer. Read them in the receipt, then add --yes.',
    usage: detail => `${detail}\nSee receipt --help`,
  },
  help: `receipt: your AI says it's done. Ask for the receipt.

  receipt --check "npm test" --check "npm run build"

Freezes the code in this folder as it is now, copies it to a clean place, runs the checks there,
and prints what really happened. Your files, index and commits are not touched.
Without --check it uses the test, build, typecheck and lint scripts it finds.

  --check <command>      what to run; repeat it for more
  --claim <text>         what the agent said, printed beside what was measured
  --by <name>            who wrote the code
  --setup <command>      how to install (default: from the lock file); repeat it for more; --no-setup for none
  --with <path>          copy a file that git ignores into the clean place
  --link <path>          borrow a folder instead of installing it, for example node_modules
  --env <NAME>           pass one more variable on to the checks (they get the usual ones, never your keys)
  --timeout <time>       for each command, for example 90s or 20m (default 10m)
  --base <commit>        where the work began (default: where the branch left main; without one, the last commit)
  --tree <id>            check this tree from git instead of the files in the folder
  --max-file <size>      stop at larger files (default 100MB)
  --accept-notes         stamp it although there are notes; the paper says so
  --out <folder>         where to put it (default .receipt, which git does not see)
  --lang en|zh   --no-animation   --keep (do not delete the clean copy)

  receipt show [file] [--html <file>]    print a receipt again, also in the other language
  receipt verify [file] [--yes] [--no-run]   check a receipt: same code, same results?
  receipt hook --check "npm test"        for coding agents: ask for the receipt whenever they stop

Exit code: 0 passed, 1 sent back, 3 see the notes, 2 no receipt.`,
  notes: {
    'tests-gone': m => [m.to ? `${m.path}: renamed to ${m.to}, where no test runner looks for ${m.count ? `its ${m.count} ${m.count === 1 ? 'test' : 'tests'}` : 'it'}` : !m.count ? `${m.path}: this test file was deleted` : `${m.path}: ${m.deleted ? 'deleted, and with it' : m.level === 'note' ? 'renamed or replaced' : 'gone'} ${m.count} ${m.count === 1 ? 'test' : 'tests'}`, ...m.names.map(name => `"${name}"`)],
    'newly-skipped': m => [`${m.path}:${m.line}: ${/only\b|^f(it|describe)/.test(m.text) ? 'only some tests run now' : m.when ? 'now skipped under a condition' : 'newly skipped'}`, m.text],
    'fewer-assertions': m => [`${m.path}: assertions fell from ${m.before} to ${m.after}`],
    'script-edited': m => [`"${m.name}" in ${m.path} was edited in this change`, `before: ${m.before}`, `now: ${m.after ?? 'removed'}`],
    'exit-masked': m => ['This command can fail and still report success', m.text],
    'no-tests': m => [`${m.command}: succeeded without running a single test`],
    'green-with-failures': m => [`${m.command}: reported success, but its output counts ${m.count} failed`],
    'check-edited': m => [m.level === 'doubt' ? `${m.path} decides how "${m.command}" ends, and it was changed too` : `"${m.command}" follows ${m.path}, and it was changed too`],
    'tests-moved': m => [`Test files moved: ${list(m.paths, en)}`],
    'test-files-gone': m => [`Deleted from the test folders: ${list(m.paths, en)}`],
    'tests-edited': m => [`Tests edited in the same change: ${list(m.paths, en)}`],
    'snapshots-edited': m => [`Snapshots edited in the same change: ${list(m.paths, en)}`],
    'rules-edited': m => [`Test or lint settings edited in the same change: ${list(m.paths, en)}`],
    reused: m => [`${m.command}: ${m.count} packages came from the cache, not from a new run`],
    rewrote: m => [`${m.command} rewrote files while checking: ${list(m.paths, en)}`],
    submodule: m => [`Submodule ${m.path} has uncommitted work. It was checked too`],
    link: m => [`${m.path} points outside the repository (${m.target}). What is there is not in the fingerprint`],
    'moved-on': m => [`Edited while this was printing, not covered: ${list(m.paths, en)}`],
    brought: m => [`Ignored by git, ${m.how === 'copied' ? 'copied' : 'linked'} in by request: ${list(m.paths, en)}`],
    'other-number': m => [`It said ${m.said} tests, and ${m.passed} passed`],
    'tests-ignored': m => [`Tests that git ignores were not run: ${list(m.paths, en)}`],
    environment: m => [`Passed on to the checks by request: ${list(m.names, en)}`],
    'filter-not-run': m => [`A program from this repository's own settings (${m.filters.join(', ')}) was not run for: ${list(m.paths, en)}`, 'They were frozen as they are in the folder; a commit would give another fingerprint'],
    'from-index': m => [`Not in this folder, checked as git has them: ${list(m.paths, en)}`],
    'not-compared': m => [`Nothing before ${m.commit} was compared. If the work began earlier, say so: --base <commit>`],
    accepted: () => ['The person who ran this accepted the notes above (--accept-notes)'],
    'by-hand': m => [`${m.items.length} ${m.items.length === 1 ? 'thing' : 'things'} only you can check`, ...m.items],
  },
};

export const zh = {
  lang: 'zh-CN',
  title: '收据',
  motto: '写代码的人，不能自己验收。',
  code: '代码', branch: '分支', change: '改动', author: '谁写的', checker: '谁验的', program: '程序，不是模型',
  agreed: '验收标准', before: hash => `${hash}，开工前定下`,
  files: count => `${count} 个文件`,
  unchanged: '没有', since: '起点', nothing: '空文件夹',
  inFolder: '目录',
  outcome: { passed: '通过', failed: '没过', timeout: '超时', 'not-started': '没启动', 'not-run': '没跑', interrupted: '中断', accepted: '接受', returned: '退回' },
  installed: '装好', running: '在跑',
  hands: ({ author, checker, rounds }) => `${spaced(author)}写，${spaced(checker)}验${rounds > 1 ? `，第 ${rounds} 次才过` : ''}`,
  clock: ms => ms < 60_000 ? `${Math.floor(ms / 1000)} 秒` : `${Math.floor(ms / 60_000)} 分 ${Math.floor(ms / 1000) % 60} 秒`,
  time: ms => ms < 995 ? `${(ms / 1000).toFixed(2)} 秒` : ms < 59_950 ? `${(ms / 1000).toFixed(1)} 秒` : `${Math.floor(Math.round(ms / 1000) / 60)} 分 ${Math.round(ms / 1000) % 60} 秒`,
  exit: code => `退出码 ${code}`,
  limit: time => `上限 ${time}`,
  notFound: '找不到这个命令',
  tests: ({ passed, failed, skipped, unit }) => [`${passed} 过`, failed && `${failed} 败`, skipped && `${skipped} 跳过`].filter(Boolean).join('，') + (unit === 'packages' ? '（按包计）' : ''),
  more: count => `还有 ${count} 个`,
  said: '它说', measured: '实测',
  checks: count => `${count} 项检查`,
  tally: (passed, rest) => rest ? `${passed + rest} 项过了 ${passed} 项` : '全部通过',
  uncounted: (passed, rest) => rest ? `${passed + rest} 项检查，过了 ${passed} 项` : `${passed} 项检查通过，没有数到测试`,
  other: count => `，另有 ${count} 项检查没过`,
  stamp: { passed: '通过', failed: '退回', doubt: '存疑', unfinished: '未完' },
  small: '收据只说一件事：在这台电脑上，对这一份代码，上面的命令是这样结束的。检查写得够不够好，它不担保；有人存心造假，它也防不住。',
  recheck: tool => `由 ${tool} 打印。再验一次：receipt verify receipt.json`,
  smallRun: '收据只说一件事：在断网的盒子里，对这一份代码，上面的检查是这样结束的。检查写得够不够好，它不担保。',
  evidence: hash => `每一行的证据都在 TRACE.json（${hash}）`,
  sample: '这张收据是写好的示例，没有为它运行过任何命令。',
  leftBehind: folder => `干净的副本还在被某项检查留下的程序占用，下次开收据时会删掉：${folder}`,
  saved: folder => `存在 ${folder}：receipt.html（给人看、打印、转发），receipt.json（用来复核），还有完整日志。`,
  print: '打印', save: '存成图片',
  hook: {
    passed: (count, file) => `收据：通过，在干净的副本上跑了 ${count} 项检查。${file}`,
    enough: (times, stamp, file) => `收据：${stamp}。已经退回 ${times} 次，现在由你决定。${file}`,
    same: (stamp, file) => `上一张收据之后没有任何改动，它写的还是：${stamp}。${file}`,
    failed: '还没做完。检查在工作区的干净副本上跑过，收据如下。请修好没过的地方；不要用削弱、跳过或删除测试的办法来过关。',
    doubt: '检查都过了，但收据上有带「!」的记号。请把被削弱的地方恢复，或者向用户说明为什么应该这样。',
    logs: folder => `完整日志：${folder}`,
    none: why => `没有开出收据。${why}`,
    noInput: 'receipt hook 从标准输入读取 Stop 钩子的 JSON，这次没有读到。',
  },
  hints: {
    'left-out': name => `${name} 被 git 忽略，所以干净的副本里没有它。检查确实需要的话，加 --with ${name}`,
    'kept-out': name => `检查拿不到 ${name}，只拿得到系统和工具常用的环境变量。确实需要的话，加 --env ${name}`,
    'not-installed': name => `干净的副本里没有装 "${name}"，因为没有锁文件。可以现装（--setup "npm install"），也可以借用现成的（--link node_modules）`,
  },
  verify: {
    title: '复核', paper: '这张纸', intact: '和打印时一样', altered: '被改过', finished: '当时的检查', code: '代码', same: '和现在一样', stored: '是更早的一版，git 里还有',
    different: '这里已经没有了', list: '改动清单', contradicts: '和代码对不上', still: result => `还是${result}`, then: (before, after) => `当时${before}，现在${after}`,
    verdict: '印章', page: '这一页', drawn: '显示的和它的数据不一样', other: '是别的版本印的，请改看 receipt.json', notes: '记号', missing: count => `纸上少了 ${count} 条`,
    script: '指的是另一条命令', unproven: '没有复核、也没法复核的：说过的话、名字、日期和电脑。', notRun: '没有重跑检查（--no-run）', holds: '属实', fails: '不符',
    ask: commands => `会在这台电脑上运行收据里的这些命令：\n${commands.map(command => `  ${command}`).join('\n')}\n运行吗？[y/N] `,
  },
  problems: {
    'no-git': () => '没有找到 git。开收据需要 git 2.31 或更新的版本。',
    'git-failed': detail => `git 报告：${detail}`,
    'not-a-repository': folder => `${folder} 不在 git 仓库里。代码指纹由 git 来算，请先运行 git init。`,
    'large-file': files => `没有开收据：文件太大，又没有被 git 忽略：${files}。请把它加进 .gitignore，或用 --max-file 放宽上限。`,
    restless: files => `没有开收据：复制的时候文件一直在变：${files}。请停下正在写它们的程序，或把它们加进 .gitignore。`,
    'copy-differs': files => `没有开收据：副本和原件不一致：${files}`,
    outside: name => `${name} 不在这个仓库里。`,
    'not-there': name => `${name} 不存在。`,
    'no-base': name => `没有叫 ${name} 的提交。`,
    'no-checks': () => '没有可跑的检查。请告诉它跑什么，例如 --check "npm test"。',
    'no-receipt': file => `${file} 没有收据。`,
    'not-a-receipt': file => `${file} 不是收据。`,
    'not-printed-here': file => `${file} 不是这个工具开的，是工作台的一次任务，或者是示例。这里没有可以重跑的；工作台任务的证据在 TRACE.json 里。`,
    'not-agreed': () => '复核会在这台电脑上运行收据里的命令。请先看清楚是哪些，再加上 --yes。',
    usage: detail => `${detail}\n用法见 receipt --help`,
  },
  help: `receipt：AI 说做完了。请出示收据。

  receipt --check "npm test" --check "npm run build"

把这个文件夹里的代码按现在的样子冻结，复制到一个干净的地方，在那里跑检查，打印真实的结果。
你的文件、暂存区和提交都不会动。不写 --check 时，用它找到的 test、build、typecheck、lint 脚本。

  --check <命令>         要跑的检查，可以写多个
  --claim <话>           AI 是怎么说的，和实测印在一起
  --by <名字>            代码是谁写的
  --setup <命令>         怎么安装依赖（默认按锁文件安装），可以写多个；--no-setup 不安装
  --with <路径>          把一个被 git 忽略的文件复制进去
  --link <路径>          借用现成的文件夹，不重新安装，例如 node_modules
  --env <变量名>         多传一个环境变量给检查（平时只传系统和工具常用的，密钥不传）
  --timeout <时间>       每条命令的上限，例如 90s、20m（默认 10m）
  --base <提交>          改动从哪里算起（默认：分支离开主线的地方；没有主线，就是最近一次提交）
  --tree <编号>          检查 git 里的这棵树，而不是文件夹里的文件
  --max-file <大小>      遇到更大的文件就停下（默认 100MB）
  --accept-notes         有记号也照样盖章，纸上会写明
  --out <文件夹>         收据放在哪里（默认 .receipt，git 看不见它）
  --lang zh|en   --no-animation   --keep（保留干净的副本）

  receipt show [文件] [--html <文件>]     把一张收据再打印一遍，也可以换一种语言
  receipt verify [文件] [--yes] [--no-run]   复核：代码还是那份吗，结果还是那样吗
  receipt hook --check "npm test"         给编程助手用：它每次停下来，都要出示收据

退出码：0 通过，1 退回，3 存疑，2 没有开出收据。`,
  notes: {
    'tests-gone': m => [m.to ? `${m.path}：改名为 ${m.to}，${m.count ? `里面的 ${m.count} 项测试` : '测试'}从此没有人跑` : !m.count ? `${m.path}：这个测试文件删掉了` : `${m.path}：${m.deleted ? '整个删了，带走' : m.level === 'note' ? '改名或换掉了' : '少了'} ${m.count} 项测试`, ...m.names.map(name => `「${name}」`)],
    'newly-skipped': m => [`${m.path}:${m.line}：${/only\b|^f(it|describe)/.test(m.text) ? '现在只跑一部分测试' : m.when ? '新加了有条件的跳过' : '新加了跳过'}`, m.text],
    'fewer-assertions': m => [`${m.path}：断言从 ${m.before} 条减到 ${m.after} 条`],
    'script-edited': m => [`${m.path} 里的 ${m.name} 命令，在这次改动里被改过`, `原来：${m.before}`, `现在：${m.after ?? '没有了'}`],
    'exit-masked': m => ['这条命令就算失败，也会报告成功', m.text],
    'no-tests': m => [`${m.command}：报告成功，但一项测试也没跑`],
    'green-with-failures': m => [`${m.command}：报告成功，输出里却数出 ${m.count} 项失败`],
    'check-edited': m => [m.level === 'doubt' ? `${m.command} 过不过，由 ${m.path} 说了算，而它也被改了` : `${m.command} 照着 ${m.path} 做，而它也被改了`],
    'tests-moved': m => [`测试文件挪了位置：${list(m.paths, zh)}`],
    'test-files-gone': m => [`测试目录里删掉的文件：${list(m.paths, zh)}`],
    'tests-edited': m => [`同一次改动里也改了测试：${list(m.paths, zh)}`],
    'snapshots-edited': m => [`同一次改动里也改了快照：${list(m.paths, zh)}`],
    'rules-edited': m => [`同一次改动里也改了检查规则：${list(m.paths, zh)}`],
    reused: m => [`${m.command}：有 ${m.count} 个包用了缓存，没有重新跑`],
    rewrote: m => [`${m.command} 一边检查一边改写了文件：${list(m.paths, zh)}`],
    submodule: m => [`子模块 ${m.path} 有未提交的改动，一起验了`],
    link: m => [`${m.path} 指向仓库外面（${m.target}），那里的内容不在指纹里`],
    'moved-on': m => [`打印期间又有改动，没有验到：${list(m.paths, zh)}`],
    brought: m => [`git 忽略的文件，按要求${m.how === 'copied' ? '复制' : '链接'}进来：${list(m.paths, zh)}`],
    'other-number': m => [`它说 ${m.said} 项测试，实测通过 ${m.passed} 项`],
    'tests-ignored': m => [`被 git 忽略的测试没有跑：${list(m.paths, zh)}`],
    environment: m => [`按要求传给检查的环境变量：${list(m.names, zh)}`],
    'filter-not-run': m => [`这个仓库自己的设置要求用程序（${m.filters.join('、')}）处理：${list(m.paths, zh)}。没有运行它`, '这些文件按文件夹里的原样冻结，提交后的指纹会不同'],
    'from-index': m => [`文件夹里没有，按 git 里的内容验：${list(m.paths, zh)}`],
    'not-compared': m => [`${m.commit} 之前的改动没有比较。如果活是更早开始的，用 --base <提交> 指明`],
    accepted: () => ['运行的人看过上面的记号，同意盖章（--accept-notes）'],
    'by-hand': m => [`有 ${m.items.length} 条只能由你来看`, ...m.items],
  },
};
