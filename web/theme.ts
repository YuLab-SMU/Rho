import { useEffect, useState } from 'react';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ThemePreset = 'ink' | 'sage' | 'warm-paper' | 'graphite' | 'obsidian';
export type ResolvedScheme = 'light' | 'dark';
export type ThemeContrast = 'default' | 'high';
export type ThemeCanvasGrid = 'dots' | 'crosshair' | 'clean';
export type ThemeSyntaxStyle = 'match' | 'lab' | 'editorial' | 'mono';
export type ThemeUiFont = 'system' | 'sans' | 'serif';
export type ThemeMonoFont = 'system' | 'sf-mono' | 'jetbrains';
export type ThemeFontSize = 13 | 14 | 15 | 16;
export type ThemeRadiusStyle = 'sharp' | 'balanced' | 'rounded';

export interface ThemePaletteSeed {
  canvas?: string;
  surface?: string;
  ink?: string;
  accent?: string;
}

export interface ThemeCustomization {
  light?: ThemePaletteSeed;
  dark?: ThemePaletteSeed;
  contrast: ThemeContrast;
  grid: ThemeCanvasGrid;
  syntax: ThemeSyntaxStyle;
  uiFont: ThemeUiFont;
  monoFont: ThemeMonoFont;
  fontSize: ThemeFontSize;
  radius: ThemeRadiusStyle;
}

export interface SavedCustomTheme {
  id: string;
  name: string;
  basePreset: ThemePreset;
  custom: ThemeCustomization;
  updatedAt: string;
}

export interface ThemePreference {
  mode: ThemeMode;
  preset: ThemePreset;
  customId?: string | null;
  custom?: ThemeCustomization;
  saved?: SavedCustomTheme[];
}

export interface ThemePresetMeta {
  id: ThemePreset;
  swatch: Record<ResolvedScheme, { chrome: string; canvas: string; surface: string; accent: string; ink: string }>;
}

export interface StudioThemeSeed {
  id: string;
  name: string;
  hint: string;
  basePreset: ThemePreset;
  light: Required<ThemePaletteSeed>;
  dark: Required<ThemePaletteSeed>;
  grid?: ThemeCanvasGrid;
  syntax?: ThemeSyntaxStyle;
}

export const defaultThemeCustomization: ThemeCustomization = {
  contrast: 'default',
  grid: 'dots',
  syntax: 'match',
  uiFont: 'system',
  monoFont: 'system',
  fontSize: 14,
  radius: 'balanced',
};

export const themePresets: readonly ThemePresetMeta[] = [
  {
    id: 'ink',
    swatch: {
      light: { chrome: '#f5f6f9', canvas: '#f7f8fa', surface: '#ffffff', accent: '#5046c8', ink: '#20212b' },
      dark: { chrome: '#141419', canvas: '#16171c', surface: '#1b1c22', accent: '#aba6ff', ink: '#eeeef4' },
    },
  },
  {
    id: 'sage',
    swatch: {
      light: { chrome: '#eff2f0', canvas: '#f6f7f8', surface: '#ffffff', accent: '#1e6b52', ink: '#202927' },
      dark: { chrome: '#0d1311', canvas: '#121a17', surface: '#17211d', accent: '#34a87e', ink: '#e6efe9' },
    },
  },
  {
    id: 'warm-paper',
    swatch: {
      light: { chrome: '#f1ece3', canvas: '#f8f5ee', surface: '#fffdf9', accent: '#9c4f24', ink: '#2a231c' },
      dark: { chrome: '#14110e', canvas: '#1b1713', surface: '#221d18', accent: '#db8650', ink: '#f0e8dc' },
    },
  },
  {
    id: 'graphite',
    swatch: {
      light: { chrome: '#eceff4', canvas: '#f5f7fa', surface: '#ffffff', accent: '#2558b8', ink: '#1b222c' },
      dark: { chrome: '#101319', canvas: '#151921', surface: '#1b202b', accent: '#5e97f6', ink: '#e6ebf4' },
    },
  },
  {
    id: 'obsidian',
    swatch: {
      light: { chrome: '#ededf0', canvas: '#f7f7f9', surface: '#ffffff', accent: '#4f46e5', ink: '#16161c' },
      dark: { chrome: '#090a0e', canvas: '#0e1016', surface: '#141720', accent: '#818cf8', ink: '#f1f3f8' },
    },
  },
] as const;

export const studioThemeSeeds: readonly StudioThemeSeed[] = [
  {
    id: 'nordic-lab',
    name: 'Nordic Lab',
    hint: 'Arctic slate & glacier cyan',
    basePreset: 'graphite',
    light: { canvas: '#f2f5f9', surface: '#fcfdff', ink: '#1d2733', accent: '#0e7490' },
    dark: { canvas: '#181e27', surface: '#202836', ink: '#e5edf7', accent: '#67c7e0' },
    grid: 'crosshair',
    syntax: 'lab',
  },
  {
    id: 'midnight-cobalt',
    name: 'Midnight Cobalt',
    hint: 'OLED carbon & electric cobalt',
    basePreset: 'obsidian',
    light: { canvas: '#f4f6fb', surface: '#ffffff', ink: '#121622', accent: '#2563eb' },
    dark: { canvas: '#07080c', surface: '#10131c', ink: '#f5f7fc', accent: '#3b82f6' },
    grid: 'dots',
    syntax: 'lab',
  },
  {
    id: 'solar-amber',
    name: 'Amber Chalk',
    hint: 'Notebook cream & burnt sienna',
    basePreset: 'warm-paper',
    light: { canvas: '#fbf6ec', surface: '#fffdf7', ink: '#2c2216', accent: '#b45309' },
    dark: { canvas: '#171411', surface: '#211c17', ink: '#f2e8d8', accent: '#e59c45' },
    grid: 'crosshair',
    syntax: 'editorial',
  },
  {
    id: 'jade-monograph',
    name: 'Jade Monograph',
    hint: 'Deep teal & botanical ink',
    basePreset: 'sage',
    light: { canvas: '#f1f6f4', surface: '#fbfefd', ink: '#152925', accent: '#0f766e' },
    dark: { canvas: '#0d1716', surface: '#142220', ink: '#e2f2ef', accent: '#2dd4bf' },
    grid: 'dots',
    syntax: 'match',
  },
  {
    id: 'rose-quartz',
    name: 'Rose Editorial',
    hint: 'Soft alabaster & plum rose',
    basePreset: 'ink',
    light: { canvas: '#faf5f7', surface: '#ffffff', ink: '#281d23', accent: '#be185d' },
    dark: { canvas: '#181216', surface: '#221a20', ink: '#f4eaf0', accent: '#f472b6' },
    grid: 'clean',
    syntax: 'editorial',
  },
  {
    id: 'monochrome-ink',
    name: 'Monochrome Print',
    hint: 'Editorial black & pure paper',
    basePreset: 'obsidian',
    light: { canvas: '#f5f5f5', surface: '#ffffff', ink: '#111111', accent: '#262626' },
    dark: { canvas: '#0c0c0d', surface: '#161618', ink: '#f4f4f5', accent: '#d4d4d8' },
    grid: 'clean',
    syntax: 'mono',
  },
];

export const themeModes: readonly ThemeMode[] = ['system', 'light', 'dark'];
export const themeFontSizes: readonly ThemeFontSize[] = [13, 14, 15, 16];

export const themeStorageKey = 'rho.theme.v1';
export const themeChangeEvent = 'rho-theme-change';

const validModes = new Set<string>(['system', 'light', 'dark']);
const validPresets = new Set<string>(themePresets.map(p => p.id));
const validContrasts = new Set<string>(['default', 'high']);
const validGrids = new Set<string>(['dots', 'crosshair', 'clean']);
const validSyntaxes = new Set<string>(['match', 'lab', 'editorial', 'mono']);
const validUiFonts = new Set<string>(['system', 'sans', 'serif']);
const validMonoFonts = new Set<string>(['system', 'sf-mono', 'jetbrains']);
const validFontSizes = new Set<number>([13, 14, 15, 16]);
const validRadii = new Set<string>(['sharp', 'balanced', 'rounded']);

const UI_FONT_STACKS: Record<ThemeUiFont, string> = {
  system: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
  sans: '"Inter", "SF Pro Text", "Helvetica Neue", "PingFang SC", "Noto Sans SC", sans-serif',
  serif: '"Iowan Old Style", "Charter", "Georgia", "Songti SC", "Noto Serif SC", serif',
};

const MONO_FONT_STACKS: Record<ThemeMonoFont, string> = {
  system: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  'sf-mono': '"SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, monospace',
  jetbrains: '"JetBrains Mono", "Fira Code", "Cascadia Code", "SF Mono", Menlo, monospace',
};

// All CSS custom properties dynamically written by the custom palette engine.
const MANAGED_COLOR_VARS = [
  '--color-chrome',
  '--color-chrome-hover',
  '--color-chrome-pressed',
  '--color-canvas',
  '--color-surface',
  '--color-surface-subtle',
  '--color-surface-glass',
  '--color-well',
  '--color-table-odd',
  '--color-ink',
  '--color-muted',
  '--color-meta',
  '--color-hairline',
  '--color-divider',
  '--color-control-border',
  '--color-hairline-strong',
  '--color-hover',
  '--color-selected',
  '--color-pressed',
  '--color-accent',
  '--color-accent-hover',
  '--color-accent-strong',
  '--color-accent-soft',
  '--color-accent-line',
  '--color-on-accent',
  '--color-dot-grid',
  '--color-edge',
  '--color-edge-flow',
  '--grid-line',
  '--grid-cross',
] as const;

// ---------------------------------------------------------------------------
// Perceptual Color & WCAG Contrast Math
// ---------------------------------------------------------------------------

export function normalizeHex(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    return '#' + trimmed.split('').map(c => c + c).join('').toLowerCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return '#' + trimmed.toLowerCase();
  }
  return undefined;
}

export function isValidHex(raw: string): boolean {
  return normalizeHex(raw) !== undefined;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHex(hex) ?? '#000000';
  return [
    parseInt(clean.slice(1, 3), 16),
    parseInt(clean.slice(3, 5), 16),
    parseInt(clean.slice(5, 7), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + [clamp(r), clamp(g), clamp(b)].map(v => v.toString(16).padStart(2, '0')).join('');
}

export function mixHex(a: string, b: string, weightB: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const t = Math.max(0, Math.min(1, weightB));
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

function rgbaOf(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(c => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function readableOnColor(bgHex: string): string {
  return contrastRatio(bgHex, '#ffffff') >= contrastRatio(bgHex, '#0e1016') ? '#ffffff' : '#0e1016';
}

export function autoFixInkContrast(canvasHex: string, inkHex: string, scheme: ResolvedScheme): string {
  if (contrastRatio(canvasHex, inkHex) >= 7) return inkHex;
  const target = scheme === 'dark' ? '#f4f6fb' : '#14171f';
  for (let t = 0.15; t <= 1; t += 0.1) {
    const candidate = mixHex(inkHex, target, t);
    if (contrastRatio(canvasHex, candidate) >= 7) return candidate;
  }
  return target;
}

export function autoFixAccentContrast(surfaceHex: string, accentHex: string, scheme: ResolvedScheme): string {
  if (contrastRatio(surfaceHex, accentHex) >= 4.5) return accentHex;
  const target = scheme === 'dark' ? '#ffffff' : '#0b0e14';
  for (let t = 0.12; t <= 0.85; t += 0.08) {
    const candidate = mixHex(accentHex, target, t);
    if (contrastRatio(surfaceHex, candidate) >= 4.5) return candidate;
  }
  return accentHex;
}

export function presetSwatchFor(preset: ThemePreset, scheme: ResolvedScheme) {
  return (themePresets.find(p => p.id === preset) ?? themePresets[0]!).swatch[scheme];
}

export function effectivePaletteSeeds(
  preset: ThemePreset,
  scheme: ResolvedScheme,
  custom?: ThemeCustomization,
): Required<ThemePaletteSeed> {
  const base = presetSwatchFor(preset, scheme);
  const ov = scheme === 'dark' ? custom?.dark : custom?.light;
  const canvas = normalizeHex(ov?.canvas) ?? base.canvas;
  const surface = normalizeHex(ov?.surface)
    ?? (ov?.canvas
      ? (scheme === 'dark' ? mixHex(canvas, '#ffffff', 0.045) : mixHex(canvas, '#ffffff', 0.78))
      : base.surface);
  const ink = normalizeHex(ov?.ink) ?? base.ink;
  const accent = normalizeHex(ov?.accent) ?? base.accent;
  return { canvas, surface, ink, accent };
}

export function hasPaletteOverride(custom: ThemeCustomization | undefined, scheme?: ResolvedScheme): boolean {
  if (!custom) return false;
  const check = (seed?: ThemePaletteSeed) => Boolean(
    seed && (normalizeHex(seed.canvas) || normalizeHex(seed.surface) || normalizeHex(seed.ink) || normalizeHex(seed.accent)),
  );
  if (scheme === 'light') return check(custom.light);
  if (scheme === 'dark') return check(custom.dark);
  return check(custom.light) || check(custom.dark);
}

export function hasAnyCustomization(custom: ThemeCustomization | undefined): boolean {
  if (!custom) return false;
  return (
    hasPaletteOverride(custom)
    || custom.contrast !== defaultThemeCustomization.contrast
    || custom.grid !== defaultThemeCustomization.grid
    || custom.syntax !== defaultThemeCustomization.syntax
    || custom.uiFont !== defaultThemeCustomization.uiFont
    || custom.monoFont !== defaultThemeCustomization.monoFont
    || custom.fontSize !== defaultThemeCustomization.fontSize
    || custom.radius !== defaultThemeCustomization.radius
  );
}

export function deriveCustomTokens(
  preset: ThemePreset,
  scheme: ResolvedScheme,
  custom: ThemeCustomization,
): Record<string, string> {
  const { canvas, surface, ink, accent } = effectivePaletteSeeds(preset, scheme, custom);
  const dark = scheme === 'dark';
  const high = custom.contrast === 'high';
  const chrome = dark ? mixHex(canvas, '#000000', 0.24) : mixHex(canvas, ink, 0.045);
  const onAccent = readableOnColor(accent);
  return {
    '--color-chrome': chrome,
    '--color-chrome-hover': dark ? mixHex(chrome, '#ffffff', 0.085) : mixHex(chrome, ink, 0.06),
    '--color-chrome-pressed': dark ? mixHex(chrome, '#ffffff', 0.14) : mixHex(chrome, ink, 0.105),
    '--color-canvas': canvas,
    '--color-surface': surface,
    '--color-surface-subtle': dark ? mixHex(surface, '#ffffff', 0.03) : mixHex(surface, canvas, 0.45),
    '--color-surface-glass': rgbaOf(surface, dark ? 0.92 : 0.95),
    '--color-well': dark ? mixHex(surface, '#ffffff', 0.065) : mixHex(canvas, ink, 0.042),
    '--color-table-odd': dark ? mixHex(surface, '#ffffff', 0.024) : mixHex(surface, canvas, 0.5),
    '--color-ink': ink,
    '--color-muted': mixHex(ink, surface, high ? 0.18 : 0.30),
    '--color-meta': mixHex(ink, surface, high ? 0.32 : 0.44),
    '--color-hairline': mixHex(surface, ink, high ? 0.24 : 0.13),
    '--color-divider': mixHex(surface, ink, high ? 0.15 : 0.08),
    '--color-control-border': mixHex(surface, ink, high ? 0.32 : 0.20),
    '--color-hairline-strong': mixHex(surface, ink, high ? 0.42 : 0.28),
    '--color-hover': dark ? mixHex(surface, '#ffffff', 0.075) : mixHex(canvas, ink, 0.055),
    '--color-selected': mixHex(surface, accent, dark ? 0.25 : 0.14),
    '--color-pressed': mixHex(surface, accent, dark ? 0.34 : 0.22),
    '--color-accent': accent,
    '--color-accent-hover': dark ? mixHex(accent, '#ffffff', 0.14) : mixHex(accent, '#000000', 0.14),
    '--color-accent-strong': dark ? mixHex(accent, '#ffffff', 0.26) : mixHex(accent, '#000000', 0.20),
    '--color-accent-soft': mixHex(surface, accent, dark ? 0.21 : 0.11),
    '--color-accent-line': mixHex(surface, accent, dark ? 0.44 : 0.30),
    '--color-on-accent': onAccent,
    '--color-dot-grid': mixHex(canvas, ink, high ? 0.23 : 0.15),
    '--color-edge': mixHex(canvas, ink, 0.38),
    '--color-edge-flow': mixHex(accent, ink, 0.12),
    '--grid-line': rgbaOf(ink, high ? 0.085 : 0.05),
    '--grid-cross': rgbaOf(accent, dark ? 0.28 : 0.24),
  };
}

// ---------------------------------------------------------------------------
// Sanitization & Storage
// ---------------------------------------------------------------------------

function sanitizeSeed(raw: unknown): ThemePaletteSeed | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const canvas = normalizeHex(typeof obj.canvas === 'string' ? obj.canvas : undefined);
  const surface = normalizeHex(typeof obj.surface === 'string' ? obj.surface : undefined);
  const ink = normalizeHex(typeof obj.ink === 'string' ? obj.ink : undefined);
  const accent = normalizeHex(typeof obj.accent === 'string' ? obj.accent : undefined);
  if (!canvas && !surface && !ink && !accent) return undefined;
  return {
    ...(canvas ? { canvas } : {}),
    ...(surface ? { surface } : {}),
    ...(ink ? { ink } : {}),
    ...(accent ? { accent } : {}),
  };
}

export function sanitizeCustomization(raw: unknown): ThemeCustomization {
  const obj = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const light = sanitizeSeed(obj.light);
  const dark = sanitizeSeed(obj.dark);
  return {
    ...(light ? { light } : {}),
    ...(dark ? { dark } : {}),
    contrast: typeof obj.contrast === 'string' && validContrasts.has(obj.contrast) ? obj.contrast as ThemeContrast : 'default',
    grid: typeof obj.grid === 'string' && validGrids.has(obj.grid) ? obj.grid as ThemeCanvasGrid : 'dots',
    syntax: typeof obj.syntax === 'string' && validSyntaxes.has(obj.syntax) ? obj.syntax as ThemeSyntaxStyle : 'match',
    uiFont: typeof obj.uiFont === 'string' && validUiFonts.has(obj.uiFont) ? obj.uiFont as ThemeUiFont : 'system',
    monoFont: typeof obj.monoFont === 'string' && validMonoFonts.has(obj.monoFont) ? obj.monoFont as ThemeMonoFont : 'system',
    fontSize: typeof obj.fontSize === 'number' && validFontSizes.has(obj.fontSize) ? obj.fontSize as ThemeFontSize : 14,
    radius: typeof obj.radius === 'string' && validRadii.has(obj.radius) ? obj.radius as ThemeRadiusStyle : 'balanced',
  };
}

function sanitizeSaved(raw: unknown): SavedCustomTheme[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedCustomTheme[] = [];
  for (const item of raw.slice(0, 16)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 48) : '';
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 40) : '';
    if (!id || !name) continue;
    const basePreset = typeof obj.basePreset === 'string' && validPresets.has(obj.basePreset)
      ? obj.basePreset as ThemePreset
      : 'ink';
    out.push({
      id,
      name,
      basePreset,
      custom: sanitizeCustomization(obj.custom),
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
    });
  }
  return out;
}

let current: ThemePreference = {
  mode: 'system',
  preset: 'ink',
  customId: null,
  custom: { ...defaultThemeCustomization },
  saved: [],
};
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
  try {
    const raw = localStorage.getItem(themeStorageKey);
    if (!raw) return { mode: 'system', preset: 'ink', customId: null, custom: { ...defaultThemeCustomization }, saved: [] };
    const parsed = JSON.parse(raw) as Partial<ThemePreference>;
    const mode = typeof parsed.mode === 'string' && validModes.has(parsed.mode) ? (parsed.mode as ThemeMode) : 'system';
    const preset = typeof parsed.preset === 'string' && validPresets.has(parsed.preset) ? (parsed.preset as ThemePreset) : 'ink';
    const saved = sanitizeSaved(parsed.saved);
    const customId = typeof parsed.customId === 'string' && saved.some(s => s.id === parsed.customId) ? parsed.customId : null;
    const custom = sanitizeCustomization(parsed.custom);
    return { mode, preset, customId, custom, saved };
  } catch {
    return { mode: 'system', preset: 'ink', customId: null, custom: { ...defaultThemeCustomization }, saved: [] };
  }
}

function writeThemePreference(pref: ThemePreference) {
  try {
    localStorage.setItem(themeStorageKey, JSON.stringify(pref));
  } catch {
    /* ignore storage quota or private-mode errors */
  }
}

function applyToDocument(pref: ThemePreference): ResolvedScheme {
  const scheme = resolveScheme(pref.mode);
  const custom = pref.custom ?? defaultThemeCustomization;
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.rhoTheme = pref.preset;
    root.dataset.rhoScheme = scheme;
    root.dataset.rhoMode = pref.mode;
    root.dataset.rhoContrast = custom.contrast;
    root.dataset.rhoGrid = custom.grid;
    root.dataset.rhoSyntax = custom.syntax;
    root.dataset.rhoRadius = custom.radius;
    root.style.colorScheme = scheme;

    // Typography overrides
    if (custom.uiFont !== 'system') root.style.setProperty('--font-ui', UI_FONT_STACKS[custom.uiFont]);
    else root.style.removeProperty('--font-ui');

    if (custom.monoFont !== 'system') root.style.setProperty('--font-mono', MONO_FONT_STACKS[custom.monoFont]);
    else root.style.removeProperty('--font-mono');

    if (custom.fontSize !== 14) root.style.setProperty('--rho-font-size', `${custom.fontSize}px`);
    else root.style.removeProperty('--rho-font-size');

    // Custom color overrides for active scheme
    if (hasPaletteOverride(custom, scheme)) {
      const derived = deriveCustomTokens(pref.preset, scheme, custom);
      for (const [k, v] of Object.entries(derived)) root.style.setProperty(k, v);
    } else {
      for (const k of MANAGED_COLOR_VARS) root.style.removeProperty(k);
    }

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

export interface ThemeState {
  mode: ThemeMode;
  preset: ThemePreset;
  resolvedScheme: ResolvedScheme;
  customId: string | null;
  custom: ThemeCustomization;
  saved: SavedCustomTheme[];
  isCustomized: boolean;
}

function snapshotState(scheme: ResolvedScheme): ThemeState {
  const custom = current.custom ?? defaultThemeCustomization;
  return {
    mode: current.mode,
    preset: current.preset,
    resolvedScheme: scheme,
    customId: current.customId ?? null,
    custom,
    saved: current.saved ?? [],
    isCustomized: hasAnyCustomization(custom),
  };
}

/**
 * Applies the saved theme synchronously before React mounts and wires OS
 * color-scheme + cross-tab storage synchronization. Safe to call repeatedly.
 */
export function initTheme(): ThemeState {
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
  return snapshotState(scheme);
}

export function getThemeState(): ThemeState {
  if (!initialized) return initTheme();
  return snapshotState(resolveScheme(current.mode));
}

function commit(next: ThemePreference) {
  current = next;
  writeThemePreference(current);
  const scheme = applyToDocument(current);
  notify(scheme);
}

export function setThemePreference(patch: Partial<ThemePreference>) {
  if (!initialized) initTheme();
  const nextPreset = patch.preset && validPresets.has(patch.preset) ? patch.preset : current.preset;
  const presetChanged = patch.preset !== undefined && nextPreset !== current.preset;
  // Picking a built-in preset clears custom color overrides (while keeping typography/grid/contrast ergonomics!)
  const baseCustom = patch.custom
    ? sanitizeCustomization(patch.custom)
    : presetChanged
      ? { ...(current.custom ?? defaultThemeCustomization), light: undefined, dark: undefined }
      : (current.custom ?? defaultThemeCustomization);
  const next: ThemePreference = {
    mode: patch.mode && validModes.has(patch.mode) ? patch.mode : current.mode,
    preset: nextPreset,
    customId: patch.customId !== undefined ? patch.customId : (presetChanged ? null : current.customId ?? null),
    custom: baseCustom,
    saved: patch.saved !== undefined ? sanitizeSaved(patch.saved) : (current.saved ?? []),
  };
  commit(next);
}

export function updateThemeCustomization(patch: Partial<ThemeCustomization>) {
  if (!initialized) initTheme();
  const prev = current.custom ?? defaultThemeCustomization;
  const nextCustom = sanitizeCustomization({ ...prev, ...patch });
  commit({
    ...current,
    customId: null,
    custom: nextCustom,
  });
}

export function updateSchemePalette(scheme: ResolvedScheme, patch: Partial<ThemePaletteSeed>) {
  if (!initialized) initTheme();
  const prev = current.custom ?? defaultThemeCustomization;
  const prevSeed = (scheme === 'dark' ? prev.dark : prev.light) ?? {};
  const merged = sanitizeSeed({ ...prevSeed, ...patch });
  const nextCustom = sanitizeCustomization({
    ...prev,
    [scheme]: merged,
  });
  commit({
    ...current,
    customId: null,
    custom: nextCustom,
  });
}

export function resetThemeCustomization(schemeOnly?: ResolvedScheme) {
  if (!initialized) initTheme();
  if (schemeOnly) {
    const prev = current.custom ?? defaultThemeCustomization;
    const nextCustom = sanitizeCustomization({ ...prev, [schemeOnly]: undefined });
    commit({ ...current, customId: null, custom: nextCustom });
    return;
  }
  commit({
    ...current,
    customId: null,
    custom: { ...defaultThemeCustomization },
  });
}

export function applyStudioSeed(seed: StudioThemeSeed) {
  if (!initialized) initTheme();
  const prev = current.custom ?? defaultThemeCustomization;
  const nextCustom = sanitizeCustomization({
    ...prev,
    light: { ...seed.light },
    dark: { ...seed.dark },
    ...(seed.grid ? { grid: seed.grid } : {}),
    ...(seed.syntax ? { syntax: seed.syntax } : {}),
  });
  commit({
    ...current,
    preset: seed.basePreset,
    customId: null,
    custom: nextCustom,
  });
}

export function saveCustomTheme(name: string): SavedCustomTheme | null {
  if (!initialized) initTheme();
  const trimmed = name.trim().slice(0, 40);
  if (!trimmed) return null;
  const existing = current.saved ?? [];
  const same = existing.find(s => s.name.toLowerCase() === trimmed.toLowerCase());
  const id = same?.id ?? `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const entry: SavedCustomTheme = {
    id,
    name: trimmed,
    basePreset: current.preset,
    custom: sanitizeCustomization(current.custom),
    updatedAt: new Date().toISOString(),
  };
  const nextSaved = [entry, ...existing.filter(s => s.id !== id)].slice(0, 16);
  commit({
    ...current,
    customId: id,
    saved: nextSaved,
  });
  return entry;
}

export function applySavedCustomTheme(id: string) {
  if (!initialized) initTheme();
  const target = (current.saved ?? []).find(s => s.id === id);
  if (!target) return;
  commit({
    ...current,
    preset: target.basePreset,
    customId: target.id,
    custom: sanitizeCustomization(target.custom),
  });
}

export function deleteSavedCustomTheme(id: string) {
  if (!initialized) initTheme();
  const nextSaved = (current.saved ?? []).filter(s => s.id !== id);
  commit({
    ...current,
    customId: current.customId === id ? null : current.customId ?? null,
    saved: nextSaved,
  });
}

export function exportThemeJson(name?: string): string {
  const st = getThemeState();
  return JSON.stringify({
    schema: 'rho.theme/1',
    name: name?.trim() || (st.customId ? st.saved.find(s => s.id === st.customId)?.name : st.preset) || 'Rho Custom Theme',
    basePreset: st.preset,
    custom: st.custom,
  }, null, 2);
}

export function importThemeJson(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Theme JSON must be an object.' };
  }
  const obj = parsed as Record<string, unknown>;
  const basePreset: ThemePreset = typeof obj.basePreset === 'string' && validPresets.has(obj.basePreset)
    ? obj.basePreset as ThemePreset
    : 'ink';
  const custom = sanitizeCustomization(obj.custom ?? obj);
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 40) : 'Imported Theme';
  if (!initialized) initTheme();
  commit({
    ...current,
    preset: basePreset,
    customId: null,
    custom,
  });
  return { ok: true, name };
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
    updateCustomization: updateThemeCustomization,
    updateSchemePalette,
    resetCustomization: resetThemeCustomization,
    applyStudioSeed,
    saveCustomTheme,
    applySavedCustomTheme,
    deleteSavedCustomTheme,
  };
}
