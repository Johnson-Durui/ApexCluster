// The pane "more": what the models of this chat wrote, side by side; notes that every model gets; search in earlier chats.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { MarkdownRich } from '../../../components/markdown/MarkdownRich';
import { Icon, Status, Tag } from '../../../components/ui';
import type { ChatRecord, ChatStream, DriverCapability } from '../../../lib/chat-api';
import { useI18n } from '../../../lib/i18n';
import * as v2Api from '../../../lib/v2-api';
import { chatStatusKind, chatStatusLabel } from '../chatNavigation';
import { seatLabel, seatStyle } from '../thread/seats';
import { dispatchInjectPrompt, dispatchOpenQuickSetup } from './types';

export type ArenaSubTab = 'side' | 'notes' | 'search';
type Found = v2Api.VaultSearchResultItem;

export interface ArenaMemoryPaneProps {
  workspaceId?: string;
  workspaceName?: string;
  chat: ChatRecord | null;
  streams: ChatStream[];
  capabilities: DriverCapability[];
  onLabsSummary?(info: { ready: number; total: number }): void;
  disableLiveFetch?: boolean;
}

/** The last words of every model that worked in this chat. */
export function sideBySide(chat: ChatRecord | null, streams: ChatStream[]) {
  const cards = new Map<string, { role: string; goal: string; status: string; text: string }>();
  for (const task of chat?.tasks ?? []) {
    const text = streams.find(item => item.taskId === task.id)?.text?.slice(-360) ?? '';
    const before = cards.get(task.role);
    if (!before || task.status === 'running' || text) cards.set(task.role, { role: task.role, goal: task.goal, status: task.status, text });
  }
  return [...cards.values()];
}

export function ArenaMemoryPane({ workspaceId, workspaceName, chat, streams, disableLiveFetch = false }: ArenaMemoryPaneProps) {
  const { t } = useI18n();
  const cards = useMemo(() => sideBySide(chat, streams), [chat, streams]);
  const [tab, setTab] = useState<ArenaSubTab>(cards.length > 1 ? 'side' : 'notes');
  const tabs: ReadonlyArray<{ id: ArenaSubTab; words: string }> = [
    { id: 'side', words: t('并排看', 'Side by side') }, { id: 'notes', words: t('备忘', 'Notes') }, { id: 'search', words: t('以前的聊天', 'Earlier chats') },
  ];
  return <div className="arena-pane">
    <div className="sf-toolbar">
      <div className="sf-seg" role="tablist" aria-label={t('更多', 'More')}>
        {tabs.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}>{item.words}</button>)}
      </div>
      <span className="sf-grow" />
      <button type="button" className="sf-pill-btn" onClick={dispatchOpenQuickSetup}>{t('接上了什么', 'What is connected')}</button>
    </div>
    {tab === 'side' ? <SideBySide cards={cards} /> : tab === 'notes' ? <Notes workspaceId={workspaceId} workspaceName={workspaceName} offline={disableLiveFetch} /> : <EarlierChats offline={disableLiveFetch} />}
  </div>;
}

function SideBySide({ cards }: { cards: ReturnType<typeof sideBySide> }) {
  const { t, locale } = useI18n();
  return <div className="arena-scroll">
    {cards.length ? <div className="arena-compare-grid">{cards.map(card => <section key={card.role} className="arena-seat-card" data-seat={card.role} style={seatStyle(card.role)}>
      <header><b>{seatLabel(card.role)}</b><Status kind={chatStatusKind(card.status)}>{chatStatusLabel(card.status, locale)}</Status></header>
      <p>{card.goal}</p>
      {card.text ? <pre>{card.text}</pre> : null}
    </section>)}</div> : <p className="arena-note">{t('几个模型一起做的时候，它们各自写的东西会并排放在这里。', 'When several models work together, what each of them writes is shown here side by side.')}</p>}
  </div>;
}

/** Two files the user writes; the server puts them into what every model of a chat reads (src/chat/memory.ts). */
function Notes({ workspaceId, workspaceName, offline }: { workspaceId?: string; workspaceName?: string; offline: boolean }) {
  const { t } = useI18n();
  const [everywhere, setEverywhere] = useState(!workspaceId);
  const scope = everywhere || !workspaceId ? undefined : workspaceId;
  const [saved, setSaved] = useState<{ soul: string; memory: string } | null>(null);
  const [soul, setSoul] = useState(''), [memory, setMemory] = useState('');
  const [reading, setReading] = useState(false), [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [again, setAgain] = useState(0);
  const changed = saved !== null && (soul !== saved.soul || memory !== saved.memory);

  useEffect(() => {
    if (offline) return;
    const controller = new AbortController();
    setSaved(null); setNote(null);
    v2Api.getMemory(scope, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      const next = { soul: value.soul ?? '', memory: value.memory ?? '' };
      setSoul(next.soul); setMemory(next.memory); setSaved(next);
    }).catch(cause => { if (!controller.signal.aborted) setNote({ bad: true, text: cause instanceof Error && cause.message ? cause.message : t('备忘读不出来', 'The notes could not be read') }); });
    return () => controller.abort();
  }, [scope, offline, again, t]);

  // Nothing is saved before the present notes were read: an empty page would overwrite them.
  const save = useCallback(async () => {
    if (saving || !changed) return;
    setSaving(true); setNote(null);
    try {
      await v2Api.saveMemory({ workspaceId: scope, soul, memory });
      setSaved({ soul, memory });
      setNote({ bad: false, text: t('存好了，下一次发消息就会带上。', 'Saved. The next message will carry them along.') });
    } catch (cause) { setNote({ bad: true, text: cause instanceof Error && cause.message ? cause.message : t('没有存上', 'Not saved') }); }
    finally { setSaving(false); }
  }, [saving, changed, scope, soul, memory, t]);

  const files = [
    { name: 'SOUL.md', words: t('希望它们怎么工作', 'How you want them to work'), value: soul, set: setSoul, example: t('例如：\n- 回答要短\n- 先写测试，再改代码', 'For example:\n- Keep answers short\n- Write the test first, then the code') },
    { name: 'MEMORY.md', words: t('要记住的事', 'What to remember'), value: memory, set: setMemory, example: t('例如：\n- 测试命令是 npm test\n- 价格一律用“分”计算', 'For example:\n- The tests run with npm test\n- Prices are always in cents') },
  ];
  return <div className="arena-scroll" onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); } }}>
    <p className="arena-note">{t('写在这里的话，每个模型每次都会读到（合起来最多 4000 字）。', 'Every model reads this every time (4000 characters in all).')}</p>
    <div className="notes-bar">
      <div className="sf-seg" role="group" aria-label={t('给哪里用', 'Where it applies')}>
        <button type="button" aria-pressed={!everywhere && Boolean(workspaceId)} disabled={!workspaceId || changed} onClick={() => setEverywhere(false)}>{workspaceName ?? t('这个项目', 'This project')}</button>
        <button type="button" aria-pressed={everywhere || !workspaceId} disabled={changed} onClick={() => setEverywhere(true)}>{t('所有聊天', 'All chats')}</button>
      </div>
      <button type="button" className="sf-pill-btn" aria-pressed={reading} onClick={() => setReading(value => !value)}>{reading ? t('改', 'Edit') : t('看效果', 'Preview')}</button>
      <span className="sf-grow" />
      <button type="button" className="sf-pill-btn is-primary" disabled={saving || !changed} onClick={() => void save()}>{saving ? t('正在存…', 'Saving…') : t('存', 'Save')}</button>
    </div>
    {note ? <p className={note.bad ? 'notes-problem' : 'arena-note'} role={note.bad ? 'alert' : 'status'}>{note.text}{note.bad && !saved ? <> <button type="button" className="btn sm" onClick={() => setAgain(value => value + 1)}>{t('再读一次', 'Try again')}</button></> : null}</p> : null}
    <div className="memory-grid">{files.map(file => <section key={file.name} className="memory-doc-card">
      <header><b>{file.words}</b><small className="mono">{file.name}</small></header>
      {reading ? <div className="memory-preview-box"><MarkdownRich text={file.value || t('还没有写', 'Nothing yet')} /></div>
        : <textarea value={file.value} disabled={!saved && !offline} onChange={event => file.set(event.target.value)} placeholder={file.example} aria-label={`${file.words} (${file.name})`} />}
    </section>)}</div>
  </div>;
}

function EarlierChats({ offline }: { offline: boolean }) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found[]>([]);
  const [busy, setBusy] = useState(false);
  const words = query.trim();
  useEffect(() => {
    if (offline || !words) { setFound([]); setBusy(false); return; }
    const controller = new AbortController();
    setBusy(true);
    const timer = window.setTimeout(() => {
      v2Api.searchVault(words, controller.signal).then(value => { if (!controller.signal.aborted) setFound(value.results ?? []); })
        .catch(() => { if (!controller.signal.aborted) setFound([]); })
        .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [words, offline]);

  const open = (item: Found) => {
    if (item.kind === 'skill') dispatchInjectPrompt({ text: t(`用技能“${item.title}”帮我做：\n`, `Use the skill "${item.title}" for this:\n`), mode: 'route', source: item.title });
    else window.location.hash = `/?chat=${encodeURIComponent(item.chatId ?? item.id)}`;
  };
  const kinds: Record<Found['kind'], string> = { chat: t('聊天', 'Chat'), message: t('消息', 'Message'), skill: t('技能', 'Skill') };
  return <div className="arena-scroll">
    <label className="vault-search-row"><Icon name="search" size={16} /><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('找一句说过的话', 'Find something that was said')} aria-label={t('搜索以前的聊天', 'Search earlier chats')} /></label>
    {found.length ? <ul className="vault-results">{found.map(item => <li key={`${item.kind}-${item.id}`}><button type="button" className="btn-reset vault-result-btn" onClick={() => open(item)}>
      <span className="vault-result-top"><Tag>{kinds[item.kind]}</Tag><b>{item.title}</b>{item.updatedAt ? <small>{new Date(item.updatedAt).toLocaleDateString(locale === 'en' ? 'en-GB' : 'zh-CN')}</small> : null}</span>
      <span className="vault-result-snippet">{item.snippet}</span>
    </button></li>)}</ul> : <p className="arena-note" role="status">{busy ? t('正在找…', 'Searching…') : words ? t('没有找到。', 'Nothing found.') : t('在这台电脑上的聊天和技能里找。', 'Searches the chats and skills on this computer.')}</p>}
  </div>;
}
