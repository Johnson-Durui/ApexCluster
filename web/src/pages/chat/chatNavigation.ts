import type { StatusKind } from '../../components/ui';
import type { ChatSummary } from '../../lib/chat-api';
import { acceptanceView } from './acceptance';

const statusLabels: Record<string, string> = {
  idle: '尚未开始',
  queued: '排队中',
  running: '执行中',
  waiting_user: '等待你回答',
  waiting_children: '等待子任务',
  completed: '已完成',
  failed: '已失败',
  cancelled: '已停止',
  interrupted: '已中断',
  blocked: '会话受阻',
};

const statusKinds: Record<string, StatusKind> = {
  idle: 'idle',
  queued: 'queue',
  running: 'run',
  waiting_user: 'you',
  waiting_children: 'child',
  completed: 'ok',
  failed: 'err',
  cancelled: 'stop',
  interrupted: 'err',
  blocked: 'block',
};

const statusLabelsEn: Record<string, string> = {
  idle: 'Not started',
  queued: 'Queued',
  running: 'Running',
  waiting_user: 'Needs You',
  waiting_children: 'Waiting',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
  blocked: 'Blocked',
};

export function chatStatusLabel(status: string, locale: 'zh' | 'en' = 'zh'): string {
  if (locale === 'en') return statusLabelsEn[status] ?? 'Unknown';
  return statusLabels[status] ?? '状态未知';
}

/** Status glyph/colour kind for a chat status (glyph + word + colour, never colour alone). Unknown → idle. */
export function chatStatusKind(status: string): StatusKind {
  return statusKinds[status] ?? 'idle';
}

/** One entry of the chat list: what it waits for or how it ended. The reason is a plain sentence to show beside it. */
export function chatListState(chat: Pick<ChatSummary, 'status' | 'gate' | 'acceptance' | 'problem'>, locale: 'zh' | 'en' = 'zh'): { kind: StatusKind; label: string; className?: string; reason?: string } {
  const en = locale === 'en';
  if (chat.problem) return { kind: 'err', label: en ? 'Cannot be opened' : '打不开', reason: chat.problem };
  if (chat.gate) return { kind: 'you', label: en ? `Your decision · Gate ${chat.gate}` : `等你决定 · 关卡 ${chat.gate}` };
  return (chat.status === 'completed' && acceptanceView(chat.acceptance, locale)) || { kind: chatStatusKind(chat.status), label: chatStatusLabel(chat.status, locale) };
}

export function parseChatHash(hash: string): { chatId: string | null; newChat: boolean } {
  const query = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '';
  const params = new URLSearchParams(query);
  return { chatId: params.get('chat'), newChat: params.get('new') === '1' };
}
