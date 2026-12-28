import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';

test('variable ObjectTableView matches file TableView interactions side by side in live browser', { timeout: 90000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser('auto')); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-obj-parity-')));
  const service = new RhoService({ root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing' });
  t.after(async () => {
    await browser.close().catch(() => {});
    await service.close({ stopSessions: true }).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });

  await fs.mkdir(path.join(root, 'Study'));
  const csv = [
    'ensembl_id,baseMean,log2FoldChange,lfcSE,stat',
    'ENSMUSG00000024610,11542.3,-9.7891234,0.2232109,-43.85412',
    'ENSMUSG00000060586,1742.1,-9.8684321,0.4047211,-24.38519',
    'ENSMUSG00000036594,1592.4,-9.5592104,0.4043188,-23.64271',
    'ENSMUSG00000038642,731.8,-5.4161098,0.2424012,-22.34510',
    'ENSMUSG00000018930,2135.0,-11.2612345,0.5868123,-19.19044',
    'ENSMUSG00000036896,548.8,-8.0184451,0.4479210,-17.90122',
    'ENSMUSG00000036905,793.0,-10.3210012,0.6753011,-15.28391',
    'ENSMUSG00000022346,5145.2,1.9023112,0.1272091,14.95501',
  ].join('\n') + '\n';
  await fs.writeFile(path.join(root, 'Study', 'deseq2_ko_vs_wt.csv'), csv);

  await service.start();
  const client = new CheckedClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await client.call('project.open', { path: 'Study' });

  // Create live R cor_mat 8x8 matrix variable matching user's scenario.
  const runRes = await client.call('kernel.run', {
    projectId,
    language: 'r',
    changeId: 'make-cormat',
    waitMs: 30000,
    code: [
      'set.seed(42)',
      'm <- matrix(rnorm(80), nrow = 10, ncol = 8)',
      'colnames(m) <- c("KO1","KO2","KO3","KO4","WT1","WT2","WT3","WT4")',
      'm[,1:4] <- m[,1:4] + seq(1, 10) * 0.45',
      'm[,5:8] <- m[,5:8] + seq(1, 10) * 0.30',
      'cor_mat <- cor(m)',
    ].join('\n'),
  });
  if (runRes.cell.state === 'failed' && /Rscript|not found/i.test(runRes.cell.problem ?? '')) {
    return t.skip('Rscript unavailable');
  }
  assert.equal(runRes.cell.state, 'done', runRes.cell.problem ?? 'The R fixture must run before testing the UI.');

  const reg = await client.call('resource.register', {
    projectId,
    expectedDigest: createHash('sha256').update(csv).digest('hex'),
    declaration: {
      kind: 'table',
      path: 'deseq2_ko_vs_wt.csv',
      format: {
        encoding: 'csv',
        columns: [
          { name: 'ensembl_id', type: 'string', nullValues: [] },
          { name: 'baseMean', type: 'number', nullValues: [] },
          { name: 'log2FoldChange', type: 'number', nullValues: [] },
          { name: 'lfcSE', type: 'number', nullValues: [] },
          { name: 'stat', type: 'number', nullValues: [] },
        ],
        key: { column: 'ensembl_id', namespace: 'gene' },
      },
    },
  });

  const { catalog } = await client.call('observation.snapshot', { projectId });
  const objComp = catalog.components.find(c => c.id === 'rho.object' && c.version === '1');
  const tblComp = catalog.components.find(c => c.id === 'rho.table' && c.version === '0.2.0');
  assert.ok(objComp && tblComp);

  // Split workspace: left = cor_mat variable table, right = deseq2_ko_vs_wt.csv file table.
  await client.call('composition.apply', {
    projectId,
    compositionId: 'workspace',
    changeId: 'split-side-by-side',
    expectedVersion: 0,
    operations: [{
      op: 'replace',
      rootId: 'split',
      nodes: [
        { id: 'split', kind: 'group', children: ['left', 'right'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.5, 0.5] } },
        { id: 'left', kind: 'group', children: ['obj'] },
        { id: 'right', kind: 'group', children: ['tbl'] },
        {
          id: 'obj', kind: 'view', component: 'rho.object', version: objComp.version,
          props: { title: 'cor_mat', language: 'r', name: 'cor_mat' }, bindings: {},
        },
        {
          id: 'tbl', kind: 'view', component: 'rho.table', version: tblComp.version,
          props: { title: 'deseq2_ko_vs_wt.csv' }, bindings: { data: { id: reg.id, version: reg.version } },
        },
      ],
    }],
  });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 820 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('rho.language.v1', 'zh-CN');
  });

  await page.goto(`${service.url}/#project=${projectId}&page=studio&workspace=workspace&panel=none`);
  const objTable = page.locator('.rho-obj-table');
  await expect(objTable.locator('.ag-root-wrapper')).toBeVisible({ timeout: 20000 });
  await expect(objTable.locator('.ag-row').first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.rho-table:not(.rho-obj-table) .ag-row').first()).toBeVisible({ timeout: 15000 });

  // Capture side-by-side screenshot if requested (for visual review!).
  if (process.env.RHO_OBJECT_TABLE_SHOT) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: process.env.RHO_OBJECT_TABLE_SHOT });
  }

  // 1. Both panes render AG Grid with single-line headers, pinned row names on cor_mat, and compact .00 numbers.
  const leftPane = page.locator('.shell-group').first();
  await expect(objTable.locator('.ag-header-cell[col-id="__rho_row__"]')).toBeVisible();
  await expect(objTable.locator('.ag-header-cell[col-id="col:0"]')).toContainText('KO1');
  // Compact formatting turns "1.000000" into "1" on diagonal.
  await expect(objTable.locator('.ag-row[row-index="0"] .ag-cell[col-id="col:0"] .rho-table-num')).toHaveText('1');

  // 2. Toggle precision (.00 -> 原值) shows full 6-decimal R format.
  await leftPane.locator('.rho-table-precision-btn').click();
  await expect(objTable.locator('.ag-row[row-index="0"] .ag-cell[col-id="col:0"] .rho-table-num')).toHaveText('1.000000');
  await leftPane.locator('.rho-table-precision-btn').click();
  await expect(objTable.locator('.ag-row[row-index="0"] .ag-cell[col-id="col:0"] .rho-table-num')).toHaveText('1');

  // 3. Columns popover shows column stats and toggles visibility cleanly.
  await leftPane.getByRole('button', { name: '列', exact: true }).click();
  const colsDialog = page.getByRole('dialog', { name: '列' });
  await expect(colsDialog).toBeVisible();
  await expect(colsDialog.locator('.rho-table-col-meta').first()).toContainText('numeric');
  await colsDialog.getByRole('checkbox', { name: '显示 KO2' }).click();
  await expect(objTable.locator('.ag-header-cell[col-id="col:1"]')).toHaveCount(0);
  await colsDialog.getByRole('button', { name: '重置' }).click();
  await expect(objTable.locator('.ag-header-cell[col-id="col:1"]')).toBeVisible();
  await page.keyboard.press('Escape');

  // 4. Filter popover applies real server-side R filter and clears cleanly.
  await leftPane.getByRole('button', { name: '筛选', exact: true }).click();
  const filterDialog = page.getByRole('dialog', { name: '筛选行' });
  await expect(filterDialog).toBeVisible();
  await filterDialog.getByLabel('列').selectOption('__rho_row__');
  const query = filterDialog.getByLabel('值');
  await query.dispatchEvent('compositionstart', { data: 'k' });
  await query.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
  await expect(filterDialog).toBeVisible();
  await query.dispatchEvent('compositionend', { data: '' });
  await query.fill('KO');
  await filterDialog.getByRole('button', { name: '应用' }).click();
  await expect(leftPane.locator('.rho-table-chip')).toContainText('KO');
  await expect.poll(async () => objTable.locator('.ag-row').count()).toBe(4);
  await expect(objTable.locator('.ag-cell[col-id="__rho_row__"]')).toHaveText(['KO1', 'KO2', 'KO3', 'KO4']);
  await leftPane.getByRole('button', { name: '移除筛选' }).click();
  await expect.poll(async () => objTable.locator('.ag-row').count()).toBe(8);

  // 4b. Header click sorts live R rows (ascending then descending then cleared).
  await objTable.locator('.ag-header-cell[col-id="col:0"] .rho-th-inner').click();
  await expect(objTable.locator('.ag-header-cell[col-id="col:0"] .rho-th-sort')).toHaveText('↑');
  await expect(objTable.locator('.ag-row[row-index="0"] .ag-cell[col-id="__rho_row__"]')).not.toHaveText('KO1');
  await objTable.locator('.ag-header-cell[col-id="col:0"] .rho-th-inner').click();
  await expect(objTable.locator('.ag-header-cell[col-id="col:0"] .rho-th-sort')).toHaveText('↓');
  await expect(objTable.locator('.ag-row[row-index="0"] .ag-cell[col-id="__rho_row__"]')).toHaveText('KO1');
  await objTable.locator('.ag-header-cell[col-id="col:0"] .rho-th-inner').click();
  await expect(objTable.locator('.ag-header-cell[col-id="col:0"] .rho-th-sort')).toHaveCount(0);

  // 5. Density toggle stays synchronized between variable table and file table!
  const rightPane = page.locator('.shell-group').nth(1);
  await leftPane.locator('.rho-table-density-btn').click();
  await expect(leftPane.locator('.rho-table-density-btn')).toHaveAttribute('aria-pressed', 'true');
  await expect(rightPane.locator('.rho-table-density-btn')).toHaveAttribute('aria-pressed', 'true');
  await leftPane.locator('.rho-table-density-btn').click();
  await expect(rightPane.locator('.rho-table-density-btn')).toHaveAttribute('aria-pressed', 'false');

  // 6. Plot popover opens with Heatmap default for matrix and supports switching chart types.
  await leftPane.getByRole('button', { name: '绘图…', exact: true }).click();
  const plotDialog = page.getByRole('dialog', { name: '从变量绘图' });
  await expect(plotDialog).toBeVisible();
  await expect(plotDialog.getByLabel('图表类型')).toHaveValue('heatmap');
  await plotDialog.getByLabel('图表类型').selectOption('scatter');
  await expect(plotDialog.getByLabel('X 轴')).toBeVisible();
  await expect(plotDialog.getByLabel('Y 轴')).toBeVisible();
  await page.keyboard.press('Escape');

  // 7. Right-click context menu offers copy, filter by value (exact integer), and use column in Notebook.
  await objTable.locator('.ag-row[row-index="0"] .ag-cell[col-id="col:0"]').click({ button: 'right' });
  const ctxMenu = page.getByRole('menu');
  await expect(ctxMenu).toBeVisible();
  await expect(ctxMenu.getByRole('menuitem', { name: '复制单元格' })).toBeVisible();
  await expect(ctxMenu.getByRole('menuitem', { name: '按此值筛选' })).toBeVisible();
  await expect(ctxMenu.getByRole('menuitem', { name: '在笔记本中使用此列' })).toBeVisible();
  await ctxMenu.getByRole('menuitem', { name: '按此值筛选' }).click();
  await expect.poll(async () => objTable.locator('.ag-row').count()).toBe(1);
  await expect(objTable.locator('.ag-cell[col-id="__rho_row__"]')).toHaveText(['KO1']);
  await leftPane.getByRole('button', { name: '移除筛选' }).click();
  await expect.poll(async () => objTable.locator('.ag-row').count()).toBe(8);

  // 7b. Right-clicking a rounded decimal opens pre-filled column filter instead of an impossible exact float match.
  await objTable.locator('.ag-row[row-index="0"] .ag-cell[col-id="col:1"]').click({ button: 'right' });
  await expect(ctxMenu.getByRole('menuitem', { name: '筛选此列…' })).toBeVisible();
  await ctxMenu.getByRole('menuitem', { name: '筛选此列…' }).click();
  await expect(page.getByRole('dialog', { name: '筛选行' })).toBeVisible();
  await page.keyboard.press('Escape');

  assert.deepEqual(errors, []);
});
