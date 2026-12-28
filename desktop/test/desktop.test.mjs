import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { _electron as electron } from 'playwright-core';
import { connect, localPage, place, serviceOrigin } from '../service.cjs';
import { host, launcher, layout } from '../platform.cjs';

// The Windows preparation page becomes the workspace in the same window.
// Keep the existing startup budget separate from UI interaction timeouts.
const firstWindow = { timeout: host === 'win32-x64' ? 120000 : 15000 };
async function workspace(app) {
  const page = await app.firstWindow(firstWindow);
  if (host === 'win32-x64') {
    await page.waitForURL(url => url.hostname === '127.0.0.1' && localPage(url.href, url.origin), firstWindow);
  }
  return page;
}

const selectLanguage = (app, mode) => app.evaluate(({ Menu }, mode) => {
  Menu.getApplicationMenu().getMenuItemById('language-' + mode).click();
}, mode);
const language = (page, lang) => page.locator('html[lang="' + lang + '"]').waitFor({ timeout: 10000 });
const menuLabels = app => app.evaluate(({ Menu }) => ['open-folder', 'language', 'reconnect', 'service-version']
  .map(id => Menu.getApplicationMenu().getMenuItemById(id).label));

function fixture() {
  const windows = process.platform === 'win32';
  const app = resolve(process.env.RHO_DESKTOP_TEST_APP || (windows ? 'dist/win-unpacked' : 'dist/mac-arm64/Rho.app'));
  const executablePath = join(app, windows ? 'Rho.exe' : 'Contents/MacOS/Rho');
  const resources = join(app, windows ? 'resources' : 'Contents/Resources');
  const record = JSON.parse(readFileSync(join(resources, 'desktop-composition.json')));
  assert.equal(record.platform, host);
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rho-desktop-')));
  const env = { HOME: home, RHO_HOME: home, RHO_NO_UPDATE_CHECK: '1', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  if (windows) Object.assign(env, {
    USERPROFILE: home, LOCALAPPDATA: join(home, 'Local'), APPDATA: join(home, 'Roaming'),
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home,
    ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
  });
  const { executable, cli } = launcher(resources, home, env);
  const retained = join(layout(home, env).profile, 'runtimes', record.serviceSha256, 'service/bin/node.exe');
  const launch = () => electron.launch({ executablePath, env, timeout: Math.max(45000, firstWindow.timeout) });
  // On Windows a retained service can keep Playwright's pipes open after
  // Electron exits. Observe the shell exit now, then drain Playwright after
  // stopping the fixture service. Never stop it just to make a relaunch work.
  const pending = [];
  async function quit(app) {
    if (!windows) return app.close();
    const child = app.process();
    const exited = child.exitCode === null && !child.signalCode ? once(child, 'exit') : Promise.resolve();
    const closed = app.close();
    pending.push(closed);
    await Promise.race([exited, closed]);
    assert.equal(child.exitCode, 0);
  }
  async function cleanup() {
    await Promise.all(pending);
    rmSync(home, { recursive: true, force: true });
  }
  return { record, home, env, launch, quit, cleanup, executable, cli, expected: windows ? retained : executable };
}

test('only a responding loopback service with the matching lock can supply a window', async () => {
  const url = 'http://127.0.0.1:8765';
  const status = { running: true, url, answers: 200, pid: 123, lock: { pid: 123 } };
  assert.equal(serviceOrigin(status), url);
  for (const invalid of [url + '/anything', 'http://example.org:8765', 'http://name@127.0.0.1:8765', 'file:///']) {
    assert.throws(() => serviceOrigin({ ...status, url: invalid }));
  }
  assert.throws(() => serviceOrigin({ ...status, pid: 987 }));
  const calls = [];
  await assert.rejects(connect(async command => {
    calls.push(command);
    return { status: { ...status, answers: 0 } };
  }));
  assert.deepEqual(calls, ['--status']);
  assert.ok(localPage(url + '/#project=study&chrome=companion', url));
  for (const link of [url + '/#pair=x', url + '/?q=x', url + '/api/v2', 'http://127.0.0.1:8766/', 'file:///', 'data:,a']) {
    assert.equal(localPage(link, url), false);
  }
  assert.equal(place('#project=study&page=studio&workspace=one&pair=x&chrome=companion'), '#project=study&page=studio&workspace=one');
});

test('the packaged app opens and restores a new folder and leaves its service running', { timeout: 150000 + 2 * firstWindow.timeout }, async t => {
  const { record, home, env, launch, quit, cleanup, executable, cli, expected } = fixture();
  const run = (...args) => execFileSync(executable, [cli, ...args], { env, cwd: home, encoding: 'utf8' });
  const status = () => JSON.parse(run('--status')).status;
  let app;
  t.after(async () => {
    if (app) await quit(app);
    if (status().running) run('--stop');
    await cleanup();
  });
  assert.equal(status().running, false);
  app = await launch();
  const page = await workspace(app);
  page.setDefaultTimeout(10000);
  await page.locator('.nav-tools-trigger').first().waitFor();
  await selectLanguage(app, 'en');
  await language(page, 'en');
  const search = page.getByPlaceholder('Find a project…');
  await search.fill('City');
  const { pid, lock, version } = status();
  assert.equal(version, record.rho.version);
  const epoch = await page.evaluate(() => performance.timeOrigin);
  await page.locator('.nav-tools-trigger').click();
  await page.locator('.nav-tools-pop button[lang="zh-CN"]').click();
  await language(page, 'zh-CN');
  assert.deepEqual(await menuLabels(app), ['打开文件夹…', '语言', '重新连接 Rho', '已连接 Rho ' + version]);
  assert.equal(await page.getByPlaceholder('查找项目…').inputValue(), 'City');
  await selectLanguage(app, 'en');
  await language(page, 'en');
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), 'City');
  assert.equal(await page.evaluate(() => performance.timeOrigin), epoch);
  const labels = await app.evaluate(({ app, Menu }) => [app.getVersion(), ...['bundled-version', 'service-version']
    .map(id => Menu.getApplicationMenu().getMenuItemById(id).label)]);
  assert.deepEqual(labels, [record.desktop.version, 'Bundled Rho ' + version, 'Connected Rho ' + version]);
  if (process.env.RHO_DESKTOP_CAPTURE) await page.screenshot({ path: process.env.RHO_DESKTOP_CAPTURE });
  assert.equal(lock.process, expected);
  const example = 'City bike-share demand';
  await page.getByText(example, { exact: true }).first().click();
  await page.getByText('Open full table').first().click();
  const popup = app.waitForEvent('window', { timeout: 10000 });
  await page.getByLabel('Pop out trips_sample.csv to new window').click();
  const child = await popup;
  await child.locator('[data-rho-companion-bar]').waitFor({ timeout: 10000 });
  for (const tab of [page, child]) {
    assert.equal(await tab.evaluate(() => typeof process === 'undefined' && typeof require === 'undefined'), true);
  }
  await selectLanguage(app, 'zh-CN');
  for (const tab of [page, child]) await language(tab, 'zh-CN');
  assert.equal(await child.evaluate(() => typeof window.rhoLanguage?.set), 'function');
  await selectLanguage(app, 'en');
  for (const tab of [page, child]) await language(tab, 'en');
  await child.close();

  const folder = join(home, '本机 测试');
  mkdirSync(folder);
  writeFileSync(join(folder, '数据.csv'), 'city,count\n苏州,12\n深圳,19\n');
  const opened = app.waitForEvent('window', { timeout: 10000 });
  // Supply only the OS chooser response. Exercise the packaged menu, CLI and UI.
  await app.evaluate(({ Menu, dialog }, selection) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selection] });
    Menu.getApplicationMenu().getMenuItemById('open-folder').click();
  }, folder);
  const second = await opened;
  const waitForFile = tab => tab.getByText('数据.csv', { exact: true }).first().waitFor({ timeout: 10000 });
  await waitForFile(second);
  await selectLanguage(app, 'zh-CN');
  await language(second, 'zh-CN');
  assert.ok(await page.getByText(example, { exact: true }).first().isVisible());
  await page.close();
  await quit(app);
  app = undefined;
  assert.equal(serviceOrigin(status()), new URL(second.url()).origin);
  app = await launch();
  const restored = await app.firstWindow(firstWindow);
  await waitForFile(restored);
  await language(restored, 'zh-CN');
  assert.equal((await menuLabels(app))[0], '打开文件夹…');
  assert.equal(status().pid, pid);
  run('--stop');
  await restored.locator('.rail-settings-btn.offline').first().waitFor({ timeout: 10000 });
  const loaded = restored.waitForEvent('load', { timeout: 15000 });
  await app.evaluate(({ BrowserWindow, Menu }) => {
    Menu.getApplicationMenu().getMenuItemById('reconnect').click(undefined, BrowserWindow.getAllWindows()[0]);
  });
  await loaded;
  await waitForFile(restored);
  await restored.locator('.rail-settings-btn.live').first().waitFor({ timeout: 10000 });
  await language(restored, 'zh-CN');
  assert.equal(await restored.evaluate(() => localStorage.getItem('rho.language.v1')), 'zh-CN');
  assert.notEqual(status().pid, pid);
});

test('opening a desktop build reuses the compatible CLI service with its own version', { timeout: 120000 + 2 * firstWindow.timeout }, async t => {
  const { record, home, env, launch, quit, cleanup, expected } = fixture();
  // Start an independent installation. During release rehearsals this can be
  // older than both the shell and the bundled Rho.
  const cli = resolve('node_modules/@rho-workspace/rho/dist/cli.js');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args],
    { env, cwd: home, encoding: 'utf8' }).split('\n')[0]);
  let app;
  assert.equal(run('--status').status.running, false);
  t.after(async () => {
    if (app) await quit(app);
    if (run('--status').status.running) run('--stop');
    await cleanup();
  });
  const project = join(home, 'Service continuity');
  mkdirSync(project);
  run('open', project, '--no-browser', '--json');
  const before = run('--status').status;
  app = await launch();
  const page = await workspace(app);
  // A compatible CLI supplies its own WebUI, including the pre-rail connection control.
  await page.locator('.connect-trigger.live, .rail-settings-btn.live').first().waitFor({ timeout: 10000 });
  assert.equal(new URL(page.url()).origin, before.url);
  const projectVisible = tab => tab.getByText('Service continuity', { exact: true }).first().waitFor({ timeout: 10000 });
  await projectVisible(page);
  await selectLanguage(app, 'en');
  const labels = await app.evaluate(({ Menu }) => ['bundled-version', 'service-version']
    .map(id => Menu.getApplicationMenu().getMenuItemById(id).label));
  assert.deepEqual(labels, ['Bundled Rho ' + record.rho.version, 'Connected Rho ' + before.version]);
  await quit(app);
  app = undefined;
  assert.equal(run('--status').status.pid, before.pid);
  t.diagnostic('Bundled ' + record.rho.version + ', reused ' + before.version + ' with unchanged PID');
  // End only this disposable CLI after its work is done. The next launch
  // should start the selected Rho and still find the registered project.
  run('--stop');
  app = await launch();
  await projectVisible(await app.firstWindow(firstWindow));
  const after = run('--status').status;
  assert.notEqual(after.pid, before.pid);
  assert.equal(after.version, record.rho.version);
  assert.equal(after.lock.process, expected);
  t.diagnostic('Registered project found after explicit service switch to ' + after.version);
});

test('desktop shell integrates titlebar, theme sync and window bounds with the current WebUI', { timeout: 120000 + 2 * firstWindow.timeout }, async t => {
  const { home, env, launch, quit, cleanup } = fixture();
  const localCli = resolve('../dist/cli.js');
  if (!existsSync(localCli)) { t.skip('Root dist/cli.js not built'); return; }
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [localCli, ...args],
    { env, cwd: home, encoding: 'utf8' }).split('\n')[0]);
  let app;
  t.after(async () => {
    if (app) await quit(app);
    if (run('--status').status.running) run('--stop');
    await cleanup();
  });
  const project = join(home, 'Desktop chrome check');
  mkdirSync(project);
  writeFileSync(join(project, 'notes.md'), '# Desktop chrome check\n');
  run('open', project, '--no-browser', '--json');

  app = await launch();
  const page = await workspace(app);
  page.setDefaultTimeout(10000);
  const expectedPlatform = process.platform === 'win32' ? 'win32' : 'darwin';
  await page.locator(`html[data-rho-desktop="${expectedPlatform}"]`).waitFor({ timeout: 10000 });
  await page.getByText('Desktop chrome check', { exact: true }).first().click();
  await page.locator('.topbar').waitFor();

  // Verify no native double-titlebar padding and exact 42px alignment across top regions.
  const expanded = await page.evaluate(() => {
    const expandBtn = document.querySelector('.rail-expand-toggle');
    if (expandBtn && expandBtn.getAttribute('aria-expanded') === 'false') expandBtn.click();
    return {
      hasDesktop: typeof window.rhoDesktop?.setTheme === 'function',
      noNode: typeof process === 'undefined' && typeof require === 'undefined',
      platform: document.documentElement.dataset.rhoDesktop,
    };
  });
  assert.equal(expanded.hasDesktop, true);
  assert.equal(expanded.noNode, true);
  assert.equal(expanded.platform, expectedPlatform);
  await page.locator('.project-rail.expanded').waitFor();

  const layoutMetrics = await page.evaluate(() => {
    const rect = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    };
    return {
      railTop: rect('.project-rail.expanded .rail-top'),
      railBrand: rect('.project-rail.expanded .rail-brand'),
      panelHead: rect('.project-nav .project-panel-head'),
      topbar: rect('.topbar'),
    };
  });
  assert.equal(layoutMetrics.railTop.height, 42);
  assert.equal(layoutMetrics.panelHead.height, 42);
  assert.equal(layoutMetrics.topbar.height, 42);
  assert.equal(layoutMetrics.topbar.y, 0);
  if (expectedPlatform === 'darwin') {
    // macOS traffic lights span x: 12..64, y: 15..27; brand must start cleanly clear of x=64.
    assert.ok(layoutMetrics.railBrand.x >= 72, `Expected railBrand.x >= 72, got ${layoutMetrics.railBrand.x}`);
  }

  // Collapse rail and verify collapsed rail clears macOS traffic lights cleanly.
  await page.locator('.rail-expand-toggle').click();
  await page.locator('.project-rail:not(.expanded)').waitFor();
  if (expectedPlatform === 'darwin') {
    await page.waitForFunction(
      () => Math.round(document.querySelector('.project-rail')?.getBoundingClientRect().width ?? 0) === 76,
      null,
      { timeout: 3000 },
    );
  } else {
    await page.waitForTimeout(240);
  }
  const collapsedMetrics = await page.evaluate(() => {
    const rail = document.querySelector('.project-rail')?.getBoundingClientRect();
    const railTop = document.querySelector('.rail-top')?.getBoundingClientRect();
    const brand = document.querySelector('.rail-brand')?.getBoundingClientRect();
    return {
      railWidth: Math.round(rail?.width ?? 0),
      railTopY: Math.round(railTop?.top ?? 0),
      brandTop: Math.round(brand?.top ?? 0),
    };
  });
  if (expectedPlatform === 'darwin') {
    assert.equal(collapsedMetrics.railWidth, 76);
    assert.equal(collapsedMetrics.railTopY, 42);
    assert.ok(collapsedMetrics.brandTop >= 42, `Expected collapsed brandTop >= 42, got ${collapsedMetrics.brandTop}`);
  }

  // Hide sidebar and verify topbar sidebar toggle clears macOS traffic lights cleanly.
  await page.locator('.topbar > .icon-button').first().click();
  await page.locator('.app-content:not(.beside-nav)').waitFor();
  const hiddenSidebar = await page.evaluate(() => {
    const btn = document.querySelector('.topbar > .icon-button')?.getBoundingClientRect();
    return { toggleX: Math.round(btn?.x ?? 0) };
  });
  if (expectedPlatform === 'darwin') {
    assert.ok(hiddenSidebar.toggleX >= 74, `Expected toggleX >= 74, got ${hiddenSidebar.toggleX}`);
  }

  // Switch theme in WebUI and verify Electron nativeTheme + window background sync.
  await page.evaluate(() => {
    localStorage.setItem('rho.theme.v1', JSON.stringify({ mode: 'dark', preset: 'obsidian' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'rho.theme.v1' }));
  });
  await page.locator('html[data-rho-theme="obsidian"][data-rho-scheme="dark"]').waitFor();
  await page.waitForTimeout(100);
  const nativeState = await app.evaluate(({ BrowserWindow, nativeTheme }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return {
      themeSource: nativeTheme.themeSource,
      bg: win.getBackgroundColor().toLowerCase(),
    };
  });
  assert.equal(nativeState.themeSource, 'dark');
  assert.equal(nativeState.bg, '#090a0e');

  // Resize window, close app, relaunch and verify persisted dimensions and dark background restore.
  // Pick dimensions above MIN_WIDTH/MIN_HEIGHT (760x540) that fit inside 1024x768 CI VM displays.
  const resized = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.max(760, Math.min(920, area.width - 40));
    const height = Math.max(540, Math.min(660, area.height - 40));
    const x = area.x + Math.max(0, Math.min(40, area.width - width));
    const y = area.y + Math.max(0, Math.min(40, area.height - height));
    win.setBounds({ x, y, width, height });
    return {
      target: { width, height },
      frame: win.getNormalBounds(),
    };
  });
  await page.waitForTimeout(400);
  await quit(app);
  app = undefined;

  app = await launch();
  const reopened = await app.firstWindow(firstWindow);
  await reopened.locator(`html[data-rho-desktop="${expectedPlatform}"]`).waitFor({ timeout: 10000 });
  const restoredWin = await app.evaluate(({ BrowserWindow, nativeTheme }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return {
      bounds: process.platform === 'win32' ? win.getContentBounds() : win.getNormalBounds(),
      frame: win.getNormalBounds(),
      bg: win.getBackgroundColor().toLowerCase(),
      themeSource: nativeTheme.themeSource,
    };
  });
  assert.equal(restoredWin.bounds.width, resized.target.width);
  assert.equal(restoredWin.bounds.height, resized.target.height);
  if (expectedPlatform === 'win32') assert.deepEqual(restoredWin.frame, resized.frame);
  assert.equal(restoredWin.bg, '#090a0e');
  assert.equal(restoredWin.themeSource, 'dark');
});
