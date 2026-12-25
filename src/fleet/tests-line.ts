/** What the checks of the project printed, in the same words wherever it is shown: to agents, in the report and in questions to the person. */
import { inline } from './prompt-text.js';
import { say } from './say.js';
import type { Language, TestRun } from './types.js';

/** "npm test: 58 of 58 passed". Empty when nothing is known, as in old logs. A command that printed no number of tests is only named. */
export const testsLine = (tests: readonly TestRun[] | undefined, language: Language): string => (tests ?? []).map(({ command, passed, total }) => {
  const name = inline(command, 200);
  if (passed === null || total === null) return say(language, `${name}：没有报出测试数`, `${name}: gave no number of tests`);
  return say(language, `${name}：${total} 项里通过 ${passed} 项`, `${name}: ${passed} of ${total} passed`);
}).join(say(language, '；', '; '));
