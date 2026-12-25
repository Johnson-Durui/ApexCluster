import type { Language } from './types.js';

/** Words of the program to agents and owners, in the language of the mission. */
export const say = (language: Language, zh: string, en: string): string => language === 'zh' ? zh : en;

/** 1,240 · 12.4万 · 1.24M. The page writes numbers like this too. */
export function short(value: number, language: Language): string {
  const options: Intl.NumberFormatOptions = value < 10_000 ? {} : { notation: 'compact', maximumSignificantDigits: 3 };
  return new Intl.NumberFormat(language === 'zh' ? 'zh-CN' : 'en-US', options).format(value);
}
