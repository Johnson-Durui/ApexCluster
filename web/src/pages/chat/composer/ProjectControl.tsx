// Project control (BUILD-SPEC-B §4.7): one popover replaces 添加项目 + 已有项目 for a new chat; an existing chat shows a
// read-only chip, and an existing chat that is still loading (or failed to load) shows a disabled placeholder chip,
// never the new-chat picker (§4.6). Revoking a grant asks inline (no window.confirm). A successful OS folder pick
// closes the popover, as choosing from the list does.
import { useRef, useState } from 'react';
import Popover from '../../../components/Popover';
import { Icon } from '../../../components/ui';
import type { ChatRecord, WorkspaceGrant } from '../../../lib/chat-api';
import { useI18n } from '../../../lib/i18n';

/** Runs the OS folder pick; closes the panel only when a folder was selected and the panel is still open. */
export async function chooseAndClose(choose: () => Promise<boolean> | void, isOpen: () => boolean, close: () => void): Promise<void> {
  const picked = await choose();
  if (picked === true && isOpen()) close();
}

/** Popover's close returns focus to its trigger; keep focus where it is when the user has already moved it elsewhere. */
const closeKeepingFocus = (close: () => void) => () => {
  const keep = document.activeElement;
  close();
  if (keep instanceof HTMLElement && keep !== document.body && !keep.closest('.project-pop')) keep.focus({ preventScroll: true });
};

export function ProjectControl({ chat, unavailable = false, workspaces, selected, busy, sending, nativePicker, onSelect, onChoose, onOpenBrowserPicker, onRevoke }: {
  chat: ChatRecord | null;
  /** An existing chat that is not loaded: 'loading' (skeleton) or 'failed'. Shows a disabled chip instead of the picker. */
  unavailable?: false | 'loading' | 'failed';
  workspaces: WorkspaceGrant[];
  selected: string;
  busy: boolean;
  sending: boolean;
  nativePicker?: boolean;
  onSelect(id: string): void;
  /** Resolves to true when a folder was picked and selected. */
  onChoose(): Promise<boolean> | void;
  /** Opens the browser-native FolderPickerModal + Git Worktree manager. */
  onOpenBrowserPicker?(): void;
  onRevoke(id: string): void;
}) {
  const { t } = useI18n();
  const [manage, setManage] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const open = useRef(false);
  const bound = workspaces.find(item => item.id === (chat?.workspaceId ?? selected));
  if (chat) {
    return <span className="workspace-chip c-pill is-static" title={bound?.path ?? (chat.workspaceId ? t('这段聊天用的文件夹现在打不开', 'The folder of this chat cannot be opened right now') : t('这段聊天没有选项目文件夹', 'No project folder was chosen for this chat'))}>
      <Icon name={chat.workspaceId ? 'folder' : 'monitor'} size={14} /><span>{bound?.name ?? (chat.workspaceId ? t('文件夹打不开', 'Folder not available') : t('只聊天', 'Chat only'))}</span>
    </span>;
  }
  if (unavailable) {
    const words = unavailable === 'loading' ? t('项目文件夹…', 'Project folder…') : t('项目文件夹打不开', 'Project folder not available');
    return <span className="workspace-chip c-pill is-static is-unavailable" aria-disabled="true" title={unavailable === 'loading' ? t('正在打开这段聊天', 'Opening this chat') : t('聊天没有打开，所以不知道它用的是哪个文件夹', 'This chat did not open, so its folder is not known')}>
      <Icon name="folder" size={14} /><span>{words}</span>
    </span>;
  }
  const pickerOff = nativePicker === false;
  return <Popover label={t('项目文件夹', 'Project folder')} placement="up" buttonClassName="c-pill workspace-open" panelClassName="project-pop" onOpenChange={next => { open.current = next; }}
    button={<><Icon name="folder" size={14} /><span>{bound ? bound.name : t('选项目文件夹', 'Choose a project folder')}</span><Icon name="chevron-down" size={12} /></>}>
    {close => <>
      <h2>{t('项目文件夹', 'Project folder')}</h2>
      <label className="field"><span className="sr-only">{t('选过的文件夹', 'Folders chosen before')}</span>
        <select value={selected} disabled={sending || busy} onChange={event => { onSelect(event.target.value); close(); }}>
          <option value="">{t('只聊天，不碰任何文件', 'Chat only, no files are touched')}</option>
          {workspaces.map(item => <option key={item.id} value={item.id}>{item.name} — {item.path}</option>)}
        </select>
      </label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button
          type="button"
          className="btn sm primary workspace-choose"
          disabled={sending || busy}
          onClick={() => {
            closeKeepingFocus(close)();
            if (onOpenBrowserPicker) onOpenBrowserPicker();
            else window.dispatchEvent(new CustomEvent('apex:open-folder-picker'));
          }}
        >
          <Icon name="folder" size={14} />
          {t('选文件夹…', 'Choose a folder…')}
        </button>
        {!pickerOff ? (
          <button
            type="button"
            className="btn sm workspace-choose"
            onClick={() => void chooseAndClose(onChoose, () => open.current, closeKeepingFocus(close))}
            disabled={sending || busy}
          >
            <Icon name="monitor" size={14} />
            {busy ? t('等你选好…', 'Waiting for you to choose…') : t('用系统的窗口选', 'Use the system window')}
          </button>
        ) : null}
      </div>
      <p className="muted">{t('改动会写进你选的文件夹。想先在一份单独的副本里改（git worktree），点“选文件夹”，在那里新建一份。', 'Changes are written into the folder you choose. To work in a separate copy first (git worktree), choose a folder and make one there.')}</p>
      {workspaces.length ? <div className="workspace-manage">
        <button type="button" className="btn-reset manage-toggle" aria-expanded={manage} onClick={() => setManage(value => !value)}><Icon name={manage ? 'chevron-down' : 'chevron-right'} size={12} />{t('选过的文件夹', 'Folders chosen before')}</button>
        {manage ? <ul className="workspace-grants">{workspaces.map(item => <li key={item.id}>
          <span><b>{item.name}</b><small className="mono">{item.path}</small></span>
          {confirming === item.id ? <span className="grant-confirm" role="group" aria-label={t('不再使用这个文件夹', 'Stop using this folder')}>
            <span>{t(`以后不再让它读写“${item.name}”？正在用它的任务会停下。`, `Stop reading and writing in “${item.name}”? Tasks that use it will stop.`)}</span>
            <button type="button" className="btn danger sm" disabled={busy || sending} onClick={() => { setConfirming(null); onRevoke(item.id); }}>{t('不再使用', 'Stop using it')}</button>
            <button type="button" className="btn ghost sm" onClick={() => setConfirming(null)}>{t('返回', 'Back')}</button>
          </span> : <button type="button" className="btn ghost sm" disabled={busy || sending} onClick={() => setConfirming(item.id)}>{t('不再使用', 'Stop using it')}</button>}
        </li>)}</ul> : null}
      </div> : null}
    </>}
  </Popover>;
}
