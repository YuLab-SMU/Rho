import { useEffect, useState } from 'react';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ThemePreset = 'ink' | 'sage' | 'warm-paper' | 'graphite' | 'obsidian';
export type ResolvedScheme = 'light' | 'dark';

export interface ThemePreference {
  mode: ThemeMode;
  preset: ThemePreset;
}

export interface ThemePresetMeta {
  id: ThemePreset;
  label: string;
  tagline: string;
  swatch: Record<ResolvedScheme, { chrome: string; surface: string; accent: string; ink: string }>;
}

export const themePresets: readonly ThemePresetMeta[] = [
  {
    id: 'ink',
    label: 'Ink',
    tagline: 'Cool neutrals & iris',
    swatch: {
      light: { chrome: '#f5f6f9', surface: '#ffffff', accent: '#5046c8', ink: '#20212b' },
      dark: { chrome: '#141419', surface: '#1b1c22', accent: '#aba6ff', ink: '#eeeef4' },
    },
  },
  {
    id: 'sage',
    label: 'Sage',
    tagline: 'Botanical studio green',
    swatch: {
      light: { chrome: '#eff2f0', surface: '#ffffff', accent: '#1e6b52', ink: '#202927' },
      dark: { chrome: '#0d1311', surface: '#17211d', accent: '#34a87e', ink: '#e5efe9' },
    },
  },
  {
    id: 'warm-paper',
    label: 'Warm Paper',
    tagline: 'Parchment & warm umber',
    swatch: {
      light: { chrome: '#f1ece3', surface: '#fffdf9', accent: '#9c4f24', ink: '#2a231c' },
      dark: { chrome: '#14110e', surface: '#221d18', accent: '#db8650', ink: '#f0e8dc' },
    },
  },
  {
    id: 'graphite',
    label: 'Graphite',
    tagline: 'Neutral slate & cobalt',
    swatch: {
      light: { chrome: '#eceff4', surface: '#ffffff', accent: '#2558b8', ink: '#1b222c' },
      dark: { chrome: '#101319', surface: '#1b202b', accent: '#5e97f6', ink: '#e6ebf4' },
    },
  },
  {
    id: 'obsidian',
    label: 'Obsidian',
    tagline: 'High-contrast ink & indigo',
    swatch: {
      light: { chrome: '#ededf0', surface: '#ffffff', accent: '#4f46e5', ink: '#16161c' },
      dark: { chrome: '#090a0e', surface: '#141720', accent: '#818cf8', ink: '#f1f3f8' },
    },
  },
] as const;

export const themeModes: ReadonlyArray<{ id: ThemeMode; label: string }> = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

export const themeStorageKey = 'rho.theme.v1';
export const themeChangeEvent = 'rho-theme-change';

const validModes = new Set<string>(['system', 'light', 'dark']);
const validPresets = new Set<string>(themePresets.map(p => p.id));

let current: ThemePreference = { mode: 'system', preset: 'ink' };
let initialized = false;
const listeners = new Set<() => void>();

function readSystemScheme(): ResolvedScheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function resolveScheme(mode: ThemeMode): ResolvedScheme {
  return mode === 'system' ? readSystemScheme() : mode;
}

export function readThemePreference(): ThemePreference {
  if (typeof localStorage === 'undefined') return { mode: 'system', preset: 'ink' };
  try {
    const raw = localStorage.getItem(themeStorageKey);
    if (!raw) return { mode: 'system', preset: 'ink' };
    const parsed = JSON.parse(raw) as Partial<ThemePreference>;
    const mode = typeof parsed.mode === 'string' && validModes.has(parsed.mode) ? (parsed.mode as ThemeMode) : 'system';
    const preset = typeof parsed.preset === 'string' && validPresets.has(parsed.preset) ? (parsed.preset as ThemePreset) : 'ink';
    return { mode, preset };
  } catch {
    return { mode: 'system', preset: 'ink' };
  }
}

function writeThemePreference(pref: ThemePreference) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(themeStorageKey, JSON.stringify(pref));
  } catch {
    /* ignore storage quota or private-mode errors */
  }
}

function applyToDocument(pref: ThemePreference): ResolvedScheme {
  const scheme = resolveScheme(pref.mode);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.rhoTheme = pref.preset;
    root.dataset.rhoScheme = scheme;
    root.dataset.rhoMode = pref.mode;
    root.style.colorScheme = scheme;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) meta.content = scheme;
  }
  return scheme;
}

function notify(scheme: ResolvedScheme) {
  for (const listener of listeners) listener();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(themeChangeEvent, { detail: { ...current, resolvedScheme: scheme } }));
  }
}

/**
 * Applies the saved theme synchronously before React mounts and wires OS
 * color-scheme + cross-tab storage synchronization. Safe to call repeatedly.
 */
export function initTheme(): { mode: ThemeMode; preset: ThemePreset; resolvedScheme: ResolvedScheme } {
  current = readThemePreference();
  const scheme = applyToDocument(current);
  if (!initialized && typeof window !== 'undefined') {
    initialized = true;
    const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    const onSystemChange = () => {
      if (current.mode === 'system') {
        const nextScheme = applyToDocument(current);
        notify(nextScheme);
      }
    };
    media?.addEventListener?.('change', onSystemChange);
    window.addEventListener('storage', event => {
      if (event.key !== themeStorageKey) return;
      current = readThemePreference();
      const nextScheme = applyToDocument(current);
      notify(nextScheme);
    });
  }
  return { ...current, resolvedScheme: scheme };
}

export function getThemeState(): { mode: ThemeMode; preset: ThemePreset; resolvedScheme: ResolvedScheme } {
  if (!initialized) return initTheme();
  return { ...current, resolvedScheme: resolveScheme(current.mode) };
}

export function setThemePreference(patch: Partial<ThemePreference>) {
  if (!initialized) initTheme();
  const next: ThemePreference = {
    mode: patch.mode && validModes.has(patch.mode) ? patch.mode : current.mode,
    preset: patch.preset && validPresets.has(patch.preset) ? patch.preset : current.preset,
  };
  if (next.mode === current.mode && next.preset === current.preset) return;
  current = next;
  writeThemePreference(current);
  const scheme = applyToDocument(current);
  notify(scheme);
}

export function subscribeTheme(listener: () => void): () => void {
  if (!initialized) initTheme();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTheme() {
  const [state, setState] = useState(getThemeState);
  useEffect(() => {
    setState(getThemeState());
    return subscribeTheme(() => setState(getThemeState()));
  }, []);
  return {
    ...state,
    setMode: (mode: ThemeMode) => setThemePreference({ mode }),
    setPreset: (preset: ThemePreset) => setThemePreference({ preset }),
    setTheme: setThemePreference,
  };
}
