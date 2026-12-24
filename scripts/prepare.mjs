// Runs before `npm start` and `npm run demo`: installs what is missing, and builds the page when it is older than its sources.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCES = ['web/src', 'web/public', 'web/index.html', 'web/vite.config.ts', 'web/package-lock.json', 'receipt/src', 'src/core', 'src/receipts', 'src/fleet'];
const WORDS = {
  zh: { node: found => `需要 Node.js 22.12 或更新的版本，这里是 ${found}。`, first: '第一次启动要准备一下，以后就快了。', root: '安装依赖', web: '安装界面的依赖', page: '生成界面', failed: step => `“${step}”没有成功，原因在上面。` },
  en: { node: found => `Node.js 22.12 or newer is needed. This is ${found}.`, first: 'The first start takes a moment; the next ones are quick.', root: 'Installing packages', web: 'Installing packages for the page', page: 'Building the page', failed: step => `This step did not succeed: ${step}. The reason is above.` },
};

const newest = file => {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return stat?.mtimeMs ?? 0;
  return Math.max(0, ...readdirSync(file).map(name => newest(path.join(file, name))));
};
const packages = file => { try { return JSON.parse(readFileSync(file, 'utf8')).packages; } catch { return {}; } };
/** npm notes what it has installed in node_modules/.package-lock.json. */
const installed = folder => {
  const there = packages(path.join(folder, 'node_modules', '.package-lock.json'));
  return Object.entries(packages(path.join(folder, 'package-lock.json'))).every(([name, item]) => !name || item.optional || there[name]?.version === item.version);
};

/** What has to be done before the workbench can start, in this order. */
export function missing(root) {
  const page = newest(path.join(root, 'web/dist/index.html'));
  // A release comes with the page already built; then the packages that build it are not needed.
  const build = !page || SOURCES.some(source => newest(path.join(root, source)) > page);
  return [!installed(root) && 'root', build && !installed(path.join(root, 'web')) && 'web', build && 'page'].filter(Boolean);
}

function prepare(root) {
  const w = WORDS[Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en'];
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || major === 22 && minor < 12) { console.error(w.node(process.version)); return 1; }
  const steps = missing(root);
  if (steps.includes('root')) console.log(w.first);
  const web = path.join(root, 'web');
  const cli = process.env.npm_execpath?.endsWith('npm-cli.js') ? process.env.npm_execpath : null;
  const install = cwd => {
    const args = ['ci', '--include=dev', '--no-audit', '--no-fund', '--loglevel=error'];
    return cli ? spawnSync(process.execPath, [cli, ...args], { cwd, stdio: 'inherit' }) : spawnSync(`npm ${args.join(' ')}`, { cwd, stdio: 'inherit', shell: true });
  };
  for (const step of steps) {
    console.log(`${w[step]} …`);
    const { status } = step === 'page' ? spawnSync(process.execPath, [path.join(web, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { cwd: web, stdio: 'inherit' }) : install(step === 'web' ? web : root);
    if (status !== 0) { console.error(w.failed(w[step])); return 1; }
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.exitCode = prepare(fileURLToPath(new URL('..', import.meta.url)));
