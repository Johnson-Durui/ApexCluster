// The composer: the text (Enter sends, Shift+Enter starts a new line, IME-safe), one row of controls (files, folder, who
// works on it) and one line below. Errors of sending stand above the form; everything else is said next to its cause.
import { useState, type ReactNode, type RefObject } from 'react';
import { Icon } from '../../../components/ui';
import type { ChatAttachment } from '../../../lib/chat-api';
import { useI18n } from '../../../lib/i18n';
import { missingForSend } from './costConfirm';

export type PendingUpload = { id: string; file: File; status: 'queued' | 'uploading' | 'uploaded' | 'failed'; error?: string; attachment?: ChatAttachment };

export interface ComposerProps {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  input: string;
  onInput(value: string): void;
  onSubmit(): void;
  /** New chat (no chat record yet). */
  fresh: boolean;
  fixedDemo: boolean;
  demoInput: boolean;
  /** 'failed': the chat could not be loaded (nothing can be sent); 'loading': the skeleton is showing. */
  unavailable: false | 'loading' | 'failed';
  sending: boolean;
  workspaceBusy: boolean;
  canStop: boolean;
  stopping: boolean;
  onStop(): void;
  pending: PendingUpload[];
  maxFiles: number;
  onFiles(files: File[]): void;
  onRetryUpload(item: PendingUpload): void;
  onRemoveUpload(item: PendingUpload): void;
  error: string;
  costConfirmed: boolean;
  onCostConfirm(checked: boolean): void;
  onCostRevoke(): void;
  steeringAck: boolean;
  pipeline: { mode: 'normal' | 'pipeline'; workspace: boolean; preset: boolean };
  team?: { custom: boolean; invalid: boolean; reason?: string };
  /** What the workbench has to say about this message (a plan, a bot that does not run); usually nothing. */
  notes?: ReactNode;
  project: ReactNode;
  /** Who works on it (WhoWorks). */
  who: ReactNode;
  /** Every model here only plays back answers (npm run demo): nothing to pay, nothing to confirm. */
  scripted?: boolean;
  injectedSource?: string;
  onDismissInjected?(): void;
}

type Translate = (zh: string, en: string) => string;
const uploadWords = (item: PendingUpload, t: Translate) => item.status === 'queued' ? t('等待上传', 'waiting') : item.status === 'uploading' ? t('上传中…', 'uploading…') : item.status === 'uploaded' ? t('已上传，等待发送', 'uploaded, not sent yet') : item.error ?? t('上传失败', 'upload failed');

export function Composer(props: ComposerProps) {
  const { input, sending, workspaceBusy, canStop, pending, fresh, pipeline, team } = props;
  const { t, locale } = useI18n();
  const unavailable = Boolean(props.unavailable);
  const [dragging, setDragging] = useState(false);
  const [fileInput, setFileInput] = useState<HTMLInputElement | null>(null);
  const hasContent = Boolean(input.trim()) || pending.length > 0;
  const pipelineBlocked = fresh && pipeline.mode === 'pipeline' && (!pipeline.workspace || !pipeline.preset);
  const teamBlocked = fresh && pipeline.mode === 'normal' && Boolean(team?.custom && team.invalid);
  const disabled = unavailable || sending || workspaceBusy || !hasContent || pipelineBlocked || teamBlocked;
  const reason = props.unavailable === 'loading' ? t('正在打开这段聊天', 'Opening this chat') : unavailable ? t('无法发送：聊天没有打开', 'Cannot send: this chat did not open') : sending ? t('发送中', 'Sending') : !hasContent ? t('先写点什么，或者放一个附件', 'Write something or attach a file first')
    : fresh && pipeline.mode === 'pipeline' && !pipeline.workspace ? t('先选一个项目文件夹', 'Choose a project folder first') : pipelineBlocked ? t('先选用哪一组', 'Choose which team first') : teamBlocked ? (team?.reason || t('先把人挑好', 'Finish choosing who works on it')) : canStop ? t('补一句', 'Add to it') : t('发送', 'Send');
  const demo = props.fixedDemo || props.demoInput;
  const missing = missingForSend({ hasContent, costConfirmed: props.costConfirmed, needsCost: !demo && !props.scripted, pipeline: fresh && pipeline.mode === 'pipeline', workspace: pipeline.workspace, preset: pipeline.preset, teamInvalid: teamBlocked }, locale);
  const showMissing = !unavailable && missing.length > 0 && (hasContent || (fresh && pipeline.mode === 'pipeline') || teamBlocked);

  return <div className="composer-dock">
    {props.error ? <p className="chat-error compose-error" role="alert">{props.error}</p> : null}
    <form className={`chat-compose glass-strong${dragging ? ' is-dragging' : ''}`} aria-disabled={unavailable || undefined}
      onDragEnter={event => { event.preventDefault(); if (!unavailable) setDragging(true); }}
      onDragOver={event => event.preventDefault()}
      onDragLeave={event => { if (event.currentTarget === event.target) setDragging(false); }}
      onDrop={event => { event.preventDefault(); setDragging(false); if (!unavailable) props.onFiles([...event.dataTransfer.files]); }}
      onSubmit={event => { event.preventDefault(); if (!unavailable) props.onSubmit(); }}>
      {props.notes}
      {props.injectedSource ? (
        <div className="compose-injected-banner" role="status">
          <span>
            <strong>{t('已放进来：', 'Put in from: ')}</strong>
            {props.injectedSource}
          </span>
          {props.onDismissInjected ? (
            <button type="button" className="btn-reset" onClick={props.onDismissInjected} aria-label={t('知道了', 'Got it')}>
              ×
            </button>
          ) : null}
        </div>
      ) : null}
      {pending.length ? <ul className="pending-attachments" aria-label={t('要发送的附件', 'Attachments to send')}>{pending.map(item => <li key={item.id} className={`is-${item.status}`}>
        <Icon name="file" size={13} /><b>{item.file.name}</b><small>{uploadWords(item, t)}</small>
        {item.status === 'failed' ? <button type="button" className="btn-reset" onClick={() => props.onRetryUpload(item)}>{t('重试', 'Retry')}</button> : null}
        <button type="button" className="btn-reset" disabled={item.status === 'uploading'} onClick={() => props.onRemoveUpload(item)} aria-label={`${t('移除', 'Remove')} ${item.file.name}`}>{t('移除', 'Remove')}</button>
      </li>)}</ul> : null}
      <textarea ref={props.inputRef} name="message" autoComplete="off" value={input} readOnly={sending} disabled={unavailable}
        onChange={event => props.onInput(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!unavailable) props.onSubmit();
        }}
        placeholder={canStop ? t('补一句，或者换个方向…', 'Add something, or change direction…') : fresh ? t('例如：导出的表格用 Excel 打开是乱码，修好它，再补一条测试', 'For example: exported tables open with broken characters in Excel. Fix it and add a test') : t('接着说…', 'Go on…')} aria-label={t('聊天输入', 'Message')} rows={2} />
      <div className="compose-toolbar">
        <input ref={setFileInput} className="sr-only" type="file" multiple tabIndex={-1} aria-hidden="true" onChange={event => { props.onFiles([...(event.target.files ?? [])]); event.target.value = ''; }} />
        <button type="button" className="btn ghost attach-button" disabled={unavailable || demo || sending || pending.length >= props.maxFiles} onClick={() => fileInput?.click()}><Icon name="plus" size={15} /><span>{t('附件', 'Attach')}</span></button>
        {props.project}
        <span className="grow" />
        {props.who}
        {canStop ? <button type="button" className="compose-stop" onClick={props.onStop} disabled={props.stopping} aria-label={props.stopping ? t('正在停下', 'Stopping') : t('停下', 'Stop')} title={t('停下', 'Stop')}><Icon name="stop" size={13} /></button> : null}
        <button type="submit" className="compose-send" disabled={disabled} aria-label={sending ? t('发送中', 'Sending') : canStop ? t('补一句', 'Add to it') : t('发送', 'Send')} title={reason}><Icon name="arrow-up" size={18} /></button>
      </div>
      {dragging ? <div className="drop-hint" aria-hidden="true">{t('松开，放进来', 'Drop to attach')}</div> : null}
    </form>
    <div className="compose-foot">
      <span className="foot-left">{props.unavailable === 'loading' ? null : unavailable ? <span className="bad-text">{t('无法发送：聊天没有打开', 'Cannot send: this chat did not open')}</span>
        : demo ? <span>{t('一段准备好的演示：不调用模型，也不写你的文件夹', 'A prepared example: no model is called and none of your folders is written to')}</span>
        : props.scripted ? <span>{t('它的回答是预先写好的，不调用模型', 'Its answers were written in advance, no model is called')}</span>
        : props.costConfirmed ? <span className="cost-confirmed"><span className="ok-text">✓</span> {t('已确认本会话会消耗模型额度', 'You agreed that this chat uses up your quota')} · <button type="button" className="btn-reset" onClick={props.onCostRevoke}>{t('撤销', 'Undo')}</button></span>
        : <label className="cost-confirm"><input type="checkbox" checked={false} onChange={event => props.onCostConfirm(event.target.checked)} />{t('我了解，发送会调用模型并消耗额度', 'I understand that sending calls a model and uses up my quota')}</label>}</span>
      <span className="foot-right" aria-live="polite">{unavailable || demo ? null : showMissing ? `${t('还差：', 'Still missing: ')}${missing.join(t('、', ', '))}`
        : <span role={props.steeringAck ? 'status' : undefined}>{props.steeringAck ? t('收到了。', 'Got it.') : canStop ? t('还在做，你可以随时补一句', 'Still working. You can add something at any time') : <span className="foot-keys">{t('Enter 发送，Shift + Enter 换行', 'Enter sends, Shift + Enter starts a new line')}</span>}</span>}</span>
    </div>
  </div>;
}
