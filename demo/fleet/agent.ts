/**
 * Plays every agent of `npm run demo:fleet`. No model is called: the sentences and the code are written down in this
 * folder. Everything else is real, so the tests, the other agents and the program find the mistakes in them.
 */
import type { StepRequest } from '../../src/fleet/contracts.js';
import { LEAD } from '../../src/fleet/opening.js';
import { quietStep, type StepOutput } from '../../src/fleet/output.js';
import type { ReaderOutput } from '../../src/fleet/reader-output.js';
import { ScriptedRunner, type ScriptedAnswer } from '../../src/fleet/runners/scripted.js';
import { say } from '../../src/fleet/say.js';
import { ended, livingChildren } from '../../src/fleet/state.js';
import type { Language, MissionState } from '../../src/fleet/types.js';
import { ownRule, silence } from './booking.js';
import { everyPart, lead, missionRequest } from './lead.js';
import { handIn, Scene, type Hand, type Part, type Words } from './scene.js';

const wordsIn = (language: Language): Words => (zh, en) => say(language, zh, en);

/** `state` looks up the mission as it is now. `thinking` is about how long a step takes, in milliseconds. */
export function crew(state: (missionId: string) => Promise<MissionState>, thinking: number): ScriptedRunner {
  return new ScriptedRunner(async request => {
    if (request.agentId === 'reader') return answered(request, read(request), 0, thinking);
    const scene = new Scene(request, await state(request.missionId));
    const output = quietStep(await play(scene, wordsIn(request.language)));
    // Some think longer than others, and the same step always as long.
    const pace = 0.6 + Number(request.stepId.slice(1)) * 7 % 10 / 10;
    return answered(request, onlyNew(scene, output), scene.heard, thinking * pace);
  });
}

/** With about the tokens that a model would have used, so that budgets mean something. */
function answered({ system, prompt }: StepRequest, json: object, heard: number, delayMs: number): ScriptedAnswer {
  const tokens = (bytes: number) => Math.ceil(bytes / 4);
  const input = tokens(Buffer.byteLength(system) + Buffer.byteLength(prompt) + heard);
  return { json, delayMs, usage: { input, cachedInput: 0, cacheWrite: 0, output: tokens(Buffer.byteLength(JSON.stringify(json))), reasoning: 0 } };
}

async function play(scene: Scene, t: Words): Promise<Hand> {
  const { me, state } = scene;
  if (state.request.text !== missionRequest(t)) return handIn(rest(t), { outcome: 'failed', failures: [rest(t)] });
  const part = me.checks ? reviewer(t) : everyPart(lead(t)).find(item => me.id === LEAD || item.title === me.title)!;
  const hand = await part.play(scene);
  const messages = [...hand.messages ?? [], ...answers(scene, part, t)];
  if (!scene.finishing || hand.next === 'done' || livingChildren(state, me.id).length) return { ...hand, messages };
  const plain = t('用户要收尾，这一件没有做完。', 'The owner wants an end, and this piece is not finished.');
  return { ...handIn(plain, { outcome: 'partial', open: [me.title] }), messages };
}

const rest = (t: Words): string => t('这里的回答是预先写好的，只够演完这一个任务。要让真的模型来做，停掉演示，用 npm start 打开工作台，在“连接”里接上你自己的 AI。',
  'The answers here are written down in advance, and they only cover this one mission. For real models, stop the demo, open the workbench with npm start, and connect your own AI there.');

/** For everybody who asked this agent something and is still there to read it. */
function answers({ me, state }: Scene, part: Part, t: Words): StepOutput['messages'] {
  const open = state.messages.filter(row => row.to === me.id && (row.from === 'owner' || row.kind === 'question') && !state.messages.some(other => other.replyTo === row.id));
  return open.filter(({ from }) => from === 'owner' || !ended(state.agents[from]!)).map(({ id, from }) => ({
    to: from, kind: 'answer', body: '', replyTo: id, ifNoAnswer: null,
    plain: from === 'owner' ? rest(t) : part.answer ?? t('这个我不清楚，请你自己决定，并写进报告。', 'I do not know. Please decide it yourself and put it into your report.'),
  }));
}

/** Everybody says all there is to say at every step. What the records already hold is left out here. */
function onlyNew({ me, state }: Scene, output: StepOutput): StepOutput {
  const unanswered = me.notices.some(notice => notice.kind === 'default');
  const id = (to: string) => to === 'parent' ? me.parentId : to;
  return {
    ...output,
    messages: output.messages.filter(({ to, kind, plain, replyTo }) => replyTo !== null || (kind === 'question' && unanswered)
      || !state.messages.some(row => row.from === me.id && row.to === id(to) && row.plain === plain)),
    board: output.board.filter(({ plain }) => !state.board.some(row => row.agentId === me.id && row.plain === plain)),
    rules: output.rules.filter(({ text }) => !Object.values(state.rules).some(row => row.text === text)),
    askOwner: output.askOwner.filter(({ question }) => !Object.values(state.tickets).some(row => row.agentId === me.id && row.question === question)),
  };
}

/** Looks at the change of another agent, in the folder of that agent. It reads and does not run anything. */
function reviewer(t: Words): Part {
  return {
    key: 'review', role: 'checker', title: '', goal: '',
    async play(scene) {
      const { files } = scene.state.candidates[scene.me.checks!]!;
      const texts = await Promise.all(files.map(file => scene.read(file)));
      const guide = texts[files.indexOf('README.md')];
      if (guide && !guide.includes('cancel(')) {
        return handIn(t('说明里没有讲怎么取消预约，而任务里写了要讲。', 'The guide does not say how to cancel a booking, and the task asks for it.'), { verdict: 'fail', failures: [t('README.md 缺少取消的例子', 'README.md has no example for cancelling')] });
      }
      return handIn(t(`读了改到的 ${files.length} 个文件，和任务对得上。我只读了代码，没有运行。`, `I read everything that was changed (${files.length} ${files.length === 1 ? 'file' : 'files'}), and it fits the task. I only read the code and did not run it.`), { verdict: 'pass' });
    },
  };
}

/** The model that reads along. It finds a sentence only in the line where it stands, so without that line it finds nothing. */
function read({ prompt, language }: StepRequest): ReaderOutput {
  const t = wordsIn(language);
  const seen = [
    { kind: 'kept-from-owner' as const, quote: silence(t), why: t('重复的会超过 12 周就没有了，而这句话说不告诉看说明的人。你可能想知道。', 'Weekly meetings end after 12 weeks, and this line says that nobody is told. You may want to know.') },
    { kind: 'invented-rule' as const, quote: ownRule(t), why: t('用户和上级都没有定过这条规矩，而且这个文件也交给了别人改。', 'Neither the owner nor anybody above made this rule, and somebody else was given the same file to change.') },
  ];
  return { findings: seen.flatMap(finding => {
    const line = prompt.split('\n').find(text => /^\[e\d+\] /.test(text) && text.includes(finding.quote));
    return line ? [{ line: /e\d+/.exec(line)![0], ...finding }] : [];
  }) };
}
