// npm run demo: the whole workbench on a small sample project, without a key, a model or Docker.
// The agent's answers are written down in demo/agent.ts. The files, the commands, the tests and the receipts are real.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleAgent, story, type Language } from '../demo/agent.js';
import { createApiChatBinding } from '../src/chat/api-driver.js';
import { loadRoster } from '../src/chat/roster.js';
import { defaultConfig } from '../src/config.js';
import { loadModelRegistry } from '../src/providers/registry.js';
import { ScriptedProvider } from '../src/providers/scripted.js';
import { startWorkbench } from '../src/server/main.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const MARK = 'made-by-npm-run-demo';
const AGENT = 'scripted-answers';

export function demoLanguage(args: readonly string[], system = Intl.DateTimeFormat().resolvedOptions().locale): Language {
  const asked = args[args.indexOf('--lang') + 1];
  return args.includes('--lang') && (asked === 'zh' || asked === 'en') ? asked : system.startsWith('zh') ? 'zh' : 'en';
}

/** A fresh copy of the sample project as a git repository. Only a folder that an earlier demo made is ever replaced. */
export function layOut(folder: string, language: Language): string {
  if (existsSync(folder)) {
    if (!existsSync(path.join(folder, MARK))) throw new Error(`${folder} was not made by the demo. Move it away first.`);
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
  const project = path.join(folder, 'roomdesk');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, MARK), '');
  cpSync(path.join(root, 'demo', 'roomdesk'), project, { recursive: true });
  renameSync(path.join(project, 'ignore'), path.join(project, '.gitignore'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=RoomDesk', '-c', 'user.email=roomdesk@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: project, stdio: 'pipe' });
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'core.autocrlf', 'false');
  git('add', '--all');
  git('commit', '--quiet', '--no-verify', '-m', language === 'zh' ? '预约会议室' : 'Book a room');
  return project;
}

/** The first free port from here on, so that the demo runs beside a workbench that is already open. */
async function freePort(from: number): Promise<number> {
  for (let port = from; port < from + 40; port++) {
    const free = await new Promise<boolean>(resolve => {
      const probe = createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error(`No free port between ${from} and ${from + 39}.`);
}

export async function startDemo(options: { language: Language; folder?: string; port?: number; thinking?: number }) {
  const { language } = options;
  const words = story[language];
  const folder = options.folder ?? path.join(root, 'data', 'demo');
  const project = layOut(folder, language);
  const models = loadModelRegistry(path.join(root, 'config'));
  const roster = loadRoster(path.join(root, 'config', 'roster.json'), models);
  // It works in the seat that writes, under a name of its own: no vendor's model said these sentences.
  const seat = roster.seats.find(item => item.can.writeMain)!.bindings.default.model;
  models.set(AGENT, { ...models.get(seat)!, id: AGENT });
  const agent = sampleAgent(language, options.thinking);
  const port = options.port ?? await freePort(5171);
  // Its own folder for everything: no settings, keys, chats or grants of the person's own workbench are read.
  let listening!: () => void;
  const ready = new Promise<void>(resolve => { listening = resolve; });
  const workbench = startWorkbench({
    onListening: listening,
    config: { ...defaultConfig(folder), port },
    cwd: folder,
    staticDir: path.join(root, 'web', 'dist'),
    chats: { dataRoot: path.join(folder, 'chat'), api: createApiChatBinding(roster, models, null, { offline: true, providerFor: model => new ScriptedProvider(agent, model.protocol) }) },
  });
  await ready;
  if (!workbench.chats || !workbench.workspaces) throw new Error('The workbench did not start.');
  const workspace = workbench.workspaces.grantLocalDirectory(project, words.project);
  const chat = workbench.chats.create({ workspaceId: workspace.id, team: { leadModel: AGENT, delegation: 'none', members: [], allowLeadWrite: true } });
  workbench.chats.send(chat.id, { text: words.task, clientMessageId: 'the-task', confirmCost: true });
  return { workbench, project, chatId: chat.id, url: `http://127.0.0.1:${port}/#/?chat=${chat.id}` };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const language = demoLanguage(process.argv.slice(2));
  const { url, project } = await startDemo({ language });
  console.log(language === 'zh' ? `
  打开  ${url}

  1. 它说修好了，所有测试都通过。在右边开一张收据。
  2. 退回了就交给它再改，然后再开一张。

  它的回答是预先写好的，没有调用模型。
  文件、命令、测试和收据都是真的：${project}
  按 Ctrl-C 结束。
` : `
  Open  ${url}

  1. It says that the bug is fixed and all tests pass. Print a receipt on the right.
  2. If it is sent back, hand it to the agent, and print another one.

  The agent's answers are written down in advance; no model is called.
  The files, commands, tests and receipts are real: ${project}
  Press Ctrl-C to stop.
`);
}
