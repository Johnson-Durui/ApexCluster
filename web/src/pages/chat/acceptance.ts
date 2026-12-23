// How a finished turn ended, in words that need no explanation. The program on the server decides it, never a model
// (src/chat/acceptance.ts). A turn that changed nothing, and every turn from before 3.0, has no such note.
import type { StatusKind } from '../../components/ui';
import type { TurnAcceptance } from '../../lib/chat-api';
import type { Locale } from '../../lib/i18n';
import { seatLabel } from './thread/seats';

export interface AcceptanceView { kind: StatusKind; className: TurnAcceptance['state']; label: string; reason?: string }

/** The server writes its reasons in Chinese. An unknown one is shown as it came. */
const REASONS_EN: ReadonlyArray<[RegExp, string]> = [
  [/^团队里没有人负责检查$/, 'nobody in the team is there to check'],
  [/^负责检查的 (.+) 现在不能用$/, '$1, who should check, cannot be reached'],
  [/^没有交给别人检查$/, 'nobody else was asked to check'],
  [/^检查之后又有改动，没有重新检查$/, 'it was changed after the check'],
  [/^上一次检查没有通过，改过之后没有再检查$/, 'the last check failed, and the new version was not checked'],
  [/^检查的人认为证据不够，没有下结论$/, 'the checker did not see enough evidence to decide'],
  [/^检查报告没有读完并采用$/, 'the report of the check was not read and adopted'],
  [/^检查没有走完$/, 'the check did not finish'],
  [/^检查之后没能再核对项目里的文件$/, 'the project files could not be compared with the checked ones'],
  [/^看过了改动，没有实际运行测试$/, 'the changes were read, no test was run'],
  [/^检查时有测试没有通过$/, 'a test failed during the check'],
  [/^有步骤没有做成：(.+)$/, 'steps that did not work out: $1'],
];
const inEnglish = (reason: string) => reason.split('；').map(part => {
  const known = REASONS_EN.find(([pattern]) => pattern.test(part));
  return known ? part.replace(known[0], known[1]) : part;
}).join('; ');

export function acceptanceView(acceptance: TurnAcceptance | undefined, locale: Locale = 'zh'): AcceptanceView | null {
  if (!acceptance) return null;
  const en = locale === 'en';
  const reason = acceptance.state === 'accepted' ? undefined : en ? inEnglish(acceptance.reason) : acceptance.reason;
  if (acceptance.state === 'accepted') return { kind: 'ok', className: 'accepted', label: `${en ? 'Checked' : '已验收'} · ${seatLabel(acceptance.by)}` };
  if (acceptance.state === 'reviewed') return { kind: 'idle', className: 'reviewed', label: `${en ? 'Reviewed' : '别人看过'} · ${seatLabel(acceptance.by)}`, reason };
  return { kind: 'idle', className: 'unchecked', label: en ? 'Not checked' : '没人验过', reason };
}
