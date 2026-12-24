// Why something did not work: the sentence of the server, or that the program is not there at all.
import type { I18nContextValue } from '../../lib/i18n';

/** The browser reports an absent server in its own English words ("Failed to fetch"), so the page has its own. */
export const UNREACHABLE = 'unreachable';
export const troubleOf = (cause: unknown): string => cause instanceof TypeError ? UNREACHABLE : cause instanceof Error && cause.message ? cause.message : String(cause);
export const troubleWords = (trouble: string, t: I18nContextValue['t']): string => trouble === UNREACHABLE ? t('程序没有应答。', 'The program does not answer.') : trouble;
