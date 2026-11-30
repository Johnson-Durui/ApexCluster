// Built-in Curated Open-Source Skills Browser: filterable by category and search query,
// displays GitHub repo link, license badge, scene tags, persistent enable/disable toggles, and expandable SKILL.md viewer.
import { useEffect, useMemo, useState } from 'react';
import {
  fetchBuiltinSkillDetail,
  fetchBuiltinSkillsCatalog,
  type BuiltinSkillCatalogItem,
  type BuiltinSkillCategory,
  type BuiltinSkillScene,
  type BuiltinSkillsConfig,
  type ChatSettings,
} from '../../../lib/chat-api';
import { Icon, Tag } from '../../../components/ui';
import { explain } from '../hooks/explain';
import { effectiveBuiltinSkills } from './settingsDraft';

export const SKILL_CATEGORIES: readonly BuiltinSkillCategory[] = [
  'design',
  'academic',
  'orchestration',
  'engineering',
  'research',
  'delivery',
];

export const SKILL_CATEGORY_LABELS: Record<BuiltinSkillCategory, string> = {
  design: '设计视觉',
  academic: '学术科研',
  orchestration: '工作流编排',
  engineering: '工程调试',
  research: '来源研究',
  delivery: '文档交付',
};

export const SKILL_SCENE_LABELS: Record<BuiltinSkillScene, string> = {
  design: 'Claude Design',
  academic: '学术论文',
  fabel: 'Fabel 编排',
  general: '通用',
};

export function isBuiltinSkillEnabled(
  skill: Pick<BuiltinSkillCatalogItem, 'id' | 'enabledByDefault'>,
  config: BuiltinSkillsConfig,
): boolean {
  if (!config.enabled) return false;
  return !config.disabledIds.includes(skill.id);
}

export function toggleBuiltinSkillConfig(
  config: BuiltinSkillsConfig,
  skillId: string,
  enabled: boolean,
): BuiltinSkillsConfig {
  const nextDisabled = new Set(config.disabledIds);
  if (enabled) nextDisabled.delete(skillId);
  else nextDisabled.add(skillId);
  return {
    enabled: config.enabled,
    disabledIds: [...nextDisabled].sort(),
  };
}

export function filterBuiltinSkills(
  skills: readonly BuiltinSkillCatalogItem[],
  category: 'all' | BuiltinSkillCategory,
  query: string,
): BuiltinSkillCatalogItem[] {
  const q = query.trim().toLowerCase();
  return skills.filter(skill => {
    if (category !== 'all' && skill.category !== category) return false;
    if (!q) return true;
    const haystack = [
      skill.id,
      skill.title,
      skill.titleZh,
      skill.description,
      skill.sourceRepo,
      skill.license,
      ...skill.tags,
      ...skill.scenes,
    ].join(' ').toLowerCase();
    return haystack.includes(q);
  });
}

export interface BuiltinSkillsBrowserProps {
  settings: ChatSettings;
  onChange(update: (current: ChatSettings) => ChatSettings): void;
  /** Optional injected catalog skills (used in unit tests / SSR). */
  initialSkills?: BuiltinSkillCatalogItem[];
  /** Optional preloaded SKILL.md content by skill id (used in unit tests / SSR). */
  initialContents?: Record<string, string>;
  /** Initial category filter (used in tests). */
  initialCategory?: 'all' | BuiltinSkillCategory;
  /** Initial search query (used in tests). */
  initialQuery?: string;
  /** Initial expanded skill id (used in tests). */
  initialExpandedId?: string | null;
  /** Skip mount-time GET /api/skills/catalog fetch in isolated unit tests. */
  disableLiveFetch?: boolean;
}

export function BuiltinSkillsBrowser({
  settings,
  onChange,
  initialSkills,
  initialContents,
  initialCategory = 'all',
  initialQuery = '',
  initialExpandedId = null,
  disableLiveFetch = false,
}: BuiltinSkillsBrowserProps) {
  const [skills, setSkills] = useState<BuiltinSkillCatalogItem[]>(() => initialSkills ?? []);
  const [loading, setLoading] = useState(!disableLiveFetch && !initialSkills);
  const [loadError, setLoadError] = useState('');
  const [category, setCategory] = useState<'all' | BuiltinSkillCategory>(initialCategory);
  const [query, setQuery] = useState(initialQuery);
  const [expandedId, setExpandedId] = useState<string | null>(initialExpandedId);
  const [contents, setContents] = useState<Record<string, string>>(() => initialContents ?? {});
  const [loadingSkillId, setLoadingSkillId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<Record<string, string>>({});

  useEffect(() => {
    if (initialSkills) setSkills(initialSkills);
  }, [initialSkills]);

  useEffect(() => {
    if (disableLiveFetch) return;
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    fetchBuiltinSkillsCatalog(controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setSkills(data.skills);
      })
      .catch(cause => {
        if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
          setLoadError(explain(cause, '读取内置 Skill 目录失败'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [disableLiveFetch]);

  const builtinCfg = effectiveBuiltinSkills(settings);
  const filtered = useMemo(() => filterBuiltinSkills(skills, category, query), [skills, category, query]);

  const countsByCategory = useMemo(() => {
    const map = new Map<BuiltinSkillCategory, number>();
    for (const item of skills) map.set(item.category, (map.get(item.category) ?? 0) + 1);
    return map;
  }, [skills]);

  const enabledCount = useMemo(
    () => skills.filter(skill => isBuiltinSkillEnabled(skill, builtinCfg)).length,
    [skills, builtinCfg],
  );

  async function toggleViewer(skillId: string) {
    if (expandedId === skillId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(skillId);
    if (contents[skillId] !== undefined || disableLiveFetch) return;
    setLoadingSkillId(skillId);
    setDetailError(current => ({ ...current, [skillId]: '' }));
    try {
      const detail = await fetchBuiltinSkillDetail(skillId);
      setContents(current => ({ ...current, [skillId]: detail.content }));
    } catch (cause) {
      setDetailError(current => ({ ...current, [skillId]: explain(cause, '读取 SKILL.md 失败') }));
    } finally {
      setLoadingSkillId(current => (current === skillId ? null : current));
    }
  }

  return <div className="builtin-skills-browser" aria-label="内置开源 Skill 目录">
    <div className="builtin-skills-head">
      <div>
        <h3>内置开源 Skill 目录（{skills.length} 项）</h3>
        <p className="settings-help">精选 MIT / Apache-2.0 协议开源 Skill，已自动接入 `skill_list` / `skill_read`；当前启用 {enabledCount} / {skills.length} 项。</p>
      </div>
      <label className="settings-switch">
        <input
          type="checkbox"
          checked={builtinCfg.enabled}
          onChange={event => {
            const enabled = event.target.checked;
            onChange(current => ({
              ...current,
              builtinSkills: { ...effectiveBuiltinSkills(current), enabled },
            }));
          }}
        />
        启用内置目录
      </label>
    </div>

    <div className="builtin-skills-toolbar">
      <div className="builtin-category-tabs" role="tablist" aria-label="按分类筛选内置 Skill">
        <button
          type="button"
          role="tab"
          aria-selected={category === 'all'}
          className={`btn sm${category === 'all' ? ' primary' : ' ghost'}`}
          onClick={() => setCategory('all')}
        >
          全部 ({skills.length})
        </button>
        {SKILL_CATEGORIES.map(cat => {
          const count = countsByCategory.get(cat) ?? 0;
          return <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={category === cat}
            className={`btn sm${category === cat ? ' primary' : ' ghost'}`}
            onClick={() => setCategory(cat)}
          >
            {SKILL_CATEGORY_LABELS[cat]} ({count})
          </button>;
        })}
      </div>
      <label className="builtin-skill-search">
        <span className="sr-only">搜索内置 Skill</span>
        <input
          type="search"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="搜索 Skill 名称、标签、GitHub 仓库…"
        />
      </label>
    </div>

    {loading ? <p className="muted settings-empty" role="status">正在读取内置开源 Skill 目录…</p> : null}
    {loadError ? <p className="chat-error" role="alert">{loadError}</p> : null}

    {!loading && !loadError && filtered.length === 0 ? (
      <p className="muted settings-empty">没有匹配当前筛选条件的内置 Skill。</p>
    ) : null}

    {filtered.length > 0 ? (
      <ul className="builtin-skills-list">
        {filtered.map(skill => {
          const isEnabled = isBuiltinSkillEnabled(skill, builtinCfg);
          const isExpanded = expandedId === skill.id;
          const markdown = contents[skill.id];
          const skillErr = detailError[skill.id];
          return <li key={skill.id} className={`settings-item builtin-skill-card${isEnabled ? '' : ' is-disabled'}`}>
            <div className="builtin-skill-top">
              <div className="builtin-skill-title">
                <b>{skill.titleZh}</b>
                <span className="muted">{skill.title}</span>
                <code className="mono">{skill.id}</code>
              </div>
              <label className="settings-switch builtin-skill-toggle">
                <input
                  type="checkbox"
                  checked={isEnabled}
                  disabled={!builtinCfg.enabled}
                  onChange={event => {
                    const checked = event.target.checked;
                    onChange(current => ({
                      ...current,
                      builtinSkills: toggleBuiltinSkillConfig(effectiveBuiltinSkills(current), skill.id, checked),
                    }));
                  }}
                />
                {isEnabled ? '已启用' : '已停用'}
              </label>
            </div>

            <p className="builtin-skill-desc">{skill.description}</p>

            <div className="builtin-skill-meta">
              <Tag>{SKILL_CATEGORY_LABELS[skill.category]}</Tag>
              <Tag tone="ok">{skill.license}</Tag>
              {skill.scenes.map(scene => <Tag key={scene} tone="you">{SKILL_SCENE_LABELS[scene]}</Tag>)}
              <a
                className="builtin-skill-repo mono"
                href={skill.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="external" size={12} />{skill.sourceRepo}
              </a>
              <button
                type="button"
                className="btn sm ghost builtin-skill-view"
                aria-expanded={isExpanded}
                onClick={() => void toggleViewer(skill.id)}
              >
                {isExpanded ? '收起 SKILL.md' : '查看 SKILL.md'}
              </button>
            </div>

            {isExpanded ? (
              <div className="builtin-skill-detail">
                {loadingSkillId === skill.id ? <p className="muted">正在加载 SKILL.md…</p>
                  : skillErr ? <p className="chat-error" role="alert">{skillErr}</p>
                  : markdown !== undefined ? <pre className="skill-md-preview mono">{markdown}</pre>
                  : <p className="muted">暂无可预览内容。</p>}
              </div>
            ) : null}
          </li>;
        })}
      </ul>
    ) : null}
  </div>;
}
