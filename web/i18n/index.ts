import { prepareChinese, selectMessages } from './messages.js';
import { useSyncExternalStore } from 'react';
import { en, withEnglishFallback } from './en.js';
import { zhCN } from './zh-CN.js';

export type LanguagePreference = 'system' | 'en' | 'zh-CN';
type Language = Exclude<LanguagePreference, 'system'>;
type NativeState = { mode: LanguagePreference; system: Language };
declare global {
  interface Window {
    rhoLanguage?: {
      read(previous: LanguagePreference): Promise<NativeState | null>;
      set(mode: LanguagePreference): void;
      subscribe(listener: (state: NativeState) => void): void;
    };
  }
}
let native: Window['rhoLanguage'];
let nativeSystem: Language | undefined;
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
  if (nativeSystem) return nativeSystem;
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

let revision = 0;
async function apply(mode: LanguagePreference) {
  const request = ++revision;
  const next = resolve(mode);
  let messages;
  if (next.language === 'zh-CN') {
    try { messages = await prepareChinese(); }
    catch { /* A missing chunk must not prevent opening the project. */ }
  }
  if (request !== revision) return;
  selectMessages(messages);
  document.documentElement.lang = next.language;
  document.title = next.t.windowTitle;
  if (current.mode === next.mode && current.language === next.language && !messages) return;
  current = next;
  for (const notify of listeners) notify();
}

function remember(mode: LanguagePreference) {
  try { localStorage.setItem(key, mode); }
  catch { /* Private browsing can still change the language of this tab. */ }
  return apply(mode);
}

export function setLanguage(mode: LanguagePreference) {
  if (native) native.set(mode);
  else void remember(mode);
}

function fromNative(state: NativeState) {
  nativeSystem = state.system;
  return remember(state.mode);
}

export async function initLanguage() {
  const previous = readPreference();
  const bridge = window.rhoLanguage;
  window.addEventListener('languagechange', () => {
    if (current.mode === 'system') setLanguage('system');
  });
  if (bridge) {
    const state = await bridge.read(previous).catch(() => null);
    if (state) {
      native = bridge;
      bridge.subscribe(fromNative);
      return fromNative(state);
    }
  }
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    try {
      if (event.storageArea !== window.localStorage) return;
    } catch { return; }
    apply(readPreference());
  });
  return apply(previous);
}
