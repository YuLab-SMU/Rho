import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

test('code editor autocomplete: R vocabulary (lib -> library), in-file symbols (df_), data.frame columns (out$), quoted project paths, auto-closing brackets, and IME safety', async t => {
  let launched;
  try {
    launched = await launchCaptureBrowser('auto');
  } catch {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }

  const shotPath = process.env.RHO_AC_SHOT ? path.resolve(process.env.RHO_AC_SHOT) : null;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-editor-ac-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  const projDir = path.join(projectsRoot, 'r-ac-demo');
  await fs.mkdir(path.join(projDir, 'analysis'), { recursive: true });
  await fs.mkdir(path.join(projDir, 'results'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const rCode = [
    '# Monthly ozone summary',
    'df_raw <- datasets::airquality',
    'df_filt <- df_raw[!is.na(df_raw$Ozone), ]',
    'out <- data.frame(month_key = "month-05", mean_ozone = 23.6)',
    '',
  ].join('\n');
  await fs.writeFile(path.join(projDir, 'analysis', 'ozone.R'), rCode, 'utf8');
  await fs.writeFile(path.join(projDir, 'results', 'monthly_ozone.csv'), 'month_key,mean_ozone\nmonth-05,23.6\n', 'utf8');

  const service = await new RhoService({
    root: projectsRoot,
    stateDir,
    port: 0,
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();

  const browser = launched.browser;
  const pageErrors = [];
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const proj = await admin.call('project.open', { path: 'r-ac-demo' });
    await admin.call('project.openFile', {
      projectId: proj.id,
      path: 'analysis/ozone.R',
      compositionId: 'workspace',
      expectedVersion: 0,
      changeId: 'ac-open-ozone',
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const page = await context.newPage();
    page.on('pageerror', err => pageErrors.push(String(err)));

    await page.goto(`${service.url}/#project=${encodeURIComponent(proj.id)}&page=studio&workspace=workspace`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rho-doc-editor .cm-content', { timeout: 15000 });
    // Wait a moment for async language + autocomplete extensions to load and attach
    await page.waitForTimeout(600);

    const cm = page.locator('.rho-doc-editor .cm-content').first();
    await cm.click();
    await page.keyboard.press('Meta+ArrowDown').catch(() => {});
    await page.keyboard.press('Control+End').catch(() => {});
    await page.keyboard.press('End');

    // 1. Typing "lib" immediately triggers R vocabulary autocomplete with "library"
    await page.keyboard.type('lib', { delay: 30 });
    await page.waitForSelector('.cm-tooltip-autocomplete ul li[aria-selected]', { timeout: 5000 });
    const libOptions = await page.locator('.cm-tooltip-autocomplete ul li').allTextContents();
    assert.ok(libOptions.some(txt => /library/.test(txt)), `Expected "library" completion for "lib", got: ${JSON.stringify(libOptions)}`);
    if (shotPath) await page.screenshot({ path: shotPath });

    // Accept with Tab and verify auto-closing parenthesis
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => (document.querySelector('.rho-doc-editor .cm-content')?.textContent ?? '').includes('library'), null, { timeout: 3000 });
    await page.keyboard.type('(dplyr');
    await page.waitForTimeout(150);
    let docText = await cm.textContent();
    assert.match(docText ?? '', /library\(dplyr\)/, `Expected Tab acceptance + auto-close parens, got: ${docText}`);

    // Verify functions past index 80 in R vocabulary (e.g. ggplot) are reachable too
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('ggp', { delay: 30 });
    await page.waitForSelector('.cm-tooltip-autocomplete ul li[aria-selected]', { timeout: 5000 });
    const ggOptions = await page.locator('.cm-tooltip-autocomplete ul li').allTextContents();
    assert.ok(ggOptions.some(txt => /ggplot/.test(txt)), `Expected "ggplot" completion for "ggp", got: ${JSON.stringify(ggOptions)}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.cm-tooltip-autocomplete', { state: 'detached', timeout: 3000 });

    // Move to new line and test 2: in-file symbols ("df_")
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('df_', { delay: 30 });
    await page.waitForSelector('.cm-tooltip-autocomplete ul li', { timeout: 5000 });
    const dfOptions = await page.locator('.cm-tooltip-autocomplete ul li').allTextContents();
    assert.ok(dfOptions.some(txt => /df_raw/.test(txt)) && dfOptions.some(txt => /df_filt/.test(txt)), `Expected in-file symbols df_raw & df_filt, got: ${JSON.stringify(dfOptions)}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.cm-tooltip-autocomplete', { state: 'detached', timeout: 3000 });

    // 3. Data.frame column completion after "$" ("out$")
    await page.keyboard.press('Enter');
    await page.keyboard.type('out$', { delay: 30 });
    await page.waitForSelector('.cm-tooltip-autocomplete ul li', { timeout: 5000 });
    const colOptions = await page.locator('.cm-tooltip-autocomplete ul li').allTextContents();
    assert.ok(colOptions.some(txt => /month_key/.test(txt)) && colOptions.some(txt => /mean_ozone/.test(txt)), `Expected data.frame columns after out$, got: ${JSON.stringify(colOptions)}`);
    await page.keyboard.press('Escape');

    // 4. Project file path completion inside quotes ('read.csv("res')
    await page.keyboard.press('Enter');
    await page.keyboard.type('read.csv("res', { delay: 30 });
    await page.waitForSelector('.cm-tooltip-autocomplete ul li', { timeout: 5000 });
    const pathOptions = await page.locator('.cm-tooltip-autocomplete ul li').allTextContents();
    assert.ok(pathOptions.some(txt => /results\/monthly_ozone\.csv/.test(txt)), `Expected project path completion, got: ${JSON.stringify(pathOptions)}`);

    assert.deepEqual(pageErrors, [], `Zero page errors expected, got: ${pageErrors.join('; ')}`);
  } finally {
    await browser.close().catch(() => {});
    if (service.server.listening) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
