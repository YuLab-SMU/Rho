import { getThemeState, subscribeTheme, themePresets } from './theme.js';

export type DesktopPlatform = 'darwin' | 'win32';

export interface DesktopWindowState {
  platform: DesktopPlatform;
  fullscreen: boolean;
  focused: boolean;
  maximized: boolean;
  titlebarHeight: number;
}

export interface DesktopThemePayload {
  mode: 'system' | 'light' | 'dark';
  scheme: 'light' | 'dark';
  chrome: string;
  surface: string;
  ink: string;
}

declare global {
  interface Window {
    rhoDesktop?: {
      platform: string;
      read(): Promise<DesktopWindowState | null>;
      showMenu?(): void;
      setChromeReady(): void;
      setTheme(theme: DesktopThemePayload): void;
      subscribe(listener: (state: DesktopWindowState) => void): void;
    };
  }
}

let initialized = false;

function normalizePlatform(value: string | undefined): DesktopPlatform | null {
  return value === 'darwin' || value === 'win32' ? value : null;
}

function applyDesktopState(state: Partial<DesktopWindowState> | null | undefined) {
  if (!state || typeof document === 'undefined') return;
  const root = document.documentElement;
  const platform = normalizePlatform(state.platform);
  if (platform) root.dataset.rhoDesktop = platform;
  if (typeof state.fullscreen === 'boolean') {
    root.dataset.rhoDesktopFullscreen = state.fullscreen ? 'true' : 'false';
  }
  if (typeof state.focused === 'boolean') {
    root.dataset.rhoDesktopFocused = state.focused ? 'true' : 'false';
  }
  if (typeof state.maximized === 'boolean') {
    root.dataset.rhoDesktopMaximized = state.maximized ? 'true' : 'false';
  }
}

function currentDesktopTheme(): DesktopThemePayload {
  const state = getThemeState();
  const preset = themePresets.find(p => p.id === state.preset) ?? themePresets[0]!;
  const swatch = preset.swatch[state.resolvedScheme];
  return {
    mode: state.mode,
    scheme: state.resolvedScheme,
    chrome: swatch.chrome,
    surface: swatch.surface,
    ink: swatch.ink,
  };
}

/**
 * Integrates the WebUI chrome with Electron's frameless / hidden-inset window
 * when running inside Rho Desktop. No-op in ordinary browser tabs.
 */
export function initDesktop(): DesktopPlatform | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  const bridge = window.rhoDesktop;
  if (!bridge) return null;
  const platform = normalizePlatform(bridge.platform);
  if (!platform) return null;

  const root = document.documentElement;
  root.dataset.rhoDesktop = platform;
  if (!root.dataset.rhoDesktopFullscreen) root.dataset.rhoDesktopFullscreen = 'false';
  if (!root.dataset.rhoDesktopFocused) root.dataset.rhoDesktopFocused = 'true';

  if (initialized) return platform;
  initialized = true;

  const syncTheme = () => {
    try { bridge.setTheme(currentDesktopTheme()); }
    catch { /* Ignore IPC failures during teardown. */ }
  };

  try { bridge.setChromeReady(); } catch { /* ignore */ }
  syncTheme();
  subscribeTheme(syncTheme);

  try { bridge.subscribe(applyDesktopState); } catch { /* ignore */ }
  void Promise.resolve(bridge.read()).then(state => {
    if (state) applyDesktopState(state);
  }).catch(() => {});

  return platform;
}
