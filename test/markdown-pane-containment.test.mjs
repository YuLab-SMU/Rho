import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';

test('Opening Markdown beside a vertical Files/Variables stack places a full-height column and nested horizontal splits never bleed across pane boundaries', { timeout: 90000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser('auto')); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-md-containment-')));
  const projDir = path.join(root, 'Mouse-KO-DGE');
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'project-notes.md'), [
    '# Project notes',
    '',
    '## Mouse KO vs WT RNA-seq DGE & GO enrichment',
    '',
    '### Question',
    '',
    'Which genes and pathways change in KO (n=4) vs WT (n=4) in [data/raw_counts_mouse_KO.csv](data/raw_counts_mouse_KO.csv), and are primary DEGs robust to replicate substructure?',
    '',
    '- Confirmed long path wrapping: `results/deseq2_ko_vs_wt_full_filtered_annotated_table.csv`',
    '- [ ] Re-verify batch correction in `scripts/run_dge_sensitivity_analysis.R`',
    '',
    '| Contrast | Significant | Up | Down |',
    '| --- | ---: | ---: | ---: |',
    '| KO vs WT | 1,356 | 590 | 766 |',
  ].join('\n'));

  const service = new RhoService({ root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing' });
  t.after(async () => {
    await browser.close().catch(() => {});
    await service.close({ stopSessions: true }).catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  });

  await service.start();
  const client = new CheckedClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await client.call('project.open', { path: 'Mouse-KO-DGE' });
  const snap = await client.call('observation.snapshot', { projectId });
  const compVer = id => snap.catalog.components.find(c => c.id === id)?.version ?? '1';

  // Scenario 1: Files stacked vertically above Variables on the left, Plots on the right.
  await client.call('composition.apply', {
    projectId,
    compositionId: 'workspace',
    changeId: 'seed-vertical-sidebar',
    expectedVersion: 0,
    operations: [{
      op: 'replace',
      rootId: 'root',
      nodes: [
        { id: 'root', kind: 'group', children: ['left-col', 'right-plots'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.42, 0.58] } },
        { id: 'left-col', kind: 'group', children: ['g-files', 'g-vars'], presentation: { mode: 'split', axis: 'vertical', weights: [0.6, 0.4] } },
        { id: 'g-files', kind: 'group', children: ['v-files'] },
        { id: 'g-vars', kind: 'group', children: ['v-vars'] },
        { id: 'right-plots', kind: 'group', children: ['v-plots'] },
        { id: 'v-files', kind: 'view', component: 'rho.files', version: compVer('rho.files'), props: { title: 'Files' }, bindings: {} },
        { id: 'v-vars', kind: 'view', component: 'rho.variables', version: compVer('rho.variables'), props: { title: 'Variables' }, bindings: {} },
        { id: 'v-plots', kind: 'view', component: 'rho.plots', version: compVer('rho.plots'), props: { title: 'Plots' }, bindings: {} },
      ],
    }],
  });

  const ctx = await browser.newContext({ viewport: { width: 1360, height: 760 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('rho.language.v1', 'zh-CN');
    localStorage.setItem('rho.theme.mode', 'dark');
  });

  await page.goto(`${service.url}/#project=${projectId}&page=studio&workspace=workspace&panel=none`);
  await page.getByRole('button', { name: '切换到深色主题' }).click();
  const fileBtn = page.getByRole('tabpanel', { name: '文件' }).getByRole('button', { name: /^project-notes/ });
  await expect(fileBtn).toBeVisible({ timeout: 20000 });

  // Click project-notes.md inside the Files pane.
  await fileBtn.click();
  const mdArticle = page.locator('.rho-md-page');
  await expect(mdArticle).toBeVisible({ timeout: 15000 });
  await expect(mdArticle).toContainText('Mouse KO vs WT RNA-seq DGE');

  // Verify smart placement: project-notes.md opened as a top-level full-height column
  // beside left-col ([Files/Variables]) rather than inside left-col above Variables.
  const placedComp = await client.call('composition.read', { projectId, compositionId: 'workspace' });
  const rootNode = placedComp.nodes.find(n => n.id === placedComp.rootId);
  assert.equal(rootNode.presentation?.axis, 'horizontal');
  assert.equal(rootNode.children.length, 3, `Expected 3 top-level columns [left-col, canvas-code, right-plots], got: ${JSON.stringify(rootNode.children)}`);
  assert.equal(rootNode.children[0], 'left-col');
  assert.equal(rootNode.children[1], 'canvas-code');
  assert.equal(rootNode.children[2], 'right-plots');

  const shotDir = process.env.RHO_MD_SHOT_DIR;
  if (shotDir) {
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, 'md-01-placed-dark.png') });
  }

  // Scenario 2: Explicitly test the exact nested-horizontal-split torture layout from the bug report:
  // root = horizontal([vertical([horizontal([Files, project-notes.md]), Variables]), Plots])
  const docNode = placedComp.nodes.find(n => n.kind === 'view' && n.component === 'markdown.reader');
  assert.ok(docNode, 'markdown.reader view must exist');

  await client.call('composition.apply', {
    projectId,
    compositionId: 'workspace',
    changeId: 'seed-nested-torture',
    expectedVersion: placedComp.version,
    operations: [{
      op: 'replace',
      rootId: 'root',
      nodes: [
        { id: 'root', kind: 'group', children: ['left-col', 'right-plots'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.45, 0.55] } },
        { id: 'left-col', kind: 'group', children: ['nested-top', 'g-vars'], presentation: { mode: 'split', axis: 'vertical', weights: [0.72, 0.28] } },
        { id: 'nested-top', kind: 'group', children: ['g-files', 'g-md'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.46, 0.54] } },
        { id: 'g-files', kind: 'group', children: ['v-files'] },
        { id: 'g-md', kind: 'group', children: [docNode.id] },
        { id: 'g-vars', kind: 'group', children: ['v-vars'] },
        { id: 'right-plots', kind: 'group', children: ['v-plots'] },
        { id: 'v-files', kind: 'view', component: 'rho.files', version: compVer('rho.files'), props: { title: 'Files' }, bindings: {} },
        docNode,
        { id: 'v-vars', kind: 'view', component: 'rho.variables', version: compVer('rho.variables'), props: { title: 'Variables' }, bindings: {} },
        { id: 'v-plots', kind: 'view', component: 'rho.plots', version: compVer('rho.plots'), props: { title: 'Plots' }, bindings: {} },
      ],
    }],
  });

  await page.setViewportSize({ width: 1280, height: 700 });
  await page.waitForTimeout(250);
  const splitBtn = page.getByRole('button', { name: '分栏视图' });
  if (await splitBtn.isVisible().catch(() => false)) {
    await splitBtn.click();
  }
  await expect(page.locator('[data-group="g-md"] .rho-md-page')).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(200);

  const metrics = await page.evaluate(() => {
    const rect = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const leftPane = document.querySelector('[data-split="left-col"]')?.closest('.shell-pane');
    const leftPaneStyle = leftPane ? getComputedStyle(leftPane) : null;
    const mdScroll = document.querySelector('[data-group="g-md"] .rho-md');
    const mdTabActions = document.querySelector('[data-group="g-md"] .shell-pane-actions');
    const mdTabbar = document.querySelector('[data-group="g-md"] .shell-tabbar');
    return {
      leftPane: leftPane ? { right: Math.round(leftPane.getBoundingClientRect().right), overflow: leftPaneStyle?.overflow, isolation: leftPaneStyle?.isolation } : null,
      mdGroup: rect('[data-group="g-md"]'),
      mdModes: rect('[data-group="g-md"] .rho-md-modes'),
      mdView: rect('[data-group="g-md"] .rho-md'),
      plotsGroup: rect('[data-group="right-plots"]'),
      mdOverflowX: mdScroll ? mdScroll.scrollWidth > mdScroll.clientWidth + 2 : null,
      tabActionsInside: !!(mdTabActions && mdTabbar && mdTabActions.getBoundingClientRect().right <= mdTabbar.getBoundingClientRect().right + 2),
    };
  });

  assert.equal(metrics.leftPane?.overflow, 'hidden', `shell-pane must clip nested overflow: ${JSON.stringify(metrics)}`);
  assert.equal(metrics.leftPane?.isolation, 'isolate', `shell-pane must isolate stacking contexts: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.mdGroup.right <= metrics.leftPane.right + 1, `mdGroup bled outside leftPane: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.mdModes.right <= metrics.plotsGroup.left, `Read/Edit toggle overlapped Plots pane: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.mdView.right <= metrics.plotsGroup.left, `Markdown body overlapped Plots pane: ${JSON.stringify(metrics)}`);
  assert.equal(metrics.mdOverflowX, false, `Markdown reader must not horizontally overflow on long paths: ${JSON.stringify(metrics)}`);
  assert.equal(metrics.tabActionsInside, true, `Markdown pane tab actions must stay inside its tabbar: ${JSON.stringify(metrics)}`);

  if (shotDir) {
    await page.screenshot({ path: path.join(shotDir, 'md-02-nested-dark.png') });
  }

  // Switch to Edit mode in that same narrow nested pane and verify containment holds.
  await page.locator('[data-group="g-md"]').getByRole('button', { name: '编辑' }).click();
  await expect(page.locator('[data-group="g-md"] .cm-content')).toBeVisible({ timeout: 10000 });
  const editMetrics = await page.evaluate(() => {
    const mdModes = document.querySelector('[data-group="g-md"] .rho-md-modes')?.getBoundingClientRect();
    const cm = document.querySelector('[data-group="g-md"] .rho-doc-editor')?.getBoundingClientRect();
    const scroller = document.querySelector('[data-group="g-md"] .rho-doc-editor .cm-scroller');
    const plots = document.querySelector('[data-group="right-plots"]')?.getBoundingClientRect();
    return {
      modesRight: Math.round(mdModes?.right ?? 0),
      cmRight: Math.round(cm?.right ?? 0),
      plotsLeft: Math.round(plots?.left ?? 0),
      cmOverflowX: scroller ? scroller.scrollWidth > scroller.clientWidth + 2 : null,
    };
  });
  assert.ok(editMetrics.modesRight <= editMetrics.plotsLeft, `Edit mode controls overlapped Plots: ${JSON.stringify(editMetrics)}`);
  assert.ok(editMetrics.cmRight <= editMetrics.plotsLeft, `CodeMirror editor overlapped Plots: ${JSON.stringify(editMetrics)}`);
  assert.equal(editMetrics.cmOverflowX, false, `CodeMirror editor must wrap long Markdown links instead of overflowing horizontally: ${JSON.stringify(editMetrics)}`);

  if (shotDir) {
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shotDir, 'md-03-edit-dark.png') });
  }

  assert.deepEqual(errors, []);
});
