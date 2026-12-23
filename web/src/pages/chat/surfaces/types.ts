// Shared types and helpers of the panes on the right side of the workbench.
import type { IconName } from '../../../components/ui';
import type { ReceiptEntry } from '../../../lib/receipts';

export type WorkspaceSurface = 'receipt' | 'diff' | 'terminal' | 'preview' | 'observatory' | 'arena';

/** What the newest receipt says, for the tab. */
export type ReceiptStatus = 'running' | NonNullable<ReceiptEntry['verdict']>;

export type LayoutPreset =
  | 'focus-chat'
  | 'receipt'
  | 'observatory'
  | 'code-diff'
  | 'terminal'
  | 'preview'
  | 'arena';

export interface DiffReviewNote {
  id: string;
  file: string;
  startLine: number;
  endLine: number;
  comment: string;
  codeSnippet?: string;
  tag?: 'bug' | 'refactor' | 'security' | 'perf' | 'style';
  createdAt: string;
}

export type TerminalOscState = 'idle' | 'working' | 'needs-you';

export interface SurfaceBadges {
  receipt?: ReceiptStatus;
  observatoryActive?: number;
  diffFiles?: number;
  diffAdded?: number;
  diffDeleted?: number;
  diffNotes?: number;
  terminalState?: TerminalOscState;
  terminalTabs?: number;
  previewPorts?: number;
  labsReady?: number;
  labsTotal?: number;
}

interface SurfaceDef {
  id: WorkspaceSurface;
  icon: IconName;
  zh: string;
  en: string;
  tipZh: string;
  tipEn: string;
}

export const WORKSPACE_SURFACES: ReadonlyArray<SurfaceDef> = [
  {
    id: 'receipt',
    icon: 'file',
    zh: '收据',
    en: 'Receipt',
    tipZh: '在干净的副本里跑检查，看真实的结果',
    tipEn: 'Run the checks in a clean copy and see how they really ended',
  },
  {
    id: 'diff',
    icon: 'review',
    zh: '改动',
    en: 'Changes',
    tipZh: '改了哪些文件、哪些行，可以逐行写意见',
    tipEn: 'What changed, file by file and line by line, with notes',
  },
  {
    id: 'terminal',
    icon: 'terminal',
    zh: '命令',
    en: 'Commands',
    tipZh: '在项目文件夹里运行命令，看输出',
    tipEn: 'Run commands in the project folder and read their output',
  },
  {
    id: 'preview',
    icon: 'monitor',
    zh: '预览',
    en: 'Preview',
    tipZh: '打开你在本机运行的网页，按桌面、平板和手机的尺寸看',
    tipEn: 'Look at a page that runs on this computer, in desktop, tablet and phone size',
  },
  {
    id: 'observatory',
    icon: 'activity',
    zh: '过程',
    en: 'Progress',
    tipZh: '现在谁在做什么，做到了哪一步',
    tipEn: 'Who is doing what right now, and how far they are',
  },
  {
    id: 'arena',
    icon: 'layers',
    zh: '更多',
    en: 'More',
    tipZh: '比较各家模型的回答、写给模型的备忘、搜索以前的对话',
    tipEn: 'Compare answers of several models, notes for the models, search in earlier chats',
  },
];

export const LAYOUT_PRESETS: ReadonlyArray<{ id: LayoutPreset; zh: string; en: string }> = [
  { id: 'receipt', zh: '对话和收据', en: 'Chat and receipt' },
  { id: 'code-diff', zh: '对话和改动', en: 'Chat and changes' },
  { id: 'terminal', zh: '对话和命令', en: 'Chat and commands' },
  { id: 'preview', zh: '对话和预览', en: 'Chat and preview' },
  { id: 'observatory', zh: '对话和过程', en: 'Chat and progress' },
  { id: 'focus-chat', zh: '只看对话', en: 'Chat only' },
];

export interface PresetPlan {
  surface: WorkspaceSurface;
  collapsed: boolean;
  /** Fraction of workspace width for the chat thread (null = default ~0.44). */
  fraction: number | null;
}

export const SURFACE_STORAGE_KEY = 'apex:workbench:surface:v3';

export function resolveLayoutPreset(preset: LayoutPreset): PresetPlan {
  switch (preset) {
    case 'focus-chat':
      return { surface: 'receipt', collapsed: true, fraction: null };
    case 'code-diff':
      return { surface: 'diff', collapsed: false, fraction: 0.38 };
    case 'terminal':
      return { surface: 'terminal', collapsed: false, fraction: 0.44 };
    case 'preview':
      return { surface: 'preview', collapsed: false, fraction: 0.40 };
    case 'arena':
      return { surface: 'arena', collapsed: false, fraction: 0.44 };
    case 'observatory':
      return { surface: 'observatory', collapsed: false, fraction: 0.44 };
    case 'receipt':
    default:
      return { surface: 'receipt', collapsed: false, fraction: 0.48 };
  }
}

export function isWorkspaceSurface(value: unknown): value is WorkspaceSurface {
  return (
    value === 'receipt' ||
    value === 'observatory' ||
    value === 'diff' ||
    value === 'terminal' ||
    value === 'preview' ||
    value === 'arena'
  );
}

export function readStoredSurface(): WorkspaceSurface {
  try {
    const raw = localStorage.getItem(SURFACE_STORAGE_KEY);
    return isWorkspaceSurface(raw) ? raw : 'receipt';
  } catch {
    return 'receipt';
  }
}

export function writeStoredSurface(surface: WorkspaceSurface): void {
  try {
    localStorage.setItem(SURFACE_STORAGE_KEY, surface);
  } catch {
    /* ignore storage errors */
  }
}

/** Does something on the chat page and opens that page first when another one is shown. An open chat stays open. */
export function onChatPage(action: () => void): void {
  const shown = () => document.querySelector('.chat-work') !== null;
  if (shown()) { action(); return; }
  window.location.hash = '/';
  const until = Date.now() + 10_000;
  const wait = window.setInterval(() => {
    if (!shown() && Date.now() < until) return;
    window.clearInterval(wait);
    if (shown()) window.setTimeout(action, 60);
  }, 50);
}

/** Dispatches a structured prompt straight into the active chat Composer. */
export function dispatchInjectPrompt(detail: {
  text: string;
  mode?: 'route' | 'fabel' | 'chat';
  target?: 'auto' | 'fabel' | 'grokbot' | 'muse';
  source?: string;
}): void {
  window.dispatchEvent(new CustomEvent('apex:inject-prompt', { detail }));
}

export function dispatchSwitchSurface(surface: WorkspaceSurface): void {
  window.dispatchEvent(new CustomEvent('apex:switch-surface', { detail: { surface } }));
}

export function dispatchApplyLayout(preset: LayoutPreset): void {
  window.dispatchEvent(new CustomEvent('apex:apply-layout', { detail: { preset } }));
}

export function dispatchOpenFolderPicker(): void {
  window.dispatchEvent(new CustomEvent('apex:open-folder-picker'));
}

/** Shows how an agent hands in a receipt by itself (ReceiptPane). */
export const RECEIPT_HOOK_EVENT = 'apex:receipt-hook';
export function dispatchReceiptHook(): void {
  dispatchSwitchSurface('receipt');
  window.setTimeout(() => window.dispatchEvent(new CustomEvent(RECEIPT_HOOK_EVENT)), 0);
}

export function dispatchOpenQuickSetup(): void {
  window.dispatchEvent(new CustomEvent('apex:open-quick-setup'));
}
