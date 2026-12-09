import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider, LOCALE_STORAGE_KEY, readStoredLocale, useI18n } from './i18n';
import { resolveTheme, THEME_STORAGE_KEY, ThemeProvider, readStoredThemePreference, useTheme } from './theme';

function ThemeProbe() {
  const { theme, preference } = useTheme();
  return createElement('span', { 'data-theme': theme, 'data-pref': preference }, `${theme}:${preference}`);
}

function I18nProbe() {
  const { locale, t } = useI18n();
  return createElement('span', { 'data-locale': locale }, t('中文标签', 'English Label'));
}

describe('theme & i18n providers', () => {
  it('defaults to Porcelain Light theme and resolves system preferences cleanly', () => {
    expect(THEME_STORAGE_KEY).toBe('apex.theme.v2');
    expect(readStoredThemePreference()).toBe('light');
    expect(resolveTheme('dark', 'light')).toBe('dark');
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('system', 'light')).toBe('light');
    expect(resolveTheme('system', 'dark')).toBe('dark');
    const html = renderToStaticMarkup(createElement(ThemeProvider, null, createElement(ThemeProbe)));
    expect(html).toContain('data-theme="light"');
    expect(html).toContain('light:light');
  });

  it('defaults to zh locale with zero-crash t(zh, en) helper', () => {
    expect(LOCALE_STORAGE_KEY).toBe('apex.locale');
    expect(readStoredLocale()).toBe('zh');
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(I18nProbe)));
    expect(html).toContain('data-locale="zh"');
    expect(html).toContain('中文标签');
  });
});
