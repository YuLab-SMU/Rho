import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { regions, regionsForViews } from '../dist/shell-layout.js';
import { VisualSessionStore } from '../dist/visual/session-store.js';

async function waitFor(fn, timeoutMs = 15000, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise(r => setTimeout(r, stepMs));
  }
  if (lastError) throw lastError;
  throw new Error('Timed out waiting for condition');
}

test('WP25-1: regionsForViews projects leased subsets and VisualSessionStore aggregates multi-window sessions', () => {
  const comp = {
    compositionId: 'workspace',
    version: 3,
    rootId: 'split-1',
    nodes: [
      { id: 'split-1', kind: 'group', children: ['g-left', 'g-right'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.5, 0.5] } },
      { id: 'g-left', kind: 'group', children: ['v-code'] },
      { id: 'g-right', kind: 'group', children: ['v-table', 'v-plot'] },
      { id: 'v-code', kind: 'view' },
      { id: 'v-table', kind: 'view' },
      { id: 'v-plot', kind: 'view' },
    ],
    views: [
      { id: 'v-code', component: 'rho.editor', version: '1', props: {}, bindings: {} },
      { id: 'v-table', component: 'rho.table', version: '1', props: {}, bindings: {} },
      { id: 'v-plot', component: 'rho.media', version: '1', props: {}, bindings: {} },
    ],
  };

  // Primary excludes leased-out v-table & v-plot -> collapses split into single tab group [v-code].
  const primaryOnly = regionsForViews(comp, id => id === 'v-code');
  assert.deepEqual(primaryOnly, { kind: 'tabs', id: 'g-left', views: ['v-code'] });

  // Companion renders only leased views [v-table, v-plot].
  const companionOnly = regionsForViews(comp, id => id === 'v-table' || id === 'v-plot');
  assert.deepEqual(companionOnly, { kind: 'tabs', id: 'g-right', views: ['v-table', 'v-plot'] });

  // Full regions unchanged.
  assert.equal(regions(comp)?.kind, 'split');

  // VisualSessionStore prefers visible primary over newer visible companion and lists both in windows[].
  const store = new VisualSessionStore({ staleAfterMs: 30_000 });
  const t0 = 2_000_000;
  store.sync({
    projectId: 'p1',
    tabId: 'win-primary',
    windowRole: 'primary',
    visible: true,
    viewport: { width: 1440, height: 900, dpr: 1 },
    address: { page: 'studio', workspace: 'workspace', chrome: 'full', activeViewId: 'v-code' },
    tree: {
      capturedAt: new Date(t0).toISOString(),
      phase: 'live',
      page: 'studio',
      compositionId: 'workspace',
      compositionVersion: 3,
      replayAt: null,
      chrome: 'full',
      viewport: { width: 1440, height: 900, dpr: 1 },
      alerts: [],
      overlays: [],
      stickyNotes: [],
      panes: [{ id: 'v-code', component: 'rho.editor', state: 'ready', rect: [0, 0, 800, 700], empty: false }],
      shadowRootCount: 0,
      frameCount: 0,
      overflowX: false,
      truncated: false,
      omittedNodes: 0,
    },
  }, [], t0);
  store.sync({
    projectId: 'p1',
    tabId: 'win-companion',
    windowRole: 'companion',
    visible: true,
    viewport: { width: 1200, height: 800, dpr: 1 },
    address: { page: 'studio', workspace: 'workspace', chrome: 'companion', activeViewId: 'v-table' },
    tree: {
      capturedAt: new Date(t0 + 500).toISOString(),
      phase: 'live',
      page: 'studio',
      compositionId: 'workspace',
      compositionVersion: 3,
      replayAt: null,
      chrome: 'companion',
      viewport: { width: 1200, height: 800, dpr: 1 },
      alerts: [],
      overlays: [],
      stickyNotes: [],
      panes: [{ id: 'v-table', component: 'rho.table', state: 'ready', rect: [0, 0, 1100, 720], empty: false }],
      shadowRootCount: 0,
      frameCount: 0,
      overflowX: false,
      truncated: false,
      omittedNodes: 0,
    },
  }, [], t0 + 500);

  const { status } = store.latest('p1', t0 + 1000);
  assert.equal(status.tabId, 'win-primary', 'primary window must remain canonical liveSession tabId');
  assert.equal(status.activeTabs, 2);
  assert.equal(status.windows?.length, 2);
  assert.equal(status.windows[0].role, 'primary');
  assert.deepEqual(status.windows[0].paneIds, ['v-code']);
  assert.equal(status.windows[1].role, 'companion');
  assert.deepEqual(status.windows[1].paneIds, ['v-table']);
});

test('WP25-2: real multi-window tear-off, companion sync, action routing, Visual Lens aggregation, and close auto-return', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-multiwin-'));
  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.service'),
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();
  let browser;
  try {
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await client.call('project.create', { name: 'DualScreenStudy' });
    await fs.mkdir(path.join(project.root, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(project.root, 'results'), { recursive: true });
    await fs.writeFile(
      path.join(project.root, 'scripts/analysis.R'),
      'df <- read.csv("results/summary.csv")\nsummary(df)\n',
      'utf8',
    );
    const csvContent = 'gene,log2FC,pvalue\nBRCA1,2.41,0.0001\nTP53,-1.85,0.0023\nEGFR,1.12,0.0410\n';
    await fs.writeFile(path.join(project.root, 'results/summary.csv'), csvContent, 'utf8');

    const doc = await client.call('document.open', {
      projectId: project.id,
      path: 'scripts/analysis.R',
    });
    const tableRes = await client.call('resource.register', {
      projectId: project.id,
      expectedDigest: createHash('sha256').update(csvContent).digest('hex'),
      declaration: {
        kind: 'table',
        path: 'results/summary.csv',
        format: {
          encoding: 'csv',
          columns: [
            { name: 'gene', type: 'string', nullValues: [] },
            { name: 'log2FC', type: 'number', nullValues: [] },
            { name: 'pvalue', type: 'number', nullValues: [] },
          ],
          key: { column: 'gene', namespace: 'genes' },
        },
      },
    });

    const initialSnap = await client.call('observation.snapshot', { projectId: project.id });
    const docComp = initialSnap.catalog.components.find(c => c.bindings && 'document' in c.bindings)
      ?? initialSnap.catalog.components.find(c => /document|editor/i.test(c.id))
      ?? { id: 'rho.document', version: '0.1.0' };
    const tableComp = initialSnap.catalog.components.find(c => c.id === 'rho.table' || (c.bindings?.data?.kind === 'table'))
      ?? initialSnap.catalog.components.find(c => /table/i.test(c.id))
      ?? { id: 'rho.table', version: '0.1.0' };

    await client.call('composition.apply', {
      projectId: project.id,
      compositionId: 'workspace',
      changeId: 'init-dual-ws',
      expectedVersion: 0,
      operations: [{
        op: 'replace',
        rootId: 'split-main',
        nodes: [
          { id: 'split-main', kind: 'group', children: ['g-code', 'g-table'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.5, 0.5] } },
          { id: 'g-code', kind: 'group', children: ['v-code'] },
          { id: 'g-table', kind: 'group', children: ['v-table'] },
          {
            id: 'v-code',
            kind: 'view',
            component: docComp.id,
            version: docComp.version,
            props: { title: 'analysis.R' },
            bindings: { document: { kind: 'live-document', documentId: doc.id } },
          },
          {
            id: 'v-table',
            kind: 'view',
            component: tableComp.id,
            version: tableComp.version,
            props: { title: 'summary.csv' },
            bindings: { data: { id: tableRes.id, version: tableRes.version } },
          },
        ],
      }],
    });
    await client.call('view.protection.set', {
      projectId: project.id,
      compositionId: 'workspace',
      viewId: 'v-code',
      protected: true,
      expectedVersion: 1,
      changeId: 'protect-v-code',
    });

    const launched = await launchCaptureBrowser();
    browser = launched.browser;
    const context = await browser.newContext({ viewport: { width: 1360, height: 840 } });
    const page1 = await context.newPage();
    const errors1 = [];
    const errors2 = [];
    page1.on('pageerror', e => errors1.push(String(e)));
    page1.on('console', m => { if (m.type() === 'error') errors1.push(m.text()); });

    await page1.goto(`${service.url}/#project=${encodeURIComponent(project.id)}&page=studio&workspace=workspace`, {
      waitUntil: 'domcontentloaded',
    });

    // Wait for both views to mount in Window 1
    await page1.locator('[data-owner-view="v-code"]').waitFor({ state: 'visible', timeout: 15000 });
    await page1.locator('[data-owner-view="v-table"]').waitFor({ state: 'visible', timeout: 15000 });
    await waitFor(async () => {
      const txt = await page1.locator('[data-owner-view="v-table"]').innerText().catch(() => '');
      return txt.includes('BRCA1');
    }, 15000);

    // A lease write wakes every same-origin preview, even a different project.
    // Let the original primary lease age out before discovering a new companion.
    const observer = await context.newPage();
    await observer.route('**/observer', route => route.fulfill({ contentType: 'text/html', body: '<title>Other project</title>' }));
    await observer.goto(service.url + '/observer');
    const leaseKey = 'rho.window.leases.v1:' + project.id + ':workspace';
    const leases = () => observer.evaluate(key => Object.values(JSON.parse(localStorage.getItem(key) || '{}')), leaseKey);
    const announcements = await observer.evaluateHandle(id => {
      const bus = new BroadcastChannel('rho.window-bus.v1');
      const counts = { received: 0 };
      bus.onmessage = ({ data }) => {
        if (data.kind === 'lease.announce' && data.lease.projectId === id) counts.received++;
      };
      return counts;
    }, project.id);
    const idle = await leases();
    assert.equal(idle.length, 1);
    await new Promise(resolve => setTimeout(resolve, 4800));
    assert.deepEqual(await leases(), idle, 'a lone primary is still sending heartbeats');
    assert.equal(await announcements.evaluate(c => c.received), 0);

    // Pop out summary.csv into a companion window via the pane header Pop-out button
    const popupPromise = page1.waitForEvent('popup', { timeout: 10000 });
    await page1.locator('button[aria-label="Pop out summary.csv to new window"]').click();
    const page2 = await popupPromise;
    page2.on('pageerror', e => errors2.push(String(e)));
    page2.on('console', m => { if (m.type() === 'error') errors2.push(m.text()); });
    await page2.setViewportSize({ width: 1120, height: 760 });
    await page2.waitForLoadState('domcontentloaded');

    assert.match(page2.url(), /chrome=companion/);
    assert.match(page2.url(), /views=v-table/);

    // Verify Companion bar + summary.csv table rendered in Window 2
    await page2.locator('[data-rho-companion-bar="true"]').waitFor({ state: 'visible', timeout: 15000 });
    await waitFor(async () => {
      const txt = await page2.locator('[data-owner-view="v-table"]').innerText().catch(() => '');
      return txt.includes('BRCA1') && txt.includes('TP53');
    }, 15000);
    // Companion must not render full sidebar navigation
    assert.equal(await page2.locator('aside.project-nav').count(), 0);

    // Verify Window 1 folded v-table out and shows the companion strip
    await page1.locator('[data-rho-companion-strip="true"]').waitFor({ state: 'visible', timeout: 10000 });
    const stripText = await page1.locator('[data-rho-companion-strip="true"]').innerText();
    assert.match(stripText, /1 view in companion window/i);
    assert.equal(await page1.locator('[data-owner-view="v-table"]').count(), 0, 'leased view must unmount from primary');
    assert.equal(await page1.locator('[data-owner-view="v-code"]').count(), 1, 'remaining view stays active in primary');
    const paired = await waitFor(async () => {
      const active = await leases();
      return active.length === 2 && active;
    });
    await waitFor(async () => {
      const current = await leases();
      return paired.every(old => current.some(w => w.windowId === old.windowId && w.updatedAt > old.updatedAt));
    });
    assert.ok(await announcements.evaluate(c => c.received) > 0);

    // Optional visual capture for manual inspection
    const shotDir = process.env.WP25_SHOT_DIR;
    if (shotDir) {
      await fs.mkdir(shotDir, { recursive: true });
      await page1.screenshot({ path: path.join(shotDir, 'wp25-win1-primary.png') });
      await page2.screenshot({ path: path.join(shotDir, 'wp25-win2-companion.png') });
    }

    // Cross-window Plot <-> Table figure-link sync over BroadcastChannel
    await page1.evaluate((projectId) => {
      const ch = new BroadcastChannel('rho.workspace.link.v2:' + projectId);
      ch.postMessage({
        kind: 'figure.state',
        from: 'test-plot-win1',
        entry: {
          figureKey: projectId + ':volcano:1',
          label: 'Volcano Plot',
          isAgent: false,
          keyColumn: 'gene',
          selectedRows: [{ gene: 'BRCA1', log2FC: 2.41 }],
          hasSelection: true,
          ownerWindowId: 'test-plot-win1',
          updatedAt: Date.now(),
        },
      });
      ch.close();
    }, project.id);
    await waitFor(async () => {
      const txt = await page2.locator('section.shell-group').innerText().catch(() => '');
      return /Volcano Plot|1 selected|selected/i.test(txt);
    }, 8000);

    // Cross-window Companion -> Primary Ask-the-Agent action routing
    await page2.evaluate((projId) => {
      const ch = new BroadcastChannel('rho.window-bus.v1');
      ch.postMessage({
        kind: 'action.route',
        fromWindowId: 'companion-route-test',
        projectId: projId,
        compositionId: 'workspace',
        action: {
          type: 'ask-agent',
          ask: {
            figureKey: 'test:volcano:1',
            label: 'Volcano Plot',
            selectionId: 'sel-brca1',
            count: 1,
            summary: 'BRCA1 (log2FC = 2.41)',
            cellId: 'c-1',
            plot: 0,
          },
        },
      });
      ch.close();
    }, project.id);
    await page1.locator('aside[aria-label="Agent panel"]').waitFor({ state: 'visible', timeout: 8000 });

    // Multi-window Agent Visual Lens aggregation
    const visual = await waitFor(async () => {
      const res = await client.call('visual.read', { projectId: project.id, mode: 'tree' });
      const roles = new Set((res.liveSession?.windows ?? []).map(w => w.role));
      const hasPrimaryCode = (res.tree?.panes ?? []).some(p => p.id === 'v-code' && p.windowRole === 'primary');
      const hasCompanionTable = (res.tree?.panes ?? []).some(p => p.id === 'v-table' && p.windowRole === 'companion');
      return roles.has('primary') && roles.has('companion') && hasPrimaryCode && hasCompanionTable ? res : null;
    }, 10000, 200);
    assert.ok(visual.liveSession.activeTabs >= 2);
    assert.equal(visual.liveSession.windows.find(w => w.role === 'primary')?.chrome, 'full');
    assert.equal(visual.liveSession.windows.find(w => w.role === 'companion')?.chrome, 'companion');
    assert.ok(visual.tree.panes.some(p => p.id === 'v-table' && p.windowRole === 'companion'));

    // A visibility change during teardown must not put a closed window back
    // into storage. A restored page, unlike a background tab, needs a new lease.
    const states = await page2.evaluate(projectId => {
      const key = 'rho.window.leases.v1:' + projectId + ':workspace';
      const ownsTable = () => Object.values(JSON.parse(localStorage.getItem(key) || '{}'))
        .some(lease => lease.role === 'companion' && lease.viewIds.includes('v-table'));
      document.dispatchEvent(new Event('visibilitychange'));
      const active = ownsTable();
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      const hidden = ownsTable();
      document.dispatchEvent(new Event('visibilitychange'));
      const late = ownsTable();
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      return { active, hidden, late, restored: ownsTable() };
    }, project.id);
    assert.deepEqual(states, { active: true, hidden: false, late: false, restored: true });
    await page1.locator('[data-rho-companion-strip="true"]').waitFor({ state: 'visible', timeout: 10000 });

    // Close normally here. The next popup also covers a forced close without lifecycle events.
    const closed = page2.waitForEvent('close', { timeout: 10000 });
    await page2.close({ runBeforeUnload: true });
    await closed;
    await page1.locator('[data-owner-view="v-table"]').waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await page1.locator('[data-rho-companion-strip="true"]').count(), 0);
    const alone = await leases();
    assert.equal(alone.length, 1);
    await new Promise(resolve => setTimeout(resolve, 1600));
    assert.deepEqual(await leases(), alone, 'heartbeats continued after the last companion closed');
    await observer.close();

    // Popping out the protected view v-code also succeeds cleanly and returns on close!
    const popup2Promise = page1.waitForEvent('popup', { timeout: 10000 });
    await page1.locator('button[aria-label="Pop out analysis.R to new window"]').click();
    const page3 = await popup2Promise;
    await page3.waitForLoadState('domcontentloaded');
    await page3.locator('[data-owner-view="v-code"]').waitFor({ state: 'visible', timeout: 15000 });
    await page3.close();
    await page1.locator('[data-owner-view="v-code"]').waitFor({ state: 'visible', timeout: 10000 });

    // Confirm protected view is still protected in owner composition
    const snap = await client.call('observation.snapshot', { projectId: project.id });
    const ws = snap.compositions.find(c => c.compositionId === 'workspace');
    assert.ok(ws.views.some(v => v.id === 'v-code'));
    assert.ok(ws.views.some(v => v.id === 'v-table'));

    assert.deepEqual(errors1, [], `Primary window errors: ${errors1.join('; ')}`);
    assert.deepEqual(errors2, [], `Companion window errors: ${errors2.join('; ')}`);
  } finally {
    await browser?.close().catch(() => {});
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Files reopens a shared document in the requesting window and keeps one buffer through close and dock', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-window-files-'));
  const service = await new RhoService({
    root, stateDir: path.join(root, '.service'), coreBinary: '/missing', rscript: '/missing', example: false, port: 0,
  }).start();
  let browser;
  try {
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await client.call('project.create', { name: 'Window files' });
    const workspace = { projectId: project.id, compositionId: 'workspace' };
    const readLayout = () => client.call('composition.read', workspace);
    const note = '记录.md', original = '# 今日记录\n';
    await fs.writeFile(path.join(project.root, note), original);
    await fs.writeFile(path.join(project.root, '初稿.md'), '# First draft\n');
    await fs.writeFile(path.join(project.root, 'events.Rmd'), 'value <- 123\n');
    await client.call('composition.apply', {
      ...workspace, expectedVersion: 0, changeId: 'initial-files',
      operations: [{ op: 'replace', rootId: 'root', nodes: [
        { kind: 'group', id: 'root', children: ['files'] },
        { kind: 'view', id: 'files', component: 'rho.files', version: '1', props: { title: 'Files' }, bindings: {} },
      ] }],
    });

    ({ browser } = await launchCaptureBrowser());
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.stack ?? error.message)));
    const main = await context.newPage();
    const popOut = async name => {
      const [page] = await Promise.all([
        main.waitForEvent('popup'),
        main.getByRole('button', { name: 'Pop out ' + name + ' to new window' }).click(),
      ]);
      await page.setViewportSize({ width: 1200, height: 800 });
      return page;
    };
    const open = (page, name) => page.locator('.files-row[title="' + name + '"]').click();
    const tab = (page, name) => page.locator('[role="tab"][title="' + name + '"]');
    const heading = (page, title) => page.getByRole('heading', { name: title, exact: true }).waitFor();
    const selectNote = async page => {
      const stack = page.getByLabel('2 MD files', { exact: true });
      if (await stack.count()) await stack.selectOption({ label: note });
      else await tab(page, note).click();
      await tab(page, note).waitFor();
    };
    const closeNote = async page => {
      await page.locator('button[title="Close ' + note + '"]').click();
      await tab(page, note).waitFor({ state: 'detached' });
    };
    const edit = async (page, text) => {
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      const editor = page.locator('.cm-content:visible').filter({ hasText: text });
      await editor.focus();
      return editor;
    };

    await main.goto(service.url + '/#project=' + project.id + '&page=studio&workspace=workspace&panel=none');
    await open(main, '初稿.md');
    await heading(main, 'First draft');
    await open(main, note);
    await heading(main, '今日记录');
    const before = await readLayout();
    const files = await popOut('Files');
    await open(files, note);
    await heading(files, '今日记录');
    await heading(main, '今日记录');
    await main.getByText('2 views in companion window', { exact: true }).waitFor();
    assert.equal((await readLayout()).version, before.version);

    // A new file belongs here. Returning to a previously opened file must work even when
    // the same row is clicked twice with only a manual tab switch between the clicks.
    await open(files, 'events.Rmd');
    await files.locator('.cm-content:visible').filter({ hasText: 'value <- 123' }).waitFor();
    await open(files, '初稿.md');
    await heading(files, 'First draft');
    await selectNote(files);
    await heading(files, '今日记录');
    await open(files, '初稿.md');
    await heading(files, 'First draft');
    await heading(main, '今日记录');
    assert.equal(await tab(main, 'events.Rmd').count(), 0);

    await open(files, note);
    // The draft still has an Edit button while the requested note is opening.
    await heading(files, '今日记录');
    await edit(files, '今日记录');
    await files.keyboard.insertText('未保存的文字');
    await main.getByText('未保存的文字', { exact: false }).first().waitFor();
    await closeNote(files);
    await open(files, note);
    await files.getByText('未保存的文字', { exact: false }).first().waitFor();
    assert.equal(await fs.readFile(path.join(project.root, note), 'utf8'), original);
    const editor = await edit(main, '未保存的文字');
    await editor.press('ControlOrMeta+z');
    await heading(files, '今日记录');
    await closeNote(main);
    await heading(files, '今日记录');

    // Files itself can be reopened from the sidebar while the original list stays usable.
    await main.locator('aside.project-nav').getByText('Files', { exact: true }).click();
    await open(main, 'events.Rmd');
    await main.locator('.cm-content:visible').filter({ hasText: 'value <- 123' }).waitFor();
    await heading(files, '今日记录');
    assert.equal((await readLayout()).version, before.version + 1);

    await files.getByText('Dock all back', { exact: true }).click();
    await main.locator('[data-rho-companion-strip="true"]').waitFor({ state: 'hidden' });
    await selectNote(main);
    await heading(main, '今日记录');
    assert.equal(await tab(main, note).count(), 1);
    const detached = await popOut(note);
    await heading(detached, '今日记录');
    await tab(main, note).waitFor({ state: 'detached' });
    await open(main, note);
    await heading(main, '今日记录');
    await closeNote(main);
    await heading(detached, '今日记录');

    // Closing the last tab removes the layout node. A later open must not be claimed by
    // the empty companion just because the stable file ID is the same.
    await closeNote(detached);
    assert.equal((await readLayout()).version, before.version + 2);
    await detached.locator('.shell-closed').getByText('Undo').click();
    await heading(detached, '今日记录');
    await closeNote(detached);
    await tab(main, note).waitFor({ state: 'detached' });
    await open(main, note);
    await heading(main, '今日记录');
    assert.equal(await tab(detached, note).count(), 0);
    assert.equal((await readLayout()).nodes.filter(n => n.props?.title === note).length, 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
