// npm run demo:fleet: a whole mission of the fleet on the sample project, without a key, a model or Docker.
// What the agents say and write is written down in demo/fleet. Who works when, the files, git, the tests, the
// receipts, the landing and what is found on the way are real. With --open the browser opens by itself.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { story } from '../demo/agent.js';
import { crew } from '../demo/fleet/agent.js';
import { missionRequest, missionTitle } from '../demo/fleet/lead.js';
import { say } from '../src/fleet/say.js';
import { FleetService } from '../src/fleet/service.js';
import { demoLanguage, layOut, openDemoWorkbench, type DemoOptions } from './demo.js';

const root = fileURLToPath(new URL('..', import.meta.url));
/** About as long as somebody needs to follow what happens. The whole mission then takes one to two minutes. */
const THINKING = 2_200;

/** Opens the workbench over the folder of a demo. A mission that is in there already can be resumed on the page. */
export async function openFleetDemo({ thinking = THINKING, ...options }: DemoOptions & { folder: string }) {
  let fleet: FleetService | undefined;
  const runner = crew(async id => (await fleet!.snapshot(id)).state, thinking);
  const opened = await openDemoWorkbench({ ...options, fleet: { runners: new Map([[runner.kind, runner]]) } });
  if (!(opened.workbench.fleet instanceof FleetService)) throw new Error('The fleet did not start.');
  fleet = opened.workbench.fleet;
  return { ...opened, fleet };
}

export async function startFleetDemo({ folder = path.join(root, 'data', 'demo-fleet'), ...options }: DemoOptions) {
  const { language } = options;
  const words = (zh: string, en: string) => say(language, zh, en);
  const project = layOut(folder, language);
  const { workbench, workspaces, fleet, origin } = await openFleetDemo({ ...options, folder });
  const workspace = workspaces.grantLocalDirectory(project, story[language].project);
  const { profile } = await fleet.setup(workspace.id);
  const { state } = await fleet.create({
    title: missionTitle(words), request: missionRequest(words), language, workspaceId: workspace.id, checks: ['npm test'],
    review: 'other-family', web: false, reader: true, profile: profile!, limits: { running: 12 }, confirmCost: false, clientRequestId: 'the-mission',
  });
  return { workbench, fleet, project, missionId: state.id, url: `${origin}/#/fleet?mission=${state.id}` };
}

/** The address is printed too, so it does not matter when there is nothing to open it with. */
function openInBrowser(url: string): void {
  const [command, ...args] = process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler'] : [process.platform === 'darwin' ? 'open' : 'xdg-open'];
  spawn(command!, [...args, url], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const language = demoLanguage(process.argv.slice(2));
  const { url, project } = await startFleetDemo({ language });
  console.log(language === 'zh' ? `
  打开  ${url}

  1. 大约四十个成员分四层工作，全程一到两分钟。点一个名字，看它接到什么、交了什么。
  2. 有一个问题要你回答：一场会最长多久。先不答也行，不靠它的工作会继续。
  3. 最后决定要不要把结果并入 main。

  成员说的话和写的代码是预先写好的，没有调用模型。
  文件、git、测试、收据和落地都是真的：${project}
  按 Ctrl-C 结束。
` : `
  Open  ${url}

  1. About forty agents work on four levels, for one to two minutes. Click a name to see what it was told and what it handed in.
  2. One question is for you: how long a meeting may be. You can leave it for later; whatever does not depend on it goes on.
  3. At the end you decide whether the result goes into main.

  What the agents say and the code they write are prepared in advance; no model is called.
  The files, git, the tests, the receipts and the landing are real: ${project}
  Press Ctrl-C to stop.
`);
  if (process.argv.includes('--open')) openInBrowser(url);
}
