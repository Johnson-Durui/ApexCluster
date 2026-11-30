import { z } from 'zod/v4';
import type { ModelProvider, ModelSpec } from '../providers/types.js';

export const DEFAULT_SMALL_MODEL = 'gpt-6-luna';
export const DEFAULT_DEDUP_WINDOW_MS = 10 * 60 * 1000;

export const RECOMMENDED_SMALL_MODELS = [
  'gpt-6-luna',
  'claude-haiku-5-5',
  'deepseek-flash',
  'muse-ember-1.0',
] as const;

const FAST_EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

const modelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/)
  .refine(value => !value.includes('..'), 'Model ID cannot contain path traversal segments');

export const smallModelGuardConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    model: modelIdSchema.default(DEFAULT_SMALL_MODEL),
    dedupEnabled: z.boolean().default(true),
    dedupThreshold: z.number().finite().min(0.5).max(1).default(0.82),
    dedupWindowMs: z.number().int().min(1_000).max(24 * 60 * 60 * 1_000).default(DEFAULT_DEDUP_WINDOW_MS),
    dedupCheckSubtasks: z.boolean().default(true),
    trivialFastPathEnabled: z.boolean().default(true),
    maxTrivialChars: z.number().int().min(16).max(500).default(120),
    useLlmWhenAvailable: z.boolean().default(true),
    heuristicFallback: z.boolean().default(true),
  })
  .strict();

export const smallModelGuardConfigPatchSchema = smallModelGuardConfigSchema.partial().strict();

export type SmallModelGuardConfig = z.infer<typeof smallModelGuardConfigSchema>;
export type SmallModelGuardConfigPatch = z.infer<typeof smallModelGuardConfigPatchSchema>;

export const trivialCategorySchema = z.enum([
  'greeting',
  'chitchat',
  'filler',
  'simple_qa',
  'acknowledgement',
]);
export type TrivialCategory = z.infer<typeof trivialCategorySchema>;

export const llmDedupVerdictSchema = z.object({
  duplicate: z.boolean(),
  matchedId: z.string().nullable().optional(),
  similarity: z.number().finite().min(0).max(1).optional(),
  reason: z.string().max(400).optional(),
});

export const llmTrivialVerdictSchema = z.object({
  isTrivial: z.boolean(),
  category: trivialCategorySchema.nullable().optional(),
  answer: z.string().max(2_000).nullable().optional(),
  reason: z.string().max(400).optional(),
});

export interface GuardCallOptions {
  config?: Partial<SmallModelGuardConfig>;
  provider?: ModelProvider;
  modelSpec?: ModelSpec;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: number;
}

export interface DuplicateCandidate {
  id: string;
  text: string;
  status: string;
  createdAt?: number;
}

export interface SubtaskCandidate {
  id: string;
  goal: string;
  status: string;
  role?: string;
  mode?: 'read' | 'edit' | 'verify';
  createdAt?: number;
}

export interface DuplicateDecision {
  isDuplicate: boolean;
  action: 'cancel' | 'allow';
  similarity: number;
  matchedId?: string;
  matchedText?: string;
  reason: string;
  decidedBy: 'exact' | 'heuristic' | 'small-model';
  modelUsed?: string;
}

export interface TrivialTopicDecision {
  isTrivial: boolean;
  action: 'direct_answer' | 'escalate';
  answer?: string;
  category?: TrivialCategory;
  reason: string;
  decidedBy: 'heuristic' | 'small-model' | 'bypass';
  modelUsed?: string;
}

export type IncomingTurnInspection =
  | { outcome: 'cancel_duplicate'; decision: DuplicateDecision }
  | { outcome: 'direct_answer'; decision: TrivialTopicDecision }
  | { outcome: 'proceed'; reason: string };

export interface EvaluateDuplicateInput extends GuardCallOptions {
  text: string;
  candidates: readonly DuplicateCandidate[];
  excludeId?: string;
}

export interface EvaluateSubtaskDuplicateInput extends GuardCallOptions {
  goal: string;
  role?: string;
  mode?: 'read' | 'edit' | 'verify';
  existingSubtasks: readonly SubtaskCandidate[];
  excludeId?: string;
  sameRoleOnly?: boolean;
  sameModeOnly?: boolean;
}

export interface EvaluateTrivialTopicInput extends GuardCallOptions {
  text: string;
  hasAttachments?: boolean;
  explicitTeamOrBot?: boolean;
  sceneHint?: string;
}

export interface InspectIncomingTurnInput extends EvaluateTrivialTopicInput {
  candidates?: readonly DuplicateCandidate[];
  excludeId?: string;
}

export interface SmallModelGuardOptions {
  config?: Partial<SmallModelGuardConfig>;
  provider?: ModelProvider;
  modelSpec?: ModelSpec;
  timeoutMs?: number;
  now?: () => number;
}

export function defaultSmallModelGuardConfig(): SmallModelGuardConfig {
  return smallModelGuardConfigSchema.parse({});
}

export function parseSmallModelGuardConfig(input: unknown = {}): SmallModelGuardConfig {
  return smallModelGuardConfigSchema.parse(input ?? {});
}

export function resolveSmallModelGuardConfig(
  base?: Partial<SmallModelGuardConfig>,
  override?: Partial<SmallModelGuardConfig>,
): SmallModelGuardConfig {
  return smallModelGuardConfigSchema.parse({ ...(base ?? {}), ...(override ?? {}) });
}

function parseEnvBoolean(key: string, raw: string | undefined): boolean | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  if (value === '1' || value === 'true' || value === 'yes' || value === 'on') return true;
  if (value === '0' || value === 'false' || value === 'no' || value === 'off') return false;
  throw new Error(`Invalid boolean value for ${key}`);
}

/** Load small-model guard defaults from process environment variables. */
export function smallModelGuardConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SmallModelGuardConfig {
  const enabled = parseEnvBoolean('SMALL_MODEL_GUARD_ENABLED', env.SMALL_MODEL_GUARD_ENABLED);
  const model = env.SMALL_MODEL_GUARD_MODEL?.trim() || undefined;
  return smallModelGuardConfigSchema.parse({
    ...(enabled !== undefined ? { enabled } : {}),
    ...(model ? { model } : {}),
  });
}

/** Pick the configured small model from a registry, falling back to recommended low-cost models. */
export function selectSmallModelSpec(
  registry: ReadonlyMap<string, ModelSpec>,
  configuredModel: string = DEFAULT_SMALL_MODEL,
  preferredOrder: readonly string[] = RECOMMENDED_SMALL_MODELS,
): ModelSpec | undefined {
  const direct = registry.get(configuredModel);
  if (direct) return direct;
  for (const candidateId of preferredOrder) {
    const spec = registry.get(candidateId);
    if (spec) return spec;
  }
  return undefined;
}

/** Pick the lightest supported reasoning effort for fast-path guard inference. */
export function pickFastestEffort(model: Pick<ModelSpec, 'efforts'>): string {
  for (const effort of FAST_EFFORT_ORDER) {
    if (model.efforts.includes(effort)) return effort;
  }
  return model.efforts[0] ?? 'low';
}
