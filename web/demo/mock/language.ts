// The language on screen, for the words that the demo writes itself. The product notes it in html[lang].
import { readStoredLocale } from '../../src/lib/i18n';

export const english = (): boolean => readStoredLocale() === 'en';
export const say = (zh: string, en: string): string => english() ? en : zh;

/** Write the words now, and again whenever somebody changes the language. */
export function inWords(write: () => void): void {
  write();
  new MutationObserver(write).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
}
