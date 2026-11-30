import type { z } from 'zod/v4';
import type { ModelProvider, ModelSpec } from '../providers/types.js';
import {
  llmDedupVerdictSchema,
  llmTrivialVerdictSchema,
  pickFastestEffort,
  resolveSmallModelGuardConfig,
  type DuplicateCandidate,
  type DuplicateDecision,
  type EvaluateDuplicateInput,
  type EvaluateSubtaskDuplicateInput,
  type EvaluateTrivialTopicInput,
  type GuardCallOptions,
  type IncomingTurnInspection,
  type InspectIncomingTurnInput,
  type SmallModelGuardConfig,
  type SmallModelGuardOptions,
  type SubtaskCandidate,
  type TrivialCategory,
  type TrivialTopicDecision,
} from './small-model-config.js';

export type {
  DuplicateCandidate,
  DuplicateDecision,
  EvaluateDuplicateInput,
  EvaluateSubtaskDuplicateInput,
  EvaluateTrivialTopicInput,
  GuardCallOptions,
  IncomingTurnInspection,
  InspectIncomingTurnInput,
  SmallModelGuardConfig,
  SmallModelGuardOptions,
  SubtaskCandidate,
  TrivialCategory,
  TrivialTopicDecision,
};

const DEFAULT_LLM_TIMEOUT_MS = 8_000;
const MAX_LLM_CANDIDATES = 8;
const EXCLUDED_STATUSES = new Set(['cancelled', 'canceled', 'failed', 'interrupted', 'error', 'rejected']);
const NEUTRAL_SCENE_HINTS = new Set(['', 'general', 'chat', 'default', 'trivial', 'chitchat']);
const EN_STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'am', 'was', 'were', 'to', 'of', 'in', 'for', 'on', 'at', 'by', 'with',
  'me', 'my', 'you', 'your', 'it', 'this', 'that', 'do', 'does', 'i', 'and', 'or',
]);
const CJK_STOPCHARS = new Set([
  '的', '了', '是', '在', '我', '你', '一', '个', '这', '那', '有', '和', '就', '也', '都', '很',
  '吗', '呢', '吧', '啊', '呀', '哦', '哈', '给', '把', '被', '用', '让',
]);

const CN_LEAD_FILLER = /^(?:你好|您好|请问|麻烦你|麻烦|请你帮我|请帮我|请你|请|帮我|帮忙|能否帮我|能否|能不能帮我|能不能|可以帮我|可以|顺便|我想问一下|想问一下|问一下|问下)\s*/u;
const CN_TAIL_FILLER = /\s*(?:谢谢你|谢谢|感谢|麻烦了|可以吗|好吗|行吗|一下|吗|呢|吧|啊|呀|哦|哈)$/u;
const EN_LEAD_FILLER = /^(?:hi|hello|hey|please|pls|plz|could you(?:\s+please)?|can you(?:\s+please)?|would you(?:\s+please)?|help me(?:\s+to)?|i want you to|i need you to|tell me)\s+/i;
const EN_TAIL_FILLER = /\s+(?:please|pls|plz|thanks|thank you|thx)$/i;

const EXPLICIT_TARGET_RE = /(?:@(?:grokbot|muse|claude|astra|sol|grok|fable|fabel)\b|\b(?:claudedesign|claude[\s-]?design|claude[\s-]?science|astra6\.2max|astra-6\.2-max|grokbot|fabel|fable)\b|^\/(?:pipeline|fabel|fable|team|plan|review|design|science)\b)/i;
const COMPLEX_SYNTAX_RE = /(?:```|https?:\/\/|(?:^|[\s(])(?:\.{0,2}\/|[\w-]+\/[\w.-]+|\S+\.(?:ts|tsx|js|jsx|mjs|py|rs|go|java|json|yaml|yml|md|html|css|sql|pptx|docx|pdf|xlsx|tex|sh|ps1))\b)/i;
const DESIGN_GUARD_RE = /(?:幻灯片|演示文稿|网页|落地页|原型|软件|界面|设计|海报|画布|美工|排版|小程序|客户端|landing\s*page|\b(?:pptx?|ui|ux|app|figma|banner|logo|frontend|website|webpage|slides?|css|html|wireframe|mockup)\b)/i;
const ACADEMIC_GUARD_RE = /(?:论文|文献|综述|期刊|科研|统计学|显著性|假设检验|引用|参考文献|审稿|学术|实验设计|peer[\s-]?review|literature[\s-]?review|\b(?:latex|arxiv|pubmed|paper|thesis|manuscript|bibliography|citation|academic|scientific|journal)\b)/i;
const WORK_GUARD_RE = /(?:代码|编程|程序|算法|排序|函数|报错|异常|调试|重构|架构|数据库|接口|部署|运维|仓库|脚本|单元测试|集成测试|测试用例|回归测试|性能|优化|审计|安全|分析|调研|方案|规划|计划|报告|总结|文档|表格|写作|翻译|生成|创建|实现|修复|排查|对比|比较|评估|评审|写一个|写个|帮我写|开发|搭建|配置|安装|编译|运行|执行|迁移|教程|原理|怎么写|如何实现|如何解决|stack\s*trace|unit\s*test|integration\s*test|write\s+a\s+|\b(?:code|coding|implement|refactor|debug|bug|error|exception|api|database|sql|docker|kubernetes|k8s|git|repo|repository|typescript|javascript|python|rust|golang|java|react|vue|nextjs|vite|node\.?js|script|cli|server|backend|deploy|compile|build|benchmark|optimize|security|audit|review|architecture|analyze|analysis|research|report|document|excel|xlsx|docx|pdf|markdown|translate|summarize)\b)/i;

const hasHan = (text: string): boolean => /[\p{Script=Han}]/u.test(text);
const stripNonEmpty = (value: string, pattern: RegExp): string => {
  const next = value.replace(pattern, '').trim();
  return next.length > 0 ? next : value;
};

/** Normalize CJK and English questions by removing punctuation, case, and politeness fillers. */
export function normalizeQuestionText(raw: string): string {
  let text = raw.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  text = text.replace(
    /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu,
    '$1',
  );
  for (let i = 0; i < 3; i += 1) {
    const prev = text;
    text = stripNonEmpty(stripNonEmpty(stripNonEmpty(stripNonEmpty(text, CN_LEAD_FILLER), CN_TAIL_FILLER), EN_LEAD_FILLER), EN_TAIL_FILLER);
    if (text === prev) break;
  }
  const compact = text.replace(/一下/g, '').replace(/\s+/g, ' ').trim();
  return compact || text;
}

function extractFeatures(normalized: string): { primary: Set<string>; granular: Set<string> } {
  const enAll = normalized.match(/[a-z0-9]+/g) ?? [];
  const enFiltered = enAll.filter(token => !EN_STOPWORDS.has(token));
  const enWords = enFiltered.length ? enFiltered : enAll;
  const enBigrams = enWords.slice(0, -1).map((word, index) => `${word} ${enWords[index + 1]}`);
  const cjkRuns = normalized.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) ?? [];
  const cjkBigrams: string[] = [];
  const cjkCharsAll: string[] = [];
  for (const run of cjkRuns) {
    const chars = [...run];
    cjkCharsAll.push(...chars);
    if (chars.length === 1) cjkBigrams.push(chars[0]!);
    else for (let i = 0; i + 1 < chars.length; i += 1) cjkBigrams.push(`${chars[i]}${chars[i + 1]}`);
  }
  const cjkFiltered = cjkCharsAll.filter(ch => !CJK_STOPCHARS.has(ch));
  const cjkChars = cjkFiltered.length ? cjkFiltered : cjkCharsAll;
  return {
    primary: new Set([...cjkBigrams, ...enWords, ...enBigrams]),
    granular: new Set([...cjkChars, ...enWords]),
  };
}

function setSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of small) if (large.has(item)) inter += 1;
  if (inter === 0) return 0;
  const jaccard = inter / (a.size + b.size - inter);
  const dampedContainment = (inter / small.size) * Math.sqrt(small.size / large.size);
  return 0.6 * jaccard + 0.4 * dampedContainment;
}

/** Compute bilingual (CJK + English) similarity in [0, 1] combining Jaccard and damped containment. */
export function computeQuestionSimilarity(a: string, b: string): number {
  const na = normalizeQuestionText(a);
  const nb = normalizeQuestionText(b);
  if (!na || !nb) {
    const ra = a.normalize('NFKC').toLowerCase().trim();
    const rb = b.normalize('NFKC').toLowerCase().trim();
    return ra.length > 0 && ra === rb ? 1 : 0;
  }
  if (na === nb) return 1;
  const fa = extractFeatures(na);
  const fb = extractFeatures(nb);
  const score = 0.65 * setSimilarity(fa.primary, fb.primary) + 0.35 * setSimilarity(fa.granular, fb.granular);
  return Math.round(Math.max(0, Math.min(1, score)) * 10_000) / 10_000;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const candidate = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error('No valid JSON object found in small-model response');
  }
}

async function querySmallModelJson<T>(options: {
  provider: ModelProvider;
  modelSpec: ModelSpec;
  system: string;
  prompt: string;
  cacheKey: string;
  schema: z.ZodType<T>;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) return { ok: false, error: 'Aborted before small-model call' };
    options.signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error('Small-model guard timeout')), options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS);
  try {
    const session = options.provider.open({
      model: options.modelSpec,
      effort: pickFastestEffort(options.modelSpec),
      system: options.system,
      tools: [],
      maxOutputTokens: Math.min(384, options.modelSpec.maxOutputTokens),
      cacheKey: options.cacheKey,
      singleAttempt: true,
    });
    let text = '';
    for await (const event of session.send({ text: options.prompt }, controller.signal)) {
      if (event.type === 'text') text += event.delta;
    }
    const parsed = options.schema.safeParse(extractJsonObject(text));
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'Small-model JSON failed schema validation' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

async function runDuplicateEvaluation(input: EvaluateDuplicateInput, scope: 'question' | 'subtask'): Promise<DuplicateDecision> {
  const config = resolveSmallModelGuardConfig(undefined, input.config);
  const allow = (similarity: number, reason: string, extra?: Partial<DuplicateDecision>): DuplicateDecision => ({
    isDuplicate: false, action: 'allow', similarity, reason, decidedBy: 'heuristic', ...extra,
  });
  if (!config.enabled || !config.dedupEnabled) return allow(0, 'Duplicate check disabled by config');
  const incoming = input.text.trim();
  if (!incoming) return allow(0, 'Empty input text');
  const now = input.now ?? Date.now();
  const eligible = input.candidates.filter(c =>
    (!input.excludeId || c.id !== input.excludeId)
    && c.text.trim().length > 0
    && !EXCLUDED_STATUSES.has(c.status.toLowerCase())
    && (c.createdAt === undefined || now - c.createdAt <= config.dedupWindowMs));
  if (!eligible.length) return allow(0, 'No active or recent candidates within dedup window');

  const normIn = normalizeQuestionText(incoming);
  const rawIn = incoming.normalize('NFKC').toLowerCase();
  const scored = eligible.map(candidate => {
    const exact = (normIn.length > 0 && normIn === normalizeQuestionText(candidate.text))
      || rawIn === candidate.text.normalize('NFKC').toLowerCase().trim();
    return { candidate, exact, similarity: exact ? 1 : computeQuestionSimilarity(incoming, candidate.text) };
  });
  const exactMatch = scored.find(item => item.exact);
  if (exactMatch) {
    return {
      isDuplicate: true, action: 'cancel', similarity: 1, decidedBy: 'exact',
      matchedId: exactMatch.candidate.id, matchedText: exactMatch.candidate.text,
      reason: `Exact normalized match with existing ${scope}`,
    };
  }

  scored.sort((a, b) => b.similarity - a.similarity || (b.candidate.createdAt ?? 0) - (a.candidate.createdAt ?? 0));
  const best = scored[0]!;

  if (config.useLlmWhenAvailable && input.provider && input.modelSpec) {
    const shortlist = scored.slice(0, MAX_LLM_CANDIDATES);
    const system = scope === 'subtask'
      ? 'Judge whether a newly delegated multi-agent subtask goal duplicates an existing active/recent subtask goal. Output strict JSON only: {"duplicate":boolean,"matchedId":string|null,"similarity":number,"reason":string}.'
      : 'Judge whether a new user question duplicates or semantically paraphrases an existing active/recent question. Different topics or algorithms are NOT duplicates. Output strict JSON only: {"duplicate":boolean,"matchedId":string|null,"similarity":number,"reason":string}.';
    const verdict = await querySmallModelJson({
      provider: input.provider, modelSpec: input.modelSpec, system, schema: llmDedupVerdictSchema,
      cacheKey: `small-guard-dedup-${scope}`, signal: input.signal, timeoutMs: input.timeoutMs,
      prompt: JSON.stringify({
        incoming, threshold: config.dedupThreshold,
        candidates: shortlist.map(item => ({ id: item.candidate.id, status: item.candidate.status, text: item.candidate.text })),
      }),
    });
    if (verdict.ok) {
      const matched = verdict.data.matchedId ? shortlist.find(item => item.candidate.id === verdict.data.matchedId) : undefined;
      if (verdict.data.duplicate) {
        const resolved = matched ?? (verdict.data.matchedId == null ? best : undefined);
        if (resolved) {
          return {
            isDuplicate: true, action: 'cancel', decidedBy: 'small-model', modelUsed: input.modelSpec.id,
            similarity: verdict.data.similarity ?? Math.max(resolved.similarity, config.dedupThreshold),
            matchedId: resolved.candidate.id, matchedText: resolved.candidate.text,
            reason: verdict.data.reason?.trim() || `Semantic duplicate ${scope} detected by small model`,
          };
        }
      } else {
        return allow(verdict.data.similarity ?? best.similarity, verdict.data.reason?.trim() || `Small model confirmed ${scope} is distinct`, {
          decidedBy: 'small-model', modelUsed: input.modelSpec.id,
          ...(matched ? { matchedId: matched.candidate.id, matchedText: matched.candidate.text } : {}),
        });
      }
    }
  }

  if (!config.heuristicFallback) return allow(best.similarity, 'Small model unavailable and heuristic fallback disabled');
  if (best.similarity >= config.dedupThreshold) {
    return {
      isDuplicate: true, action: 'cancel', similarity: best.similarity, decidedBy: 'heuristic',
      matchedId: best.candidate.id, matchedText: best.candidate.text,
      reason: `High lexical similarity (${best.similarity.toFixed(2)} >= ${config.dedupThreshold.toFixed(2)}) with existing ${scope}`,
    };
  }
  return allow(best.similarity, `Similarity (${best.similarity.toFixed(2)}) below duplicate threshold (${config.dedupThreshold.toFixed(2)})`);
}

export async function evaluateDuplicateQuestion(input: EvaluateDuplicateInput): Promise<DuplicateDecision> {
  return runDuplicateEvaluation(input, 'question');
}

export async function evaluateSubtaskDuplicate(input: EvaluateSubtaskDuplicateInput): Promise<DuplicateDecision> {
  const config = resolveSmallModelGuardConfig(undefined, input.config);
  if (!config.enabled || !config.dedupEnabled || !config.dedupCheckSubtasks) {
    return { isDuplicate: false, action: 'allow', similarity: 0, reason: 'Subtask duplicate check disabled by config', decidedBy: 'heuristic' };
  }
  const sameModeOnly = input.sameModeOnly ?? true;
  const sameRoleOnly = input.sameRoleOnly ?? false;
  const candidates: DuplicateCandidate[] = input.existingSubtasks
    .filter(task => (!sameModeOnly || !input.mode || !task.mode || task.mode === input.mode)
      && (!sameRoleOnly || !input.role || !task.role || task.role === input.role))
    .map(task => ({ id: task.id, text: task.goal, status: task.status, ...(task.createdAt !== undefined ? { createdAt: task.createdAt } : {}) }));
  return runDuplicateEvaluation({ ...input, text: input.goal, candidates }, 'subtask');
}

function checkTrivialBypass(input: EvaluateTrivialTopicInput, config: SmallModelGuardConfig): string | null {
  if (!config.enabled || !config.trivialFastPathEnabled) return 'Trivial fast-path disabled by config';
  if (input.hasAttachments) return 'Prompt includes file attachments';
  if (input.explicitTeamOrBot) return 'Prompt explicitly targets a team, pipeline, workflow, or bot';
  const scene = (input.sceneHint ?? '').trim().toLowerCase();
  if (scene && !NEUTRAL_SCENE_HINTS.has(scene)) return `Scene hint "${input.sceneHint}" requires full multi-agent pipeline`;
  const text = input.text.trim();
  if (!text) return 'Empty prompt';
  if (text.length > config.maxTrivialChars) return `Prompt exceeds maxTrivialChars (${config.maxTrivialChars})`;
  if (text.split(/\r?\n/).filter(line => line.trim().length > 0).length >= 3) return 'Multi-line structured prompt requires full pipeline';
  if (EXPLICIT_TARGET_RE.test(text)) return 'Prompt explicitly mentions a bot, model, or workflow target';
  if (COMPLEX_SYNTAX_RE.test(text)) return 'Prompt contains code blocks, URLs, or file paths';
  if (DESIGN_GUARD_RE.test(text)) return 'Prompt matches design/UI/PPT/webpage guardrail';
  if (ACADEMIC_GUARD_RE.test(text)) return 'Prompt matches academic/research/LaTeX guardrail';
  if (WORK_GUARD_RE.test(text)) return 'Prompt matches coding/architecture/analysis work guardrail';
  return null;
}

function formatSimpleDateQa(text: string, now: number): string | null {
  const date = new Date(now);
  const cnDays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const enDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const y = date.getFullYear(), m = String(date.getMonth() + 1).padStart(2, '0'), d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0'), mm = String(date.getMinutes()).padStart(2, '0');
  if (/(?:今天(?:是)?(?:星期几|周几|礼拜几)|星期几|周几)/u.test(text)) return `今天是${cnDays[date.getDay()]}（${y}-${m}-${d}）。`;
  if (/(?:今天(?:是)?几月几号|今天几号|今天(?:的)?日期)/u.test(text)) return `今天是 ${y} 年 ${Number(m)} 月 ${Number(d)} 日（${cnDays[date.getDay()]}）。`;
  if (/(?:现在几点|几点了)/u.test(text)) return `现在是 ${hh}:${mm}。`;
  if (/what\s+day(?:\s+of\s+the\s+week)?\s+is\s+(?:it|today)/i.test(text)) return `Today is ${enDays[date.getDay()]} (${y}-${m}-${d}).`;
  if (/what(?:'s|\s+is)\s+today'?s?\s+date/i.test(text)) return `Today's date is ${y}-${m}-${d} (${enDays[date.getDay()]}).`;
  if (/what\s+time\s+is\s+it/i.test(text)) return `The current local time is ${hh}:${mm}.`;
  return null;
}

function evaluateSimpleMath(text: string): string | null {
  const cleaned = text.normalize('NFKC').replace(/[=？?等于是多少\s]+/gu, ' ').trim();
  const match = cleaned.match(/^(-?\d+(?:\.\d+)?)\s*([+\-*/x×÷])\s*(-?\d+(?:\.\d+)?)$/i);
  if (!match) return null;
  const a = Number(match[1]), b = Number(match[3]), op = match[2]!.toLowerCase();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if ((op === '/' || op === '÷') && b === 0) return hasHan(text) ? '除数不能为 0。' : 'Cannot divide by zero.';
  const result = op === '+' ? a + b : op === '-' ? a - b : (op === '*' || op === 'x' || op === '×') ? a * b : a / b;
  const formatted = Number.isInteger(result) ? String(result) : Number(result.toFixed(6)).toString();
  return hasHan(text) ? `结果是 ${formatted}。` : `The answer is ${formatted}.`;
}

function classifyTrivialHeuristic(text: string, now: number): { category: TrivialCategory; answer: string; reason: string } | null {
  const cn = hasHan(text);
  const compact = text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
  const spaced = text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();

  const dateAnswer = formatSimpleDateQa(text, now);
  if (dateAnswer) return { category: 'simple_qa', answer: dateAnswer, reason: 'Matched trivial date/time question' };
  const mathAnswer = evaluateSimpleMath(text);
  if (mathAnswer) return { category: 'simple_qa', answer: mathAnswer, reason: 'Matched simple arithmetic question' };
  if (/^(?:你好|您好|你好呀|你好啊|嗨|哈喽|哈罗|早|早上好|早安|中午好|下午好|晚上好|晚安|在吗|在不在|有人吗|在么|初次见面|幸会)$/u.test(compact)) {
    return { category: 'greeting', answer: /在吗|在不在|有人吗|在么/u.test(compact) ? '在的！直接告诉我你想做什么就行。' : '你好！有什么我可以帮你的吗？', reason: 'Matched Chinese greeting pattern' };
  }
  if (/^(?:hi|hello|hey|yo|hiya|sup|good morning|good afternoon|good evening|good night|anyone there|are you there|u there)$/i.test(spaced)) {
    return { category: 'greeting', answer: 'Hi! How can I help you today?', reason: 'Matched English greeting pattern' };
  }
  if (/^(?:好|好的|好吧|行|行的|可以|嗯+|哦+|收到|明白|明白了|懂了|了解|知道了|谢谢|谢谢你|多谢|感谢|辛苦了|厉害|牛|赞|不错|棒|没问题|没事|算了|不用了|再见|拜拜|回见|88|886)$/u.test(compact)) {
    const answer = /谢谢|多谢|感谢|辛苦/u.test(compact) ? '不客气！有需要随时叫我。' : /再见|拜拜|回见|88/u.test(compact) ? '好的，下次见！' : '收到！有进一步需求随时告诉我。';
    return { category: 'acknowledgement', answer, reason: 'Matched Chinese acknowledgement pattern' };
  }
  if (/^(?:ok|okay|k|kk|sure|yes|yep|yeah|nope|no|got it|understood|noted|thanks|thank you|thx|ty|tysm|cool|nice|great|awesome|bye|goodbye|see you|cya|nvm|never mind)$/i.test(spaced)) {
    const answer = /thank|thx|ty/i.test(spaced) ? "You're welcome! Let me know if you need anything else." : /bye|see you|cya/i.test(spaced) ? 'See you next time!' : 'Got it! Let me know whenever you need help.';
    return { category: 'acknowledgement', answer, reason: 'Matched English acknowledgement pattern' };
  }
  if (!compact || /^\d{1,8}$/.test(compact) || /^(.)\1{2,}$/u.test(compact)
    || /^(?:哈+|呵+|嘿+|嘻+|测试|测试一下|测一下|试一下|试试|打卡|签到|冒个泡|路过|打个招呼)$/u.test(compact)
    || /^(?:test|testing|ping|lol|lmao|rofl|haha+|hehe+|asdf+|qwer+)$/i.test(spaced)) {
    const answer = cn
      ? (/测试|测一下|试一下|试试/u.test(compact) ? '收到测试消息，当前对话通道正常。有具体任务直接发我就行！' : '收到啦～有需要帮忙的事情直接说就好！')
      : (/test|ping/i.test(spaced) ? 'Connection looks good! Send a real question or task whenever you are ready.' : 'Got it! Send over a question or task whenever you are ready.');
    return { category: 'filler', answer, reason: 'Matched meaningless/filler/ping pattern' };
  }
  if (/(?:讲个冷?笑话|说个笑话|来个笑话|讲个段子)/u.test(compact) || /\btell\s+(?:me\s+)?a\s+joke\b/i.test(spaced)) {
    return { category: 'chitchat', answer: cn ? '为什么程序员总是分不清万圣节和圣诞节？因为 Oct 31 == Dec 25。' : 'Why do programmers confuse Halloween and Christmas? Because Oct 31 == Dec 25.', reason: 'Matched joke/chitchat request' };
  }
  if (/^(?:无聊|好无聊|有点无聊|随便聊聊|陪我聊聊天|聊聊天|聊天|你是谁|你叫什么|你叫什么名字|你好吗|最近怎么样|吃了吗|今天开心吗)$/u.test(compact)) {
    return { category: 'chitchat', answer: /你是谁|叫什么/u.test(compact) ? '我是工作台助手，可以帮你处理开发、设计、科研或日常问答。' : '好呀，随便聊两句没问题；要是有想折腾的点子或任务，也可以直接丢给我！', reason: 'Matched Chinese chitchat pattern' };
  }
  if (/^(?:bored|im bored|i am bored|lets chat|let s chat|just chatting|who are you|what is your name|how are you|whats up|what s up|how is it going|how s it going)$/i.test(spaced)) {
    return { category: 'chitchat', answer: /who are you|your name/i.test(spaced) ? 'I am your workbench assistant, ready to help with quick questions or full multi-agent tasks.' : "I'm doing great! Feel free to chat or send over any task when you're ready.", reason: 'Matched English chitchat pattern' };
  }
  return null;
}

export async function evaluateTrivialTopic(input: EvaluateTrivialTopicInput): Promise<TrivialTopicDecision> {
  const config = resolveSmallModelGuardConfig(undefined, input.config);
  const bypassReason = checkTrivialBypass(input, config);
  if (bypassReason) return { isTrivial: false, action: 'escalate', reason: bypassReason, decidedBy: 'bypass' };
  const text = input.text.trim();
  const heuristic = classifyTrivialHeuristic(text, input.now ?? Date.now());

  if (config.useLlmWhenAvailable && input.provider && input.modelSpec) {
    const system = 'Classify whether the user message is trivial/low-value chitchat, greeting, acknowledgement, meaningless filler, or one-line simple Q&A that does NOT require multi-agent reasoning, coding, design, research, or planning. Output strict JSON only: {"isTrivial":boolean,"category":"greeting"|"chitchat"|"filler"|"simple_qa"|"acknowledgement"|null,"answer":string|null,"reason":string}. If isTrivial is true, write a concise natural answer matching the user language; otherwise set answer to null.';
    const verdict = await querySmallModelJson({
      provider: input.provider, modelSpec: input.modelSpec, system, prompt: text,
      cacheKey: 'small-guard-trivial', schema: llmTrivialVerdictSchema, signal: input.signal, timeoutMs: input.timeoutMs,
    });
    if (verdict.ok) {
      if (verdict.data.isTrivial) {
        const answer = verdict.data.answer?.trim() || heuristic?.answer;
        if (answer) {
          return {
            isTrivial: true, action: 'direct_answer', answer,
            category: verdict.data.category ?? heuristic?.category ?? 'chitchat',
            reason: verdict.data.reason?.trim() || 'Classified as trivial topic by small model',
            decidedBy: 'small-model', modelUsed: input.modelSpec.id,
          };
        }
      } else {
        return {
          isTrivial: false, action: 'escalate', decidedBy: 'small-model', modelUsed: input.modelSpec.id,
          reason: verdict.data.reason?.trim() || 'Small model determined prompt requires full multi-agent pipeline',
        };
      }
    }
  }
  if (!config.heuristicFallback) return { isTrivial: false, action: 'escalate', reason: 'Small model unavailable and heuristic fallback disabled', decidedBy: 'heuristic' };
  if (heuristic) return { isTrivial: true, action: 'direct_answer', ...heuristic, decidedBy: 'heuristic' };
  return { isTrivial: false, action: 'escalate', reason: 'Prompt did not match trivial fast-path; escalating to full runtime', decidedBy: 'heuristic' };
}

export async function inspectIncomingTurn(input: InspectIncomingTurnInput): Promise<IncomingTurnInspection> {
  const config = resolveSmallModelGuardConfig(undefined, input.config);
  if (!config.enabled) return { outcome: 'proceed', reason: 'Small-model guard disabled by config' };
  if (config.dedupEnabled && input.candidates?.length) {
    const dedup = await evaluateDuplicateQuestion({ ...input, candidates: input.candidates, config });
    if (dedup.isDuplicate && dedup.action === 'cancel') return { outcome: 'cancel_duplicate', decision: dedup };
  }
  if (config.trivialFastPathEnabled) {
    const trivial = await evaluateTrivialTopic({ ...input, config });
    if (trivial.isTrivial && trivial.action === 'direct_answer') return { outcome: 'direct_answer', decision: trivial };
    return { outcome: 'proceed', reason: trivial.reason };
  }
  return { outcome: 'proceed', reason: 'Passed duplicate check; trivial fast-path disabled' };
}

export class SmallModelGuard {
  readonly config: SmallModelGuardConfig;
  private readonly provider?: ModelProvider;
  private readonly modelSpec?: ModelSpec;
  private readonly timeoutMs?: number;
  private readonly now: () => number;

  constructor(options: SmallModelGuardOptions = {}) {
    this.config = resolveSmallModelGuardConfig(options.config);
    this.provider = options.provider;
    this.modelSpec = options.modelSpec;
    this.timeoutMs = options.timeoutMs;
    this.now = options.now ?? (() => Date.now());
  }

  private merge<T extends GuardCallOptions>(input: T): T {
    return {
      ...input,
      config: resolveSmallModelGuardConfig(this.config, input.config),
      provider: input.provider ?? this.provider,
      modelSpec: input.modelSpec ?? this.modelSpec,
      timeoutMs: input.timeoutMs ?? this.timeoutMs,
      now: input.now ?? this.now(),
    };
  }

  evaluateDuplicateQuestion(input: EvaluateDuplicateInput): Promise<DuplicateDecision> {
    return evaluateDuplicateQuestion(this.merge(input));
  }

  evaluateSubtaskDuplicate(input: EvaluateSubtaskDuplicateInput): Promise<DuplicateDecision> {
    return evaluateSubtaskDuplicate(this.merge(input));
  }

  evaluateTrivialTopic(input: EvaluateTrivialTopicInput): Promise<TrivialTopicDecision> {
    return evaluateTrivialTopic(this.merge(input));
  }

  inspectIncomingTurn(input: InspectIncomingTurnInput): Promise<IncomingTurnInspection> {
    return inspectIncomingTurn(this.merge(input));
  }
}
