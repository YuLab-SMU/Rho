import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

test('Studio keeps More tools open until selection and exposes clickable conversation steps', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-studio-steps-')));
  const service = new RhoService({ root, stateDir: path.join(root, 'state'), example: true, coreBinary: '/missing', rscript: '/missing' });
  let browser;
  try {
    try { ({ browser } = await launchCaptureBrowser('auto')); }
    catch { return t.skip('No local Chromium/Chrome binary available'); }
    await service.start();
    const client = new CheckedClient({ url: service.url, token: service.adminToken });
    const [project] = await client.call('project.list', {});
    const page = await browser.newPage({ viewport: { width: 1440, height: 870 } });
    page.setDefaultTimeout(10000);
    await page.goto(service.url + '/#project=' + project.id + '&page=studio&workspace=workspace&panel=none');
    const session = page.locator('button.nav-session').first();
    const rename = page.locator('.nav-rename-input');
    await session.press('F2');
    await expect(rename).toHaveAttribute('maxlength', '80');
    await rename.fill('临时名称');
    await rename.evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await expect(rename).toHaveValue('临时名称');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await rename.press('Escape');
    await expect(rename).toHaveCount(0);
    await expect(session).not.toContainText('临时名称');
    const workspace = page.locator('button.nav-workspace').first();
    await workspace.press('F2');
    await expect(rename).toHaveAttribute('maxlength', '60');
    await rename.fill('Review tables');
    await rename.press('Enter');
    await expect(workspace).toContainText('Review tables');
    await page.getByText('Views', { exact: true }).first().click();
    await page.locator('.topbar-open-pop .page-add-kind button').first().click();
    await page.locator('.shell-tab-add').first().click();
    const menu = page.locator('.add-into');
    const more = menu.getByRole('button', { name: /More tools/ });
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await more.press('Space');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.press('Enter');
    // The workspace keeps its new view, but a late acknowledgement must not
    // take Studio back there after the person has chosen a conversation.
    const release = Promise.withResolvers();
    const apply = '**/api/v2/composition.apply';
    await page.route(apply, async route => {
      const response = await route.fetch();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    const replayBtn = page.getByRole('button', { name: 'Replay', exact: true });
    const [saving] = await Promise.all([
      page.waitForRequest(apply),
      menu.getByText('Sessions', { exact: true }).click(),
    ]);
    try {
      await expect(menu).toBeHidden();
      assert.match(saving.postData(), /sessions-/);
      await page.locator('.nav-session').first().click();
      await replayBtn.waitFor({ state: 'visible' });
    } finally { release.resolve(); }
    const saved = await saving.response();
    assert.ok(saved?.ok());
    await saved.finished();
    await replayBtn.click();
    const parts = page.getByRole('list', { name: 'Replay checkpoints' });
    await parts.getByRole('listitem').first().click({ trial: true });
    await page.keyboard.press('Escape');
    await expect(parts).toBeHidden();
    await page.locator('.agent-toggle[aria-expanded=true]').click();
    await page.setViewportSize({ width: 320, height: 820 });
    await replayBtn.focus();
    await replayBtn.press('Enter');
    await expect(parts).toBeInViewport({ ratio: 1 });
    // An open <details> can still have every item clipped by its parent.
    await parts.getByRole('listitem').first().click();
    await expect(parts).toBeHidden();
    await expect(page.locator('.side-tl-now')).toBeEnabled();
  } finally {
    await browser?.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Views scrolls once and Files opens the original text of tables beyond the preview limit', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-table-text-')));
  const service = new RhoService({ root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing', rscript: '/missing' });
  let browser;
  try {
    try { ({ browser } = await launchCaptureBrowser('auto')); }
    catch { return t.skip('No local Chromium/Chrome binary available'); }
    const dir = path.join(root, 'Tables');
    await fs.mkdir(dir);
    const wide = Array.from({ length: 300 }, (_, i) => '列' + i).join('\t') + '\n';
    const long = 'a'.repeat(65535) + '尾部';
    await fs.writeFile(path.join(dir, 'wide.tsv'), wide);
    await fs.writeFile(path.join(dir, 'long.tsv'), long);
    await fs.writeFile(path.join(dir, 'empty.tsv'), '');
    await service.start();
    const client = new CheckedClient({ url: service.url, token: service.adminToken });
    const project = await client.call('project.open', { path: 'Tables' });
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    page.setDefaultTimeout(10000);
    await page.goto(service.url + '/#project=' + project.id + '&page=studio&workspace=workspace&panel=none');
    await page.getByText('Views', { exact: true }).first().click();
    const menu = page.locator('.topbar-open-pop');
    await menu.locator('.page-add-more-toggle').click();
    await expect(menu.getByText('Sessions', { exact: true })).toBeVisible();
    assert.deepEqual(await menu.evaluate(el => [el, ...el.querySelectorAll('*')].filter(node =>
      node.scrollHeight > node.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)
    ).map(node => node.className)), ['page-add']);
    await page.keyboard.press('Escape');
    await page.getByText('Files', { exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'Open wide.tsv as text' })).toBeVisible();
    await page.getByText('wide.tsv', { exact: true }).first().click();
    const text = page.locator('.table-text'), pageText = text.locator('pre');
    await expect(text).toContainText('256 columns');
    await expect(pageText).toHaveText(wide);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Open empty.tsv as text' }).click();
    await expect(text).toContainText('This file is empty.');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Open long.tsv as text' }).click();
    const start = await pageText.textContent();
    await text.getByText('Next', { exact: true }).click();
    await expect(pageText).toHaveText('尾部');
    assert.equal(start + await pageText.textContent(), long);
    await text.getByText('Previous', { exact: true }).click();
    await expect(pageText).toHaveText(start);
    await page.keyboard.press('Escape');
    const localFiles = page.locator('#nav-file-groups button.nav-file');
    await expect(localFiles).toHaveCount(3);
    await expect(localFiles).toHaveText(['empty.tsv', 'long.tsv', 'wide.tsv']);
    await localFiles.nth(0).press('ArrowDown');
    await expect(page.getByRole('tab').filter({ hasText: 'long.tsv' })).toBeVisible();
    await localFiles.nth(1).press('ArrowUp');
    await expect(text).toContainText('This file is empty.');
    await expect(text).toContainText('empty.tsv');
    if (process.env.RHO_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.RHO_SCREENSHOT_DIR, 'local-tree.png') });
  } finally {
    await browser?.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
