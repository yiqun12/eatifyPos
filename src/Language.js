import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { labels } from './data/uiLabels';

const preferenceKey = 'eatify.uiLanguage';

export function systemLanguage(browser = navigator) {
  const locale = browser.language || browser.languages?.[0];
  return typeof locale === 'string' && /^(zh|cmn|yue|nan|hak|wuu)([-_]|$)/i.test(locale.trim()) ? 'zh' : 'en';
}

function readPreference() {
  try {
    const saved = sessionStorage.getItem(preferenceKey);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // Storage may be unavailable in embedded browsers.
  }
  return 'auto';
}

function chineseLabel(text) {
  if (typeof text !== 'string') return text;
  return Object.prototype.hasOwnProperty.call(labels, text) ? labels[text] : text;
}

const english = { language: 'en', isChinese: false, t: text => text };
const chinese = { language: 'zh', isChinese: true, t: chineseLabel };
const LanguageContext = createContext(english);

export function LanguageProvider({ children }) {
  const [preference, setLanguage] = useState(readPreference);
  const [system, setSystem] = useState(systemLanguage);
  const language = preference === 'auto' ? system : preference;

  useEffect(() => {
    const update = () => setSystem(systemLanguage());
    window.addEventListener('languagechange', update);
    return () => window.removeEventListener('languagechange', update);
  }, []);

  useEffect(() => {
    document.documentElement.lang = language === 'zh' ? 'zh-Hans' : 'en';
    try {
      if (preference === 'auto') sessionStorage.removeItem(preferenceKey);
      else sessionStorage.setItem(preferenceKey, preference);
    } catch {
      // The current tab can still switch languages in memory.
    }
  }, [language, preference]);

  const value = useMemo(() => ({
    ...(language === 'zh' ? chinese : english), preference, setLanguage
  }), [language, preference]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export const useLanguage = () => useContext(LanguageContext);

export function LanguageSelector() {
  const { preference, setLanguage, isChinese } = useLanguage();
  return (
    <select aria-label="Language / 语言" value={preference}
      className="rounded border bg-white px-1 py-1 text-sm text-gray-800"
      onChange={event => setLanguage(event.target.value)}>
      <option value="auto">{isChinese ? '自动 · 中文' : 'Auto · EN'}</option>
      <option value="en">English</option>
      <option value="zh">中文</option>
    </select>
  );
}
