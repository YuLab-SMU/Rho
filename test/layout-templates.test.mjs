import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import {
  extractTemplateFromComposition,
  generateTemplateRecipeMarkdown,
  materializeTemplate,
  SHIPPED_LAYOUT_TEMPLATES,
  validateWorkspaceTemplateData,
} from '../dist/layout-template-model.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = path.join(repoRoot, 'dist', 'cli.js');
const layoutsGalleryPath = path.join(repoRoot, 'site', 'market', 'layouts.json');

const runRho = (args, env = process.env) => new Promise(resolve => {
  execFile(process.execPath, [cliPath, ...args], { env, timeout: 30000, windowsHide: true }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr });
  });
});

test('layout template model validates shipped + community layouts, scrubs private bindings, and degrades missing plugins safely', async () => {
  for (const shipped of SHIPPED_LAYOUT_TEMPLATES) {
    const checked = validateWorkspaceTemplateData(shipped);
    assert.equal(checked.ok, true, `shipped template ${shipped.id} should validate`);
  }

  const gallery = JSON.parse(await fs.readFile(layoutsGalleryPath, 'utf8'));
  assert.equal(gallery.apiVersion, 1);
  assert.ok(Array.isArray(gallery.layouts) && gallery.layouts.length >= 4);
  for (const entry of gallery.layouts) {
    const checked = validateWorkspaceTemplateData(entry);
    assert.equal(checked.ok, true, `community layout ${entry.id} should validate`);
  }

  // Reject private/project-bound components and cyclic trees.
  assert.equal(validateWorkspaceTemplateData({
    format: 'rho.workspace-template/1',
    id: 'bad-editor',
    name: 'Bad',
    description: 'Should reject rho.editor',
    rootId: 'root',
    nodes: [
      { id: 'root', kind: 'group', children: ['v1'] },
      { id: 'v1', kind: 'view', component: 'rho.editor', version: '1', props: { title: 'secret.R' } },
    ],
  }).ok, false);

  // Extract from a live Studio composition containing private files, terminal IDs, and a plugin view.
  const extracted = extractTemplateFromComposition({
    rootId: 'root',
    nodes: [
      { id: 'root', kind: 'group', children: ['left', 'mid', 'right'], presentation: { mode: 'split', axis: 'horizontal', weights: [20, 50, 30] } },
      { id: 'left', kind: 'group', children: ['v-files'] },
      { id: 'mid', kind: 'group', children: ['v-secret-script', 'v-nb', 'v-term'] },
      { id: 'right', kind: 'group', children: ['v-secret-csv', 'v-ext'] },
      { id: 'v-files', kind: 'view', component: 'rho.files', version: '1', props: { title: 'Files' }, bindings: {} },
      { id: 'v-secret-script', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'private_patient_data.R' }, bindings: { document: { kind: 'live-document', documentId: 'doc-secret' } } },
      { id: 'v-nb', kind: 'view', component: 'rho.notebook', version: '1', props: { title: 'Notebook', notebook: 'nb-private-123' }, bindings: {} },
      { id: 'v-term', kind: 'view', component: 'rho.console', version: '1', props: { title: 'Terminal', form: 'terminal', terminal: 'term-secret-9' }, bindings: {} },
      { id: 'v-secret-csv', kind: 'view', component: 'rho.table', version: '0.2.0', props: { title: 'secret.csv' }, bindings: { data: { id: 'res-1', version: '0'.repeat(64) } } },
      { id: 'v-ext', kind: 'view', component: 'rho.extension.html', version: '1', props: { title: 'Semantic figures', pluginId: 'yulab.semantic-figures', expectedDigest: 'a'.repeat(64), entryId: 'workbench' }, bindings: {} },
    ],
  }, {
    id: 'Lab Workbench',
    name: 'Lab Workbench',
    description: 'Clean scrubbed workbench',
    defaults: { sidePanel: 'agent' },
    pluginTitles: { 'yulab.semantic-figures': 'Semantic figures' },
  });

  assert.equal(extracted.keptViews, 4);
  assert.equal(extracted.omittedFileViews, 2);
  assert.equal(extracted.recommendedPlugins.length, 1);
  assert.equal(extracted.recommendedPlugins[0].id, 'yulab.semantic-figures');
  const serialized = JSON.stringify(extracted.template);
  assert.ok(!serialized.includes('private_patient_data.R'));
  assert.ok(!serialized.includes('doc-secret'));
  assert.ok(!serialized.includes('secret.csv'));
  assert.ok(!serialized.includes('nb-private-123'));
  assert.ok(!serialized.includes('term-secret-9'));
  assert.ok(!serialized.includes('expectedDigest'));

  // Materialize without kernel or optional plugin: degrades cleanly without failing.
  const withoutKernel = materializeTemplate(extracted.template, {
    hasKernel: false,
    installedExtensions: [],
    randomKey: () => 'abcd1234',
  });
  assert.equal(withoutKernel.missingPlugins.length, 1);
  assert.equal(withoutKernel.missingPlugins[0].id, 'yulab.semantic-figures');
  assert.ok(withoutKernel.skippedViews.some(v => v.component === 'rho.notebook'));
  assert.ok(withoutKernel.nodes.some(n => n.component === 'rho.files'));
  const consoleNode = withoutKernel.nodes.find(n => n.component === 'rho.console');
  assert.equal(consoleNode?.props?.form, 'commands');

  // Materialize with kernel and installed plugin: allocates fresh notebook id and resolves plugin digest.
  const full = materializeTemplate(extracted.template, {
    hasKernel: true,
    installedExtensions: [{ id: 'yulab.semantic-figures', title: 'Semantic figures', enabled: true, digest: 'f'.repeat(64), views: [{ id: 'workbench' }] }],
    randomKey: () => '12345678',
  });
  assert.equal(full.missingPlugins.length, 0);
  assert.equal(full.skippedViews.length, 0);
  const nbNode = full.nodes.find(n => n.component === 'rho.notebook');
  assert.equal(nbNode?.props?.notebook, 'nb-12345678');
  const extNode = full.nodes.find(n => n.component === 'rho.extension.html');
  assert.equal(extNode?.props?.expectedDigest, 'f'.repeat(64));

  const recipe = generateTemplateRecipeMarkdown(extracted.template);
  assert.match(recipe, /# Lab Workbench/);
  assert.match(recipe, /yulab\.semantic-figures/);
  assert.match(recipe, /rho-studio-layout/);
});

test('layout template service operations, permissions, restart persistence, CLI, and community gallery work end-to-end', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-layout-templates-'));
  const stateDir = path.join(root, 'state');
  const galleryBytes = await fs.readFile(layoutsGalleryPath);
  let galleryOk = true;
  const galleryServer = http.createServer((req, res) => {
    if (!galleryOk) {
      res.writeHead(503);
      res.end('unavailable');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(galleryBytes);
  });
  await new Promise(resolve => galleryServer.listen(0, '127.0.0.1', resolve));
  const galleryPort = galleryServer.address().port;
  const galleryUrl = `http://127.0.0.1:${galleryPort}/layouts.json`;

  let service = await new RhoService({ root, stateDir, example: false, coreBinary: '/missing', rscript: '/missing' }).start();
  try {
    const admin = new CheckedClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: 'templates-study' });

    // 1. Default list includes all shipped templates with `workbench` default.
    const initial = await admin.call('layout.template.list', {});
    assert.equal(initial.defaultTemplateId, 'workbench');
    assert.equal(initial.autoApplyDefault, true);
    assert.deepEqual(initial.templates.map(t => t.id), ['workbench', 'notebook-plots', 'files-commands', 'agent-cowork', 'blank']);

    // 2. Built-in templates are read-only.
    await assert.rejects(
      admin.call('layout.template.manage', { action: 'delete', id: 'workbench' }),
      e => e.error.kind === 'condition',
    );
    await assert.rejects(
      admin.call('layout.template.manage', {
        action: 'save',
        template: { ...SHIPPED_LAYOUT_TEMPLATES[0], source: undefined },
      }),
      e => e.error.kind === 'condition' || e.error.kind === 'invalid',
    );

    // 3. Clone, export, import, setDefault.
    const cloned = await admin.call('layout.template.manage', {
      action: 'clone',
      sourceId: 'workbench',
      newId: 'my-bench',
      name: 'My Custom Bench',
    });
    assert.equal(cloned.template.id, 'my-bench');
    assert.equal(cloned.template.source, 'user');
    assert.deepEqual(cloned.template.clonedFrom, { id: 'workbench', version: '1.0.0' });

    const exported = await admin.call('layout.template.manage', { action: 'export', id: 'my-bench' });
    assert.match(exported.json, /"id": "my-bench"/);
    assert.match(exported.recipe, /# My Custom Bench/);

    const imported = await admin.call('layout.template.manage', {
      action: 'import',
      raw: exported.json,
      newId: 'imported-bench',
    });
    assert.equal(imported.template.id, 'imported-bench');

    const def = await admin.call('layout.template.manage', {
      action: 'setDefault',
      defaultTemplateId: 'my-bench',
      autoApplyDefault: false,
    });
    assert.equal(def.defaultTemplateId, 'my-bench');
    assert.equal(def.autoApplyDefault, false);

    // 4. Community gallery add, refresh (with failure retention), clone, and remove.
    await assert.rejects(
      admin.call('layout.template.market', { action: 'add', url: 'http://example.invalid/layouts.json' }),
      e => e.error.kind === 'invalid',
    );
    const added = await admin.call('layout.template.market', { action: 'add', url: galleryUrl });
    assert.equal(added.markets.length, 1);
    assert.equal(added.markets[0].title, 'YuLab Rho workspace layouts');
    assert.ok(added.markets[0].templates.some(t => t.id === 'bioinfo-exploration'));

    const clonedMarket = await admin.call('layout.template.manage', {
      action: 'clone',
      sourceId: `market:${added.markets[0].id}:bioinfo-exploration`,
      newId: 'lab-bioinfo',
    });
    assert.equal(clonedMarket.template.id, 'lab-bioinfo');

    galleryOk = false;
    const failedRefresh = await admin.call('layout.template.market', {
      action: 'refresh',
      id: added.markets[0].id,
      expectedRevision: added.markets[0].revision,
    });
    assert.ok(failedRefresh.markets[0].error);
    assert.ok(failedRefresh.markets[0].templates.length >= 4, 'failed refresh must keep last valid layouts');

    // 5. Permissions: Agent can list/save/clone/export, never delete/setDefault/manage markets.
    const conn = await service.agentConnection(project.id, 'layout-agent', path.join(root, 'agent.json'));
    const agent = new CheckedClient(conn);
    const agentList = await agent.call('layout.template.list', {});
    assert.ok(agentList.templates.some(t => t.id === 'my-bench'));
    const agentClone = await agent.call('layout.template.manage', {
      action: 'clone',
      sourceId: 'notebook-plots',
      newId: 'agent-proposed',
      name: 'Agent Exploration',
    });
    assert.equal(agentClone.template.id, 'agent-proposed');
    await assert.rejects(
      agent.call('layout.template.manage', { action: 'delete', id: 'agent-proposed' }),
      e => e.error.kind === 'scope',
    );
    await assert.rejects(
      agent.call('layout.template.manage', { action: 'setDefault', defaultTemplateId: 'agent-proposed' }),
      e => e.error.kind === 'scope',
    );
    await assert.rejects(
      agent.call('layout.template.market', { action: 'add', url: galleryUrl }),
      e => e.error.kind === 'unauthorized',
    );

    // Paired browser can list, never mutate.
    const pairing = await service.browser.createPairing();
    const pairResp = await fetch(service.url + '/api/browser/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: service.url },
      body: JSON.stringify({ code: pairing.code }),
    });
    const { value: grant } = await pairResp.json();
    const paired = new BrowserClient({ url: service.url, ...grant });
    assert.ok((await paired.call('layout.template.list', {})).templates.length >= 5);
    await assert.rejects(
      paired.call('layout.template.manage', { action: 'clone', sourceId: 'workbench' }),
      e => e.error.kind === 'unauthorized',
    );

    // 6. CLI `rho layout` flow.
    const connFile = path.join(stateDir, 'connection.json');
    const cliList = await runRho(['layout', 'list', '--connection', connFile]);
    assert.equal(cliList.code, 0, cliList.stderr);
    assert.equal(JSON.parse(cliList.stdout).defaultTemplateId, 'my-bench');

    const exportDir = path.join(root, 'exported-pack');
    const cliExport = await runRho(['layout', 'export', 'my-bench', '--dir', exportDir, '--connection', connFile]);
    assert.equal(cliExport.code, 0, cliExport.stderr);
    assert.match(await fs.readFile(path.join(exportDir, 'layout.json'), 'utf8'), /"id": "my-bench"/);
    assert.match(await fs.readFile(path.join(exportDir, 'RECIPE.md'), 'utf8'), /# My Custom Bench/);

    const cliImport = await runRho(['layout', 'import', path.join(exportDir, 'layout.json'), '--as', 'cli-imported', '--connection', connFile]);
    assert.equal(cliImport.code, 0, cliImport.stderr);
    assert.equal(JSON.parse(cliImport.stdout).template.id, 'cli-imported');

    const cliDelete = await runRho(['layout', 'delete', 'my-bench', '--connection', connFile]);
    assert.equal(cliDelete.code, 0, cliDelete.stderr);
    // Deleting the active default automatically resets defaultTemplateId back to `workbench`.
    assert.equal(JSON.parse(cliDelete.stdout).defaultTemplateId, 'workbench');

    // 7. Persistence survives service restart.
    await service.close();
    service = await new RhoService({ root, stateDir, example: false, coreBinary: '/missing', rscript: '/missing' }).start();
    const afterAdmin = new CheckedClient({ url: service.url, token: service.adminToken });
    const afterList = await afterAdmin.call('layout.template.list', {});
    assert.equal(afterList.defaultTemplateId, 'workbench');
    assert.equal(afterList.autoApplyDefault, false);
    assert.ok(afterList.templates.some(t => t.id === 'cli-imported'));
    assert.ok(!afterList.templates.some(t => t.id === 'my-bench'));
    assert.equal(afterList.markets.length, 1);
  } finally {
    await service.close();
    await new Promise(resolve => galleryServer.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Studio auto-opens the default workbench for fresh projects and supports switching, saving, sharing, and importing layouts in Chrome', { timeout: 65000 }, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-layout-chrome-')));
  const stateDir = path.join(root, 'state');
  const galleryBytes = await fs.readFile(layoutsGalleryPath);
  const galleryServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(galleryBytes);
  });
  await new Promise(resolve => galleryServer.listen(0, '127.0.0.1', resolve));
  const galleryUrl = `http://127.0.0.1:${galleryServer.address().port}/layouts.json`;

  const service = new RhoService({ root, stateDir, example: false, coreBinary: '/missing', rscript: '/missing' });
  let browser;
  try {
    try { ({ browser } = await launchCaptureBrowser('auto')); }
    catch { return t.skip('No local Chromium/Chrome binary available'); }
    await service.start();
    const admin = new CheckedClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: 'first-study' });
    await fs.writeFile(path.join(project.root, 'analysis.R'), 'x <- 1:5\nmean(x)\n');

    const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce', viewport: { width: 1440, height: 860 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    // 1. Land on fresh project Overview -> click "Open Workspace" -> default Data Workbench opens automatically.
    await page.goto(`${service.url}/#project=${encodeURIComponent(project.id)}`);
    await page.getByRole('button', { name: 'Open Workspace', exact: true }).click();
    await expect(page.locator('.shell-tab', { hasText: 'Files' }).first()).toBeVisible();
    await expect(page.locator('.shell-tab', { hasText: 'Notebook' }).first()).toBeVisible();
    await expect(page.locator('.shell-tab', { hasText: 'Variables' }).first()).toBeVisible();
    await expect(page.locator('.shell-tab', { hasText: 'Plots' }).first()).toBeVisible();

    // Confirm zero R/Python sessions were auto-started.
    const kernelRead = await admin.call('kernel.read', { projectId: project.id, limit: 1 });
    assert.equal(kernelRead.sessions.length, 0);

    // 2. Switch layout from Studio topbar Layout menu -> verify 1-click Undo restores 4 panes.
    await page.getByRole('button', { name: 'Studio layout', exact: true }).click();
    await page.locator('.studio-tpl-quick-item', { hasText: 'Files & Commands' }).click();
    await expect(page.locator('.shell-tab', { hasText: 'Commands' }).first()).toBeVisible();
    await expect(page.locator('.notice-bar')).toContainText('Applied layout');
    await page.locator('.notice-bar').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.locator('.shell-tab', { hasText: 'Plots' }).first()).toBeVisible();

    // 3. Create a New workspace -> visual Starter Picker renders -> pick "Agent Co-work" -> Agent panel opens.
    await page.getByText('Views', { exact: true }).first().click();
    await page.locator('.topbar-open-pop').getByRole('button', { name: /New workspace/ }).click();
    await expect(page.getByText('Start with a workspace layout', { exact: true })).toBeVisible();
    await page.locator('.starter-card', { hasText: 'Agent Co-work' }).click();
    await expect(page.getByRole('complementary', { name: /Agent/i })).toBeVisible();

    // 4. Open Layout Gallery -> Save current -> Share -> Community gallery -> Apply.
    await page.getByRole('button', { name: 'Studio layout', exact: true }).click();
    await page.getByRole('menuitem', { name: /Manage, import & share/ }).click();
    const dialog = page.locator('dialog.layout-gallery-dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByRole('tab', { name: /Save current/ }).click();
    await dialog.locator('input[placeholder*="RNA-seq"]').fill('My Team Bench');
    await dialog.getByRole('tab', { name: /Community/ }).click();
    await dialog.getByRole('tab', { name: /Save current/ }).click();
    await expect(dialog.locator('input[placeholder*="RNA-seq"]')).toHaveValue('My Team Bench');
    if (process.env.RHO_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.RHO_SCREENSHOT_DIR, 'layout-save.png') });
    await dialog.getByRole('button', { name: 'Save to library', exact: true }).click();
    await expect(dialog.locator('.gallery-card', { hasText: 'My Team Bench' })).toBeVisible();

    // Share view shows RECIPE.md and Agent prompt.
    await dialog.locator('.gallery-card', { hasText: 'My Team Bench' }).getByRole('button', { name: /Share/ }).click();
    await expect(dialog.locator('.layout-share-code').first()).toContainText('# My Team Bench');
    await dialog.getByRole('button', { name: /Back to layouts/ }).click();

    // Community gallery add + apply.
    await dialog.getByRole('tab', { name: /Community/ }).click();
    await dialog.getByLabel('Community layout gallery URL').fill(galleryUrl);
    await dialog.getByRole('button', { name: /Add gallery/ }).click();
    const bioCard = dialog.locator('.gallery-card', { hasText: 'Bioinformatics Exploration' });
    await expect(bioCard).toBeVisible();
    await bioCard.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('.shell-tab', { hasText: 'Data flow' }).first()).toBeVisible();

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await service.close({ stopSessions: true });
    await new Promise(resolve => galleryServer.close(resolve));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
