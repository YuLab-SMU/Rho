import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron } from 'playwright-core';
import { connect, localPage, place, serviceOrigin } from '../service.cjs';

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

test('the packaged app opens and restores a new folder and leaves its service running', { timeout: 90000 }, async t => {
  const contents = resolve('dist/mac-arm64/Rho.app/Contents');
  const home = realpathSync(mkdtempSync('/tmp/rho-desktop-'));
  const env = { HOME: home, RHO_HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', RHO_NO_UPDATE_CHECK: '1' };
  const bin = join(contents, 'Resources/service/bin');
  const run = (...args) => execFileSync(join(bin, 'node'), [join(bin, 'rho'), ...args], { env, cwd: home, encoding: 'utf8' });
  const status = () => JSON.parse(run('--status')).status;
  const launch = () => electron.launch({ executablePath: join(contents, 'MacOS/Rho'), env, timeout: 15000 });
  let app;
  t.after(async () => {
    if (app) await app.close();
    if (status().running) run('--stop');
    rmSync(home, { recursive: true, force: true });
  });
  assert.equal(status().running, false);
  app = await launch();
  const page = await app.firstWindow({ timeout: 15000 });
  page.setDefaultTimeout(10000);
  const search = page.getByPlaceholder('Find a project…');
  await search.fill('City');
  const { pid, lock } = status();
  assert.equal(lock.process, join(bin, 'node'));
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
  await child.close();

  const folder = join(home, '本机 测试');
  mkdirSync(folder);
  writeFileSync(join(folder, '数据.csv'), 'city,count\n苏州,12\n深圳,19\n');
  const opened = app.waitForEvent('window', { timeout: 10000 });
  // Supply only the OS chooser response. Exercise the packaged menu, CLI and UI.
  await app.evaluate(({ Menu, dialog }, selection) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selection] });
    Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items
      .find(item => item.label === 'Open Folder…').click();
  }, folder);
  const second = await opened;
  const waitForFile = tab => tab.getByText('数据.csv', { exact: true }).first().waitFor({ timeout: 10000 });
  await waitForFile(second);
  assert.ok(await page.getByText(example, { exact: true }).first().isVisible());
  await page.close();
  await app.close();
  app = undefined;
  assert.equal(serviceOrigin(status()), new URL(second.url()).origin);
  app = await launch();
  const restored = await app.firstWindow({ timeout: 15000 });
  await waitForFile(restored);
  assert.equal(status().pid, pid);
  run('--stop');
  await restored.locator('.connect-trigger.offline').first().waitFor({ timeout: 10000 });
  const loaded = restored.waitForEvent('load', { timeout: 15000 });
  await app.evaluate(({ BrowserWindow, Menu }) => {
    Menu.getApplicationMenu().items.find(item => item.label === 'View').submenu.items
      .find(item => item.label === 'Reconnect to Rho').click(undefined, BrowserWindow.getAllWindows()[0]);
  });
  await loaded;
  await waitForFile(restored);
  await restored.locator('.connect-trigger.live').first().waitFor({ timeout: 10000 });
  assert.notEqual(status().pid, pid);
});
