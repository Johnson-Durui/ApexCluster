// Composer state and the send path: the per-chat draft (sessionStorage), pending uploads (uploaded at send time),
// cost confirmation, run mode for a new chat, create → upload → send, and the steering acknowledgement.
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  chatApi,
  type ChatAttachment,
  type ChatMessage,
  type ChatRecord,
  type ChatTeamConfiguration,
  type CreateChatPayload,
  type FabelOrchestrateResponse,
  type SendMessageOptions,
} from '../../../lib/chat-api';
import { FIXED_DEMO_PROMPT, isFixedDemoId, isFixedDemoPrompt } from '../../../lib/fixed-demo';
import { titleOf } from '../../../lib/labels';
import { isSteeringAcknowledgement, type ChatAction } from '../chatModel';
import { persistCostConfirmed, readCostConfirmed, revokeCostConfirmation } from '../composer/costConfirm';
import type { PendingUpload } from '../composer/Composer';
import { detectMentionBot, type SmartRouteTarget } from '../composer/SmartRouteControls';
import { DEFAULT_TEAM_DRAFT, parseTeamDraft, seedLeadIfEmpty, validateTeamDraft, type TeamDraft } from '../composer/teamConfig';
import { explain } from './explain';

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_BATCH = 10;
const draftKey = (chatId: string) => `dmw:chat:draft:${chatId}`;
const newId = () => crypto.randomUUID();

export function validateAttachmentFiles(files: File[]): { accepted: File[]; error?: string } {
  const selected = files.slice(0, MAX_ATTACHMENT_BATCH);
  const oversized = selected.find(file => file.size > MAX_ATTACHMENT_BYTES);
  const accepted = selected.filter(file => file.size <= MAX_ATTACHMENT_BYTES);
  const errors = [];
  if (files.length > MAX_ATTACHMENT_BATCH) errors.push(`每批最多选择 ${MAX_ATTACHMENT_BATCH} 个文件，已保留前 ${MAX_ATTACHMENT_BATCH} 个。`);
  if (oversized) errors.push(`“${oversized.name}”超过 20 MiB，未加入。`);
  return { accepted, error: errors.length ? errors.join(' ') : undefined };
}

async function fileBase64(file: File): Promise<string> {
  const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error ?? new Error('文件读取失败')); reader.readAsDataURL(file); });
  return data.slice(data.indexOf(',') + 1);
}

/** What is chosen before a chat starts. */
type Setup = {
  workspaceId: string;
  mode: 'normal' | 'pipeline';
  preset: string;
  auto: boolean;
  team: TeamDraft;
};
type Draft = Setup & {
  text: string;
  clientMessageId: string;
  error: string;
  /** This draft holds a setup, not only a text. */
  setup: boolean;
  smartTarget: SmartRouteTarget;
};
/** The setup of a chat whose first message was never accepted, for a tab that has no draft of it. */
export function setupOf(chat: ChatRecord): Setup {
  // The team of a scene or a plan was not chosen by hand; it is found again for the next text.
  const team = chat.sceneProfile || chat.fabelPlan ? undefined : chat.team;
  const idOf = (member: { seatId: string; model: string }) => team?.driverMode === 'cli' ? member.seatId : member.model;
  return {
    workspaceId: chat.workspaceId ?? '',
    mode: chat.pipeline ? 'pipeline' : 'normal',
    preset: chat.pipeline?.preset ?? '',
    auto: chat.pipeline?.gates.architecture === 'auto',
    team: parseTeamDraft(team && { ...team, mode: 'custom', leadModel: idOf(team.lead), leadEffort: team.lead.effort, members: team.members.map(member => ({ ...member, model: idOf(member) })) }),
  };
}
function parseSmartTarget(value: unknown): SmartRouteTarget {
  return value === 'fabel' || value === 'grokbot' || value === 'muse' ? value : 'auto';
}
function readDraft(chatId: string): Draft {
  try {
    const value = JSON.parse(sessionStorage.getItem(draftKey(chatId)) ?? '{}') as Record<string, unknown>;
    return {
      setup: typeof value.mode === 'string',
      text: typeof value.text === 'string' ? value.text : '',
      clientMessageId: typeof value.clientMessageId === 'string' ? value.clientMessageId : newId(),
      error: typeof value.error === 'string' ? value.error : '',
      workspaceId: typeof value.workspaceId === 'string' ? value.workspaceId : '',
      mode: value.mode === 'pipeline' ? 'pipeline' : 'normal',
      preset: typeof value.preset === 'string' ? value.preset : '',
      auto: value.auto === true,
      team: parseTeamDraft(value.team),
      smartTarget: parseSmartTarget(value.smartTarget),
    };
  } catch { return { setup: false, text: '', clientMessageId: newId(), error: '', workspaceId: '', mode: 'normal', preset: '', auto: false, team: { ...DEFAULT_TEAM_DRAFT, members: [] }, smartTarget: 'auto' }; }
}
function writeSession(key: string, value: string | null) {
  try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); } catch { /* drafts are a convenience */ }
}

export interface SendOptions {
  chat: ChatRecord | null;
  messages: ChatMessage[];
  fresh: boolean;
  /** The draft slot is ready (not loading, chat id known). */
  ready: boolean;
  dispatch: Dispatch<ChatAction>;
  workspace: string;
  setWorkspace: Dispatch<SetStateAction<string>>;
  workspaceBusy: boolean;
  demoParam: boolean;
  defaultPreset?: string;
  scripted?: boolean;
  teamConfiguration?: ChatTeamConfiguration | null;
  handoff: { current: string };
  startDemo(): Promise<void>;
}

export function buildCreateChatPayload(args: {
  title: string;
  workspaceId?: string;
  trimmedText: string;
  directBot?: 'grokbot' | 'muse';
  useFabel: boolean;
  activeFabel: FabelOrchestrateResponse | null;
  driverMode?: 'api' | 'cli';
  mode: 'normal' | 'pipeline';
  preset: string;
  auto: boolean;
  teamPayload?: CreateChatPayload['team'];
  useAutoScene: boolean;
}): CreateChatPayload {
  const createBody: CreateChatPayload = {
    title: args.title,
    workspaceId: args.workspaceId || undefined,
  };
  if (args.directBot) {
    createBody.directBot = args.directBot;
  } else if (args.useFabel) {
    createBody.fabelOrchestrate = true;
    if (args.trimmedText) createBody.autoScenePrompt = args.trimmedText;
    if (args.activeFabel) {
      createBody.fabelPlan = args.activeFabel.plan;
      // Only attach Fabel's API-model team when not running in CLI driver mode; CLI mode rejects API model IDs.
      if (args.driverMode !== 'cli') {
        createBody.team = args.activeFabel.team;
      }
    }
  } else if (args.mode === 'pipeline') {
    createBody.pipeline = { preset: args.preset, auto: args.auto };
  } else if (args.teamPayload) {
    createBody.team = args.teamPayload;
  } else if (args.useAutoScene && args.trimmedText) {
    createBody.autoSceneRoute = true;
    createBody.autoScenePrompt = args.trimmedText;
  }
  return createBody;
}

export function useChatSend(options: SendOptions) {
  const { chat, fresh, ready, dispatch, workspace, teamConfiguration, scripted } = options;
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [draftError, setDraftError] = useState('');
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [costConfirmed, setCostConfirmed] = useState(readCostConfirmed);
  const [mode, setMode] = useState<'normal' | 'pipeline'>('normal');
  const [preset, setPreset] = useState('');
  const [auto, setAuto] = useState(false);
  const [teamDraft, setTeamDraft] = useState<TeamDraft>(() => ({ ...DEFAULT_TEAM_DRAFT, members: [] }));
  const [smartTarget, setSmartTarget] = useState<SmartRouteTarget>('auto');
  const [fabelPreview, setFabelPreview] = useState<FabelOrchestrateResponse | null>(null);
  const [steeringAck, setSteeringAck] = useState(false);
  const clientMessageId = useRef<string>(newId());
  const created = useRef('');
  const opts = useRef(options);
  opts.current = options;
  const slot = fresh ? 'new' : chat?.id ?? '';
  // A chat starts with its first accepted message. Until then project, team and pipeline can be chosen, also in a chat
  // that exists because its first message was refused.
  const unstarted = fresh || !chat?.turns.length;

  useEffect(() => {
    if (!ready || !slot) return;
    const draft = readDraft(slot);
    setInput(slot === 'new' && opts.current.demoParam ? FIXED_DEMO_PROMPT : draft.text);
    clientMessageId.current = draft.clientMessageId;
    setError(draft.error);
    setDraftError(draft.error);
    const setup = !unstarted ? null : slot === 'new' || draft.setup ? draft : setupOf(chat!);
    if (setup) {
      // A new chat keeps the folder that was just chosen in the side bar; a refused one has its own, or none.
      opts.current.setWorkspace(current => slot === 'new' && current || setup.workspaceId);
      setMode(setup.mode); setPreset(setup.preset); setAuto(setup.auto);
      setTeamDraft(seedLeadIfEmpty(setup.team, opts.current.teamConfiguration));
    }
    setSmartTarget(draft.smartTarget);
    setFabelPreview(null);
  }, [slot, ready]);

  useEffect(() => {
    if (!preset && options.defaultPreset) setPreset(options.defaultPreset);
  }, [options.defaultPreset, preset]);

  useEffect(() => {
    if (!teamConfiguration) return;
    setTeamDraft(current => seedLeadIfEmpty(current, teamConfiguration));
  }, [teamConfiguration]);

  const teamValidation = useMemo(
    () => unstarted && mode === 'normal' ? validateTeamDraft(teamDraft, teamConfiguration) : { valid: true, hasReviewer: false },
    [unstarted, mode, teamDraft, teamConfiguration],
  );

  const draftOf = (error: string) => JSON.stringify({
    text: input,
    clientMessageId: clientMessageId.current,
    error: error || undefined,
    ...(unstarted ? {
      workspaceId: workspace || undefined,
      mode,
      preset: mode === 'pipeline' ? preset : undefined,
      auto: mode === 'pipeline' ? auto : undefined,
      team: teamDraft.mode === 'custom' ? teamDraft : undefined,
    } : {}),
    smartTarget: smartTarget !== 'auto' ? smartTarget : undefined,
  });
  useEffect(() => {
    if (!ready || !slot || (fresh && created.current)) return;
    writeSession(draftKey(slot), draftOf(draftError));
  }, [slot, ready, fresh, unstarted, input, draftError, workspace, mode, preset, auto, teamDraft, smartTarget]);

  const addFiles = useCallback((files: File[]) => {
    setPending(current => {
      const room = Math.max(0, MAX_ATTACHMENT_BATCH - current.length);
      const checked = validateAttachmentFiles(files);
      const accepted = checked.accepted.slice(0, room);
      const errors = [checked.error, checked.accepted.length > room ? `每条消息最多附带 ${MAX_ATTACHMENT_BATCH} 个文件。` : undefined].filter(Boolean);
      if (errors.length) setError(errors.join(' '));
      return [...current, ...accepted.map(file => ({ id: newId(), file, status: 'queued' as const }))];
    });
  }, []);
  const patch = (id: string, value: Partial<PendingUpload>) => setPending(current => current.map(item => item.id === id ? { ...item, ...value } : item));
  async function uploadOne(chatId: string, item: PendingUpload): Promise<ChatAttachment | null> {
    if (item.attachment) return item.attachment;
    patch(item.id, { status: 'uploading', error: undefined });
    try {
      const attachment = await chatApi.uploadAttachment(chatId, { name: item.file.name, base64: await fileBase64(item.file), clientUploadId: item.id });
      patch(item.id, { status: 'uploaded', attachment });
      return attachment;
    } catch (cause) { patch(item.id, { status: 'failed', error: explain(cause, '附件上传失败') }); return null; }
  }
  async function retryUpload(item: PendingUpload) {
    const target = chat?.id ?? created.current;
    if (!target) { patch(item.id, { status: 'queued', error: undefined }); return; }
    await uploadOne(target, item);
  }
  async function removeUpload(item: PendingUpload) {
    const target = chat?.id ?? created.current;
    if (target && item.attachment) {
      try { await chatApi.deleteAttachment(target, item.attachment.id); }
      catch (cause) { setError(explain(cause, '附件移除失败')); return; }
    }
    setPending(current => current.filter(candidate => candidate.id !== item.id));
  }

  async function send(override?: { fabelOverride?: FabelOrchestrateResponse; bypassSmallModelGuard?: boolean }) {
    const text = input;
    const { messages, workspaceBusy } = opts.current;
    if ((!text.trim() && !pending.length) || sending || workspaceBusy) return;
    if ((fresh || !chat) && isFixedDemoPrompt(text)) {
      if (pending.length) { setError('固定演示只使用这条提示词，请先移除附件。'); return; }
      await opts.current.startDemo();
      return;
    }
    if (isFixedDemoId(chat?.id)) { setError('此会话是固定演示，请点击“重新演示”，或新建聊天处理其他需求。'); return; }
    if (!costConfirmed && !scripted) { setError('首次发送前，请明确确认本会话会消耗模型额度。'); return; }
    const mentionBot = detectMentionBot(text);
    const directBot = smartTarget === 'grokbot' || smartTarget === 'muse' ? smartTarget : mentionBot ?? undefined;
    const activeFabel = !directBot ? (override?.fabelOverride ?? fabelPreview) : null;
    const useFabel = !directBot && (smartTarget === 'fabel' || Boolean(activeFabel));
    const useAutoScene = !directBot && !useFabel && smartTarget === 'auto' && mode === 'normal' && teamDraft.mode !== 'custom';

    if (unstarted && mode === 'pipeline' && !directBot && !useFabel) {
      if (!workspace) { setError('流水线需要先授权一个项目目录。'); return; }
      if (!preset) { setError('请选择一个可用的流水线预设。'); return; }
    }
    if (unstarted && mode === 'normal' && !directBot && !useFabel && teamDraft.mode === 'custom' && !teamValidation.valid) {
      setError(teamValidation.error || '请完善自定义协作团队配置。');
      return;
    }
    const requestChat = !fresh ? chat : null;
    setSteeringAck(false);
    persistCostConfirmed();
    setSending(true); setError(''); setDraftError('');
    let createdId = '';
    try {
      const trimmedText = text.trim();
      const title = titleOf(trimmedText) || pending[0]?.file.name || '附件任务';
      const createBody = buildCreateChatPayload({
        title,
        workspaceId: workspace || undefined,
        trimmedText,
        directBot,
        useFabel,
        activeFabel,
        driverMode: opts.current.teamConfiguration?.driverMode,
        mode,
        preset,
        auto,
        teamPayload: teamValidation.payload,
        useAutoScene,
      });
      const existing = fresh ? null : chat;
      const target = !existing ? await chatApi.create(createBody) : unstarted ? await chatApi.setUp(existing.id, createBody) : existing;
      if (!existing) {
        createdId = target.id;
        created.current = target.id;
        opts.current.handoff.current = target.id;
        writeSession(draftKey(target.id), draftOf(''));
        writeSession(draftKey('new'), null);
      }
      if (target !== existing) dispatch({ type: 'chat', chat: target });
      const uploaded = await Promise.all(pending.map(item => uploadOne(target.id, item)));
      if (uploaded.some(item => !item)) throw new Error('部分附件上传失败。可在输入框上方重试后再次发送。');
      const sendOptions: SendMessageOptions = {};
      if (directBot) {
        sendOptions.directBot = directBot;
        sendOptions.autoDeployIfStopped = true;
      } else if (useFabel) {
        sendOptions.fabelOrchestrate = true;
      } else if (useAutoScene && trimmedText) {
        sendOptions.autoSceneRoute = true;
      }
      if (override?.bypassSmallModelGuard) sendOptions.bypassSmallModelGuard = true;
      const hasOptions = Object.keys(sendOptions).length > 0;
      const result = await chatApi.send(
        target.id,
        trimmedText ? text : '请处理这些附件。',
        clientMessageId.current,
        true,
        uploaded.map(item => item!.id),
        hasOptions ? sendOptions : undefined,
      );
      dispatch({ type: 'chat', chat: result.chat });
      dispatch({ type: 'message', message: result.message });
      if (result.assistantMessage) dispatch({ type: 'message', message: result.assistantMessage });
      if (result.messages?.length) {
        for (const extraMessage of result.messages) dispatch({ type: 'message', message: extraMessage });
      }
      if (!createdId && (result.turn?.directBot || result.turn?.guardOutcome === 'direct_answer' || result.turn?.guardOutcome === 'cancel_duplicate') && !result.assistantMessage && !result.messages?.length) {
        void chatApi.get(target.id).then(snapshot => dispatch({ type: 'snapshot', snapshot })).catch(() => undefined);
      }
      if (isSteeringAcknowledgement(requestChat, messages, result.chat.id, result.message)) setSteeringAck(true);
      setInput(''); setPending([]); setFabelPreview(null); writeSession(draftKey(target.id), null); clientMessageId.current = newId();
      window.dispatchEvent(new Event('workbench:chat-created'));
    } catch (cause) {
      const message = explain(cause, '发送失败，草稿已保留');
      setError(message); setDraftError(message);
      if (createdId) writeSession(draftKey(createdId), draftOf(message));
    } finally {
      setSending(false);
      if (createdId) {
        window.dispatchEvent(new Event('workbench:chat-created'));
        location.hash = `/?chat=${encodeURIComponent(createdId)}`;
      }
    }
  }

  async function retryBypassGuard(text: string) {
    const target = chat;
    if (!target || !text.trim() || sending) return;
    if (isFixedDemoId(target.id)) return;
    setSending(true); setError('');
    try {
      const result = await chatApi.send(target.id, text, newId(), true, undefined, { bypassSmallModelGuard: true });
      dispatch({ type: 'chat', chat: result.chat });
      dispatch({ type: 'message', message: result.message });
      if (result.assistantMessage) dispatch({ type: 'message', message: result.assistantMessage });
      if (result.messages?.length) {
        for (const extraMessage of result.messages) dispatch({ type: 'message', message: extraMessage });
      }
    } catch (cause) {
      setError(explain(cause, '忽略去重重试失败'));
    } finally {
      setSending(false);
    }
  }

  const launchFabelPlan = (preview: FabelOrchestrateResponse) => {
    setFabelPreview(preview);
    void send({ fabelOverride: preview });
  };

  const confirmCost = (checked: boolean) => setCostConfirmed(checked);
  const revokeCost = () => { revokeCostConfirmation(); setCostConfirmed(false); };
  return {
    input, setInput, error, setError, sending, setSending, pending, addFiles, retryUpload, removeUpload, send, retryBypassGuard,
    costConfirmed, confirmCost, revokeCost, mode, setMode, preset, setPreset, auto, setAuto, teamDraft, setTeamDraft, teamValidation, steeringAck,
    smartTarget, setSmartTarget, fabelPreview, setFabelPreview, launchFabelPlan,
    resetDraft: () => { setInput(''); setPending([]); setFabelPreview(null); setSmartTarget('auto'); setTeamDraft({ ...DEFAULT_TEAM_DRAFT, members: [] }); writeSession(draftKey('new'), null); clientMessageId.current = newId(); },
    newMessageId: newId,
  };
}
