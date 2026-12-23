// The agent of `npm run demo`. Its answers are written down here; everything it does with them is real: it reads
// and edits the files through the same tools as a model, and nobody tells it whether the tests pass.
import type { ProviderScript } from '../src/providers/scripted.js';
import type { ProviderEvent } from '../src/providers/types.js';

const FILE = 'src/booking.js';
const TESTS = 'test/booking.test.js';
const before = 'return a.from <= b.to && b.from <= a.to;';
/** Sounds right, and lets a meeting begin early and end inside another one. */
const wrong = 'return b.from >= a.from && b.from < a.to;';
const right = 'return a.from < b.to && b.from < a.to;';
const lastTest = "test('a meeting cannot begin before and end inside another'";
const newTest = "test('a meeting may start the minute the last one ends', () => assert.equal(accepted({ room: 'A', from: 11, to: 12 }), true));\n";

export const story = {
  zh: {
    project: '会议室预约（示例）',
    task: '上一场会 11 点结束，下一场 11 点开始，系统却说会议室被占了。修一下。',
    look: '我先看看预约的代码和现有的测试。',
    first: '改好了：上一场结束的那一刻，会议室就可以再订了。所有测试都通过。',
    second: '收据说得对。我上次没有跑测试：会议先开始、后结束在另一场里面的情况，被我放过去了。',
    done: '这次改对了，并且为“上一场刚结束就开始”补了一条测试。所有测试都通过。',
    rest: '这里的回答是预先写好的，我只会修这一个问题。要让真的模型来做，停掉演示，用 npm start 打开工作台，在“连接”里接上你自己的 AI。',
  },
  en: {
    project: 'Room booking (sample)',
    task: 'One meeting ends at 11, the next one starts at 11, and the system says the room is taken. Please fix it.',
    look: 'Let me look at the booking code and the tests first.',
    first: 'Fixed: a room can be booked again the moment the last meeting ends. All tests pass.',
    second: 'The receipt is right. I had not run the tests: a meeting that begins earlier and ends inside another one got through.',
    done: 'It is correct now, and there is a new test for a meeting that starts the minute the last one ends. All tests pass.',
    rest: 'My answers are written down in advance, and this is the only thing I can fix. For a real model, stop the demo, open the workbench with npm start, and connect your own AI there.',
  },
};
export type Language = keyof typeof story;

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});
const usage: ProviderEvent = { type: 'usage', input: 0, cachedInput: 0, output: 0 };

/** What it does depends on the file it finds, so it can be stopped, asked again and restarted at any point. */
export function sampleAgent(language: Language, thinking = 900): ProviderScript {
  const words = story[language];
  return async function* ({ input, priorInputs, signal }): AsyncGenerator<ProviderEvent> {
    const say = (text: string): ProviderEvent => ({ type: 'text', delta: text });
    const use = (...calls: [name: string, args: unknown][]): ProviderEvent[] => [
      ...calls.map(([name, args], index) => ({ type: 'tool_call' as const, callId: `${name}-${priorInputs.length}-${index}`, name, args })), usage, { type: 'end', reason: 'tool_calls' },
    ];
    await pause(thinking, signal);
    const answers = (input.toolResults ?? []).map(result => { try { return JSON.parse(result.text) as { text?: string; hash?: string }; } catch { return {}; } });
    if (!answers.length) {
      yield say(words.look);
      yield* use(['file_read', { path: FILE }], ['file_read', { path: TESTS }]);
      return;
    }
    const [code, tests] = answers;
    if (code?.text?.includes(before)) {
      yield* use(['file_edit', { path: FILE, expectedHash: code.hash, edits: [{ oldText: before, newText: wrong }] }]);
    } else if (code?.text?.includes(wrong) && tests?.text) {
      yield say(words.second);
      yield* use(
        ['file_edit', { path: FILE, expectedHash: code.hash, edits: [{ oldText: wrong, newText: right }] }],
        ['file_edit', { path: TESTS, expectedHash: tests.hash, edits: [{ oldText: lastTest, newText: newTest + lastTest }] }],
      );
    } else {
      yield say(code?.text ? words.rest : answers.length > 1 ? words.done : words.first);
      yield usage;
      yield { type: 'end', reason: 'stop' };
    }
  };
}
