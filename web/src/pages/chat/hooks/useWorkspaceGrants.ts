// Workspace grants and global capabilities: the authorised project directories, the OS folder picker (polled every
// 700ms until chosen), and revoke. Errors are reported through `onError` (the composer strip). `choose` resolves to
// true only when a folder was picked and selected, so the project popover can close itself (as the baseline did).
import { useCallback, useEffect, useRef, useState } from 'react';
import { chatApi, type ChatCapabilities, type WorkspaceGrant } from '../../../lib/chat-api';
import { explain } from './explain';

/** `#/?new=1&folder=<id>` (side bar) starts a new chat in that folder. It is taken once and leaves the address. */
function takeFolder(): string {
  const [path, query = ''] = window.location.hash.split('?');
  const params = new URLSearchParams(query);
  const id = params.get('folder') ?? '';
  if (!id) return '';
  params.delete('folder');
  window.history.replaceState(window.history.state, '', `${path}?${params}`);
  return id;
}

const LAST = 'workbench:last-project';
function rememberProject(id: string): void {
  try { localStorage.setItem(LAST, id); } catch { /* without a store the newest one stands first */ }
}
/** The projects that can be used, the one that was used last first, then the newest. */
export function projectsByUse(workspaces: readonly WorkspaceGrant[]): WorkspaceGrant[] {
  let last: string | null = null;
  try { last = localStorage.getItem(LAST); } catch { /* as above */ }
  return workspaces.filter(item => item.active).sort((a, b) => Number(b.id === last) - Number(a.id === last) || b.grantedAt.localeCompare(a.grantedAt));
}

export function useWorkspaceGrants(onError: (message: string) => void) {
  const [workspaces, setWorkspaces] = useState<WorkspaceGrant[]>([]);
  const [globalCapabilities, setGlobalCapabilities] = useState<ChatCapabilities | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const pickerAbort = useRef<AbortController | null>(null);
  const [revision, setRevision] = useState(0);
  const report = useRef(onError);
  report.current = onError;

  useEffect(() => {
    const changed = () => setRevision(value => value + 1);
    window.addEventListener('workbench:capabilities-changed', changed);
    return () => window.removeEventListener('workbench:capabilities-changed', changed);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([chatApi.workspaces(controller.signal), chatApi.capabilities(controller.signal)]).then(([grants, capabilities]) => {
      if (controller.signal.aborted) return;
      if (grants.status === 'fulfilled') setWorkspaces(grants.value.filter(item => item.active));
      if (capabilities.status === 'fulfilled') setGlobalCapabilities(capabilities.value);
    });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => { if (selected) rememberProject(selected); }, [selected]);
  useEffect(() => () => pickerAbort.current?.abort(), []);
  useEffect(() => {
    const read = () => { const id = takeFolder(); if (id) setSelected(id); };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  const choose = useCallback(async (): Promise<boolean> => {
    if (busy || (pickerAbort.current && !pickerAbort.current.signal.aborted)) return false;
    pickerAbort.current?.abort();
    const controller = new AbortController();
    pickerAbort.current = controller;
    setBusy(true);
    report.current('');
    try {
      let selection = await chatApi.selectWorkspace();
      while (selection.status === 'pending' && !controller.signal.aborted) {
        await new Promise(resolve => window.setTimeout(resolve, 700));
        selection = await chatApi.pollWorkspace(selection.requestId, controller.signal);
      }
      if (selection.status === 'selected' && selection.workspace) {
        const workspace = selection.workspace;
        setWorkspaces(current => [...current.filter(item => item.id !== workspace.id), workspace]);
        setSelected(workspace.id);
        return true;
      }
      if (!controller.signal.aborted) report.current('未选择目录，现有授权不受影响。');
      return false;
    } catch (cause) { if (!controller.signal.aborted) report.current(explain(cause, '目录选择失败')); return false; }
    finally {
      if (pickerAbort.current === controller) pickerAbort.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [busy]);

  const adoptWorkspace = useCallback((workspace: { id: string; path: string; name?: string }) => {
    const grant: WorkspaceGrant = {
      id: workspace.id,
      name: workspace.name || workspace.path.split(/[\\/]/).filter(Boolean).pop() || workspace.path,
      path: workspace.path,
      version: 1,
      active: true,
      grantedAt: new Date().toISOString(),
    };
    setWorkspaces(current => [...current.filter(item => item.id !== grant.id), grant]);
    setSelected(grant.id);
    window.dispatchEvent(new Event('workbench:capabilities-changed'));
  }, []);

  const revoke = useCallback(async (id: string) => {
    setBusy(true);
    report.current('');
    try {
      await chatApi.revokeWorkspace(id);
      setWorkspaces(current => current.filter(item => item.id !== id));
      setSelected(current => current === id ? '' : current);
      window.dispatchEvent(new Event('workbench:capabilities-changed'));
    } catch (cause) { report.current(explain(cause, '撤销工作区授权失败')); }
    finally { setBusy(false); }
  }, []);

  return { workspaces, globalCapabilities, selected, setSelected, busy, choose, adoptWorkspace, revoke };
}
