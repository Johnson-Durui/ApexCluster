import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DEDUP_WINDOW_MS,
  DEFAULT_SMALL_MODEL,
  defaultSmallModelGuardConfig,
  parseSmallModelGuardConfig,
  pickFastestEffort,
  selectSmallModelSpec,
  smallModelGuardConfigFromEnv,
  smallModelGuardConfigSchema,
} from '../src/chat/small-model-config.js';
import {
  SmallModelGuard,
  computeQuestionSimilarity,
  evaluateDuplicateQuestion,
  evaluateSubtaskDuplicate,
  evaluateTrivialTopic,
  inspectIncomingTurn,
  normalizeQuestionText,
} from '../src/chat/small-model-guard.js';
import { loadModelRegistry } from '../src/providers/registry.js';
import { ScriptedProvider } from '../src/providers/scripted.js';
import type { ModelSpec, ProviderEvent } from '../src/providers/types.js';

const registry = loadModelRegistry('config');
const lunaSpec = registry.get('gpt-6-luna')!;
const haikuSpec = registry.get('claude-haiku-5-5')!;
const flashSpec = registry.get('deepseek-flash')!;

function textReply(text: string): ProviderEvent[] {
  return [
    { type: 'text', delta: text },
    { type: 'usage', input: 48, cachedInput: 0, output: 24 },
    { type: 'end', reason: 'stop' },
  ];
}

function makeScriptedProvider(
  responder: (prompt: string, system: string) => string,
  protocol: ModelSpec['protocol'] = 'openai-responses',
) {
  let calls = 0;
  const provider = new ScriptedProvider(turn => {
    calls += 1;
    return textReply(responder(turn.input.text ?? '', turn.init.system));
  }, protocol);
  return { provider, getCalls: () => calls };
}

test('smallModelGuardConfigSchema applies defaults, supports small-model candidates, and validates bounds', () => {
  const defaults = defaultSmallModelGuardConfig();
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.model, DEFAULT_SMALL_MODEL);
  assert.equal(defaults.dedupEnabled, true);
  assert.equal(defaults.dedupThreshold, 0.82);
  assert.equal(defaults.dedupWindowMs, DEFAULT_DEDUP_WINDOW_MS);
  assert.equal(defaults.dedupCheckSubtasks, true);
  assert.equal(defaults.trivialFastPathEnabled, true);
  assert.equal(defaults.maxTrivialChars, 120);
  assert.equal(defaults.useLlmWhenAvailable, true);
  assert.equal(defaults.heuristicFallback, true);

  for (const model of ['gpt-6-luna', 'claude-haiku-5-5', 'deepseek-flash', 'muse-ember-1.0', 'local/qwen-mini']) {
    assert.equal(parseSmallModelGuardConfig({ model }).model, model);
  }
  assert.throws(() => smallModelGuardConfigSchema.parse({ dedupThreshold: 0.4 }));
  assert.throws(() => smallModelGuardConfigSchema.parse({ dedupThreshold: 1.1 }));
  assert.throws(() => smallModelGuardConfigSchema.parse({ model: '../bad-model' }));
  assert.throws(() => smallModelGuardConfigSchema.parse({ unknownKey: true }));

  assert.equal(selectSmallModelSpec(registry, 'claude-haiku-5-5')?.id, 'claude-haiku-5-5');
  assert.equal(selectSmallModelSpec(registry, 'nonexistent-small-model')?.id, 'gpt-6-luna');
  if (registry.has('muse-ember-1.0')) {
    assert.equal(selectSmallModelSpec(registry, 'muse-ember-1.0')?.id, 'muse-ember-1.0');
  }
  assert.equal(pickFastestEffort(lunaSpec), 'none');
  assert.equal(pickFastestEffort(flashSpec), 'none');
  assert.equal(pickFastestEffort(haikuSpec), 'low');
});

test('computeQuestionSimilarity handles CJK and English normalization, near-duplicates, and distinct topics', () => {
  assert.equal(normalizeQuestionText('请问帮我写一个快速排序！'), normalizeQuestionText('帮我写一个快速排序'));
  assert.equal(computeQuestionSimilarity('帮我写一个快速排序！', '请问帮我写一个快速排序'), 1);
  assert.equal(computeQuestionSimilarity('What is React?', '  please, what is react?! '), 1);

  assert.ok(computeQuestionSimilarity('帮我写一个快速排序算法', '请写一个快速排序算法代码') >= 0.82);
  assert.ok(computeQuestionSimilarity('调研前端状态管理方案对比', '前端状态管理方案对比调研') >= 0.82);
  assert.ok(computeQuestionSimilarity('How do I fix a CORS error in Express?', 'How to fix CORS error in Express') >= 0.82);

  assert.ok(computeQuestionSimilarity('帮我写一个快速排序', '帮我写一个归并排序') < 0.75);
  assert.ok(computeQuestionSimilarity('Write a REST API in Go', 'Write a REST API in Rust') < 0.75);
  assert.ok(computeQuestionSimilarity('设计一个咖啡店官网', '写一篇量子计算论文') < 0.25);
});

test('evaluateDuplicateQuestion cancels exact CN & EN duplicates immediately without invoking provider', async () => {
  const { provider, getCalls } = makeScriptedProvider(() => {
    throw new Error('provider should not be called for exact match');
  });
  const now = 1_700_000_000_000;

  const cn = await evaluateDuplicateQuestion({
    text: '请问，帮我分析一下这个项目的目录结构！',
    candidates: [{ id: 'm1', text: '帮我分析这个项目的目录结构', status: 'running', createdAt: now - 5_000 }],
    provider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(cn.isDuplicate, true);
  assert.equal(cn.action, 'cancel');
  assert.equal(cn.decidedBy, 'exact');
  assert.equal(cn.similarity, 1);
  assert.equal(cn.matchedId, 'm1');

  const en = await evaluateDuplicateQuestion({
    text: 'Please explain how HTTP/2 works, thanks!',
    candidates: [{ id: 'm2', text: 'Explain how HTTP/2 works?', status: 'queued', createdAt: now - 10_000 }],
    provider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(en.isDuplicate, true);
  assert.equal(en.action, 'cancel');
  assert.equal(en.decidedBy, 'exact');
  assert.equal(en.matchedId, 'm2');
  assert.equal(getCalls(), 0);
});

test('evaluateDuplicateQuestion catches CN & EN paraphrases via ScriptedProvider small model and respects non-duplicates', async () => {
  const now = 1_700_000_000_000;
  const { provider, getCalls } = makeScriptedProvider(prompt => {
    const parsed = JSON.parse(prompt) as { incoming: string; candidates: Array<{ id: string; text: string }> };
    if (parsed.incoming.includes('快排')) {
      return '```json\n{"duplicate":true,"matchedId":"q-cn","similarity":0.93,"reason":"Same quicksort coding request"}\n```';
    }
    if (parsed.incoming.includes('Explain React')) {
      return JSON.stringify({ duplicate: true, matchedId: 'q-en', similarity: 0.91, reason: 'Semantic paraphrase of React question' });
    }
    return JSON.stringify({ duplicate: false, matchedId: null, similarity: 0.42, reason: 'Different sorting algorithm' });
  });

  const cnParaphrase = await evaluateDuplicateQuestion({
    text: '用代码实现一下快排算法',
    candidates: [{ id: 'q-cn', text: '帮我写一个快速排序', status: 'running', createdAt: now - 15_000 }],
    provider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(cnParaphrase.isDuplicate, true);
  assert.equal(cnParaphrase.action, 'cancel');
  assert.equal(cnParaphrase.decidedBy, 'small-model');
  assert.equal(cnParaphrase.matchedId, 'q-cn');
  assert.equal(cnParaphrase.modelUsed, 'gpt-6-luna');

  const enParaphrase = await evaluateDuplicateQuestion({
    text: 'Explain React to me',
    candidates: [{ id: 'q-en', text: 'What is React?', status: 'completed', createdAt: now - 30_000 }],
    provider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(enParaphrase.isDuplicate, true);
  assert.equal(enParaphrase.action, 'cancel');
  assert.equal(enParaphrase.decidedBy, 'small-model');
  assert.equal(enParaphrase.matchedId, 'q-en');

  const distinct = await evaluateDuplicateQuestion({
    text: '帮我写一个归并排序',
    candidates: [{ id: 'q-cn', text: '帮我写一个快速排序', status: 'running', createdAt: now - 15_000 }],
    provider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(distinct.isDuplicate, false);
  assert.equal(distinct.action, 'allow');
  assert.equal(distinct.decidedBy, 'small-model');
  assert.equal(getCalls(), 3);
});

test('evaluateDuplicateQuestion heuristic mode handles high similarity, dedupWindowMs expiry, failed/cancelled retries, and LLM errors', async () => {
  const now = 1_700_000_000_000;

  const heuristicCancel = await evaluateDuplicateQuestion({
    text: '请写一个快速排序算法代码',
    candidates: [{ id: 'c1', text: '帮我写一个快速排序算法', status: 'running', createdAt: now - 60_000 }],
    now,
  });
  assert.equal(heuristicCancel.isDuplicate, true);
  assert.equal(heuristicCancel.action, 'cancel');
  assert.equal(heuristicCancel.decidedBy, 'heuristic');
  assert.equal(heuristicCancel.matchedId, 'c1');

  const expired = await evaluateDuplicateQuestion({
    text: '帮我写一个快速排序算法',
    candidates: [{ id: 'c-old', text: '帮我写一个快速排序算法', status: 'completed', createdAt: now - 11 * 60_000 }],
    now,
  });
  assert.equal(expired.isDuplicate, false);
  assert.equal(expired.action, 'allow');

  const retryAfterFailed = await evaluateDuplicateQuestion({
    text: '帮我写一个快速排序算法',
    candidates: [
      { id: 'c-fail', text: '帮我写一个快速排序算法', status: 'failed', createdAt: now - 5_000 },
      { id: 'c-cancel', text: '帮我写一个快速排序算法', status: 'cancelled', createdAt: now - 3_000 },
    ],
    now,
  });
  assert.equal(retryAfterFailed.isDuplicate, false);
  assert.equal(retryAfterFailed.action, 'allow');

  const failingProvider = new ScriptedProvider(() => {
    throw new Error('simulated transport outage');
  });
  const fallbackDecision = await evaluateDuplicateQuestion({
    text: '请写一个快速排序算法代码',
    candidates: [{ id: 'c1', text: '帮我写一个快速排序算法', status: 'running', createdAt: now - 5_000 }],
    provider: failingProvider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(fallbackDecision.isDuplicate, true);
  assert.equal(fallbackDecision.action, 'cancel');
  assert.equal(fallbackDecision.decidedBy, 'heuristic');

  const noFallbackDecision = await evaluateDuplicateQuestion({
    text: '请写一个快速排序算法代码',
    candidates: [{ id: 'c1', text: '帮我写一个快速排序算法', status: 'running', createdAt: now - 5_000 }],
    provider: failingProvider,
    modelSpec: lunaSpec,
    config: { heuristicFallback: false },
    now,
  });
  assert.equal(noFallbackDecision.isDuplicate, false);
  assert.equal(noFallbackDecision.action, 'allow');
});

test('evaluateSubtaskDuplicate auto-cancels redundant subtask goals while respecting mode, role, and config toggles', async () => {
  const now = 1_700_000_000_000;
  const existingSubtasks = [
    { id: 't1', goal: '检查 src/chat/http.ts 的路由权限边界', status: 'running', role: 'sol', mode: 'read' as const, createdAt: now - 10_000 },
    { id: 't2', goal: '修改登录表单校验逻辑', status: 'running', role: 'astra', mode: 'edit' as const, createdAt: now - 10_000 },
  ];

  const dupRead = await evaluateSubtaskDuplicate({
    goal: '请检查一下 src/chat/http.ts 的路由权限边界',
    role: 'grok',
    mode: 'read',
    existingSubtasks,
    now,
  });
  assert.equal(dupRead.isDuplicate, true);
  assert.equal(dupRead.action, 'cancel');
  assert.equal(dupRead.matchedId, 't1');

  const verifyAfterEdit = await evaluateSubtaskDuplicate({
    goal: '修改登录表单校验逻辑',
    role: 'claude',
    mode: 'verify',
    existingSubtasks,
    now,
  });
  assert.equal(verifyAfterEdit.isDuplicate, false);
  assert.equal(verifyAfterEdit.action, 'allow');

  const crossRoleAllowed = await evaluateSubtaskDuplicate({
    goal: '检查 src/chat/http.ts 的路由权限边界',
    role: 'claude',
    mode: 'read',
    sameRoleOnly: true,
    existingSubtasks,
    now,
  });
  assert.equal(crossRoleAllowed.isDuplicate, false);

  const disabledSubtaskCheck = await evaluateSubtaskDuplicate({
    goal: '检查 src/chat/http.ts 的路由权限边界',
    mode: 'read',
    existingSubtasks,
    config: { dedupCheckSubtasks: false },
    now,
  });
  assert.equal(disabledSubtaskCheck.isDuplicate, false);
  assert.equal(disabledSubtaskCheck.action, 'allow');

  const { provider } = makeScriptedProvider(() =>
    JSON.stringify({ duplicate: true, matchedId: 't1', similarity: 0.89, reason: 'Redundant HTTP permission audit subtask' }),
  );
  const semanticSubtaskDup = await evaluateSubtaskDuplicate({
    goal: '审计聊天 HTTP 接口鉴权是否严密',
    mode: 'read',
    existingSubtasks,
    provider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(semanticSubtaskDup.isDuplicate, true);
  assert.equal(semanticSubtaskDup.action, 'cancel');
  assert.equal(semanticSubtaskDup.decidedBy, 'small-model');
  assert.equal(semanticSubtaskDup.matchedId, 't1');
});

test('evaluateTrivialTopic answers CN & EN trivial/chitchat/filler prompts offline in heuristic mode', async () => {
  const fixedNow = new Date(2026, 10, 30, 14, 30, 0).getTime(); // 2026-11-30 Monday local

  const cnCases: Array<[string, string]> = [
    ['你好', 'greeting'],
    ['在吗？', 'greeting'],
    ['哈哈哈哈', 'filler'],
    ['测试', 'filler'],
    ['谢谢', 'acknowledgement'],
    ['讲个冷笑话', 'chitchat'],
    ['今天星期几', 'simple_qa'],
    ['1+1=?', 'simple_qa'],
    ['无聊', 'chitchat'],
    ['随便聊聊', 'chitchat'],
  ];
  for (const [text, expectedCategory] of cnCases) {
    const decision = await evaluateTrivialTopic({ text, now: fixedNow });
    assert.equal(decision.isTrivial, true, `expected trivial for "${text}"`);
    assert.equal(decision.action, 'direct_answer', `expected direct_answer for "${text}"`);
    assert.equal(decision.category, expectedCategory, `unexpected category for "${text}"`);
    assert.equal(decision.decidedBy, 'heuristic');
    assert.ok(decision.answer && decision.answer.length > 0, `expected non-empty answer for "${text}"`);
  }

  const weekdayDecision = await evaluateTrivialTopic({ text: '今天星期几', now: fixedNow });
  assert.match(weekdayDecision.answer ?? '', /星期一/);

  const enCases: Array<[string, string]> = [
    ['hi', 'greeting'],
    ['ok', 'acknowledgement'],
    ['thanks!', 'acknowledgement'],
    ['111', 'filler'],
    ['test', 'filler'],
    ['tell me a joke', 'chitchat'],
    ['what day is today?', 'simple_qa'],
  ];
  for (const [text, expectedCategory] of enCases) {
    const decision = await evaluateTrivialTopic({ text, now: fixedNow });
    assert.equal(decision.isTrivial, true, `expected trivial for "${text}"`);
    assert.equal(decision.action, 'direct_answer', `expected direct_answer for "${text}"`);
    assert.equal(decision.category, expectedCategory, `unexpected category for "${text}"`);
    assert.ok(decision.answer && decision.answer.length > 0);
  }
});

test('evaluateTrivialTopic uses ScriptedProvider in one concise call and escalates when small model says non-trivial', async () => {
  const { provider, getCalls } = makeScriptedProvider(prompt => {
    if (prompt.includes('冷笑话')) {
      return JSON.stringify({
        isTrivial: true,
        category: 'chitchat',
        answer: '为什么北极熊不吃企鹅？因为它们住在地球两端，买不起机票。',
        reason: 'Casual joke request',
      });
    }
    return JSON.stringify({
      isTrivial: false,
      category: null,
      answer: null,
      reason: 'Requires structured itinerary planning',
    });
  }, 'anthropic-messages');

  const direct = await evaluateTrivialTopic({
    text: '讲个冷笑话',
    provider,
    modelSpec: haikuSpec,
  });
  assert.equal(direct.isTrivial, true);
  assert.equal(direct.action, 'direct_answer');
  assert.equal(direct.decidedBy, 'small-model');
  assert.equal(direct.modelUsed, 'claude-haiku-5-5');
  assert.match(direct.answer ?? '', /北极熊/);

  const escalated = await evaluateTrivialTopic({
    text: '帮我安排下周去东京出差的五天详细行程和预算',
    provider,
    modelSpec: haikuSpec,
  });
  assert.equal(escalated.isTrivial, false);
  assert.equal(escalated.action, 'escalate');
  assert.equal(escalated.decidedBy, 'small-model');
  assert.equal(escalated.modelUsed, 'claude-haiku-5-5');
  assert.equal(getCalls(), 2);
});

test('evaluateTrivialTopic safety guardrails NEVER intercept design, academic, coding, attachment, or explicit team/bot prompts', async () => {
  const { provider, getCalls } = makeScriptedProvider(() => {
    throw new Error('provider must NOT be invoked when safety guardrail bypasses');
  });

  const guardedInputs = [
    { text: '你好', hasAttachments: true },
    { text: 'hi', explicitTeamOrBot: true },
    { text: '@grokbot 你好' },
    { text: '@muse 在吗' },
    { text: '用 fabel 编排一个团队' },
    { text: '帮我做一个产品发布会PPT' },
    { text: '设计一个极简风格的网页' },
    { text: '做个桌面软件UI原型' },
    { text: '帮我写一篇强化学习论文综述' },
    { text: '用 LaTeX 整理参考文献' },
    { text: '帮我写一个快速排序' },
    { text: '调试一下这个 API 报错' },
    { text: 'Refactor the auth middleware' },
    { text: '写一个单元测试' },
    { text: '你好', sceneHint: 'design' },
    { text: 'hi', sceneHint: 'science' },
    { text: '今天天气不错'.repeat(30) },
  ];

  for (const input of guardedInputs) {
    const decision = await evaluateTrivialTopic({ ...input, provider, modelSpec: lunaSpec });
    assert.equal(decision.isTrivial, false, `must not mark trivial: ${JSON.stringify(input)}`);
    assert.equal(decision.action, 'escalate', `must escalate: ${JSON.stringify(input)}`);
    assert.equal(decision.decidedBy, 'bypass', `must bypass immediately: ${JSON.stringify(input)}`);
  }
  assert.equal(getCalls(), 0);
});

test('inspectIncomingTurn and SmallModelGuard combine dedup first, trivial second, proceed third, and honor config toggles', async () => {
  const now = 1_700_000_000_000;
  const guard = new SmallModelGuard({ now: () => now });

  const dup = await guard.inspectIncomingTurn({
    text: '帮我写一个快速排序！',
    candidates: [{ id: 'turn-1', text: '请问帮我写一个快速排序', status: 'running', createdAt: now - 3_000 }],
  });
  assert.equal(dup.outcome, 'cancel_duplicate');
  assert.equal(dup.decision.matchedId, 'turn-1');

  const trivial = await guard.inspectIncomingTurn({
    text: '你好',
    candidates: [{ id: 'turn-1', text: '帮我写一个快速排序', status: 'running', createdAt: now - 3_000 }],
  });
  assert.equal(trivial.outcome, 'direct_answer');
  assert.equal(trivial.decision.category, 'greeting');
  assert.ok(trivial.decision.answer);

  const proceed = await guard.inspectIncomingTurn({
    text: '帮我设计一个多模型架构网页原型',
    candidates: [{ id: 'turn-1', text: '帮我写一个快速排序', status: 'running', createdAt: now - 3_000 }],
  });
  assert.equal(proceed.outcome, 'proceed');

  const disabledAll = await inspectIncomingTurn({
    text: '你好',
    candidates: [{ id: 't1', text: '你好', status: 'running', createdAt: now - 1_000 }],
    config: { enabled: false },
    now,
  });
  assert.equal(disabledAll.outcome, 'proceed');

  const disabledDedup = await inspectIncomingTurn({
    text: '你好',
    candidates: [{ id: 't1', text: '你好', status: 'running', createdAt: now - 1_000 }],
    config: { dedupEnabled: false },
    now,
  });
  assert.equal(disabledDedup.outcome, 'direct_answer');

  const disabledTrivial = await inspectIncomingTurn({
    text: '你好',
    candidates: [],
    config: { trivialFastPathEnabled: false },
    now,
  });
  assert.equal(disabledTrivial.outcome, 'proceed');
});

test('SmallModelGuard handles useLlmWhenAvailable=false, malformed JSON, and hallucinated matchedId safely', async () => {
  const now = 1_700_000_000_000;
  const { provider: neverCall, getCalls } = makeScriptedProvider(() => {
    throw new Error('must not invoke provider when useLlmWhenAvailable is false');
  });

  const guardNoLlm = new SmallModelGuard({
    config: { useLlmWhenAvailable: false },
    provider: neverCall,
    modelSpec: lunaSpec,
    now: () => now,
  });
  const noLlmRes = await guardNoLlm.inspectIncomingTurn({ text: '你好', candidates: [] });
  assert.equal(noLlmRes.outcome, 'direct_answer');
  assert.equal(noLlmRes.decision.decidedBy, 'heuristic');
  assert.equal(getCalls(), 0);

  const { provider: badJsonProvider } = makeScriptedProvider(() => 'not-valid-json-at-all');
  const trivialFallback = await evaluateTrivialTopic({
    text: 'hi',
    provider: badJsonProvider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(trivialFallback.isTrivial, true);
  assert.equal(trivialFallback.action, 'direct_answer');
  assert.equal(trivialFallback.decidedBy, 'heuristic');

  const { provider: hallucinatedIdProvider } = makeScriptedProvider(() =>
    JSON.stringify({ duplicate: true, matchedId: 'nonexistent-id-999', similarity: 0.95, reason: 'bogus match' }),
  );
  const safeAllow = await evaluateDuplicateQuestion({
    text: '帮我写一个归并排序',
    candidates: [{ id: 'q1', text: '帮我写一个快速排序', status: 'running', createdAt: now - 5_000 }],
    provider: hallucinatedIdProvider,
    modelSpec: lunaSpec,
    now,
  });
  assert.equal(safeAllow.isDuplicate, false);
  assert.equal(safeAllow.action, 'allow');
  assert.equal(safeAllow.decidedBy, 'heuristic');
});

test('smallModelGuardConfigFromEnv parses SMALL_MODEL_GUARD_ENABLED and SMALL_MODEL_GUARD_MODEL safely', () => {
  const empty = smallModelGuardConfigFromEnv({});
  assert.equal(empty.enabled, true);
  assert.equal(empty.model, DEFAULT_SMALL_MODEL);

  const blankStrings = smallModelGuardConfigFromEnv({
    SMALL_MODEL_GUARD_ENABLED: '   ',
    SMALL_MODEL_GUARD_MODEL: '',
  });
  assert.equal(blankStrings.enabled, true);
  assert.equal(blankStrings.model, DEFAULT_SMALL_MODEL);

  for (const falsy of ['false', 'FALSE', '0', 'off', 'no']) {
    const cfg = smallModelGuardConfigFromEnv({ SMALL_MODEL_GUARD_ENABLED: ` ${falsy} ` });
    assert.equal(cfg.enabled, false, `expected false for "${falsy}"`);
  }
  for (const truthy of ['true', 'TRUE', '1', 'on', 'yes']) {
    const cfg = smallModelGuardConfigFromEnv({ SMALL_MODEL_GUARD_ENABLED: ` ${truthy} ` });
    assert.equal(cfg.enabled, true, `expected true for "${truthy}"`);
  }

  const custom = smallModelGuardConfigFromEnv({
    SMALL_MODEL_GUARD_ENABLED: 'false',
    SMALL_MODEL_GUARD_MODEL: ' claude-haiku-5-5 ',
  });
  assert.equal(custom.enabled, false);
  assert.equal(custom.model, 'claude-haiku-5-5');

  assert.throws(() => smallModelGuardConfigFromEnv({ SMALL_MODEL_GUARD_ENABLED: 'maybe' }));
  assert.throws(() => smallModelGuardConfigFromEnv({ SMALL_MODEL_GUARD_MODEL: '../bad-model' }));
});
