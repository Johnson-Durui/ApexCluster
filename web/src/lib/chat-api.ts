import { api, ApiError, initSession } from './api';
import { cancelFixedDemo, fixedDemoArtifactUrl, getFixedDemoSnapshot, isFixedDemoId, listFixedDemos } from './fixed-demo';

export type ChatRole = string;
export type TaskStatus = 'queued' | 'running' | 'waiting_user' | 'waiting_children' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export type InvocationStatus = 'running' | 'exited' | 'exit_unknown';
export type DelegationMode = 'proactive' | 'explicit' | 'none';
export type TeamMemberRole = 'collaborator' | 'writer' | 'reviewer';
export type EffortLevel = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ChatScene = 'design' | 'academic' | 'general';
export type DesignSceneSubtype = 'ppt' | 'web' | 'software' | 'visual';
export type AcademicSceneSubtype = 'paper' | 'literature' | 'review' | 'stats' | 'latex';
export type ChatSceneSubtype = DesignSceneSubtype | AcademicSceneSubtype;
export type GuardOutcome = 'cancel_duplicate' | 'direct_answer' | 'proceed';
export type BotId = 'grokbot' | 'muse';
export type BotDeployMode = 'auto' | 'docker' | 'local';
export type BotRuntimeMode = 'docker' | 'local' | 'external' | 'stopped';
export type BuiltinSkillCategory = 'design' | 'academic' | 'orchestration' | 'engineering' | 'research' | 'delivery';
export type BuiltinSkillScene = 'design' | 'academic' | 'fabel' | 'general';

export interface SceneRoutingConfig {
  enabled: boolean;
  claudeDesignModel: string;
  claudeDesignBaseUrl?: string;
  astraScienceModel: string;
  astraScienceEffort: EffortLevel;
  claudeScienceModel: string;
  claudeScienceBaseUrl?: string;
}

export interface FabelOrchestratorConfig {
  enabled: boolean;
  model: string;
  effort: EffortLevel;
  maxOutputTokens: number;
  timeoutMs: number;
  fallbackToHeuristic: boolean;
  sceneRouting?: SceneRoutingConfig;
}

export interface FabelAgentSpec {
  model: string;
  label: string;
  effort?: EffortLevel;
  role: 'lead' | 'collaborator' | 'writer' | 'reviewer';
  responsibility: string;
}

export interface FabelWorkflowStep {
  id: string;
  title: string;
  owner: string;
  mode: 'read' | 'edit' | 'verify';
  dependsOn: string[];
  deliverable: string;
}

export interface FabelWorkflowPlan {
  summary: string;
  scene: ChatScene;
  delegation: DelegationMode;
  allowLeadWrite: boolean;
  requireAcceptanceReview: boolean;
  lead: FabelAgentSpec;
  members: FabelAgentSpec[];
  steps: FabelWorkflowStep[];
  recommendedSkills: string[];
}

export interface SmallModelGuardConfig {
  enabled: boolean;
  model: string;
  dedupEnabled: boolean;
  dedupThreshold: number;
  dedupWindowMs: number;
  dedupCheckSubtasks: boolean;
  trivialFastPathEnabled: boolean;
  maxTrivialChars: number;
  useLlmWhenAvailable: boolean;
  heuristicFallback: boolean;
}

export interface BotServiceConfig {
  id: BotId;
  name: string;
  enabled: boolean;
  mode: BotDeployMode;
  host: string;
  port: number;
  endpoint?: string;
  model: string;
  upstreamBaseUrl: string;
  apiKeyEnv: string;
  fallbackApiKeyEnvs: string[];
  autoDeployIfStopped: boolean;
  mockMode: boolean;
  timeoutMs: number;
}

export type BotsConfig = Record<BotId, BotServiceConfig>;

export interface BuiltinSkillsConfig {
  enabled: boolean;
  disabledIds: string[];
}

export interface ChatSceneProfile {
  scene: ChatScene | string;
  subtype?: ChatSceneSubtype | string;
  profileId: string;
  displayName: string;
  aliases?: string[];
  recommendedSkills: string[];
  /** Why the team of this scene is not the one that works: somebody in it cannot be reached. */
  teamNote?: string;
}

export interface SceneClassification {
  scene: ChatScene;
  subtype?: ChatSceneSubtype;
  confidence: number;
  score: number;
  matchedSignals: string[];
  reason: string;
}

export interface SceneRoutePreview {
  matched: boolean;
  scene: ChatScene;
  subtype?: ChatSceneSubtype;
  profileId?: string;
  displayName?: string;
  alias?: string;
  aliases?: string[];
  recommendedSkills?: string[];
  team?: ChatTeamInput;
  classification: SceneClassification;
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
  category?: 'greeting' | 'chitchat' | 'filler' | 'simple_qa' | 'acknowledgement';
  reason: string;
  decidedBy: 'heuristic' | 'small-model' | 'bypass';
  modelUsed?: string;
}

export type IncomingTurnInspection =
  | { outcome: 'cancel_duplicate'; decision: DuplicateDecision }
  | { outcome: 'direct_answer'; decision: TrivialTopicDecision }
  | { outcome: 'proceed'; reason: string };

export interface ChatRoutePreviewRequest {
  prompt: string;
  chatId?: string;
  hasAttachments?: boolean;
  explicitTeamOrBot?: boolean;
}

export interface ChatRoutePreviewResponse {
  scene: SceneRoutePreview;
  guard: IncomingTurnInspection;
  recommendedSkills: string[];
  /** The scene has a team of its own, but not on this computer: why the default team takes the message. */
  teamNote?: string;
}

export interface FabelOrchestrateRequest {
  prompt: string;
  chatId?: string;
  applyToChat?: boolean;
  model?: string;
  effort?: EffortLevel;
  offline?: boolean;
  createChat?: boolean;
  title?: string;
  workspaceId?: string;
}

export interface FabelOrchestrateResponse {
  plan: FabelWorkflowPlan;
  team: ChatTeamInput;
  kickoffContext: string;
  source: 'fabel-llm' | 'heuristic';
  scene: ChatScene;
  subtype?: ChatSceneSubtype;
  orchestratorModel?: string;
  orchestratorEffort?: EffortLevel;
  recommendedSkills?: string[];
  fallbackReason?: string;
  chat?: ChatRecord;
}

export interface BotStatusSnapshot {
  id: BotId;
  name: string;
  running: boolean;
  healthy: boolean;
  mode: BotRuntimeMode;
  endpoint: string;
  model: string;
  upstreamConfigured: boolean;
  upstreamBaseUrl: string;
  serviceMode?: 'mock' | 'upstream';
  pid?: number;
  uptimeSec?: number;
  lastError?: string;
  updatedAt: string;
}

export interface BotsStatusResponse {
  bots: BotStatusSnapshot[];
  config: BotsConfig;
}

export interface BotDeployRequest {
  mode?: BotDeployMode;
  port?: number;
  upstreamBaseUrl?: string;
  model?: string;
  mockMode?: boolean;
}

export interface BotChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface BotChatRequest {
  message: string;
  sessionId?: string;
  chatId?: string;
  history?: BotChatMessage[];
  autoDeployIfStopped?: boolean;
}

export interface BotDirectMessageResult {
  botId: BotId;
  model: string;
  content: string;
  sessionId: string;
  latencyMs: number;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  mode: 'mock' | 'upstream';
  endpoint: string;
}

export interface BotChatResponse {
  result: BotDirectMessageResult;
  turn?: ChatTurn;
  chat?: ChatRecord;
  message?: ChatMessage;
  assistantMessage?: ChatMessage;
}

export interface BuiltinSkillCatalogItem {
  id: string;
  name: string;
  title: string;
  titleZh: string;
  category: BuiltinSkillCategory;
  scenes: BuiltinSkillScene[];
  tags: string[];
  sourceRepo: string;
  sourceUrl: string;
  license: string;
  description: string;
  enabledByDefault: boolean;
  enabled: boolean;
  root?: string;
  sha256?: string;
}

export interface BuiltinSkillsCatalogResponse {
  version: 1;
  skills: BuiltinSkillCatalogItem[];
  categories: BuiltinSkillCategory[];
}

export interface BuiltinSkillDetailResponse {
  skill: BuiltinSkillCatalogItem;
  content: string;
  enabled: boolean;
}

export interface SelectableAgentOption {
  /** API mode: exact model ID from models.registry.json; CLI mode: 'claude' | 'astra' | 'sol' | 'grok'. */
  id: string;
  /** Display label, e.g. 'claude-fable-5-2' (API) or 'Claude Code · claude-opus-5-5' (CLI). */
  label: string;
  provider: string;
  family: string;
  driverMode: 'api' | 'cli';
  /** Safe auth badge without secret values, e.g. 'API Key (OPENAI_API_KEY)' or '本地订阅 CLI (Codex CLI)'. */
  authLabel: string;
  defaultEffort: string;
  efforts: string[];
  available: boolean;
  /** Present when available === false; never silently hidden or downgraded. */
  reason?: string;
  model?: string;
  contextWindow?: number;
}

export interface ChatTeamConfiguration {
  driverMode: 'api' | 'cli';
  supported: boolean;
  defaultRoster: {
    rootSeat: string;
    leadModel?: string;
    delegation: DelegationMode;
    seats: Array<{ id: string; model?: string; available: boolean }>;
    /** Seats of the shipped team that another model fills, because the intended one does not work on this computer. */
    changes?: Array<{ seatId: string; from: string; to: string }>;
  };
  options: SelectableAgentOption[];
}

export interface ChatTeamMemberInput {
  /** API mode: model ID; CLI mode: 'claude' | 'astra' | 'sol' | 'grok'. */
  model: string;
  label?: string;
  effort?: string;
  /** Default: 'collaborator'. */
  role?: TeamMemberRole;
}

export interface ChatTeamInput {
  /** Primary/Lead Agent ('主agent'): API model ID or CLI agent ID. */
  leadModel: string;
  leadLabel?: string;
  leadEffort?: string;
  /** Lead dispatch permission: 'proactive' (自主调度) | 'explicit' (按需调度) | 'none' (禁止调度). */
  delegation: DelegationMode;
  /** 0..16 authorized collaborators. Accepts model ID strings or ChatTeamMemberInput objects. */
  members?: Array<string | ChatTeamMemberInput>;
  /** Grant Lead main-workspace write & exec authority (default: false). */
  allowLeadWrite?: boolean;
  /** Require independent acceptance review before task completion.
   * Omit for smart default (true iff a 'reviewer' member exists; false otherwise).
   * Setting true without a 'reviewer' member returns HTTP 400.
   */
  requireAcceptanceReview?: boolean;
}

export interface FrozenChatTeamMember {
  seatId: string;
  model: string;
  label: string;
  provider: string;
  effort: string;
  role: TeamMemberRole;
  canWriteMain: boolean;
  canWriteIsolated: boolean;
  canAccept: boolean;
  canExec: boolean;
}

export interface FrozenChatTeam {
  version: 1;
  driverMode: 'api' | 'cli';
  lead: {
    seatId: string;
    model: string;
    label: string;
    provider: string;
    effort: string;
    canWriteMain: boolean;
    canExec: boolean;
  };
  delegation: DelegationMode;
  members: FrozenChatTeamMember[];
  allowLeadWrite: boolean;
  requireAcceptanceReview: boolean;
}

export interface ChatMessage {
  id: string; seq: number; role: 'user' | 'assistant' | 'system'; text: string;
  auto?: true;
  /** Set on the message that records a pipeline gate decision (runtime.decidePipelineGate). Rendered as a receipt. */
  pipelineGate?: { id: 'A' | 'B'; revision: number; decision: 'confirm' | 'revise' | 'cancel' };
  createdAt: string; turnId?: string; taskId?: string; clientMessageId?: string; attachmentIds?: string[];
}
export interface ChatTurn {
  id: string;
  rootTaskId: string;
  status: TaskStatus;
  createdAt: string;
  completedAt?: string;
  guardOutcome?: GuardOutcome;
  guardReason?: string;
  guardMatchedId?: string;
  guardModel?: string;
  directBot?: BotId;
  directBotModel?: string;
  directBotLatencyMs?: number;
  sceneProfileId?: string;
  fabelPlanSummary?: string;
}
/** Who confirmed the final state of a finished turn; the program writes it (src/chat/types.ts). */
export type TurnAcceptance =
  | { state: 'accepted'; by: ChatRole }
  | { state: 'reviewed'; by: ChatRole; reason: string }
  | { state: 'unchecked'; reason: string };
export interface AgentTask {
  id: string; turnId: string; parentTaskId?: string; role: ChatRole; goal: string;
  status: TaskStatus; createdAt: string; updatedAt: string; segment: number;
  result?: string; resultRef?: string; error?: string; disposition?: 'adopted' | 'rejected' | 'reference';
  invocationIds: string[]; noProgressSegments: number; checkpointId?: string;
  workspaceId?: string; workspaceVersion?: number; mode: 'read' | 'edit' | 'verify';
  groupId?: string;
  profileId?: 'general' | 'document' | 'spreadsheet' | 'presentation' | 'research' | 'image' | 'video';
  evidenceHashes?: string[]; sourceCoverage?: Record<string, number[]>; sourceCoverageHashes?: Record<string, string>;
  /** Only on finished main tasks that changed or produced something. */
  acceptance?: TurnAcceptance;
}
export interface Invocation {
  id: string; taskId: string; segment: number; status: InvocationStatus; startedAt: string; endedAt?: string;
  toolCount: number; promptVersion: string; inputEstimate: number; contextWindow: number | null;
  contextUsed: number | null; exitConfirmed?: boolean; finishReason?: string;
  model?: string; effort?: string; contextHard?: number; peakUsed?: number; rotationReason?: string;
}
export interface WaitTicket {
  id: string; taskId: string; invocationId: string; type: 'user' | 'children' | 'tool';
  question?: string; options?: string[]; childIds?: string[]; status: 'pending' | 'resolved' | 'cancelled';
  createdAt: string; resolvedAt?: string; answer?: string; externalId?: string; resultRef?: string;
}
export interface ChatArtifact {
  id: string; taskId: string; name: string; relativePath: string; hash: string; bytes: number;
  kind: 'file' | 'diff' | 'test' | 'report'; createdAt: string;
  provenance?: 'model' | 'workspace' | 'runner'; binding?: { beforeSnapshotId: string; afterSnapshotId: string };
  projectExport?: ProjectExport;
}
export type ProjectExport = { status: 'saved'; path: string; relativePath: string; workspaceId: string; version: number; hash: string } | { status: 'failed'; error: string };
export interface ChatAttachment {
  id: string; name: string; bytes: number; hash: string; mime: string; createdAt: string;
  source: 'upload' | 'generated'; taskId?: string; invocationId?: string; clientUploadId?: string; messageIds?: string[]; inputHashes?: string[];
  projectExport?: ProjectExport;
}
export interface ChatTodo {
  id: string; taskId: string; text: string; status: 'pending' | 'in_progress' | 'completed' | 'failed';
  dependsOn?: string[]; linkedTaskIds?: string[]; evidenceRefs?: string[]; updatedAt: string;
}
export interface ChatStream {
  invocationId: string; taskId: string; role: ChatRole; text: string; status: InvocationStatus | 'rotated';
}
export interface Checkpoint {
  id: string; taskId: string; invocationId: string; createdAt: string; goal: string;
  constraintMessageIds: string[]; taskStates: Array<{ id: string; status: TaskStatus }>;
  pendingTicketIds: string[]; artifactIds: string[]; next: string; note?: string;
}
export interface ChatRecord {
  version: 1; id: string; title: string; createdAt: string; updatedAt: string; workspaceId?: string;
  seq: number; messageSeq: number; turns: ChatTurn[]; tasks: AgentTask[]; invocations: Invocation[];
  tickets: WaitTicket[]; artifacts: ChatArtifact[]; checkpoints: Checkpoint[];
  constraintMessageIds: string[]; blockedReason?: string; attachments?: ChatAttachment[]; todos?: ChatTodo[];
  pipeline?: ChatPipeline;
  team?: FrozenChatTeam;
  sceneProfile?: ChatSceneProfile;
  fabelPlan?: FabelWorkflowPlan;
  fanoutGroups?: Array<{ id: string; parentTaskId: string; pool: string; total: number }>;
  apiUsage?: { tokens: number; usd: number; unpriced: number };
}
export type ChatPipelineStage = 'architecture' | 'gate-a' | 'implementation' | 'acceptance' | 'gate-b' | 'completed' | 'cancelled';
export type PipelineGateId = 'A' | 'B';
export type PipelineGateAction = { decision: 'confirm' | 'revise' | 'cancel'; feedback?: string };
export interface ChatPipeline {
  preset: string;
  stage: ChatPipelineStage;
  revision: number;
  gates: { clarify: 'user' | 'auto'; architecture: 'user' | 'auto'; delivery: 'user' | 'auto' };
  implementation?: { error?: string; milestones: Array<{ id: string; status: string }> };
}
export interface ChatSummary {
  id: string; title: string; workspaceId?: string; updatedAt: string; team?: FrozenChatTeam;
  /** The state of the last turn; idle before the first message, waiting_user at an open gate. */
  status: string;
  gate?: PipelineGateId;
  acceptance?: TurnAcceptance;
  /** Why this chat cannot be opened. Its files are still there. */
  problem?: string;
}
export interface ChatEvent {
  seq: number; chatId: string; type: string; at: string; data: unknown;
  taskId?: string; parentTaskId?: string; invocationId?: string; turnId?: string;
}
export interface DriverCapability {
  role: ChatRole; available: boolean; reason?: string; version?: string; provider?: string;
  fingerprint?: string; isolationVerified: boolean; contextWindow?: number;
  model?: string; effort?: string; contextHard?: number;
}
export interface ApiChatConfiguration {
  mode: 'api' | 'cli';
  keyReadiness: Array<{ provider: string; env: string; configured: boolean }>;
  modelChecks: Array<{ id: string; provider: string; status: 'verified' | 'not_listed' | 'error' | 'unchecked' | 'stale' | 'simulated' }>;
  presets: Array<{
    id: string; rootSeat: string; seats: DriverCapability[]; available: boolean; reason?: string;
    scope?: 'full' | 'architecture_only';
    architectureAvailable?: boolean;
  }>;
}
export interface ChatCapabilities {
  /** Coding agents found on this computer (Claude Code, Codex); they can hand in receipts too. */
  installed?: string[];
  drivers: DriverCapability[]; runner: { available: boolean; reason?: string }; nativePicker: boolean;
  dataRoot: string; unavailableReason?: string; services: ServiceCapability[];
  exec?: ExecCapability;
  apiConfiguration?: ApiChatConfiguration;
  teamConfiguration?: ChatTeamConfiguration;
}
export interface ExecCapability {
  backend: 'docker' | 'wsl-bwrap' | 'windows-mxc' | 'local-unsafe' | null;
  available: boolean;
  reason?: string;
  unsafe: boolean;
}
export type ServiceState = 'disabled' | 'unconfigured' | 'unavailable' | 'unhealthy' | 'drifted' | 'ready' | 'degraded';
export interface ServiceCapability { id: string; name: string; state: ServiceState; reason?: string; tools: string[]; fingerprint?: string }
export interface SkillSetting { id: string; root: string; enabled: boolean }
export interface McpSetting {
  id: string; enabled: boolean; transport: 'stdio' | 'http'; dockerCli?: string; dockerCliSha256?: string; image?: string; serverArgs?: string[]; url?: string;
  toolAllowlist: string[]; allowWrites: boolean; writeToolAllowlist: string[]; timeoutMs: number; maxOutputBytes: number;
  toolAccess: Record<string, 'read' | 'write'>; apiKeyEnv?: string; apiKeyHeader?: 'Authorization' | 'x-api-key'; searchTool?: string;
}
export interface MediaSetting { enabled: boolean; endpoint: string; editEndpoint?: string; model: string; apiKeyEnv: string; allowPaidCalls: boolean; timeoutMs: number; maxOutputBytes: number }
export interface CodexMediaSetting { enabled: boolean; allowSubscriptionCalls: boolean; timeoutMs: number }
export type GptImageMode = 'local-http' | 'local-cli' | 'openai-api';
export type GptImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type GptImageComplexity = 'auto' | 'low' | 'medium' | 'high';
export type GptImageOutputFormat = 'png' | 'jpeg' | 'webp';
export interface GptImageMediaConfig {
  enabled: boolean;
  mode: GptImageMode;
  model: string;
  endpoint: string;
  editEndpoint?: string;
  apiKeyEnv: string;
  allowPaidCalls: boolean;
  command: string;
  args: string[];
  quality: GptImageQuality;
  complexity: GptImageComplexity;
  outputFormat: GptImageOutputFormat;
  timeoutMs: number;
  maxOutputBytes: number;
}
export type VideoProviderId = 'builtin-ffmpeg' | 'minimax' | 'seedance' | 'flow';
export type BuiltinVideoMotionEffect = 'ken-burns' | 'zoom-in' | 'pan-left' | 'static';
export type SeedanceTransport = 'mcp-http' | 'local-http' | 'local-cli';
export type SeedanceJianyingKind = 'hub' | 'editor';
export type FlowTransport = 'local-http' | 'local-cli';
export interface BuiltinFfmpegVideoConfig {
  ffmpegPath: string;
  ffprobePath: string;
  defaultFps: number;
  defaultDurationSec: number;
  defaultWidth: number;
  defaultHeight: number;
  motionEffect: BuiltinVideoMotionEffect;
}
export interface MinimaxVideoConfig {
  endpoint: string;
  installDir: string;
  autoStart: boolean;
  startupTimeoutMs: number;
  pollIntervalMs: number;
  defaultWidth: number;
  defaultHeight: number;
  defaultDurationSec: number;
  steps: number;
  enableAudio: boolean;
  unetModel: string;
  loraModel: string;
  clipModel: string;
  videoVaeModel: string;
  audioVaeModel: string;
}
export interface SeedanceVideoConfig {
  transport: SeedanceTransport;
  endpoint: string;
  statusEndpoint: string;
  mcpToolName: string;
  jianyingKind: SeedanceJianyingKind;
  apiKeyEnv: string;
  tokenFilePath: string;
  command: string;
  args: string[];
  pollIntervalMs: number;
}
export interface FlowVideoConfig {
  transport: FlowTransport;
  endpoint: string;
  statusEndpoint: string;
  model: string;
  apiKeyEnv: string;
  allowPaidCalls: boolean;
  command: string;
  args: string[];
  pollIntervalMs: number;
}
export interface VideoMediaConfig {
  enabled: boolean;
  provider: VideoProviderId;
  timeoutMs: number;
  maxOutputBytes: number;
  builtin: BuiltinFfmpegVideoConfig;
  minimax: MinimaxVideoConfig;
  seedance: SeedanceVideoConfig;
  flow: FlowVideoConfig;
}
export interface VideoProviderRuntimeStatus {
  provider: VideoProviderId;
  ready: boolean;
  running?: boolean;
  managedByWorkbench?: boolean;
  pid?: number;
  endpoint?: string;
  binaryPath?: string;
  installDirExists?: boolean;
  queueRunning?: number;
  queuePending?: number;
  detail: string;
}
export interface VideoMediaStatusResponse {
  enabled: boolean;
  activeProvider: VideoProviderId;
  providers: Record<VideoProviderId, VideoProviderRuntimeStatus>;
}
export interface MinimaxVideoActionResponse {
  ok: true;
  status: VideoProviderRuntimeStatus;
}
export interface ChatSettings {
  version: 1; skills: SkillSetting[]; mcp: McpSetting[];
  media: { vision?: MediaSetting; image?: MediaSetting; codex?: CodexMediaSetting; gptImage?: GptImageMediaConfig; video?: VideoMediaConfig };
  documentWorker: { enabled: boolean; url: string };
  sceneRouting?: SceneRoutingConfig;
  fabelOrchestrator?: FabelOrchestratorConfig;
  smallModelGuard?: SmallModelGuardConfig;
  bots?: BotsConfig;
  builtinSkills?: BuiltinSkillsConfig;
}
export type ChatServicesConfig = ChatSettings;

export interface CreateChatPayload {
  title?: string;
  workspaceId?: string;
  pipeline?: { preset: string; auto: boolean };
  team?: ChatTeamInput;
  autoScenePrompt?: string;
  autoSceneRoute?: boolean;
  fabelOrchestrate?: boolean;
  fabelPlan?: FabelWorkflowPlan;
  directBot?: BotId;
}

export interface SendMessageOptions {
  autoScenePrompt?: string;
  autoSceneRoute?: boolean;
  fabelOrchestrate?: boolean;
  directBot?: BotId;
  autoDeployIfStopped?: boolean;
  bypassSmallModelGuard?: boolean;
  smallModelGuard?: boolean;
}

export interface SendMessageResponse {
  chat: ChatRecord;
  message: ChatMessage;
  assistantMessage?: ChatMessage;
  messages?: ChatMessage[];
  turn?: ChatTurn;
  guard?: IncomingTurnInspection;
  botResult?: BotDirectMessageResult;
}

export interface ChatSnapshot { chat: ChatRecord; messages: ChatMessage[]; nextBefore?: number; capabilities: DriverCapability[]; streams?: ChatStream[]; recentEvents?: ChatEvent[] }
export interface MessagePage { items: ChatMessage[]; nextBefore?: number }
export interface WorkspaceGrant {
  id: string; path: string; name: string; version: number; active: boolean; grantedAt: string; revokedAt?: string;
}
export interface WorkspaceSelection {
  requestId: string; status: 'pending' | 'selected' | 'cancelled'; expiresAt: number; workspace?: WorkspaceGrant;
}
async function putSettings(body: ChatSettings): Promise<ChatSettings> {
  const token = await initSession();
  const response = await fetch('/api/chat-settings', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-workbench-token': token }, body: JSON.stringify(body) });
  const text = await response.text();
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = { error: text || '服务未返回数据' }; }
  if (!response.ok) throw new ApiError((data as { error?: string }).error || `请求失败（${response.status}）`, response.status);
  return data as ChatSettings;
}

export function createChat(body: CreateChatPayload = {}): Promise<ChatRecord> {
  return api.post<ChatRecord>('/api/chats', body);
}

export function sendMessage(
  id: string,
  text: string,
  clientMessageId: string,
  confirmCost: boolean,
  attachmentIds?: string[],
  options?: SendMessageOptions,
): Promise<SendMessageResponse> {
  if (isFixedDemoId(id)) {
    return Promise.reject(new Error('此会话是固定演示，请点击“重新演示”，或新建聊天处理其他需求。'));
  }
  const body: Record<string, unknown> = {
    text,
    clientMessageId,
    confirmCost,
    ...(attachmentIds?.length ? { attachmentIds } : {}),
    ...(options?.autoScenePrompt !== undefined ? { autoScenePrompt: options.autoScenePrompt } : {}),
    ...(options?.autoSceneRoute !== undefined ? { autoSceneRoute: options.autoSceneRoute } : {}),
    ...(options?.fabelOrchestrate !== undefined ? { fabelOrchestrate: options.fabelOrchestrate } : {}),
    ...(options?.directBot !== undefined ? { directBot: options.directBot } : {}),
    ...(options?.autoDeployIfStopped !== undefined ? { autoDeployIfStopped: options.autoDeployIfStopped } : {}),
    ...(options?.bypassSmallModelGuard !== undefined ? { bypassSmallModelGuard: options.bypassSmallModelGuard } : {}),
    ...(options?.smallModelGuard !== undefined ? { smallModelGuard: options.smallModelGuard } : {}),
  };
  return api.post<SendMessageResponse>(`/api/chats/${id}/messages`, body);
}

export function previewChatRoute(body: ChatRoutePreviewRequest): Promise<ChatRoutePreviewResponse> {
  return api.post<ChatRoutePreviewResponse>('/api/chat-route/preview', body);
}

export function orchestrateWithFabelApi(body: FabelOrchestrateRequest): Promise<FabelOrchestrateResponse> {
  return api.post<FabelOrchestrateResponse>('/api/fabel/orchestrate', body);
}

export function fetchBotsStatus(signal?: AbortSignal): Promise<BotsStatusResponse> {
  return api.get<BotsStatusResponse>('/api/bots', signal);
}

export function deployBot(id: BotId, body: BotDeployRequest = {}): Promise<{ bot: BotStatusSnapshot }> {
  return api.post<{ bot: BotStatusSnapshot }>(`/api/bots/${id}/deploy`, body);
}

export function stopBot(id: BotId): Promise<{ bot: BotStatusSnapshot }> {
  return api.post<{ bot: BotStatusSnapshot }>(`/api/bots/${id}/stop`, {});
}

export function sendBotChat(id: BotId, body: BotChatRequest): Promise<BotChatResponse> {
  return api.post<BotChatResponse>(`/api/bots/${id}/chat`, body);
}

export function fetchBuiltinSkillsCatalog(signal?: AbortSignal): Promise<BuiltinSkillsCatalogResponse> {
  return api.get<BuiltinSkillsCatalogResponse>('/api/skills/catalog', signal);
}

export function fetchBuiltinSkillDetail(id: string, signal?: AbortSignal): Promise<BuiltinSkillDetailResponse> {
  return api.get<BuiltinSkillDetailResponse>(`/api/skills/catalog/${encodeURIComponent(id)}`, signal);
}

export function getVideoMediaStatus(signal?: AbortSignal): Promise<VideoMediaStatusResponse> {
  return api.get<VideoMediaStatusResponse>('/api/media/video/status', signal);
}

export function startMinimaxVideo(): Promise<MinimaxVideoActionResponse> {
  return api.post<MinimaxVideoActionResponse>('/api/media/video/minimax/start', {});
}

export function stopMinimaxVideo(): Promise<MinimaxVideoActionResponse> {
  return api.post<MinimaxVideoActionResponse>('/api/media/video/minimax/stop', {});
}

export const chatApi = {
  list: async (signal?: AbortSignal) => [...await api.get<ChatSummary[]>('/api/chats', signal), ...listFixedDemos()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  create: createChat,
  /** Chooses project, team and pipeline again, as long as no message of this chat was accepted. */
  setUp: (id: string, body: CreateChatPayload) => api.post<ChatRecord>(`/api/chats/${id}/setup`, body),
  decideGate: (id: string, gate: PipelineGateId, decision: PipelineGateAction) => api.post<ChatRecord>(`/api/chats/${id}/gates/${gate}`, decision),
  get: (id: string, signal?: AbortSignal) => isFixedDemoId(id) ? getFixedDemoSnapshot(id) : api.get<ChatSnapshot>(`/api/chats/${id}`, signal),
  capabilities: (signal?: AbortSignal) => api.get<ChatCapabilities>('/api/chat-capabilities', signal),
  trace: (id: string, since: number, signal?: AbortSignal) => api.get<{ items: ChatEvent[]; nextSince?: number }>(`/api/chats/${id}/trace?since=${since}`, signal),
  settings: (signal?: AbortSignal) => api.get<ChatSettings>('/api/chat-settings', signal),
  saveSettings: (settings: ChatSettings) => putSettings(settings),
  messages: (id: string, before: number, signal?: AbortSignal): Promise<MessagePage> => isFixedDemoId(id) ? getFixedDemoSnapshot(id).then(snapshot => ({ items: snapshot.messages.filter(message => message.seq < before) })) : api.get<MessagePage>(`/api/chats/${id}/messages?before=${before}&limit=50`, signal),
  send: sendMessage,
  previewChatRoute,
  orchestrateWithFabel: orchestrateWithFabelApi,
  bots: fetchBotsStatus,
  deployBot,
  stopBot,
  sendBotChat,
  builtinSkillsCatalog: fetchBuiltinSkillsCatalog,
  builtinSkillDetail: fetchBuiltinSkillDetail,
  getVideoMediaStatus,
  startMinimaxVideo,
  stopMinimaxVideo,
  attachments: (id: string, signal?: AbortSignal) => isFixedDemoId(id) ? Promise.resolve<ChatAttachment[]>([]) : api.get<ChatAttachment[]>(`/api/chats/${id}/attachments`, signal),
  uploadAttachment: (id: string, body: { name: string; base64: string; clientUploadId: string }) => isFixedDemoId(id) ? Promise.reject(new Error('固定演示不接受附件，请新建普通聊天。')) : api.post<ChatAttachment>(`/api/chats/${id}/attachments`, body),
  deleteAttachment: (chatId: string, attachmentId: string) => isFixedDemoId(chatId) ? Promise.reject(new Error('固定演示没有可删除的附件。')) : api.delete<{ deleted: true }>(`/api/chats/${chatId}/attachments/${attachmentId}`, {}),
  attachmentUrl: (chatId: string, attachmentId: string, preview = false) => `/api/chats/${chatId}/attachments/${attachmentId}${preview ? '?preview=1' : ''}`,
  answer: (id: string, ticketId: string, text: string, clientMessageId: string) => isFixedDemoId(id) ? Promise.reject(new Error('固定演示无需回答问题，请新建普通聊天处理需求。')) : api.post<ChatRecord>(`/api/chats/${id}/answers`, { ticketId, text, clientMessageId }),
  cancel: (id: string) => isFixedDemoId(id) ? cancelFixedDemo(id) : api.post<ChatRecord>(`/api/chats/${id}/cancel`, {}),
  workspaces: (signal?: AbortSignal) => api.get<WorkspaceGrant[]>('/api/workspaces', signal),
  selectWorkspace: () => api.post<WorkspaceSelection>('/api/workspaces/select', {}),
  pollWorkspace: (id: string, signal?: AbortSignal) => api.get<WorkspaceSelection>(`/api/workspaces/select/${id}`, signal),
  revokeWorkspace: (id: string) => api.delete<{ revoked: true }>(`/api/workspaces/${id}`, {}),
  artifactUrl: (chatId: string, artifactId: string) => isFixedDemoId(chatId) ? fixedDemoArtifactUrl(chatId, artifactId) : `/api/chats/${chatId}/artifacts/${artifactId}`,
};
