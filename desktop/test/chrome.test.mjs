import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  MAC_TRAFFIC_LIGHT,
  WIN_OVERLAY_HEIGHT,
  cascadeBounds,
  chromeController,
  frameOptions,
  normalizeBounds,
  normalizeTheme,
} from '../chrome.cjs';

test('theme and window bounds normalization reject malformed inputs and off-screen coordinates', () => {
  assert.equal(normalizeTheme(null), null);
  assert.equal(normalizeTheme({ mode: 'bogus', scheme: 'dark' }), null);
  assert.deepEqual(normalizeTheme({ mode: 'dark', scheme: 'dark', chrome: '#090A0E', surface: 'rgb(0,0,0)', ink: '#F1F3F8' }), {
    mode: 'dark', scheme: 'dark', chrome: '#090a0e', surface: '#1b1c22', ink: '#f1f3f8',
  });

  const displays = [{ workArea: { x: 0, y: 25, width: 1512, height: 957 } }];
  assert.deepEqual(normalizeBounds({ x: 80, y: 60, width: 1200, height: 800, maximized: true }, displays), {
    x: 80, y: 60, width: 1200, height: 800, maximized: true,
  });
  // Clamps tiny dimensions and drops coordinates from a disconnected monitor.
  assert.deepEqual(normalizeBounds({ x: 3000, y: 100, width: 400, height: 300 }, displays), {
    width: 760, height: 540, maximized: false,
  });
  assert.deepEqual(cascadeBounds({ x: 100, y: 80, width: 1100, height: 760 }, displays), {
    x: 128, y: 108, width: 1100, height: 760,
  });
  assert.deepEqual(cascadeBounds({ x: 1480, y: 920, width: 1100, height: 760 }, displays), {
    width: 1100, height: 760,
  });

  const dark = { mode: 'dark', scheme: 'dark', chrome: '#141419', surface: '#1b1c22', ink: '#eeeef4' };
  assert.deepEqual(frameOptions(false, dark), {
    backgroundColor: '#141419',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { ...MAC_TRAFFIC_LIGHT },
  });
  assert.deepEqual(frameOptions(true, dark), {
    backgroundColor: '#141419',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1b1c22', symbolColor: '#eeeef4', height: WIN_OVERLAY_HEIGHT },
  });
});

test('chrome controller enforces origin/mainFrame guards, syncs theme, persists bounds and handles legacy fallback', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'rho-chrome-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));

  const origin = 'http://127.0.0.1:5123';
  const nativeTheme = { shouldUseDarkColors: false, themeSource: 'system' };
  const screen = {
    getAllDisplays: () => [{ workArea: { x: 0, y: 25, width: 1600, height: 975 } }],
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 25, width: 1600, height: 975 } }),
  };
  const ipc = new EventEmitter();
  ipc.handle = (name, handler) => { ipc[name] = handler; };

  const menus = [];
  const chrome = chromeController({ nativeTheme, screen, profile, ipcMain: ipc, windows: true, showMenu: win => menus.push(win) });
  const states = [];
  const inserted = [];
  const removed = [];
  const bgCalls = [];
  const overlayCalls = [];

  const contents = Object.assign(new EventEmitter(), {
    mainFrame: { url: origin + '/#project=a' },
    getURL: () => contents.mainFrame.url,
    isDestroyed: () => false,
    send: (_channel, payload) => states.push(payload),
    insertCSS: async css => { inserted.push(css); return 'css-1'; },
    removeInsertedCSS: async key => { removed.push(key); },
  });
  let fullscreen = false;
  let focused = true;
  let maximized = false;
  let bounds = { x: 140, y: 90, width: 1240, height: 820 };
  const win = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    isFocused: () => focused,
    isMaximized: () => maximized,
    isMinimized: () => false,
    getNormalBounds: () => bounds,
    getBounds: () => bounds,
    setBackgroundColor: color => bgCalls.push(color),
    setTitleBarOverlay: opts => overlayCalls.push(opts),
  });

  const event = { sender: contents, senderFrame: contents.mainFrame };
  const read = ipc['rho-desktop:read'];
  assert.equal(read(event), null);

  chrome.observe(win, { origin }, { persistBounds: true });
  ipc.emit('rho-desktop:menu', { sender: contents, senderFrame: { ...contents.mainFrame } });
  assert.equal(menus.length, 0);
  ipc.emit('rho-desktop:menu', event);
  assert.deepEqual(menus, [win]);
  const key = { type: 'keyDown', key: 'F10' };
  let prevented = 0;
  const input = { preventDefault() { prevented++; } };
  contents.emit('before-input-event', input, { ...key, shift: true });
  contents.emit('before-input-event', input, key);
  assert.deepEqual(menus, [win, win]);
  assert.equal(prevented, 1);
  assert.equal(read({ sender: contents, senderFrame: { ...contents.mainFrame } }), null);
  assert.deepEqual(read(event), {
    platform: 'win32', fullscreen: false, focused: true, maximized: false, titlebarHeight: 42,
  });

  // Legacy WebUI (did-finish-load without chrome-ready) receives safe fallback CSS.
  contents.emit('did-finish-load');
  await new Promise(resolve => setTimeout(resolve, 140));
  assert.equal(inserted.length, 1);
  assert.match(inserted[0], /html:not\(\[data-rho-desktop\]\)/);

  // Receiving chrome-ready immediately removes the fallback CSS.
  ipc.emit('rho-desktop:chrome-ready', event);
  assert.deepEqual(removed, ['css-1']);

  // Theme updates validate colors, sync nativeTheme, update window & persist to profile.
  ipc.emit('rho-desktop:theme', event, {
    mode: 'dark', scheme: 'dark', chrome: '#090a0e', surface: '#141720', ink: '#f1f3f8',
  });
  assert.equal(nativeTheme.themeSource, 'dark');
  assert.equal(bgCalls.at(-1), '#090a0e');
  assert.deepEqual(overlayCalls.at(-1), { color: '#141720', symbolColor: '#f1f3f8', height: WIN_OVERLAY_HEIGHT });

  // Unverified URLs cannot mutate desktop theme.
  for (const badUrl of [origin + '/#pair=secret', origin + '/api/v2', 'https://example.org/']) {
    contents.mainFrame.url = badUrl;
    ipc.emit('rho-desktop:menu', event);
    contents.emit('before-input-event', input, key);
    assert.equal(menus.length, 2);
    ipc.emit('rho-desktop:theme', event, { mode: 'light', scheme: 'light', chrome: '#ffffff', surface: '#ffffff', ink: '#000000' });
    assert.equal(read(event), null);
  }
  assert.equal(nativeTheme.themeSource, 'dark');

  // Window state events propagate to verified local page.
  contents.mainFrame.url = origin + '/';
  fullscreen = true;
  win.emit('enter-full-screen');
  assert.equal(states.at(-1).fullscreen, true);
  focused = false;
  ipc.emit('rho-desktop:menu', event);
  assert.equal(menus.length, 2);
  win.emit('blur');
  assert.equal(states.at(-1).focused, false);

  // Closing saves normal bounds and maximized flag; fresh controller restores both theme & bounds.
  maximized = true;
  bounds = { x: 180, y: 110, width: 1280, height: 840 };
  win.emit('close');
  const savedTheme = JSON.parse(readFileSync(join(profile, 'theme.json'), 'utf8'));
  assert.equal(savedTheme.chrome, '#090a0e');

  const nextIpc = Object.assign(new EventEmitter(), { handle: () => {} });
  const next = chromeController({ nativeTheme: { shouldUseDarkColors: false, themeSource: 'system' }, screen, profile, ipcMain: nextIpc, windows: false });
  const restored = next.workspaceOptions();
  assert.equal(restored.maximized, true);
  assert.equal(restored.options.x, 180);
  assert.equal(restored.options.y, 110);
  assert.equal(restored.options.width, 1280);
  assert.equal(restored.options.height, 840);
  assert.equal(restored.options.backgroundColor, '#090a0e');
  assert.equal(restored.options.titleBarStyle, 'hiddenInset');
});

test('Windows saves normal client dimensions even when the window is maximized before the debounce', t => {
  const profile = mkdtempSync(join(tmpdir(), 'rho-dpi-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const chrome = chromeController({ profile, ipcMain, windows: true });
  let size = { width: 1380, height: 900 }, maximized = false;
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    getContentBounds: () => size,
    getNormalBounds: () => ({ x: 120, y: 80, width: 1121, height: 741 }),
    isMaximized: () => maximized,
  });
  chrome.observe(win, {}, { persistBounds: true });
  size = { width: 1120, height: 740 };
  win.emit('resize');
  maximized = true;
  size = { width: 1706, height: 924 };
  win.emit('resize');
  win.emit('close');
  const { options, maximized: restored } = chrome.workspaceOptions();
  assert.equal(restored, true);
  assert.deepEqual([options.x, options.y, options.width, options.height], [120, 80, 1120, 740]);
});
