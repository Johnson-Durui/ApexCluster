import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';

const MAX_SKILL_FILE_BYTES = 1024 * 1024;
const SKILL_ID_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const builtinSkillCategorySchema = z.enum([
  'design',
  'academic',
  'orchestration',
  'engineering',
  'research',
  'delivery',
]);
export type BuiltinSkillCategory = z.infer<typeof builtinSkillCategorySchema>;

export const builtinSkillSceneSchema = z.enum([
  'design',
  'academic',
  'fabel',
  'general',
]);
export type BuiltinSkillScene = z.infer<typeof builtinSkillSceneSchema>;

export const builtinSkillEntrySchema = z.object({
  id: z.string().regex(SKILL_ID_RE, '内置Skill ID必须符合扩展标识规范'),
  name: z.string().regex(SKILL_NAME_RE, '内置Skill name必须符合frontmatter规范'),
  title: z.string().min(1).max(120),
  titleZh: z.string().min(1).max(120),
  category: builtinSkillCategorySchema,
  scenes: z.array(builtinSkillSceneSchema).min(1).max(8),
  tags: z.array(z.string().min(1).max(64)).min(1).max(32),
  sourceRepo: z.string().min(1).max(200),
  sourceUrl: z.string().url().max(500).refine(url => url.startsWith('https://'), 'sourceUrl必须使用HTTPS'),
  license: z.string().min(1).max(80),
  description: z.string().min(1).max(500),
  enabledByDefault: z.boolean(),
}).strict().superRefine((entry, ctx) => {
  if (entry.id !== entry.name) {
    ctx.addIssue({ code: 'custom', message: `Skill "${entry.id}" 的 id 与 name 必须一致` });
  }
  if (new Set(entry.scenes).size !== entry.scenes.length) {
    ctx.addIssue({ code: 'custom', message: `Skill "${entry.id}" 包含重复 scene` });
  }
});
export type BuiltinSkillEntry = z.infer<typeof builtinSkillEntrySchema>;

export const builtinSkillCatalogSchema = z.object({
  version: z.literal(1),
  skills: z.array(builtinSkillEntrySchema).min(1).max(64),
}).strict().superRefine((catalog, ctx) => {
  const seen = new Set<string>();
  for (const skill of catalog.skills) {
    if (seen.has(skill.id)) {
      ctx.addIssue({ code: 'custom', message: `内置Skill目录包含重复ID: ${skill.id}` });
    }
    seen.add(skill.id);
  }
});
export type BuiltinSkillCatalog = z.infer<typeof builtinSkillCatalogSchema>;

export interface BuiltinSkillFrontmatter {
  name: string;
  description: string;
  license?: string;
  source?: string;
}

export interface BuiltinSkillContentResult {
  entry: BuiltinSkillEntry;
  content: string;
  sha256: string;
  root: string;
  frontmatter: BuiltinSkillFrontmatter;
}

export interface BuiltinSkillRecord extends BuiltinSkillEntry {
  root: string;
  sha256: string;
}

export interface ExtensionSkillRoot {
  id: string;
  root: string;
  enabled: boolean;
}

const SCENE_ALIASES: Record<string, BuiltinSkillScene> = {
  design: 'design',
  art: 'design',
  claudedesign: 'design',
  ui: 'design',
  ppt: 'design',
  academic: 'academic',
  science: 'academic',
  research: 'academic',
  paper: 'academic',
  fabel: 'fabel',
  fable: 'fabel',
  workflow: 'fabel',
  orchestration: 'fabel',
  general: 'general',
};

const SUBTYPE_SYNONYMS: Record<string, readonly string[]> = {
  ppt: ['ppt', 'pptx', 'slides', 'presentation', 'deck', 'keynote'],
  pptx: ['ppt', 'pptx', 'slides', 'presentation', 'deck'],
  slides: ['slides', 'ppt', 'html-slides', 'presentation', 'deck'],
  presentation: ['presentation', 'ppt', 'slides', 'deck'],
  web: ['webpage', 'website', 'frontend', 'web', 'html', 'ui'],
  webpage: ['webpage', 'website', 'frontend', 'web', 'html', 'ui'],
  website: ['webpage', 'website', 'frontend', 'web', 'landing-page'],
  frontend: ['frontend', 'webpage', 'website', 'html', 'css', 'ui'],
  software: ['software', 'ui', 'ux', 'app', 'interface', 'design-system'],
  ui: ['ui', 'ux', 'software', 'interface', 'design-system', 'webpage'],
  ux: ['ux', 'ui', 'software', 'wireframe', 'accessibility'],
  art: ['art', 'poster', 'graphic', 'svg', 'brand', 'visual', 'illustration'],
  poster: ['poster', 'art', 'graphic', 'svg', 'visual', 'layout'],
  graphic: ['graphic', 'art', 'poster', 'svg', 'brand', 'visual'],
  paper: ['paper', 'academic', 'manuscript', 'writing', 'imrad'],
  manuscript: ['manuscript', 'paper', 'writing', 'academic', 'thesis'],
  writing: ['writing', 'paper', 'manuscript', 'academic'],
  literature: ['literature', 'review', 'survey', 'related-work', 'citation'],
  citation: ['citation', 'bibliography', 'literature', 'research'],
  review: ['peer-review', 'referee', 'rebuttal', 'audit', 'methodology'],
  'peer-review': ['peer-review', 'referee', 'rebuttal', 'audit'],
  latex: ['latex', 'bibtex', 'template', 'venue', 'ieee', 'acm', 'neurips'],
  template: ['template', 'latex', 'bibtex', 'submission'],
  stats: ['statistics', 'data-analysis', 'hypothesis', 'experiment', 'effect-size'],
  statistics: ['statistics', 'data-analysis', 'hypothesis', 'experiment', 'effect-size'],
  data: ['data-analysis', 'statistics', 'quantitative', 'experiment'],
  plan: ['planning', 'workflow', 'orchestration', 'brainstorming', 'dag'],
  workflow: ['workflow', 'planning', 'orchestration', 'multi-agent', 'dag'],
  debug: ['debugging', 'bug', 'triage', 'root-cause', 'verification'],
  bug: ['bug', 'debugging', 'triage', 'root-cause'],
  document: ['document', 'docx', 'xlsx', 'pptx', 'pdf', 'delivery'],
};

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function parseSkillFrontmatter(text: string): BuiltinSkillFrontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) throw new Error('SKILL.md缺少YAML frontmatter');
  const values: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const item = /^([a-z][a-z0-9_-]*):\s*(.+)\s*$/.exec(line);
    if (item) values[item[1]!] = item[2]!.replace(/^['"]|['"]$/g, '');
  }
  const name = values.name;
  const description = values.description;
  if (!name || !SKILL_NAME_RE.test(name) || !description || description.length > 500) {
    throw new Error('SKILL.md需要合法name和description');
  }
  return {
    name,
    description,
    ...(values.license ? { license: values.license } : {}),
    ...(values.source ? { source: values.source } : {}),
  };
}

export function getDefaultBuiltinSkillsDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../skills');
}

function resolveSkillsBaseDir(dir?: string): string {
  const candidate = dir ?? getDefaultBuiltinSkillsDir();
  if (!candidate || candidate.includes('\0')) throw new Error('无效内置Skills目录路径');
  const resolved = realpathSync(path.resolve(candidate));
  if (!statSync(resolved).isDirectory()) throw new Error('内置Skills目录不是有效文件夹');
  return resolved;
}

function resolveRegularFileInside(parentDir: string, filename: string): { filePath: string; bytes: Buffer } {
  if (!filename || filename.includes('\0') || filename.includes('/') || filename.includes('\\') || filename === '.' || filename === '..') {
    throw new Error('非法文件名');
  }
  const filePath = realpathSync(path.resolve(parentDir, filename));
  const rel = path.relative(parentDir, filePath);
  if (rel !== filename) throw new Error('文件路径越界');
  const info = statSync(filePath);
  if (!info.isFile() || info.size > MAX_SKILL_FILE_BYTES) {
    throw new Error(`文件 ${filename} 不是合法小型普通文件`);
  }
  return { filePath, bytes: readFileSync(filePath) };
}

function resolveSkillDirectory(baseDir: string, skillId: string): string {
  if (!SKILL_ID_RE.test(skillId)) throw new Error(`非法Skill ID: ${skillId}`);
  const target = realpathSync(path.resolve(baseDir, skillId));
  const rel = path.relative(baseDir, target);
  if (!rel || rel !== skillId || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Skill目录越界: ${skillId}`);
  }
  if (!statSync(target).isDirectory()) throw new Error(`Skill目录无效: ${skillId}`);
  return target;
}

function readSkillFileInDir(skillDir: string, expectedId: string): { content: string; sha256: string; frontmatter: BuiltinSkillFrontmatter } {
  const { bytes } = resolveRegularFileInside(skillDir, 'SKILL.md');
  const content = bytes.toString('utf8');
  const frontmatter = parseSkillFrontmatter(content);
  if (frontmatter.name !== expectedId) {
    throw new Error(`Skill "${expectedId}" 的 frontmatter name (${frontmatter.name}) 与目录不一致`);
  }
  return { content, sha256: sha256Hex(bytes), frontmatter };
}

export function loadBuiltinSkillCatalog(dir?: string): BuiltinSkillCatalog {
  const baseDir = resolveSkillsBaseDir(dir);
  const { bytes } = resolveRegularFileInside(baseDir, 'catalog.json');
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('内置Skills catalog.json 不是有效JSON');
  }
  const catalog = builtinSkillCatalogSchema.parse(raw);
  for (const entry of catalog.skills) {
    const skillDir = resolveSkillDirectory(baseDir, entry.id);
    readSkillFileInDir(skillDir, entry.id);
  }
  return catalog;
}

export function listBuiltinSkills(dir?: string): BuiltinSkillRecord[] {
  const baseDir = resolveSkillsBaseDir(dir);
  const catalog = loadBuiltinSkillCatalog(baseDir);
  return catalog.skills.map(entry => {
    const root = resolveSkillDirectory(baseDir, entry.id);
    const { sha256 } = readSkillFileInDir(root, entry.id);
    return { ...entry, root, sha256 };
  });
}

export function readBuiltinSkillContent(skillId: string, dir?: string): BuiltinSkillContentResult {
  if (typeof skillId !== 'string' || !SKILL_ID_RE.test(skillId)) {
    throw new Error('非法内置Skill ID');
  }
  const baseDir = resolveSkillsBaseDir(dir);
  const catalog = loadBuiltinSkillCatalog(baseDir);
  const entry = catalog.skills.find(item => item.id === skillId);
  if (!entry) throw new Error(`未找到内置Skill: ${skillId}`);
  const root = resolveSkillDirectory(baseDir, entry.id);
  const { content, sha256, frontmatter } = readSkillFileInDir(root, entry.id);
  return { entry, content, sha256, root, frontmatter };
}

function expandSubtypeTokens(subtype: string): string[] {
  const normalized = subtype.trim().toLowerCase();
  if (!normalized) return [];
  const rawTokens = normalized.split(/[\s,/_+|]+/).filter(Boolean);
  const expanded = new Set<string>([normalized, ...rawTokens]);
  for (const token of [normalized, ...rawTokens]) {
    const synonyms = SUBTYPE_SYNONYMS[token];
    if (synonyms) {
      for (const syn of synonyms) expanded.add(syn);
    }
  }
  return [...expanded];
}

export function getRecommendedBuiltinSkills(
  scene: BuiltinSkillScene | string,
  subtype?: string,
  dir?: string,
): BuiltinSkillEntry[] {
  const catalog = loadBuiltinSkillCatalog(dir);
  const key = scene.trim().toLowerCase();
  const normalizedScene: BuiltinSkillScene = SCENE_ALIASES[key] ?? 'general';
  const matched = catalog.skills.filter(entry => entry.scenes.includes(normalizedScene));
  const pool = matched.length > 0
    ? matched
    : catalog.skills.filter(entry => entry.scenes.includes('general'));

  const subtypeTokens = subtype ? expandSubtypeTokens(subtype) : [];
  return pool
    .map((entry, index) => {
      let score = entry.scenes[0] === normalizedScene ? 2 : 1;
      if (entry.enabledByDefault) score += 1;
      if (subtypeTokens.length > 0) {
        const lowerTags = entry.tags.map(tag => tag.toLowerCase());
        const lowerTitle = `${entry.title} ${entry.titleZh}`.toLowerCase();
        const lowerDesc = entry.description.toLowerCase();
        for (const token of subtypeTokens) {
          if (entry.id === token) score += 12;
          else if (entry.id.includes(token)) score += 6;
          if (lowerTags.includes(token)) score += 5;
          if (entry.category === token) score += 3;
          if (lowerTitle.includes(token)) score += 2;
          if (lowerDesc.includes(token)) score += 1;
        }
      }
      return { entry, score, index };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(item => item.entry);
}

export function toExtensionSkillRoots(
  dir?: string,
  enabledIds?: readonly string[],
): ExtensionSkillRoot[] {
  const baseDir = resolveSkillsBaseDir(dir);
  const catalog = loadBuiltinSkillCatalog(baseDir);
  const enabledSet = enabledIds === undefined ? undefined : new Set(enabledIds);
  return catalog.skills.map(entry => ({
    id: entry.id,
    root: resolveSkillDirectory(baseDir, entry.id),
    enabled: enabledSet === undefined ? entry.enabledByDefault : enabledSet.has(entry.id),
  }));
}
