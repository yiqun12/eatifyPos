import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LanguageProvider, LanguageSelector, systemLanguage, useLanguage } from './Language';
import { categoryLabels, matchesFood } from './foodSearch';

afterEach(() => {
  jest.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  document.documentElement.lang = 'en';
});

test.each(['zh', 'zh-CN', 'zh-Hans-SG', 'zh-Hant', 'zh-TW', 'zh-HK', 'ZH_mo', 'yue-HK', 'cmn-Hant'])(
  '%s uses Chinese', language => expect(systemLanguage({ language })).toBe('zh')
);

test.each(['en', 'en-CN', 'fr-CA', 'ja', 'zhx', null])(
  '%s falls back to English', language => expect(systemLanguage({ language })).toBe('en')
);

test('use the primary browser language only', () => {
  expect(systemLanguage({ languages: ['zh-TW'] })).toBe('zh');
  expect(systemLanguage({ language: 'de', languages: ['de', 'zh-TW'] })).toBe('en');
});

function Sample() {
  const { t } = useLanguage();
  return <><LanguageSelector /><button>{t('Daily Revenue')}</button><input aria-label="draft" />{t('Unknown label')}</>;
}

function app() {
  return <LanguageProvider><Sample /></LanguageProvider>;
}

test('corrupt legacy data, manual override, reload, automatic changes and draft preservation', () => {
  const locale = jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('zh-TW');
  localStorage.setItem('Google-language', 'English');
  sessionStorage.setItem('translations', '{broken');
  sessionStorage.setItem('eatify.uiLanguage', 'invalid');
  const page = render(app());
  expect(screen.getByText('每日营业额')).toBeTruthy();
  expect(screen.getByText('Unknown label')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('draft'), { target: { value: '123' } });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en' } });
  expect(screen.getByText('Daily Revenue')).toBeTruthy();
  expect(screen.getByLabelText('draft').value).toBe('123');
  page.unmount();
  render(app());
  expect(screen.getByText('Daily Revenue')).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'auto' } });
  expect(screen.getByText('每日营业额')).toBeTruthy();
  locale.mockReturnValue('es-MX');
  act(() => window.dispatchEvent(new Event('languagechange')));
  expect(screen.getByText('Daily Revenue')).toBeTruthy();
  expect(document.documentElement.lang).toBe('en');
  expect(sessionStorage.getItem('eatify.uiLanguage')).toBeNull();
});

test('language selection still works without storage', () => {
  jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('en-GB');
  for (const method of ['getItem', 'setItem', 'removeItem']) {
    jest.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('disabled'); });
  }
  render(app());
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zh' } });
  expect(screen.getByText('每日营业额')).toBeTruthy();
});

test('missing translations leave the menu searchable without changing the original data', () => {
  const item = Object.freeze({ name: 'Coffee', CHI: '咖啡', category: 'Drinks', categoryCHI: '饮料' });
  for (const value of ['coffee', '咖啡', 'kafei']) expect(matchesFood(item, value)).toBe(true);
  expect(matchesFood({ name: 'Tea' }, 'TEA')).toBe(true);
  expect(matchesFood({ CHI: null }, 'tea')).toBe(false);
  expect(categoryLabels([item], true).get('Drinks')).toBe('饮料');
  expect(categoryLabels([item], false).get('Drinks')).toBe('Drinks');
  expect(categoryLabels([{ category: 'A' }], true).get('A')).toBe('A');
});
