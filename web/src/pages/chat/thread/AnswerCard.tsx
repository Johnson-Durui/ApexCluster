// Messages in the log (BUILD-SPEC-B §4.3.5): user bubble, the assistant's final answer as a document card, system notes
// and gate receipts. Every article starts with an sr-only role label. Classes chat-message.{role} and .message-text kept.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage } from '../../../lib/chat-api';
import { Icon, Tag } from '../../../components/ui';
import { useI18n } from '../../../lib/i18n';
import { MarkdownRich } from '../../../components/markdown/MarkdownRich';
import { GateReceipt } from './GateReceipt';
import { SeatMark, seatStyle } from './seats';

const clock = (at: string) => {
  const value = Date.parse(at);
  return Number.isFinite(value) ? new Date(value).toLocaleTimeString('zh-CN', { hour12: false }) : '';
};

function CopyButton({ text }: { text: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    try { await navigator.clipboard.writeText(text); }
    catch { return; }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  }
  return <>
    <button type="button" className="btn sm ghost answer-copy" onClick={() => void copy()}><Icon name="copy" size={13} />{t('复制', 'Copy')}</button>
    <span className="answer-copied" role="status">{copied ? t('已复制', 'Copied') : ''}</span>
  </>;
}

export function AnswerCard({ message, lead, seat, demo, fresh }: { message: ChatMessage; lead: string; seat?: string; demo: boolean; fresh: boolean }) {
  const { t } = useI18n();
  return <article className={`chat-message assistant answer${fresh ? ' is-fresh' : ''}`} data-seat={seat} style={seatStyle(seat)}>
    <span className="sr-only message-role">{lead} · {t('最终回复', 'answer')}</span>
    <header className="answer-head">
      <SeatMark seat={seat} /><b aria-hidden="true">{lead} · {t('最终回复', 'answer')}</b>
      {demo ? <Tag tone="mock">{t('▷ 预设演示', '▷ Prepared example')}</Tag> : null}
      <span className="mono answer-time">{clock(message.createdAt)}</span>
      <CopyButton text={message.text} />
    </header>
    <div className="message-text"><MarkdownRich text={message.text} /></div>
  </article>;
}

export function MessageItem({ message, lead, seat, demo, fresh, attachments, id }: { message: ChatMessage; lead: string; seat?: string; demo: boolean; fresh: boolean; attachments?: ReactNode; id?: string }) {
  const { t } = useI18n();
  if (message.pipelineGate) return <GateReceipt message={message} fresh={fresh} />;
  if (message.role === 'assistant') return <AnswerCard message={message} lead={lead} seat={seat} demo={demo} fresh={fresh} />;
  if (message.role === 'system') {
    return <article id={id} className="chat-message system"><span className="sr-only message-role">{t('系统', 'System')}</span><div className="message-text">{message.text}</div></article>;
  }
  return <article id={id} className={`chat-message user${fresh ? ' is-fresh' : ''}`}>
    <span className="sr-only message-role">{t('你', 'You')}</span>
    <div className="message-text">{message.text}</div>
    {attachments}
    <div className="message-meta"><span className="mono">{clock(message.createdAt)}</span></div>
  </article>;
}
