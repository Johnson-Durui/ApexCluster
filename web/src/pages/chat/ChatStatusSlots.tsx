// What the chat page adds to the shell: the id to copy in the title, and in the status bar the connection, how far the
// current turn is and what it has used. Every cell appears only when there is something in it.
import { useEffect, useRef, useState } from 'react';
import { StatusCell, StatusCells, StatusConnection, StatusUsage } from '../../components/shell/ShellSlots';
import { CONN_WORDS, type ConnState } from '../../components/shell/TopBar';
import type { ChatRecord } from '../../lib/chat-api';
import { useI18n } from '../../lib/i18n';
import type { Observatory } from './observatoryModel';
import { pipelineSummary } from './ObservatoryPanels';
import { Elapsed } from './thread/Elapsed';

export function IdChip({ id }: { id: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    try { await navigator.clipboard.writeText(id); } catch { return; }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  }
  return <>
    <button type="button" className="id-chip mono" title={t(`复制会话编号 ${id}`, `Copy the number of this chat: ${id}`)} aria-label={t(`复制会话编号 ${id.slice(0, 8)}`, `Copy the number of this chat, ${id.slice(0, 8)}`)} onClick={() => void copy()}>{id.slice(0, 8)}</button>
    <span className="id-copied" role="status">{copied ? t('已复制', 'Copied') : ''}</span>
  </>;
}

/** Status-bar counts for the current turn (‖ waiting_children counts as 运行). */
export function turnCounts(model: Observatory) {
  const tasks = model.tasks;
  return {
    seats: model.roles.filter(role => role.tasks.length).length,
    running: tasks.filter(task => task.status === 'running' || task.status === 'waiting_children').length,
    waiting: tasks.length || model.pipeline.gate ? pipelineSummary(model).waiting : 0,
    completed: tasks.filter(task => task.status === 'completed').length,
    all: tasks.length,
  };
}

export function ChatStatusSlots({ chat, model, fixedDemo, connection, active }: {
  chat: ChatRecord | null;
  model: Observatory;
  fresh: boolean;
  fixedDemo: boolean;
  connection: ConnState | null;
  active: boolean;
}) {
  const { t } = useI18n();
  const counts = turnCounts(model);
  const usage = chat?.apiUsage;
  const turn = chat?.turns.find(item => item.id === model.turnId);
  const waitsOnYou = Boolean(model.pipeline.gate && model.pipeline.gateMode === 'user') || model.waitingForUser;
  const progress = [counts.running ? t(`${counts.running} 件在做`, `${counts.running} in progress`) : '', counts.waiting ? t(`${counts.waiting} 件等你`, `${counts.waiting} waiting for you`) : '', counts.all ? t(`做完 ${counts.completed}/${counts.all}`, `${counts.completed} of ${counts.all} done`) : ''].filter(Boolean).join(' · ');
  const words = connection ? CONN_WORDS[connection] : null;
  return <>
    {words ? <StatusConnection><span className={`sb-reach is-${connection}`}><i aria-hidden="true">{words.glyph}</i>{t(words.word, words.wordEn)}</span></StatusConnection> : null}
    {progress ? <StatusCells><StatusCell tone={counts.waiting > 0 ? 'gate' : undefined}>{progress}</StatusCell></StatusCells> : null}
    <StatusUsage>
      {fixedDemo ? <StatusCell>{t('预设的演示 · 不花钱', 'Prepared example · costs nothing')}</StatusCell> : <>
        {usage?.tokens ? <StatusCell wide>{usage.tokens.toLocaleString('zh-CN')} token</StatusCell> : null}
        {usage?.usd ? <StatusCell>{t('约', 'about')} ${usage.usd.toFixed(usage.usd < 0.1 ? 4 : 2)}</StatusCell> : null}
        {usage?.unpriced ? <StatusCell wide>{t(`${usage.unpriced} 次没有价格`, `${usage.unpriced} calls without a price`)}</StatusCell> : null}
        {turn ? <StatusCell><Elapsed since={turn.createdAt} until={turn.completedAt ?? (active || waitsOnYou ? undefined : chat?.updatedAt)} active={active} suffix={waitsOnYou && !active ? t(' · 等你', ' · waiting for you') : ''} /></StatusCell> : null}
      </>}
    </StatusUsage>
  </>;
}
