// Turn block (BUILD-SPEC-B §4.3.5): the lead's header, public plan notes and the 执行动态 table (dispatches and tool
// names only — never model-generated text), plus the real-state thinking placeholder. ActivityList is re-exported by
// ChatPanels, so its strings stay pinned by ChatPanels.test.tsx.
import { Fragment, memo, useState } from 'react';
import type { AgentTask, ChatRecord, ChatTurn } from '../../../lib/chat-api';
import { Status, Tag, type StatusKind } from '../../../components/ui';
import { isFixedDemoId } from '../../../lib/fixed-demo';
import { useI18n, type Locale } from '../../../lib/i18n';
import { acceptanceView } from '../acceptance';
import { activeTask, publicActivities, type PublicActivity, type ToolEvidence } from '../chatModel';
import type { ActivityListExtraProps } from '../workspaceContracts';
import { Elapsed } from './Elapsed';
import { SeatMark, seatLabel, seatStyle, TASK_KIND, TASK_WORD, taskWord } from './seats';

export function sceneProfileLabel(profileId?: string, displayName?: string): string | null {
  if (profileId === 'claudedesign') return 'Claude Design';
  if (profileId === 'academic-astra-science') return 'Astra 6.2 Max + Claude Science';
  return displayName?.trim() || null;
}

/** A short question that no team worked on: a small model answered, or the program did by its own rules. */
export function directAnswerLabel(turn: Pick<ChatTurn, 'guardModel'>, t: (zh: string, en: string) => string): string {
  return turn.guardModel ? t(`小模型直接回答 · ${turn.guardModel}`, `Answered by a small model · ${turn.guardModel}`) : t('程序直接回答', 'Answered by the program');
}

export interface TurnMetaProps {
  userText?: string;
  sending?: boolean;
  onBypassDuplicate?(text: string): void;
  onJumpTurn?(turnId: string): void;
}

function TurnGuardBanner({
  turn,
  userText,
  sending,
  onBypassDuplicate,
  onJumpTurn,
}: { turn: ChatTurn } & TurnMetaProps) {
  const { t } = useI18n();
  // Only in chats from before 3.0: today no question is taken away.
  if (turn.guardOutcome === 'cancel_duplicate') {
    const matchedShort = turn.guardMatchedId ? turn.guardMatchedId.slice(0, 8) : undefined;
    return <section className="turn-callout turn-guard-duplicate" role="status" aria-label="重复问题拦截提示">
      <div className="turn-callout-head">
        <Status kind="stop">小模型已自动取消重复/相似问题</Status>
        {turn.guardModel ? <Tag className="mono">{turn.guardModel}</Tag> : null}
      </div>
      {turn.guardReason ? <p className="turn-callout-reason">{turn.guardReason}</p> : null}
      <div className="turn-callout-actions">
        {turn.guardMatchedId ? (
          <a
            className="btn sm ghost turn-matched-link"
            href={`#turn-${encodeURIComponent(turn.guardMatchedId)}`}
            data-matched-turn={turn.guardMatchedId}
            onClick={event => {
              if (!onJumpTurn) return;
              event.preventDefault();
              onJumpTurn(turn.guardMatchedId!);
            }}
          >
            定位相似历史轮次{matchedShort ? ` · #${matchedShort}` : ''}
          </a>
        ) : null}
        {onBypassDuplicate && userText ? (
          <button
            type="button"
            className="btn sm turn-bypass-btn"
            disabled={sending}
            onClick={() => onBypassDuplicate(userText)}
          >
            {t('照原样再发一次', 'Send it again')}
          </button>
        ) : null}
      </div>
    </section>;
  }

  if (turn.guardOutcome === 'direct_answer') {
    return <div className="turn-callout turn-guard-direct" role="status">
      <Tag>{directAnswerLabel(turn, t)}</Tag>
      {turn.guardReason ? <span className="turn-callout-note">{turn.guardReason}</span> : null}
    </div>;
  }

  if (turn.directBot === 'grokbot' || turn.directBot === 'muse') {
    const botName = turn.directBot === 'grokbot' ? 'GrokBot' : 'Muse';
    const meta = [
      turn.directBotModel,
      typeof turn.directBotLatencyMs === 'number' ? `${turn.directBotLatencyMs} ms` : undefined,
    ].filter(Boolean).join(' · ');
    return <div className="turn-callout turn-bot-direct" data-seat={turn.directBot} style={seatStyle(turn.directBot)}>
      <SeatMark seat={turn.directBot} />
      <Tag tone="ok">{botName}</Tag>
      <span className="turn-bot-meta mono">{meta || '直连对话'}</span>
    </div>;
  }

  return null;
}

const activityLabels: Record<PublicActivity['status'], string> = { ...TASK_WORD, pending: '等待开始', in_progress: '正在处理', running: '开始工作' };
const activityWord = (status: PublicActivity['status'], locale: Locale): string => locale === 'zh' ? activityLabels[status] : status === 'pending' ? 'Not started' : status === 'in_progress' ? 'Working' : status === 'running' ? 'Started' : taskWord(status, locale);
const activityKinds: Record<PublicActivity['status'], StatusKind> = { ...TASK_KIND, pending: 'queue', in_progress: 'run', running: 'run' };
const planPrefix: Record<string, [zh: string, en: string]> = { pending: ['计划待处理：', 'Planned: '], in_progress: ['正在处理：', 'Working on: '], completed: ['已完成：', 'Done: '] };

const clock = (at: string) => {
  const time = Date.parse(at);
  return Number.isFinite(time) ? new Date(time).toLocaleTimeString('zh-CN', { hour12: false }) : '—';
};

/** Rows of the 执行动态 table: dispatches and tool calls; plans are notes, not rows. */
export function activityRows(items: PublicActivity[]): PublicActivity[] {
  return items.filter(item => item.kind !== 'plan');
}

function ActivityRow({ item, lead }: { item: PublicActivity; lead: string }) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const failed = item.status === 'failed' || item.status === 'interrupted';
  const word = item.kind === 'tool' && item.status === 'running' ? t('正在调用', 'Running') : activityWord(item.status, locale);
  return <tr className={`act kind-${item.kind}${failed ? ' is-failed' : ''}`} data-seat={item.role} style={seatStyle(item.role)}>
    <td className="act-time mono">{clock(item.at)}</td>
    <td className="act-who">{item.kind === 'agent' ? <><span className="act-lead">{lead}</span><span className="act-arrow" aria-hidden="true">→</span><span className="sr-only">{t('派发给', 'gave work to')}</span></> : null}<SeatMark seat={item.role} /><b>{seatLabel(item.role)}</b></td>
    <td className="act-goal"><button type="button" className={`btn-reset act-toggle${item.kind === 'tool' ? ' mono' : ''}`} aria-expanded={open} onClick={() => setOpen(value => !value)}>{item.text}</button></td>
    <td className="act-state"><Status kind={activityKinds[item.status]}>{word}</Status></td>
  </tr>;
}

export const ActivityList = memo(function ActivityList({
  chat, tools, turnId, lead, userText, sending, onBypassDuplicate, onJumpTurn,
}: { chat: ChatRecord; tools: ToolEvidence[]; turnId: string } & ActivityListExtraProps & TurnMetaProps) {
  const { locale, t } = useI18n();
  const tasks = chat.tasks.filter(task => task.turnId === turnId);
  const root = tasks.find(task => !task.parentTaskId);
  const turn = chat.turns.find(item => item.id === turnId);
  const items = publicActivities(chat, tools, turnId);
  const rows = activityRows(items);
  const hasGuardOrBot = Boolean(
    turn && (turn.guardOutcome === 'cancel_duplicate' || turn.guardOutcome === 'direct_answer' || turn.directBot === 'grokbot' || turn.directBot === 'muse'),
  );
  if (hasGuardOrBot && turn && (!root || rows.length === 0)) {
    return <TurnGuardBanner turn={turn} userText={userText} sending={sending} onBypassDuplicate={onBypassDuplicate} onJumpTurn={onJumpTurn} />;
  }
  if (!root) return null;
  const working = tasks.some(activeTask);
  // "Active" (§7): queued | running | waiting_children. A turn that only waits on the user does not tick.
  const ticking = tasks.some(task => task.status === 'queued' || task.status === 'running' || task.status === 'waiting_children');
  const demo = isFixedDemoId(chat.id);
  const leadName = lead ?? seatLabel(root.role);
  const kind: StatusKind = working ? (root.status === 'waiting_user' ? 'you' : root.status === 'waiting_children' ? 'child' : 'run') : TASK_KIND[root.status];
  const end = !working && root.status === 'completed' ? acceptanceView(root.acceptance, locale) : null;
  const isFirstTurn = chat.turns[0]?.id === turnId;
  const sceneTag = sceneProfileLabel(
    turn?.sceneProfileId ?? (isFirstTurn ? chat.sceneProfile?.profileId : undefined),
    isFirstTurn ? chat.sceneProfile?.displayName : undefined,
  );
  const fabelSummary = turn?.fabelPlanSummary ?? (isFirstTurn ? chat.fabelPlan?.summary : undefined);
  return <div className="turn" data-seat={root.role} style={seatStyle(root.role)}>
    {hasGuardOrBot && turn ? <TurnGuardBanner turn={turn} userText={userText} sending={sending} onBypassDuplicate={onBypassDuplicate} onJumpTurn={onJumpTurn} /> : null}
    <header className="turn-head">
      <SeatMark seat={root.role} /><b>{leadName}{t(' · 主控', '')}</b>
      <Status kind={end?.kind ?? kind} className={end?.className}>{working ? t('正在处理任务', 'Working on it') : end?.label ?? taskWord(root.status, locale)}</Status>
      {end?.reason ? <span className="turn-verdict">{end.reason}</span> : null}
      {sceneTag ? <Tag tone="ok">{sceneTag}</Tag> : null}
      {fabelSummary ? <Tag title={fabelSummary}>{t('按分工计划', 'Team plan')}</Tag> : null}
      {demo ? <Tag tone="mock">{t('▷ 预设演示', '▷ Prepared example')}</Tag> : null}
      {!demo ? <Elapsed since={turn?.createdAt ?? root.createdAt} until={working ? undefined : turn?.completedAt ?? root.updatedAt} active={ticking} /> : null}
    </header>
    {items.filter(item => item.kind === 'plan').map(item => <p key={item.id} className={`turn-note status-${item.status}`}><em>{t(...planPrefix[item.status] ?? ['未完成：', 'Not done: '])}</em>{item.text}</p>)}
    <section className="conversation-activity" aria-label={t('执行动态', 'What happened')}>
      <header className="acts-head"><span>{t('执行动态 · 只显示派发与工具名，不显示模型生成内容', 'What happened: who got work, and which tools ran')}</span><span className="mono">{rows.length}{t(' 条', '')}</span></header>
      {rows.length ? <table className="acts">
        <colgroup><col className="c-time" /><col className="c-who" /><col /><col className="c-state" /></colgroup>
        <thead className="sr-only"><tr><th scope="col">{t('时间', 'Time')}</th><th scope="col">{t('派发', 'Who')}</th><th scope="col">{t('目标', 'What')}</th><th scope="col">{t('状态', 'State')}</th></tr></thead>
        <tbody>{rows.map(item => <ActivityRow key={item.id} item={item} lead={leadName} />)}</tbody>
      </table> : <p className="acts-empty">{t('没有可显示的执行动态', 'Nothing to show yet')}</p>}
    </section>
  </div>;
});

/** The thinking placeholder: only while the turn's root runs and the turn has no final message. Never timer-driven. */
export function ThinkingLine({ chat, turnId, lead }: { chat: ChatRecord; turnId: string; lead: string }) {
  const { t } = useI18n();
  const tasks = chat.tasks.filter(task => task.turnId === turnId);
  const root = tasks.find(task => !task.parentTaskId);
  if (!root) return null;
  if (root.status === 'running') {
    return <div className="thinking" role="status"><span>{lead}{t(' 正在处理', ' is working')}</span><span className="dots" aria-hidden="true"><i /><i /><i /></span></div>;
  }
  if (root.status === 'waiting_children') {
    const seats = [...new Set(tasks.filter(task => task.parentTaskId && activeTask(task)).map(task => seatLabel(task.role)))];
    return <div className="thinking is-child" role="status"><Status kind="child">{seats.length ? t(`等待 ${seats.join('、')} 回传`, `Waiting for ${seats.join(', ')}`) : t('等待子任务回传', 'Waiting for the other parts')}</Status></div>;
  }
  return null;
}

/** ActivityList plus the thinking line when the turn has no assistant message yet. */
export function TurnBlock({
  chat, tools, turnId, lead, answered, userText, sending, onBypassDuplicate, onJumpTurn,
}: { chat: ChatRecord; tools: ToolEvidence[]; turnId: string; lead: string; answered: boolean } & TurnMetaProps) {
  return <Fragment>
    <ActivityList chat={chat} tools={tools} turnId={turnId} lead={lead} userText={userText} sending={sending} onBypassDuplicate={onBypassDuplicate} onJumpTurn={onJumpTurn} />
    {answered ? null : <ThinkingLine chat={chat} turnId={turnId} lead={lead} />}
  </Fragment>;
}
