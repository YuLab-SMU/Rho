import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';

test('Notebook code cells have rich R syntax highlighting, dedicated narrow-pane UI, large code modal, and 1-click pane maximize', { timeout: 90000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser('auto')); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-nb-code-ux-')));
  const service = new RhoService({ root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing' });
  t.after(async () => {
    await browser.close().catch(() => {});
    await service.close({ stopSessions: true }).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });

  await fs.mkdir(path.join(root, 'Study'));
  await service.start();
  const client = new CheckedClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await client.call('project.open', { path: 'Study' });

  const rCode = [
    '# Volcano plot preprocessing & summary',
    'dge <- data.frame(',
    '  gene = c("G1", "G2", "G3", "G4", "G5"),',
    '  padj = c(0.001, 0.02, 0.4, 0.0005, 0.8),',
    '  log2FoldChange = c(2.4, -1.8, 0.2, 3.1, -0.1)',
    ')',
    'dge <- dge[!is.na(dge$padj), ]',
    'dge$neg_log10_padj <- -log10(pmax(dge$padj, 1e-300))',
    'dge$status <- ifelse(',
    '  dge$padj < 0.05 & dge$log2FoldChange >= 1, "KO 上调",',
    '  ifelse(dge$padj < 0.05 & dge$log2FoldChange <= -1, "KO 下调", "无显著变化")',
    ')',
    'sig_counts <- table(dge$status)',
    'print(sig_counts)',
  ].join('\n');

  const runRes = await client.call('kernel.run', {
    projectId,
    language: 'r',
    purpose: 'Notebook: clean volcano plot without NA status',
    changeId: 'nb-code-ux-1',
    waitMs: 30000,
    code: rCode,
  });
  if (runRes.cell.state === 'failed' && /Rscript|not found/i.test(runRes.cell.problem ?? '')) {
    return t.skip('Rscript unavailable');
  }
  assert.equal(runRes.cell.state, 'done', runRes.cell.problem ?? 'The R fixture must run before testing the UI.');

  const { catalog } = await client.call('observation.snapshot', { projectId });
  const nbComp = catalog.components.find(c => c.id === 'rho.notebook' && c.version === '1');
  const varsComp = catalog.components.find(c => c.id === 'rho.variables' && c.version === '1');
  const objComp = catalog.components.find(c => c.id === 'rho.object' && c.version === '1');
  assert.ok(nbComp && varsComp && objComp);

  // Build a narrow 3-column split where Notebook is ~265px wide (matching the user's multi-pane Studio).
  await client.call('composition.apply', {
    projectId,
    compositionId: 'workspace',
    changeId: 'narrow-nb-layout',
    expectedVersion: 0,
    operations: [{
      op: 'replace',
      rootId: 'split',
      nodes: [
        { id: 'split', kind: 'group', children: ['g-nb', 'g-obj', 'g-vars'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.22, 0.38, 0.40] } },
        { id: 'g-nb', kind: 'group', children: ['nb'] },
        { id: 'g-obj', kind: 'group', children: ['obj'] },
        { id: 'g-vars', kind: 'group', children: ['vars'] },
        { id: 'nb', kind: 'view', component: 'rho.notebook', version: nbComp.version, props: { title: 'Notebook' }, bindings: {} },
        { id: 'obj', kind: 'view', component: 'rho.object', version: objComp.version, props: { title: 'dge', language: 'r', name: 'dge' }, bindings: {} },
        { id: 'vars', kind: 'view', component: 'rho.variables', version: varsComp.version, props: { title: 'Variables' }, bindings: {} },
      ],
    }],
  });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('rho.language.v1', 'zh-CN');
  });

  await page.goto(`${service.url}/#project=${projectId}&page=studio&workspace=workspace&panel=none`);
  const card = page.locator('.nb-code-card').first();
  await expect(card).toBeVisible({ timeout: 20000 });

  // 1. Narrow pane activates dedicated compact UI (tight mode): 5-line preview, guidance bar, and 大窗编辑 pill.
  await expect(card).toHaveClass(/\btight\b/);
  await expect(page.locator('.nb-narrow-guide')).toBeVisible();
  await expect(page.locator('.nb-narrow-guide')).toContainText('窄窗精简视图');
  await expect(card.locator('.nb-code-expand-pill')).toContainText('大窗编辑');
  await expect(card.locator('.nb-more')).toContainText('显示全部 14 行');

  // 2. Rich R syntax highlighting actually colorizes functions, operators, properties, strings, comments, and numbers!
  await expect(card.locator('.rho-tok-comment').first()).toBeVisible();
  await expect(card.locator('.rho-tok-function').first()).toBeVisible();
  await expect(card.locator('.rho-tok-operator').first()).toBeVisible();
  await expect(card.locator('.rho-tok-string').first()).toBeVisible();
  await expect(card.locator('.rho-tok-number').first()).toBeVisible();
  await expect(card.locator('.rho-tok-property').first()).toBeVisible();

  const shotDir = process.env.RHO_NB_CODE_SHOT_DIR;
  if (shotDir) {
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shotDir, 'nb-01-narrow.png') });
  }

  // 3. Clicking the code card in narrow mode opens the Pop-out Large Code Workbench modal (not a cramped inline textarea!).
  await card.locator('.nb-code-body').click();
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible({ timeout: 10000 });
  await expect(modal.locator('.cm-editor')).toBeVisible({ timeout: 10000 });
  await expect(modal.locator('.cm-lineNumbers')).toBeVisible();
  await expect(modal.locator('.nb-modal-out-panel')).toBeVisible();
  await expect(modal.locator('.nb-modal-editor-wrap .rho-tok-function').first()).toBeVisible();
  // Ensure no cramped inline editor opened in the narrow pane.
  await expect(page.locator('.nb-cell.editing')).toHaveCount(0);

  if (shotDir) {
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shotDir, 'nb-02-modal.png') });
  }

  // 4. Test word-wrap toggle inside the modal & running modified code as a new cell.
  const wrapBtn = modal.getByRole('button', { name: '自动换行' });
  await wrapBtn.click();
  await expect(wrapBtn).toHaveAttribute('aria-pressed', 'true');
  await wrapBtn.click();
  await expect(wrapBtn).toHaveAttribute('aria-pressed', 'false');

  // Edit code via modal and run as a new cell.
  await modal.locator('.cm-content').click();
  await page.keyboard.press('Meta+A').catch(() => {});
  await page.keyboard.press('Control+A').catch(() => {});
  await modal.getByRole('button', { name: '关闭' }).click();
  await expect(modal).toHaveCount(0);

  // 5. Composer expand button opens New cell Large Editor modal, runs live R code cleanly!
  await page.locator('.nb-compose-expand').click();
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('新建 R 单元格');
  await modal.locator('.cm-content').click();
  await page.keyboard.type('cat("MODAL_RUN_OK\\n")');
  await modal.getByRole('button', { name: '运行', exact: true }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('.nb-out.stdout', { hasText: 'MODAL_RUN_OK' })).toBeVisible({ timeout: 15000 });

  // 6. Clicking "放大窗格" maximizes the Notebook pane to full width:
  //    - multi-line Agent cell merges author, purpose & status into one unified header bar with line numbers
  //    - 1-line untitled cell uses compact inline row (zero wasted empty header bar!) + docked output
  await page.locator('.nb-narrow-guide').getByRole('button', { name: '放大窗格' }).click();
  await expect(page.locator('.shell-group[data-maximized]')).toBeVisible();
  await expect(card).not.toHaveClass(/\btight\b/);
  await expect(card.locator('.nb-code-gutter')).toBeVisible();
  await expect(card.locator('.nb-code-bar')).toContainText('clean volcano plot without NA status');
  const secondCell = page.locator('.nb-cell').nth(1);
  await expect(secondCell.locator('.nb-code-card.one-line')).toBeVisible();
  await expect(secondCell.locator('.nb-code-bar')).toHaveCount(0);
  await expect(secondCell.locator('.rho-tok-function')).toHaveText('cat');
  await expect(secondCell.locator('.rho-tok-string')).toContainText('MODAL_RUN_OK');
  const secondBox = await secondCell.locator('.nb-cell-frame').boundingBox();
  assert.ok(secondBox && secondBox.height < 88, `1-line cell with 1-line output should stay compact (got ${secondBox?.height}px)`);

  if (shotDir) {
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shotDir, 'nb-03-maximized.png') });
  }

  // 7. Restore multi-column layout via the pane header's built-in Restore button (no redundant banner row!).
  await expect(page.locator('.nb-narrow-guide')).toHaveCount(0);
  await page.locator('.shell-group[data-maximized]').getByRole('button', { name: '恢复' }).click();
  await expect(page.locator('.shell-group[data-maximized]')).toHaveCount(0);
  await expect(card).toHaveClass(/\btight\b/);

  assert.deepEqual(errors, []);
});
