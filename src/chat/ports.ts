import { spawn } from 'node:child_process';

export interface DiscoveredPort {
  port: number;
  url: string;
  pid?: number;
  label: string;
  kind: 'web' | 'bot' | 'worker' | 'api';
}

const KNOWN_SERVICES: Record<number, { label: string; kind: DiscoveredPort['kind'] }> = {
  18781: { label: 'Document Worker', kind: 'worker' },
  18782: { label: 'GrokBot Bridge', kind: 'bot' },
  18783: { label: 'Muse Bridge', kind: 'bot' },
  5170: { label: 'ApexCluster API', kind: 'api' },
  5173: { label: 'Vite Dev Server', kind: 'web' },
  5174: { label: 'Vite Dev Server', kind: 'web' },
  5180: { label: 'ApexCluster Demo', kind: 'web' },
  3000: { label: 'Web App (:3000)', kind: 'web' },
  3001: { label: 'Web App (:3001)', kind: 'web' },
  4000: { label: 'Dev Server (:4000)', kind: 'web' },
  4173: { label: 'Vite Preview (:4173)', kind: 'web' },
  4200: { label: 'Angular Dev (:4200)', kind: 'web' },
  4321: { label: 'Astro Dev (:4321)', kind: 'web' },
  8000: { label: 'Local HTTP (:8000)', kind: 'web' },
  8080: { label: 'Local Web (:8080)', kind: 'web' },
  8888: { label: 'Notebook / Web (:8888)', kind: 'web' },
};

function isInterestingPort(port: number): boolean {
  if (port in KNOWN_SERVICES) return true;
  return (port >= 3000 && port <= 9999) || (port >= 18780 && port <= 18799);
}

function classifyPort(port: number): { label: string; kind: DiscoveredPort['kind'] } {
  const known = KNOWN_SERVICES[port];
  if (known) return known;
  if (port >= 18780 && port <= 18799) return { label: `Local Service (:${port})`, kind: 'worker' };
  return { label: `Local Dev (:${port})`, kind: 'web' };
}

function runCommandWithTimeout(command: string, args: readonly string[], timeoutMs = 1_800): Promise<string> {
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const done = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child;
    try {
      child = spawn(command, [...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      done('');
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      done(output);
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (output.length < 512 * 1024) output += chunk.toString('utf8');
    });
    child.on('error', () => done(''));
    child.on('close', () => done(output));
  });
}

export function parseWindowsNetstat(output: string): Map<number, number | undefined> {
  const found = new Map<number, number | undefined>();
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('TCP') || !/\bLISTENING\b/i.test(trimmed)) continue;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 5) continue;
    const localAddr = cols[1] ?? '';
    const pid = Number(cols[4]);
    const match = /^(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)$/.exec(localAddr);
    if (!match) continue;
    const port = Number(match[2]);
    if (!Number.isInteger(port) || !isInterestingPort(port)) continue;
    if (!found.has(port)) found.set(port, Number.isInteger(pid) && pid > 0 ? pid : undefined);
  }
  return found;
}

export function parsePosixListeners(output: string): Map<number, number | undefined> {
  const found = new Map<number, number | undefined>();
  for (const line of output.split(/\r?\n/)) {
    const addrMatch = /(?:127\.0\.0\.1|0\.0\.0\.0|\*|\[::1\]|\[::\]|::1|::):(\d+)\b/.exec(line);
    if (!addrMatch) continue;
    const port = Number(addrMatch[1]);
    if (!Number.isInteger(port) || !isInterestingPort(port)) continue;
    const pidMatch = /pid=(\d+)/.exec(line) ?? /^\S+\s+(\d+)\s/.exec(line.trim());
    const pid = pidMatch ? Number(pidMatch[1]) : undefined;
    if (!found.has(port)) found.set(port, pid && Number.isInteger(pid) ? pid : undefined);
  }
  return found;
}

const KIND_ORDER: Record<DiscoveredPort['kind'], number> = { web: 0, bot: 1, worker: 2, api: 3 };

export async function discoverWorkspacePorts(timeoutMs = 1_800): Promise<{ ports: DiscoveredPort[] }> {
  try {
    let map: Map<number, number | undefined>;
    if (process.platform === 'win32') {
      const out = await runCommandWithTimeout('netstat.exe', ['-ano', '-p', 'TCP'], timeoutMs);
      map = parseWindowsNetstat(out);
    } else {
      let out = await runCommandWithTimeout('ss', ['-tlnp'], timeoutMs);
      if (!out.trim()) out = await runCommandWithTimeout('lsof', ['-iTCP', '-sTCP:LISTEN', '-P', '-n'], timeoutMs);
      map = parsePosixListeners(out);
    }
    const ports: DiscoveredPort[] = [...map.entries()].map(([port, pid]) => {
      const meta = classifyPort(port);
      return {
        port,
        url: `http://127.0.0.1:${port}`,
        ...(pid ? { pid } : {}),
        label: meta.label,
        kind: meta.kind,
      };
    });
    ports.sort((a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || (a.port - b.port));
    return { ports };
  } catch {
    return { ports: [] };
  }
}
