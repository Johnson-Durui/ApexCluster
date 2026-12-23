// The receipt in the workbench: the rows, the markup and the style sheet are the tool's own (receipt/src), so what is
// shown here, what the terminal prints and what the saved page says can not drift apart.
import { createElement, type ReactElement } from 'react';
import { paper, sheet } from '../../../../receipt/src/paper.mjs';
import { soFar } from '../../../../receipt/src/slip.mjs';
import { brief, written } from '../../../../receipt/src/terminal.mjs';
import { en, zh } from '../../../../receipt/src/words.mjs';
import { useI18n } from '../../lib/i18n';
import type { ReceiptRecord } from '../../lib/receipts';
import { useNow } from '../../lib/useNow';
import '../../../../receipt/src/paper.css';
import './receipt.css';

export const WORDS = { zh, en };
export const useReceiptWords = () => WORDS[useI18n().locale];

/** One row of the slip (receipt/src/slip.mjs), for papers that are not finished receipts. */
export interface SlipRow { type: 'title' | 'center' | 'rule' | 'pair' | 'item' | 'under' | 'small' | 'motto'; text?: string; strong?: boolean; left?: string; right?: string; double?: boolean }

export function Receipt({ record }: { record: ReceiptRecord }): ReactElement {
  return paper(record, useReceiptWords(), createElement) as ReactElement;
}

/** Still in the printer: what has ended, the clock of what is running, and nothing that is not known yet. */
export function RunningReceipt({ record, since }: { record: ReceiptRecord | null; since?: string }): ReactElement {
  const w = useReceiptWords();
  const { t } = useI18n();
  const now = useNow(true);
  const rows = record
    ? soFar(record, w, Math.max(0, now - (Date.parse(since ?? '') || now)))
    : [{ type: 'title', text: w.title }, { type: 'center', text: t('正在冻结代码，复制到干净的地方', 'Freezing the code, making a clean copy') }];
  return sheet(rows, 'running', w, createElement) as ReactElement;
}

const fenced = (text: string) => `\`\`\`\n${text.replace(/^\n+/, '').trimEnd()}\n\`\`\``;
export const receiptAsText = (record: ReceiptRecord, locale: 'zh' | 'en') => fenced(written(record, WORDS[locale]));
/** What an agent needs to go back to work: why, and what was found. */
export function receiptForAgent(record: ReceiptRecord, locale: 'zh' | 'en'): string {
  const w = WORDS[locale];
  return `${record.verdict === 'doubt' ? w.hook.doubt : w.hook.failed}\n\n${fenced(brief(record, w))}`;
}
