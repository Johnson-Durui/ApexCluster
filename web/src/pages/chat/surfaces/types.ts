// Shared types and helpers for ApexCluster v2.0 multi-surface workbench panes.

export type WorkspaceSurface = 'observatory' | 'diff' | 'terminal' | 'preview' | 'arena';

export type LayoutPreset =
  | 'focus-chat'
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

export interface PresetPlan {
  surface: WorkspaceSurface;
  collapsed: boolean;
  /** Fraction of workspace width for the chat thread (null = default ~0.44). */
  fraction: number | null;
}

export const SURFACE_STORAGE_KEY = 'apex:workbench:surface:v2';

export function resolveLayoutPreset(preset: LayoutPreset): PresetPlan {
  switch (preset) {
    case 'focus-chat':
      return { surface: 'observatory', collapsed: true, fraction: null };
    case 'code-diff':
      return { surface: 'diff', collapsed: false, fraction: 0.38 };
    case 'terminal':
      return { surface: 'terminal', collapsed: false, fraction: 0.44 };
    case 'preview':
      return { surface: 'preview', collapsed: false, fraction: 0.40 };
    case 'arena':
      return { surface: 'arena', collapsed: false, fraction: 0.44 };
    case 'observatory':
    default:
      return { surface: 'observatory', collapsed: false, fraction: 0.44 };
  }
}

export function isWorkspaceSurface(value: unknown): value is WorkspaceSurface {
  return (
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
    return isWorkspaceSurface(raw) ? raw : 'observatory';
  } catch {
    return 'observatory';
  }
}

export function writeStoredSurface(surface: WorkspaceSurface): void {
  try {
    localStorage.setItem(SURFACE_STORAGE_KEY, surface);
  } catch {
    /* ignore storage errors */
  }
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

export function dispatchOpenQuickSetup(): void {
  window.dispatchEvent(new CustomEvent('apex:open-quick-setup'));
}
