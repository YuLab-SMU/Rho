const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { localPage } = require('./service.cjs');

const MIN_WIDTH = 760;
const MIN_HEIGHT = 540;
const DEFAULT_WIDTH = 1380;
const DEFAULT_HEIGHT = 900;
const CASCADE_OFFSET = 28;
const MAC_TRAFFIC_LIGHT = Object.freeze({ x: 12, y: 15 });
const TITLEBAR_HEIGHT = 42;
const WIN_OVERLAY_HEIGHT = 41;

const MODES = new Set(['system', 'light', 'dark']);
const SCHEMES = new Set(['light', 'dark']);
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const DEFAULT_THEMES = {
  light: { mode: 'system', scheme: 'light', chrome: '#f5f6f9', surface: '#ffffff', ink: '#20212b' },
  dark: { mode: 'system', scheme: 'dark', chrome: '#141419', surface: '#1b1c22', ink: '#eeeef4' },
};

function isHexColor(value) {
  return typeof value === 'string' && HEX_COLOR.test(value);
}

function defaultTheme(dark) {
  return { ...(dark ? DEFAULT_THEMES.dark : DEFAULT_THEMES.light) };
}

function normalizeTheme(input, darkFallback = false) {
  const fallback = defaultTheme(darkFallback);
  if (!input || typeof input !== 'object') return null;
  const mode = MODES.has(input.mode) ? input.mode : null;
  const scheme = SCHEMES.has(input.scheme) ? input.scheme : null;
  if (!mode || !scheme) return null;
  const defaults = defaultTheme(scheme === 'dark');
  return {
    mode,
    scheme,
    chrome: isHexColor(input.chrome) ? input.chrome.toLowerCase() : defaults.chrome,
    surface: isHexColor(input.surface) ? input.surface.toLowerCase() : defaults.surface,
    ink: isHexColor(input.ink) ? input.ink.toLowerCase() : defaults.ink,
  };
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  try {
    writeFileSync(file, JSON.stringify(value) + '\n', { mode: 0o600 });
  } catch { /* Read-only profile must not break window lifecycle. */ }
}

function overlapArea(a, b) {
  const x = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return { width: x, height: y };
}

function visibleOnDisplays(rect, displays) {
  if (!Array.isArray(displays) || !displays.length) return true;
  const minX = Math.min(120, rect.width);
  const minY = Math.min(80, rect.height);
  return displays.some(display => {
    const area = display?.workArea;
    if (!area) return false;
    const hit = overlapArea(rect, area);
    return hit.width >= minX && hit.height >= minY;
  });
}

function normalizeBounds(input, displays = [], primary = displays[0]?.workArea) {
  const maxW = primary?.width ? Math.max(MIN_WIDTH, primary.width) : null;
  const maxH = primary?.height ? Math.max(MIN_HEIGHT, primary.height) : null;
  const clamp = (value, min, max, fallback) => {
    if (!Number.isFinite(value)) return fallback;
    const rounded = Math.round(value);
    const bounded = max ? Math.min(rounded, max) : rounded;
    return Math.max(min, bounded);
  };
  if (!input || typeof input !== 'object') {
    return {
      width: maxW ? Math.min(DEFAULT_WIDTH, maxW) : DEFAULT_WIDTH,
      height: maxH ? Math.min(DEFAULT_HEIGHT, maxH) : DEFAULT_HEIGHT,
      maximized: false,
    };
  }
  const width = clamp(input.width, MIN_WIDTH, maxW, DEFAULT_WIDTH);
  const height = clamp(input.height, MIN_HEIGHT, maxH, DEFAULT_HEIGHT);
  const maximized = input.maximized === true;
  if (Number.isFinite(input.x) && Number.isFinite(input.y)) {
    const candidate = { x: Math.round(input.x), y: Math.round(input.y), width, height };
    if (visibleOnDisplays(candidate, displays)) {
      return { ...candidate, maximized };
    }
  }
  return { width, height, maximized };
}

function cascadeBounds(anchor, displays = []) {
  if (!anchor || typeof anchor !== 'object') return null;
  if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)
      || !Number.isFinite(anchor.width) || !Number.isFinite(anchor.height)) return null;
  const candidate = {
    x: Math.round(anchor.x + CASCADE_OFFSET),
    y: Math.round(anchor.y + CASCADE_OFFSET),
    width: Math.max(MIN_WIDTH, Math.round(anchor.width)),
    height: Math.max(MIN_HEIGHT, Math.round(anchor.height)),
  };
  if (visibleOnDisplays(candidate, displays)) return candidate;
  return { width: candidate.width, height: candidate.height };
}

function frameOptions(windows, theme) {
  if (windows) {
    return {
      backgroundColor: theme.chrome,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: theme.surface,
        symbolColor: theme.ink,
        height: WIN_OVERLAY_HEIGHT,
      },
    };
  }
  return {
    backgroundColor: theme.chrome,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { ...MAC_TRAFFIC_LIGHT },
  };
}

// Only the normalized desktop theme enters this document. The isolated
// preload supplies localized text and progress without exposing an API.
function startupPage({ chrome, ink, scheme }) {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>Rho</title>
    <style>
      body { margin:0; min-height:100vh; display:grid; place-items:center; text-align:center;
        background:${chrome}; color:${ink}; color-scheme:${scheme}; font:14px system-ui,sans-serif }
      header { position:fixed; inset:0 0 auto; height:${TITLEBAR_HEIGHT}px; -webkit-app-region:drag }
      h1 { display:flex; align-items:center; justify-content:center; gap:12px; font-size:28px; font-weight:600 }
      span { background:#5046c8; color:white; border-radius:11px; width:44px; font:31px/42px Georgia,serif; padding-bottom:2px }
      p { margin:16px auto 12px; opacity:.8 }
      progress { width:228px; height:6px; accent-color:${scheme === 'dark' ? '#a49bff' : '#5046c8'} }
    </style>
    <header></header>
    <main>
      <h1><span aria-hidden="true">ρ</span>Rho</h1>
      <p id="stage" role="status"></p>
      <progress aria-labelledby="stage"></progress>
    </main>`);
}

function legacyFallbackCss() {
  return [
    'html:not([data-rho-desktop]) .application {',
    '  padding-top: 38px !important;',
    '}',
    'html:not([data-rho-desktop]) .application::before {',
    '  content: "";',
    '  position: fixed;',
    '  top: 0;',
    '  left: 0;',
    '  right: 0;',
    '  height: 38px;',
    '  background: var(--color-chrome, #f5f6f9);',
    '  border-bottom: 1px solid var(--color-hairline, rgba(127, 127, 127, 0.2));',
    '  -webkit-app-region: drag;',
    '  z-index: 9999;',
    '}',
  ].join('\n');
}

function chromeController({ nativeTheme, screen, profile, ipcMain, windows = process.platform === 'win32', showMenu }) {
  const themeFile = join(profile, 'theme.json');
  const boundsFile = join(profile, 'window-state.json');
  const clients = new Map();

  let theme = normalizeTheme(readJson(themeFile), nativeTheme?.shouldUseDarkColors)
    ?? defaultTheme(!!nativeTheme?.shouldUseDarkColors);

  if (nativeTheme && MODES.has(theme.mode)) {
    try { nativeTheme.themeSource = theme.mode; } catch { /* ignore unsupported runtime */ }
  }

  function allowed({ sender, senderFrame }) {
    const entry = clients.get(sender);
    return !!(entry && senderFrame && senderFrame === sender.mainFrame && localPage(senderFrame.url, entry.target.origin));
  }

  function snapshot(win) {
    const fullscreen = typeof win.isFullScreen === 'function' ? !!win.isFullScreen() : false;
    const focused = typeof win.isFocused === 'function' ? !!win.isFocused() : true;
    const maximized = typeof win.isMaximized === 'function' ? !!win.isMaximized() : false;
    return {
      platform: windows ? 'win32' : 'darwin',
      fullscreen,
      focused,
      maximized,
      titlebarHeight: TITLEBAR_HEIGHT,
    };
  }

  function applyThemeToWindow(win) {
    if (!win || win.isDestroyed?.()) return;
    try { win.setBackgroundColor?.(theme.chrome); } catch { /* ignore */ }
    if (windows) {
      try {
        win.setTitleBarOverlay?.({
          color: theme.surface,
          symbolColor: theme.ink,
          height: WIN_OVERLAY_HEIGHT,
        });
      } catch { /* ignore */ }
    }
  }

  function emitState(entry) {
    const { contents, win, target } = entry;
    if (contents.isDestroyed?.() || win.isDestroyed?.()) return;
    if (!localPage(contents.getURL(), target.origin)) return;
    contents.send('rho-desktop:state', snapshot(win));
  }

  function removeLegacyFallback(entry) {
    if (entry.fallbackTimer) {
      clearTimeout(entry.fallbackTimer);
      entry.fallbackTimer = null;
    }
    const key = entry.fallbackCssKey;
    entry.fallbackCssKey = null;
    if (key && !entry.contents.isDestroyed?.()) {
      void Promise.resolve(entry.contents.removeInsertedCSS?.(key)).catch(() => {});
    }
  }

  function syncLegacyFallback(entry) {
    if (entry.contents.isDestroyed?.() || entry.win.isDestroyed?.()) return;
    const fullscreen = typeof entry.win.isFullScreen === 'function' && entry.win.isFullScreen();
    if (entry.chromeReady || fullscreen || !entry.loaded || !localPage(entry.contents.getURL(), entry.target.origin)) {
      removeLegacyFallback(entry);
      return;
    }
    if (entry.fallbackCssKey || entry.fallbackTimer) return;
    entry.fallbackTimer = setTimeout(() => {
      entry.fallbackTimer = null;
      if (entry.chromeReady || !entry.loaded || entry.contents.isDestroyed?.() || entry.win.isDestroyed?.()) return;
      if (typeof entry.win.isFullScreen === 'function' && entry.win.isFullScreen()) return;
      if (!localPage(entry.contents.getURL(), entry.target.origin)) return;
      void Promise.resolve(entry.contents.insertCSS?.(legacyFallbackCss())).then(key => {
        if (!key) return;
        if (entry.chromeReady || entry.contents.isDestroyed?.()) {
          void Promise.resolve(entry.contents.removeInsertedCSS?.(key)).catch(() => {});
        } else {
          entry.fallbackCssKey = key;
        }
      }).catch(() => {});
    }, 80);
  }

  ipcMain.handle('rho-desktop:read', event => {
    if (!allowed(event)) return null;
    const entry = clients.get(event.sender);
    return snapshot(entry.win);
  });

  // Windows' title bar overlay hides the native menu bar. The renderer
  // can request the existing menu only, never select an action or window.
  if (windows) ipcMain.on('rho-desktop:menu', event => {
    if (!allowed(event)) return;
    const { win } = clients.get(event.sender);
    if (win.isFocused()) showMenu(win);
  });

  ipcMain.on('rho-desktop:chrome-ready', event => {
    if (!allowed(event)) return;
    const entry = clients.get(event.sender);
    entry.chromeReady = true;
    removeLegacyFallback(entry);
  });

  ipcMain.on('rho-desktop:theme', (event, value) => {
    if (!allowed(event)) return;
    const next = normalizeTheme(value, !!nativeTheme?.shouldUseDarkColors);
    if (!next) return;
    const changed = next.mode !== theme.mode || next.scheme !== theme.scheme
      || next.chrome !== theme.chrome || next.surface !== theme.surface || next.ink !== theme.ink;
    theme = next;
    if (changed) writeJson(themeFile, theme);
    if (nativeTheme) {
      try { nativeTheme.themeSource = theme.mode; } catch { /* ignore */ }
    }
    for (const entry of clients.values()) applyThemeToWindow(entry.win);
  });

  function getDisplays() {
    try {
      const displays = screen?.getAllDisplays?.() ?? [];
      const primary = screen?.getPrimaryDisplay?.()?.workArea ?? displays[0]?.workArea;
      return { displays, primary };
    } catch {
      return { displays: [], primary: undefined };
    }
  }

  return {
    currentTheme() {
      return { ...theme };
    },
    workspaceOptions(anchorWindow) {
      const { displays, primary } = getDisplays();
      let bounds;
      let maximized = false;
      if (anchorWindow && !anchorWindow.isDestroyed?.()) {
        const base = typeof anchorWindow.getNormalBounds === 'function'
          ? anchorWindow.getNormalBounds()
          : anchorWindow.getBounds?.();
        bounds = cascadeBounds(base, displays) ?? normalizeBounds(null, displays, primary);
      } else {
        const restored = normalizeBounds(readJson(boundsFile), displays, primary);
        maximized = restored.maximized;
        bounds = restored;
      }
      const options = {
        title: 'Rho',
        width: bounds.width,
        height: bounds.height,
        minWidth: MIN_WIDTH,
        minHeight: MIN_HEIGHT,
        show: false,
        ...frameOptions(windows, theme),
      };
      if (Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
        options.x = bounds.x;
        options.y = bounds.y;
      }
      return { options, maximized };
    },
    companionOptions() {
      return {
        minWidth: 520,
        minHeight: 400,
        ...frameOptions(windows, theme),
      };
    },
    observe(win, target, { persistBounds = false } = {}) {
      const contents = win.webContents;
      const entry = {
        win,
        contents,
        target,
        chromeReady: false,
        loaded: false,
        fallbackCssKey: null,
        fallbackTimer: null,
        saveTimer: null,
      };
      clients.set(contents, entry);
      applyThemeToWindow(win);
      // F10 also works with a compatible service predating the menu button.
      if (windows) contents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown' || input.key !== 'F10' || input.isAutoRepeat ||
            input.control || input.shift || input.alt || input.meta || !win.isFocused() ||
            !localPage(contents.getURL(), target.origin)) return;
        event.preventDefault();
        showMenu(win);
      });

      // At fractional Windows scales getNormalBounds rounds the outer
      // frame outwards. Feeding that width back to the constructor grows
      // the window on every launch. Keep the logical client size and
      // remember the last normal size across maximization/full screen.
      let normalSize;
      const rememberSize = () => {
        if (!windows || !persistBounds || !win.getContentBounds || win.isDestroyed?.() ||
            win.isMaximized?.() || win.isFullScreen?.() || win.isMinimized?.()) return;
        const { width, height } = win.getContentBounds();
        if (width > 0 && height > 0) normalSize = { width, height };
      };
      rememberSize();
      const saveBounds = () => {
        if (!persistBounds || win.isDestroyed?.()) return;
        if (typeof win.isMinimized === 'function' && win.isMinimized()) return;
        rememberSize();
        const rect = typeof win.getNormalBounds === 'function' ? win.getNormalBounds() : win.getBounds?.();
        if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return;
        writeJson(boundsFile, {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.max(MIN_WIDTH, Math.round(normalSize?.width ?? rect.width)),
          height: Math.max(MIN_HEIGHT, Math.round(normalSize?.height ?? rect.height)),
          maximized: typeof win.isMaximized === 'function' ? !!win.isMaximized() : false,
        });
      };

      const scheduleSave = () => {
        if (!persistBounds) return;
        rememberSize();
        if (entry.saveTimer) clearTimeout(entry.saveTimer);
        entry.saveTimer = setTimeout(() => {
          entry.saveTimer = null;
          saveBounds();
        }, 300);
      };

      const onWindowState = () => {
        emitState(entry);
        syncLegacyFallback(entry);
      };

      for (const name of ['enter-full-screen', 'leave-full-screen', 'focus', 'blur', 'maximize', 'unmaximize']) {
        win.on?.(name, onWindowState);
      }
      if (persistBounds) {
        win.on?.('resize', scheduleSave);
        win.on?.('move', scheduleSave);
        win.on?.('close', () => {
          if (entry.saveTimer) {
            clearTimeout(entry.saveTimer);
            entry.saveTimer = null;
          }
          saveBounds();
        });
      }

      contents.on?.('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
        if (isMainFrame === false) return;
        entry.chromeReady = false;
        entry.loaded = false;
        removeLegacyFallback(entry);
      });
      contents.on?.('did-finish-load', () => {
        entry.loaded = true;
        emitState(entry);
        syncLegacyFallback(entry);
      });
      contents.once?.('destroyed', () => {
        if (entry.saveTimer) clearTimeout(entry.saveTimer);
        removeLegacyFallback(entry);
        clients.delete(contents);
      });
    },
  };
}

module.exports = {
  MAC_TRAFFIC_LIGHT,
  TITLEBAR_HEIGHT,
  WIN_OVERLAY_HEIGHT,
  normalizeTheme,
  normalizeBounds,
  cascadeBounds,
  frameOptions,
  startupPage,
  legacyFallbackCss,
  chromeController,
};
