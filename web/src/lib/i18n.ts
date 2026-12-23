import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';

export type Locale = 'zh' | 'en';

export const LOCALE_STORAGE_KEY = 'apex.locale';

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: (zh: string, en: string) => string;
}

/** The language chosen last, else the one of the browser: Chinese for Chinese, English for everyone else. */
export function readStoredLocale(): Locale {
  if (typeof window === 'undefined') return 'zh';
  try {
    const raw = window.localStorage?.getItem(LOCALE_STORAGE_KEY);
    if (raw === 'zh' || raw === 'en') return raw;
  } catch {
    // ignore storage errors
  }
  const preferred = window.navigator?.languages?.[0] ?? window.navigator?.language ?? 'zh';
  return /^zh\b/i.test(preferred) ? 'zh' : 'en';
}

const DEFAULT_VALUE: I18nContextValue = {
  locale: 'zh',
  setLocale: () => undefined,
  toggleLocale: () => undefined,
  t: (zh: string, _en: string) => zh,
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_VALUE);

export function I18nProvider({ children }: { children: ReactNode }): ReactElement {
  const [locale, setLocaleState] = useState<Locale>(() => readStoredLocale());

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
      document.documentElement.dataset.locale = locale;
    }
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage?.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(locale === 'zh' ? 'en' : 'zh');
  }, [locale, setLocale]);

  const t = useCallback((zh: string, en: string) => (locale === 'en' ? en : zh), [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale, toggleLocale, t }),
    [locale, setLocale, toggleLocale, t],
  );

  return createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
