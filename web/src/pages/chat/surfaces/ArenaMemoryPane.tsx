// 6-Lab Arena, Shared Cross-Lab Markdown Memory (SOUL.md & MEMORY.md), and Session Vault Search.
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Icon, Tag } from '../../../components/ui';
import { MarkdownRich } from '../../../components/markdown/MarkdownRich';
import type { ChatRecord, ChatStream, DriverCapability } from '../../../lib/chat-api';
import { useI18n } from '../../../lib/i18n';
import * as v2Api from '../../../lib/v2-api';
import { seatLabel, seatStyle } from '../thread/seats';
import { dispatchInjectPrompt, dispatchOpenQuickSetup } from './types';

export type ArenaSubTab = 'matrix' | 'memory' | 'vault';

const DEFAULT_SIX_LABS: ReadonlyArray<{
  id: string;
  name: string;
  provider: string;
  accent: string;
  seatKeys: string[];
}> = [
  { id: 'anthropic', name: 'Anthropic · Claude', provider: 'anthropic', accent: 'var(--lab-anthropic, var(--s-claude))', seatKeys: ['claude', 'opus'] },
  { id: 'openai', name: 'OpenAI · Astra / Sol', provider: 'openai', accent: 'var(--lab-openai, var(--s-astra))', seatKeys: ['astra', 'sol'] },
  { id: 'google', name: 'Google · Gemini', provider: 'google', accent: 'var(--lab-google, var(--s-carbon))', seatKeys: ['carbon', 'hydrogen'] },
  { id: 'xai', name: 'xAI · Grok / GrokBot', provider: 'xai', accent: 'var(--lab-xai, var(--s-grok))', seatKeys: ['grok', 'grokbot'] },
  { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', accent: 'var(--lab-deepseek, var(--s-deepseek))', seatKeys: ['deepseek'] },
  { id: 'meta', name: 'Meta · Muse', provider: 'meta', accent: 'var(--lab-meta, var(--s-mini))', seatKeys: ['muse', 'mini'] },
];

function labAccent(idOrProvider: string): string {
  const key = idOrProvider.toLowerCase();
  if (key.includes('anthropic') || key.includes('claude')) return 'var(--lab-anthropic, var(--s-claude))';
  if (key.includes('openai') || key.includes('gpt') || key.includes('astra')) return 'var(--lab-openai, var(--s-astra))';
  if (key.includes('google') || key.includes('gemini')) return 'var(--lab-google, var(--s-carbon))';
  if (key.includes('xai') || key.includes('grok')) return 'var(--lab-xai, var(--s-grok))';
  if (key.includes('deepseek')) return 'var(--lab-deepseek, var(--s-deepseek))';
  if (key.includes('meta') || key.includes('muse')) return 'var(--lab-meta, var(--s-mini))';
  return 'var(--ai-accent, var(--ink))';
}

function modelCountOf(models: string[] | number | undefined): number {
  if (Array.isArray(models)) return models.length;
  return typeof models === 'number' && Number.isFinite(models) ? models : 0;
}

export interface ArenaMemoryPaneProps {
  workspaceId?: string;
  workspaceName?: string;
  chat: ChatRecord | null;
  streams: ChatStream[];
  capabilities: DriverCapability[];
  onLabsSummary?(info: { ready: number; total: number }): void;
  disableLiveFetch?: boolean;
}

export function ArenaMemoryPane({
  workspaceId,
  workspaceName,
  chat,
  streams,
  capabilities,
  onLabsSummary,
  disableLiveFetch = false,
}: ArenaMemoryPaneProps) {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<ArenaSubTab>('matrix');

  // 1. Telemetry & 6-Lab Matrix
  const [telemetry, setTelemetry] = useState<v2Api.TelemetrySummaryResponse | null>(null);
  const [loadingTelemetry, setLoadingTelemetry] = useState(false);

  // 2. Shared Memory (SOUL.md & MEMORY.md)
  const [memoryScope, setMemoryScope] = useState<'workspace' | 'global'>(workspaceId ? 'workspace' : 'global');
  const [soul, setSoul] = useState('');
  const [memory, setMemory] = useState('');
  const [savedSoul, setSavedSoul] = useState('');
  const [savedMemory, setSavedMemory] = useState('');
  const [memoryUpdatedAt, setMemoryUpdatedAt] = useState<string | null>(null);
  const [memoryMode, setMemoryMode] = useState<'edit' | 'preview'>('edit');
  const [savingMemory, setSavingMemory] = useState(false);
  const [memoryStatus, setMemoryStatus] = useState('');

  // 3. Session Vault search
  const [vaultQuery, setVaultQuery] = useState('');
  const [vaultKind, setVaultKind] = useState<'all' | 'chat' | 'message' | 'skill'>('all');
  const [vaultResults, setVaultResults] = useState<v2Api.VaultSearchResultItem[]>([]);
  const [vaultLoading, setVaultLoading] = useState(false);

  const loadTelemetry = useCallback(
    async (signal?: AbortSignal) => {
      if (disableLiveFetch) return;
      setLoadingTelemetry(true);
      try {
        const res = await v2Api.getTelemetrySummary(signal);
        if (!signal?.aborted) setTelemetry(res);
      } catch {
        /* fallback to capabilities */
      } finally {
        if (!signal?.aborted) setLoadingTelemetry(false);
      }
    },
    [disableLiveFetch],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadTelemetry(controller.signal);
    return () => controller.abort();
  }, [loadTelemetry]);

  // Fallback synthesis of 6-Lab list from capabilities if telemetry endpoint is offline
  const labsList = useMemo(() => {
    if (telemetry?.labs?.length) return telemetry.labs;
    return DEFAULT_SIX_LABS.map(def => {
      const matched = capabilities.filter(cap => def.seatKeys.includes(cap.role.toLowerCase()));
      const ready = matched.some(cap => cap.available);
      return {
        id: def.id,
        name: def.name,
        provider: def.provider,
        ready,
        mode: (ready ? 'api' : 'offline') as 'api' | 'cli' | 'offline',
        models: matched.map(m => m.role),
      };
    });
  }, [telemetry, capabilities]);

  useEffect(() => {
    onLabsSummary?.({
      ready: labsList.filter(l => l.ready).length,
      total: labsList.length,
    });
  }, [labsList, onLabsSummary]);

  // Keep memoryScope synced when workspaceId disappears
  useEffect(() => {
    if (!workspaceId && memoryScope === 'workspace') setMemoryScope('global');
  }, [workspaceId, memoryScope]);

  // Load SOUL.md & MEMORY.md
  useEffect(() => {
    if (subTab !== 'memory' || disableLiveFetch) return;
    const controller = new AbortController();
    const targetWorkspaceId = memoryScope === 'workspace' ? workspaceId : undefined;
    void v2Api
      .getMemory(targetWorkspaceId, controller.signal)
      .then(res => {
        if (controller.signal.aborted) return;
        setSoul(res.soul ?? '');
        setMemory(res.memory ?? '');
        setSavedSoul(res.soul ?? '');
        setSavedMemory(res.memory ?? '');
        setMemoryUpdatedAt(res.updatedAt ?? null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [subTab, memoryScope, workspaceId, disableLiveFetch]);

  const memoryDirty = soul !== savedSoul || memory !== savedMemory;

  const handleSaveMemory = useCallback(async () => {
    if (savingMemory) return;
    setSavingMemory(true);
    setMemoryStatus('');
    try {
      const res = await v2Api.saveMemory({
        workspaceId: memoryScope === 'workspace' ? workspaceId : undefined,
        soul,
        memory,
      });
      setSavedSoul(soul);
      setSavedMemory(memory);
      setMemoryUpdatedAt(res.updatedAt);
      setMemoryStatus(t('已保存到共享记忆（全部 6 Labs + GrokBot + Muse 生效）', 'Saved to shared memory across all 6 Labs + GrokBot + Muse'));
      window.setTimeout(() => setMemoryStatus(''), 2800);
    } catch (err) {
      setMemoryStatus(err instanceof Error ? err.message : t('保存失败', 'Save failed'));
    } finally {
      setSavingMemory(false);
    }
  }, [savingMemory, memoryScope, workspaceId, soul, memory, t]);

  // Debounced Session Vault search
  useEffect(() => {
    if (subTab !== 'vault' || disableLiveFetch) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setVaultLoading(true);
      void v2Api
        .searchVault(vaultQuery.trim(), controller.signal)
        .then(res => {
          if (!controller.signal.aborted) setVaultResults(res.results ?? []);
        })
        .catch(() => {
          if (!controller.signal.aborted) setVaultResults([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setVaultLoading(false);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [subTab, vaultQuery, disableLiveFetch]);

  const filteredVault = useMemo(
    () => (vaultKind === 'all' ? vaultResults : vaultResults.filter(item => item.kind === vaultKind)),
    [vaultResults, vaultKind],
  );

  // Side-by-side seat cards for current chat
  const seatCards = useMemo(() => {
    if (!chat) return [];
    const bySeat = new Map<string, { seat: string; goal: string; status: string; snippet: string }>();
    for (const task of chat.tasks) {
      const stream = streams.find(s => s.taskId === task.id);
      const existing = bySeat.get(task.role);
      if (!existing || task.status === 'running' || stream?.text) {
        bySeat.set(task.role, {
          seat: task.role,
          goal: task.goal,
          status: task.status,
          snippet: stream?.text?.slice(-360) ?? '',
        });
      }
    }
    return Array.from(bySeat.values());
  }, [chat, streams]);

  return (
    <div className="arena-pane" aria-label={t('6-Lab 矩阵、共享记忆与知识检索', '6-Lab Arena, Shared Memory & Session Vault')}>
      {/* Top sub-tab toolbar */}
      <div className="sf-toolbar">
        <div className="sf-seg" role="tablist" aria-label={t('6-Lab 子视图', '6-Lab Arena Sub-tabs')}>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'matrix'}
            onClick={() => setSubTab('matrix')}
          >
            {t('6-Lab 矩阵与对比', '6-Lab Matrix & Arena')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'memory'}
            onClick={() => setSubTab('memory')}
          >
            {t('共享记忆 SOUL / MEMORY', 'Shared Memory')}
            {memoryDirty ? ' ●' : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'vault'}
            onClick={() => setSubTab('vault')}
          >
            {t('Session Vault 检索', 'Session Vault')}
          </button>
        </div>

        <span className="sf-grow" />

        {subTab === 'matrix' ? (
          <>
            <button type="button" className="sf-pill-btn" onClick={dispatchOpenQuickSetup}>
              <Icon name="settings" size={12} />
              {t('配置 6-Lab', 'Configure Labs')}
            </button>
            <button
              type="button"
              className="sf-pill-btn"
              disabled={loadingTelemetry}
              onClick={() => void loadTelemetry()}
            >
              <Icon name="refresh" size={12} />
            </button>
          </>
        ) : null}
      </div>

      {/* Sub-tab 1: 6-Lab Live Matrix & Side-by-Side Arena */}
      {subTab === 'matrix' ? (
        <div className="arena-scroll">
          <div className="arena-kpi-row">
            <div className="arena-kpi">
              <small>{t('就绪 Labs', 'Ready Labs')}</small>
              <strong>
                {labsList.filter(l => l.ready).length} / {labsList.length}
              </strong>
            </div>
            <div className="arena-kpi">
              <small>{t('待你决策 / 运行中', 'Needs You / Working')}</small>
              <strong>
                {telemetry?.attention.needsYou ?? 0} / {telemetry?.attention.working ?? 0}
              </strong>
            </div>
            <div className="arena-kpi">
              <small>{t('会话 / 活跃任务', 'Chats / Tasks')}</small>
              <strong>
                {telemetry?.totals.chats ?? (chat ? 1 : 0)} / {telemetry?.totals.activeTasks ?? 0}
              </strong>
            </div>
            <div className="arena-kpi">
              <small>{t('估算消耗', 'Estimated Cost')}</small>
              <strong>${(telemetry?.totals.estimatedUsd ?? 0).toFixed(2)}</strong>
            </div>
          </div>

          <section style={{ display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <h3 style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>
                {t('6 大前沿实验室实时矩阵', '6-Lab Live Frontier Matrix')}
              </h3>
              <button
                type="button"
                className="sf-pill-btn is-primary"
                onClick={() =>
                  dispatchInjectPrompt({
                    text: t(
                      '请使用 Fabel 编排 6-Lab 多智能体团队协作完成以下目标（架构评审 + 并行实现 + 独立验收）：\n',
                      'Use Fabel to orchestrate a multi-lab team (architecture review + parallel implementation + independent acceptance verification) for:\n',
                    ),
                    mode: 'fabel',
                    target: 'fabel',
                    source: '6-Lab Fabel Launcher',
                  })
                }
              >
                <Icon name="layers" size={12} />
                {t('快速启动 Fabel 编排', 'Quick Launch Fabel DAG')}
              </button>
            </div>

            <div className="arena-labs-grid">
              {labsList.map(lab => {
                const count = modelCountOf(lab.models as string[] | number);
                return (
                  <div
                    key={lab.id}
                    className="arena-lab-card"
                    style={{ '--lab-accent': labAccent(lab.id || lab.provider) } as CSSProperties}
                  >
                    <div className="arena-lab-head">
                      <b>{lab.name}</b>
                      <Tag tone={lab.ready ? 'ok' : undefined}>
                        {lab.mode === 'cli' ? 'CLI' : lab.ready ? 'API' : t('离线', 'Offline')}
                      </Tag>
                    </div>
                    <div className="arena-lab-meta">
                      <span>{lab.provider}</span>
                      <span>
                        {count} {t('模型', count === 1 ? 'model' : 'models')}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Active routing rationale & side-by-side seat comparison */}
          <section style={{ display: 'grid', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>
              {t('当前任务路由与席位对比', 'Active Routing Rationale & Seat Comparison')}
            </h3>
            {chat?.sceneProfile || chat?.fabelPlan ? (
              <div className="arena-lab-card" style={{ '--lab-accent': 'var(--ai-accent, #8b5cf6)' } as CSSProperties}>
                <div className="arena-lab-head">
                  <b>
                    {chat.sceneProfile?.displayName ?? t('Fabel 多智能体编排', 'Fabel Multi-Agent Orchestration')}
                  </b>
                  {chat.fabelPlan ? <Tag tone="ok">Fabel DAG</Tag> : null}
                </div>
                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                  {chat.fabelPlan?.summary ??
                    t('已根据任务意图自动匹配专属多 Lab 路由与技能组。', 'Automatically matched optimal multi-lab routing profile and skills.')}
                </p>
              </div>
            ) : null}

            {seatCards.length > 0 ? (
              <div className="arena-compare-grid">
                {seatCards.map(card => (
                  <div key={card.seat} className="arena-seat-card" data-seat={card.seat} style={seatStyle(card.seat)}>
                    <div className="arena-lab-head">
                      <b>{seatLabel(card.seat)}</b>
                      <Tag tone={card.status === 'completed' ? 'ok' : card.status === 'failed' ? 'err' : undefined}>
                        {card.status}
                      </Tag>
                    </div>
                    <div style={{ color: 'var(--ink-muted, var(--muted))', fontSize: 12 }}>{card.goal}</div>
                    {card.snippet ? <pre>{card.snippet}</pre> : null}
                  </div>
                ))}
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
                {t(
                  '发起多 Lab 协作任务后，这里将并排对比各席位的分工、进度与阶段输出。',
                  'Start a multi-lab mission to compare each seat’s assignment, status, and output side-by-side here.',
                )}
              </p>
            )}
          </section>
        </div>
      ) : null}

      {/* Sub-tab 2: Shared Cross-Lab Memory (SOUL.md & MEMORY.md) */}
      {subTab === 'memory' ? (
        <div
          className="arena-scroll"
          onKeyDown={e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              void handleSaveMemory();
            }
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <div className="sf-seg" role="group" aria-label={t('记忆作用域', 'Memory scope')}>
              <button
                type="button"
                aria-pressed={memoryScope === 'workspace'}
                disabled={!workspaceId}
                onClick={() => setMemoryScope('workspace')}
              >
                {t('项目工作区', 'Workspace')}{workspaceName ? ` · ${workspaceName}` : ''}
              </button>
              <button
                type="button"
                aria-pressed={memoryScope === 'global'}
                onClick={() => setMemoryScope('global')}
              >
                {t('全局共享', 'Global')}
              </button>
            </div>

            <div className="sf-seg" role="group" aria-label={t('编辑或预览', 'Edit or preview')}>
              <button type="button" aria-pressed={memoryMode === 'edit'} onClick={() => setMemoryMode('edit')}>
                {t('编辑', 'Edit')}
              </button>
              <button type="button" aria-pressed={memoryMode === 'preview'} onClick={() => setMemoryMode('preview')}>
                {t('预览', 'Preview')}
              </button>
            </div>

            <span className="sf-grow" />

            {memoryUpdatedAt ? (
              <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted, var(--muted))' }}>
                {t('更新于', 'Updated')} {new Date(memoryUpdatedAt).toLocaleTimeString()}
              </span>
            ) : null}

            <button
              type="button"
              className="sf-pill-btn is-primary"
              disabled={savingMemory || !memoryDirty}
              onClick={() => void handleSaveMemory()}
            >
              <Icon name="check" size={12} />
              {savingMemory ? t('保存中…', 'Saving…') : t('保存 (Ctrl+S)', 'Save (Ctrl+S)')}
            </button>
          </div>

          {memoryStatus ? (
            <div style={{ fontSize: 12, color: 'var(--git-add, var(--ok))' }} role="status">
              {memoryStatus}
            </div>
          ) : null}

          <div className="memory-grid">
            <div className="memory-doc-card">
              <div className="memory-doc-head">
                <b>SOUL.md</b>
                <small style={{ color: 'var(--ink-muted, var(--muted))' }}>
                  {t('跨 6 Labs + GrokBot + Muse 共享的工程原则、审美与人格设定', 'Shared engineering values, persona & tone across all 6 Labs + Bots')}
                </small>
              </div>
              {memoryMode === 'edit' ? (
                <textarea
                  value={soul}
                  onChange={e => setSoul(e.target.value)}
                  placeholder={t(
                    '# SOUL.md\n- 简洁、直接、零废话\n- 优先可验证的工程实现与完整测试\n- UI 遵循克制的单色暗夜美学',
                    '# SOUL.md\n- Concise, direct, verification-first engineering\n- Prefer clean modular architecture and accessible UI',
                  )}
                  aria-label="SOUL.md"
                />
              ) : (
                <div className="memory-preview-box">
                  <MarkdownRich text={soul || t('*SOUL.md 暂无内容*', '*SOUL.md is empty*')} />
                </div>
              )}
            </div>

            <div className="memory-doc-card">
              <div className="memory-doc-head">
                <b>MEMORY.md</b>
                <small style={{ color: 'var(--ink-muted, var(--muted))' }}>
                  {t('持久化项目事实、关键决策、目录约定与避坑记录', 'Persistent project facts, architecture decisions & conventions')}
                </small>
              </div>
              {memoryMode === 'edit' ? (
                <textarea
                  value={memory}
                  onChange={e => setMemory(e.target.value)}
                  placeholder={t(
                    '# MEMORY.md\n- 后端端口：18780，前端开发端口：5173\n- 测试命令：npm test && npm --prefix web test',
                    '# MEMORY.md\n- Backend API runs on :18780, web dev on :5173\n- Always run typecheck and vitest before shipping',
                  )}
                  aria-label="MEMORY.md"
                />
              ) : (
                <div className="memory-preview-box">
                  <MarkdownRich text={memory || t('*MEMORY.md 暂无内容*', '*MEMORY.md is empty*')} />
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Sub-tab 3: Session Vault Full-Text Search */}
      {subTab === 'vault' ? (
        <div className="arena-scroll">
          <div className="vault-search-row">
            <input
              type="search"
              value={vaultQuery}
              onChange={e => setVaultQuery(e.target.value)}
              placeholder={t('全文检索历史会话、消息片段与内置 Skills…', 'Full-text search across past chats, messages & skills…')}
              aria-label={t('检索 Session Vault', 'Search Session Vault')}
            />
            <div className="sf-seg" role="group" aria-label={t('检索分类', 'Search filter')}>
              {(['all', 'chat', 'message', 'skill'] as const).map(kind => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={vaultKind === kind}
                  onClick={() => setVaultKind(kind)}
                >
                  {kind === 'all'
                    ? t('全部', 'All')
                    : kind === 'chat'
                      ? t('会话', 'Chats')
                      : kind === 'message'
                        ? t('消息', 'Messages')
                        : 'Skills'}
                </button>
              ))}
            </div>
          </div>

          {vaultLoading ? (
            <div style={{ fontSize: 12.5, color: 'var(--ink-muted, var(--muted))' }}>
              {t('检索中…', 'Searching vault…')}
            </div>
          ) : filteredVault.length === 0 ? (
            <div className="sf-empty" style={{ height: 'auto', padding: 28 }}>
              <Icon name="search" size={24} />
              <p>
                {vaultQuery.trim()
                  ? t('未找到匹配的会话、消息或 Skill。', 'No matching chats, messages, or skills found.')
                  : t('输入关键词即可即时检索本机全部历史会话与内置技能库。', 'Type a query to search all local sessions, messages, and skills.')}
              </p>
            </div>
          ) : (
            <ul className="vault-results">
              {filteredVault.map(item => (
                <li key={`${item.kind}-${item.id}`}>
                  <button
                    type="button"
                    className="vault-result-btn"
                    onClick={() => {
                      if (item.kind === 'skill') {
                        dispatchInjectPrompt({
                          text: t(
                            `请使用 Skill「${item.title}」协助我完成以下任务：\n`,
                            `Use skill "${item.title}" to help with:\n`,
                          ),
                          mode: 'route',
                          source: `Vault Skill: ${item.title}`,
                        });
                      } else {
                        const targetChatId = item.chatId ?? item.id;
                        location.hash = `/?chat=${encodeURIComponent(targetChatId)}`;
                      }
                    }}
                  >
                    <div className="vault-result-top">
                      <Tag tone={item.kind === 'skill' ? 'ok' : undefined}>{item.kind}</Tag>
                      <strong>{item.title}</strong>
                      <span className="sf-grow" />
                      {item.updatedAt ? (
                        <small className="mono" style={{ color: 'var(--ink-muted, var(--muted))' }}>
                          {new Date(item.updatedAt).toLocaleDateString()}
                        </small>
                      ) : null}
                    </div>
                    <div className="vault-result-snippet">{item.snippet}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
