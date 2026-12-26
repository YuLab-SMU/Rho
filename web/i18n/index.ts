import { useSyncExternalStore } from 'react';
import { en, withEnglishFallback } from './en.js';
import { zhCN } from './zh-CN.js';

export type LanguagePreference = 'system' | 'en' | 'zh-CN';
type Language = Exclude<LanguagePreference, 'system'>;
const key = 'rho.language.v1';
const catalogs = {
  en: { locale: 'en-US', t: en },
  'zh-CN': { locale: 'zh-CN', t: withEnglishFallback(zhCN) },
};

function preference(value: string | null): LanguagePreference {
  return value === 'en' || value === 'zh-CN' ? value : 'system';
}

function readPreference(): LanguagePreference {
  try { return preference(localStorage.getItem(key)); }
  catch { return 'system'; }
}

// The browser's preferred UI language applies only to this client. Never
// change a project, the service locale, or an Agent's conversation language.
function systemLanguage(): Language {
  try {
    const locale = new Intl.Locale(navigator.language).maximize();
    return locale.language === 'zh' && locale.script === 'Hans' ? 'zh-CN' : 'en';
  } catch { return 'en'; }
}

function resolve(mode: LanguagePreference) {
  const language = mode === 'system' ? systemLanguage() : mode;
  return { mode, language, ...catalogs[language] };
}

let current = resolve('system');
const listeners = new Set<() => void>();
export const getLanguage = () => current;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useLanguage() {
  return useSyncExternalStore(subscribe, getLanguage);
}

function apply(mode: LanguagePreference) {
  const next = resolve(mode);
  document.documentElement.lang = next.language;
  document.title = next.t.windowTitle;
  if (current.mode === next.mode && current.language === next.language) return;
  current = next;
  for (const notify of listeners) notify();
}

export function setLanguage(mode: LanguagePreference) {
  try { localStorage.setItem(key, mode); }
  catch { /* Private browsing can still change the language of this tab. */ }
  apply(mode);
}

export function initLanguage() {
  apply(readPreference());
  window.addEventListener('languagechange', () => {
    if (current.mode === 'system') apply('system');
  });
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    try {
      if (event.storageArea !== window.localStorage) return;
    } catch { return; }
    apply(readPreference());
  });
}
