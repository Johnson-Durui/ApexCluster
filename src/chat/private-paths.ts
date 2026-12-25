/**
 * 界面和模型都不能读写的名字，以及同一个文件的其他写法。
 *
 * Windows 允许用好几种写法打开同一个文件：.env 也叫 ENV~1（短文件名）、.env::$DATA（数据流）、“.env.”和“.env ”（结尾的点和
 * 空格会被去掉）。只比较写法的名单总会漏掉一种。所以不逐个识别别名，而是向文件系统要回真实名字：写法和真实名字不一致就不打开，
 * 名单检查的始终是真实名字。
 */
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

const PRIVATE_NAMES = [
  '.env', '.git', '.ssh', '.aws', '.azure', '.claude', '.codex', '.docker', '.gnupg', '.kube', '.terraform.d',
  '.npmrc', '.pypirc', '.netrc', '.git-credentials',
  'credentials.json', 'secrets.json', 'auth.json', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
];
/** 在 .config 里面的这些文件夹。 */
const PRIVATE_IN_CONFIG = ['gcloud', 'gh'];
/** 和 sensitivePath 同一份名单，写成通配符：交给自己读写文件、只认规则的程序。 */
export const PRIVATE_PATTERNS: readonly string[] = [...PRIVATE_NAMES, '.env.*', ...PRIVATE_IN_CONFIG.map(name => `**/.config/${name}`)];
const PROTECTED = '受保护：可能含有密钥、认证信息或版本控制数据';
const INVALID_ON_WINDOWS = /[<>:"|?*\u0000-\u001f\u007f]/u;
const DEVICE_ON_WINDOWS = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/iu;

/** 凭证、认证信息和版本控制数据。只对真实名字有意义。 */
export function sensitivePath(segments: readonly string[]): boolean {
  const lower = segments.map(segment => segment.toLowerCase());
  return lower.some((segment, index) => PRIVATE_NAMES.includes(segment) || segment.startsWith('.env.')
    || (segment === '.config' && PRIVATE_IN_CONFIG.includes(lower[index + 1] ?? '')));
}

/** Windows 不会按字面打开的写法，返回原因。文件不必存在，所以在任何系统上都能检查。 */
export function unsafeWindowsSegment(segment: string): string | undefined {
  if (!segment || segment === '.' || segment === '..') return '文件路径包含不安全的路径段。';
  if (/[ .]$/u.test(segment)) return 'Windows 路径段不能以空格或句点结尾。';
  if (INVALID_ON_WINDOWS.test(segment)) return 'Windows 路径段包含控制字符、通配符、备用数据流或其他非法字符。';
  if (DEVICE_ON_WINDOWS.test(segment)) return 'Windows 路径段不能使用保留设备名。';
  return undefined;
}

/** 大小写和 Unicode 组合方式的差别不算别名：Windows 和 macOS 本来就把它们当成同一个名字。 */
export function sameName(left: string, right: string): boolean {
  return left.normalize('NFC').toLowerCase() === right.normalize('NFC').toLowerCase();
}

/**
 * 在 root（真实路径）里找到 relative（用 / 分隔）所指的文件或文件夹，返回它的绝对路径。
 * 不存在、是别名、途中经过链接，或名字属于私密名单时抛出。
 */
export function locatePlain(root: string, relative: string): string {
  const parts = relative.split('/');
  if (sensitivePath(parts)) throw new Error(PROTECTED);
  if (parts.some(part => !part || part === '.' || part === '..' || part.includes('\0')
    || (process.platform === 'win32' && unsafeWindowsSegment(part)))) throw new Error('路径不合法');
  const full = path.join(root, ...parts);
  if (!existsSync(full)) throw new Error(`不存在：${relative}`);
  const real = path.relative(root, realpathSync.native(full)).split(path.sep);
  if (sensitivePath(real)) throw new Error(PROTECTED);
  if (!sameName(real.join('/'), parts.join('/'))) throw new Error('路径经过链接或用了短文件名，请使用真实的完整路径');
  return full;
}
