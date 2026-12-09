import type { ChatRuntime } from './runtime.js';

export interface VaultSearchResult {
  kind: 'chat' | 'message' | 'skill';
  id: string;
  chatId?: string;
  title: string;
  snippet: string;
  updatedAt?: string;
}

export interface LabTelemetryEntry {
  id: string;
  name: string;
  provider: string;
  ready: boolean;
  mode: 'api' | 'cli' | 'offline';
  models: string[];
}

export interface TelemetrySummary {
  labs: LabTelemetryEntry[];
  attention: {
    needsYou: number;
    working: number;
    unread: number;
    completed: number;
  };
  totals: {
    chats: number;
    activeTasks: number;
    tokens: number;
    estimatedUsd: number;
  };
}

const SIX_LABS: ReadonlyArray<{ id: string; name: string; provider: string; cliRoles: string[] }> = [
  { id: 'anthropic', name: 'Anthropic Claude', provider: 'anthropic', cliRoles: ['claude', 'opus'] },
  { id: 'openai', name: 'OpenAI GPT', provider: 'openai', cliRoles: ['astra', 'sol'] },
  { id: 'google', name: 'Google Gemini', provider: 'google', cliRoles: ['carbon', 'hydrogen'] },
  { id: 'xai', name: 'xAI Grok', provider: 'xai', cliRoles: ['grok'] },
  { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', cliRoles: ['deepseek'] },
  { id: 'meta', name: 'Meta Muse', provider: 'meta', cliRoles: ['muse'] },
];

function buildSnippet(text: string, needle: string, radius = 70): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!needle) return clean.slice(0, 140);
  const idx = clean.toLowerCase().indexOf(needle);
  if (idx < 0) return clean.slice(0, 140);
  const start = Math.max(0, idx - radius);
  const end = Math.min(clean.length, idx + needle.length + radius);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

export function searchSessionVault(runtime: ChatRuntime, query: string, limit = 40): { results: VaultSearchResult[] } {
  const needle = query.trim().toLowerCase();
  const results: VaultSearchResult[] = [];
  const cap = Math.min(Math.max(limit, 1), 100);

  const chats = runtime.list();
  for (const chat of chats) {
    if (results.length >= cap) break;
    if (!needle || chat.title.toLowerCase().includes(needle) || chat.id.toLowerCase().includes(needle)) {
      results.push({
        kind: 'chat',
        id: chat.id,
        chatId: chat.id,
        title: chat.title,
        snippet: `Status: ${chat.status}${chat.workspaceId ? ` · workspace ${chat.workspaceId}` : ''}`,
        updatedAt: chat.updatedAt,
      });
    }
  }

  if (needle) {
    for (const chat of chats.slice(0, 30)) {
      if (results.length >= cap) break;
      try {
        const page = runtime.store.messages(chat.id, { limit: 40 });
        for (const msg of page.items) {
          if (results.length >= cap) break;
          if (msg.text.toLowerCase().includes(needle)) {
            results.push({
              kind: 'message',
              id: msg.id,
              chatId: chat.id,
              title: `${chat.title} (${msg.role})`,
              snippet: buildSnippet(msg.text, needle),
              updatedAt: msg.createdAt,
            });
          }
        }
      } catch { /* skip unreadable chat */ }
    }
  }

  try {
    const catalog = runtime.builtinSkillsCatalog();
    for (const skill of catalog.skills) {
      if (results.length >= cap) break;
      const haystack = `${skill.id} ${skill.title} ${skill.titleZh} ${skill.description} ${skill.tags.join(' ')}`.toLowerCase();
      if (!needle || haystack.includes(needle)) {
        results.push({
          kind: 'skill',
          id: skill.id,
          title: `${skill.titleZh} (${skill.id})`,
          snippet: skill.description.slice(0, 140),
        });
      }
    }
  } catch { /* skills catalog optional */ }

  return { results };
}

export async function buildTelemetrySummary(runtime: ChatRuntime): Promise<TelemetrySummary> {
  const drivers = runtime.capabilities();
  const teamCfg = runtime.teamConfiguration?.();
  const bots = await runtime.botsStatus().catch(() => null);

  const labs: LabTelemetryEntry[] = SIX_LABS.map((lab) => {
    const teamOptions = (teamCfg?.options ?? []).filter((opt) => opt.provider === lab.provider || opt.family === lab.provider);
    const readyOptions = teamOptions.filter((opt) => opt.available);
    const readyDrivers = drivers.filter((d) => d.available && (d.provider === lab.provider || lab.cliRoles.includes(d.role)));
    const botReady = (lab.provider === 'xai' && bots?.bots?.some((b) => b.id === 'grokbot' && b.running))
      || (lab.provider === 'meta' && bots?.bots?.some((b) => b.id === 'muse' && b.running));

    const ready = readyOptions.length > 0 || readyDrivers.length > 0 || Boolean(botReady);
    let mode: 'api' | 'cli' | 'offline' = 'offline';
    if (ready) {
      const driverMode = teamCfg?.driverMode;
      if (readyDrivers.some((d) => d.isolationBasis === 'api-no-local-process') || (driverMode === 'api' && readyOptions.length > 0) || botReady) {
        mode = 'api';
      } else {
        mode = 'cli';
      }
    }
    const modelSet = new Set<string>();
    for (const opt of teamOptions) {
      if (opt.model) modelSet.add(opt.model);
      else if (opt.id) modelSet.add(opt.id);
    }
    for (const drv of readyDrivers) {
      if (drv.model) modelSet.add(drv.model);
    }
    if (lab.provider === 'xai' && modelSet.size === 0) modelSet.add('grok-4.7');
    if (lab.provider === 'meta' && modelSet.size === 0) modelSet.add('muse-spark-1.3');
    return {
      id: lab.id,
      name: lab.name,
      provider: lab.provider,
      ready,
      mode,
      models: [...modelSet].slice(0, 6),
    };
  });

  const chats = runtime.list();
  let needsYou = 0;
  let working = 0;
  let completed = 0;
  let activeTasks = 0;
  let tokens = 0;
  let estimatedUsd = 0;

  for (const summary of chats) {
    try {
      const record = runtime.get(summary.id);
      const pendingGate = record.pipeline?.stage === 'gate-a' || record.pipeline?.stage === 'gate-b';
      const pendingTicket = record.tickets.some((t) => t.type === 'user' && t.status === 'pending');
      const runningCount = record.tasks.filter((t) => ['queued', 'running', 'waiting_children'].includes(t.status)).length;
      activeTasks += runningCount;
      if (pendingGate || pendingTicket || summary.status === 'waiting_user') needsYou += 1;
      else if (runningCount > 0 || summary.status === 'running' || summary.status === 'queued' || summary.status === 'waiting_children') working += 1;
      else if (summary.status === 'completed') completed += 1;
      if (record.apiUsage) {
        tokens += record.apiUsage.tokens;
        estimatedUsd += record.apiUsage.usd;
      }
    } catch {
      if (summary.status === 'waiting_user') needsYou += 1;
      else if (summary.status === 'running' || summary.status === 'queued' || summary.status === 'waiting_children') working += 1;
      else if (summary.status === 'completed') completed += 1;
    }
  }

  return {
    labs,
    attention: { needsYou, working, unread: needsYou, completed },
    totals: {
      chats: chats.length,
      activeTasks,
      tokens,
      estimatedUsd: Math.round(estimatedUsd * 10_000) / 10_000,
    },
  };
}
