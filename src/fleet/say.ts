import type { Language } from './types.js';

/** Words of the program to agents and owners, in the language of the mission. */
export const say = (language: Language, zh: string, en: string): string => language === 'zh' ? zh : en;
