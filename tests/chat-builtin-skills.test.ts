import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CapabilityCall } from '../src/chat/capability-contract.js';
import type { ChatAttachment, ChatRecord } from '../src/chat/types.js';
import { ExtensionHost, extensionConfigSchema } from '../src/chat/extensions/index.js';
import {
  builtinSkillCatalogSchema,
  builtinSkillEntrySchema,
  getDefaultBuiltinSkillsDir,
  getRecommendedBuiltinSkills,
  listBuiltinSkills,
  loadBuiltinSkillCatalog,
  parseSkillFrontmatter,
  readBuiltinSkillContent,
  toExtensionSkillRoots,
} from '../src/chat/extensions/builtin-skills.js';

const EXPECTED_SKILL_IDS = [
  'canvas-design',
  'document-delivery',
  'frontend-design',
  'frontend-slides',
  'literature-review',
  'peer-review',
  'ppt-master',
  'scientific-writing',
  'source-research',
  'statistical-analysis',
  'systematic-debugging',
  'ui-ux-pro-max',
  'venue-templates',
  'workflow-planning',
] as const;

const emptyChat = (): ChatRecord => ({
  version: 1,
  id: 'chat-builtin-skills',
  title: 'test',
  createdAt: '',
  updatedAt: '',
  seq: 0,
  messageSeq: 0,
  turns: [],
  tasks: [],
  invocations: [],
  tickets: [],
  artifacts: [],
  checkpoints: [],
  constraintMessageIds: [],
});

const task = {
  id: 'task-1',
  turnId: 'turn-1',
  role: 'claude' as const,
  goal: 'test builtin skills',
  status: 'running' as const,
  createdAt: '',
  updatedAt: '',
  segment: 1,
  invocationIds: [],
  noProgressSegments: 0,
  mode: 'read' as const,
};

const invocation = {
  id: 'inv-1',
  taskId: 'task-1',
  segment: 1,
  status: 'running' as const,
  startedAt: '',
  toolCount: 0,
  promptVersion: 'test',
  inputEstimate: 0,
  contextWindow: null,
  contextUsed: null,
};

const callContext = (): CapabilityCall => ({
  chat: emptyChat(),
  task,
  invocation,
  toolCallId: 'inv-1:1',
  signal: new AbortController().signal,
});

function makeTempDir(prefix: string): string {
  const testRoot = path.join(process.cwd(), '.test-tmp');
  mkdirSync(testRoot, { recursive: true });
  return mkdtempSync(path.join(testRoot, prefix));
}

function makeHostOptions(root: string) {
  return {
    configFile: path.join(root, 'chat-services.json'),
    readFile: (_chat: ChatRecord, _id: string): { metadata: ChatAttachment; bytes: Buffer } => {
      throw new Error('no files');
    },
    listFiles: () => [],
  };
}

test('built-in skills catalog matches disk directories 1:1 and satisfies ExtensionHost frontmatter constraints', () => {
  const skillsDir = getDefaultBuiltinSkillsDir();
  const catalog = loadBuiltinSkillCatalog(skillsDir);

  assert.equal(catalog.version, 1);
  assert.equal(catalog.skills.length, 14);

  const diskDirs = readdirSync(skillsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  const catalogIds = catalog.skills.map(skill => skill.id).sort();

  assert.deepEqual(diskDirs, [...EXPECTED_SKILL_IDS]);
  assert.deepEqual(catalogIds, [...EXPECTED_SKILL_IDS]);

  for (const entry of catalog.skills) {
    const skillFile = path.join(skillsDir, entry.id, 'SKILL.md');
    const info = statSync(skillFile);
    assert.ok(info.isFile(), `${entry.id}/SKILL.md must be a regular file`);
    assert.ok(info.size > 0 && info.size <= 1024 * 1024, `${entry.id}/SKILL.md must be <= 1 MiB`);

    const raw = readFileSync(skillFile, 'utf8');
    const parsed = parseSkillFrontmatter(raw);
    assert.match(parsed.name, /^[a-z0-9][a-z0-9_-]{0,63}$/);
    assert.equal(parsed.name, entry.id);
    assert.equal(parsed.name, entry.name);
    assert.ok(parsed.description.length > 0 && parsed.description.length <= 500);
    assert.equal(parsed.description, entry.description);
    assert.ok(['MIT', 'Apache-2.0'].includes(entry.license), `unexpected license ${entry.license} for ${entry.id}`);
  }

  const records = listBuiltinSkills(skillsDir);
  assert.equal(records.length, 14);
  for (const record of records) {
    assert.match(record.sha256, /^[0-9a-f]{64}$/);
    assert.ok(path.isAbsolute(record.root));
  }
});

test('ATTRIBUTION.md documents every built-in skill source repository without sensitive leaks', () => {
  const skillsDir = getDefaultBuiltinSkillsDir();
  const catalog = loadBuiltinSkillCatalog(skillsDir);
  const attributionPath = path.join(skillsDir, 'ATTRIBUTION.md');
  const attribution = readFileSync(attributionPath, 'utf8');

  for (const skill of catalog.skills) {
    assert.ok(attribution.includes(skill.id), `ATTRIBUTION.md must list skill ${skill.id}`);
    assert.ok(attribution.includes(skill.sourceRepo), `ATTRIBUTION.md must reference ${skill.sourceRepo}`);
  }

  const sensitiveChecks = [
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
    /\bsha256:[0-9a-f]{64}\b/i,
  ];

  const filesToInspect = [
    attributionPath,
    path.join(skillsDir, 'catalog.json'),
    ...catalog.skills.map(skill => path.join(skillsDir, skill.id, 'SKILL.md')),
  ];
  for (const file of filesToInspect) {
    const content = readFileSync(file, 'utf8');
    for (const pattern of sensitiveChecks) {
      assert.equal(pattern.test(content), false, `${path.basename(file)} matched restricted prepublish pattern ${pattern}`);
    }
  }
});

test('scene and subtype recommendations select and prioritize matching built-in skills', () => {
  const skillsDir = getDefaultBuiltinSkillsDir();

  const designIds = getRecommendedBuiltinSkills('design', undefined, skillsDir).map(s => s.id);
  for (const expected of ['frontend-design', 'ui-ux-pro-max', 'ppt-master', 'frontend-slides', 'canvas-design']) {
    assert.ok(designIds.includes(expected), `design scene should include ${expected}`);
  }
  assert.ok(!designIds.includes('scientific-writing'));

  const pptTop = getRecommendedBuiltinSkills('design', 'ppt', skillsDir).slice(0, 2).map(s => s.id);
  assert.ok(pptTop.includes('ppt-master'), `expected ppt-master in top PPT skills, got ${pptTop.join(', ')}`);

  const webTop = getRecommendedBuiltinSkills('design', 'webpage', skillsDir).slice(0, 2).map(s => s.id);
  assert.ok(webTop.includes('frontend-design'), `expected frontend-design in top webpage skills, got ${webTop.join(', ')}`);

  const artTop = getRecommendedBuiltinSkills('design', 'art', skillsDir)[0]?.id;
  assert.equal(artTop, 'canvas-design');

  const academicIds = getRecommendedBuiltinSkills('academic', undefined, skillsDir).map(s => s.id);
  for (const expected of ['scientific-writing', 'literature-review', 'peer-review', 'venue-templates', 'statistical-analysis']) {
    assert.ok(academicIds.includes(expected), `academic scene should include ${expected}`);
  }
  assert.ok(!academicIds.includes('frontend-design'));

  const latexTop = getRecommendedBuiltinSkills('academic', 'latex', skillsDir)[0]?.id;
  assert.equal(latexTop, 'venue-templates');

  const statsTop = getRecommendedBuiltinSkills('academic', 'statistics', skillsDir)[0]?.id;
  assert.equal(statsTop, 'statistical-analysis');

  const fabelIds = getRecommendedBuiltinSkills('fabel', 'workflow', skillsDir).map(s => s.id);
  assert.equal(fabelIds[0], 'workflow-planning');
  assert.ok(fabelIds.includes('systematic-debugging'));

  const fableAliasIds = getRecommendedBuiltinSkills('fable', undefined, skillsDir).map(s => s.id);
  assert.ok(fableAliasIds.includes('workflow-planning'));
});

test('readBuiltinSkillContent reads valid skills and strictly blocks path traversal and symlink escape', () => {
  const skillsDir = getDefaultBuiltinSkillsDir();
  const loaded = readBuiltinSkillContent('frontend-design', skillsDir);
  assert.equal(loaded.entry.id, 'frontend-design');
  assert.equal(loaded.frontmatter.name, 'frontend-design');
  assert.match(loaded.sha256, /^[0-9a-f]{64}$/);
  assert.match(loaded.content, /Frontend Design/);

  const preserved = readBuiltinSkillContent('document-delivery', skillsDir);
  assert.equal(preserved.entry.id, 'document-delivery');
  assert.match(preserved.content, /document_create/);

  for (const invalidId of [
    '',
    '..',
    '../package.json',
    '..\\..\\package.json',
    'frontend-design/../source-research',
    'frontend-design/SKILL.md',
    'frontend-design\0',
    'FRONTEND-DESIGN',
    'nonexistent-skill',
  ]) {
    assert.throws(() => readBuiltinSkillContent(invalidId, skillsDir), /非法|未找到/);
  }

  const tmp = makeTempDir('chat-builtin-symlink-');
  try {
    const fakeRoot = path.join(tmp, 'skills');
    const outside = path.join(tmp, 'outside-skill');
    mkdirSync(fakeRoot, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, 'SKILL.md'), '---\nname: escaped\ndescription: Escaped skill\n---\n\nBody.\n');
    symlinkSync(outside, path.join(fakeRoot, 'escaped'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(path.join(fakeRoot, 'catalog.json'), JSON.stringify({
      version: 1,
      skills: [{
        id: 'escaped',
        name: 'escaped',
        title: 'Escaped',
        titleZh: '越界',
        category: 'engineering',
        scenes: ['general'],
        tags: ['test'],
        sourceRepo: 'example/repo',
        sourceUrl: 'https://github.com/example/repo',
        license: 'MIT',
        description: 'Escaped skill',
        enabledByDefault: true,
      }],
    }));
    assert.throws(() => loadBuiltinSkillCatalog(fakeRoot), /越界/);
    assert.throws(() => readBuiltinSkillContent('escaped', fakeRoot), /越界/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ExtensionHost mounts built-in skill roots cleanly while keeping empty host opt-in invariant', async () => {
  const tmp = makeTempDir('chat-builtin-ext-');
  try {
    const host = new ExtensionHost(makeHostOptions(tmp));
    assert.ok(!host.definitions(task).some(tool => tool.name === 'skill_list'), 'unconfigured ExtensionHost must not expose skill_list');

    const roots = toExtensionSkillRoots(getDefaultBuiltinSkillsDir());
    assert.equal(roots.length, 14);
    const parsedConfig = extensionConfigSchema.parse({ version: 1, skills: roots });
    await host.configure(parsedConfig);

    assert.ok(host.definitions(task).some(tool => tool.name === 'skill_list'));
    assert.ok(host.definitions(task).some(tool => tool.name === 'skill_read'));

    const listed = await host.call('skill_list', {}, callContext());
    const items = listed.data as Array<{ id: string; name: string; description: string; hash: string }>;
    assert.equal(items.length, 14);
    assert.deepEqual(items.map(item => item.id).sort(), [...EXPECTED_SKILL_IDS]);

    for (const skillId of ['document-delivery', 'source-research', 'frontend-design', 'ppt-master', 'scientific-writing', 'workflow-planning', 'systematic-debugging']) {
      const read = await host.call('skill_read', { skillId }, callContext());
      assert.match(read.text, new RegExp(`Skill ${skillId}; source=SKILL\\.md`));
    }

    const subsetRoots = toExtensionSkillRoots(getDefaultBuiltinSkillsDir(), ['frontend-design', 'scientific-writing']);
    await host.configure({ version: 1, skills: subsetRoots });
    const subsetListed = await host.call('skill_list', {}, callContext());
    const subsetIds = (subsetListed.data as Array<{ id: string }>).map(item => item.id).sort();
    assert.deepEqual(subsetIds, ['frontend-design', 'scientific-writing']);

    const statuses = await host.status();
    assert.equal(statuses.find(s => s.id === 'skill:frontend-design')?.state, 'ready');
    assert.equal(statuses.find(s => s.id === 'skill:ppt-master')?.state, 'disabled');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('catalog schemas reject duplicate IDs, mismatched names, overlong descriptions, and non-HTTPS URLs', () => {
  const validEntry = {
    id: 'sample-skill',
    name: 'sample-skill',
    title: 'Sample',
    titleZh: '示例',
    category: 'engineering' as const,
    scenes: ['general' as const],
    tags: ['sample'],
    sourceRepo: 'example/skills',
    sourceUrl: 'https://github.com/example/skills',
    license: 'MIT',
    description: 'Valid sample skill description.',
    enabledByDefault: true,
  };

  assert.ok(builtinSkillEntrySchema.parse(validEntry));
  assert.throws(() => builtinSkillEntrySchema.parse({ ...validEntry, name: 'other-name' }), /一致/);
  assert.throws(() => builtinSkillEntrySchema.parse({ ...validEntry, description: 'x'.repeat(501) }));
  assert.throws(() => builtinSkillEntrySchema.parse({ ...validEntry, sourceUrl: 'http://github.com/example/skills' }), /HTTPS/);
  assert.throws(() => builtinSkillCatalogSchema.parse({ version: 1, skills: [validEntry, validEntry] }), /重复ID/);
});
