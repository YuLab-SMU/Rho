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

async function withTable(t, run) {
  let browser;
  try { ({ browser } = await launchCaptureBrowser('auto')); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-grid-')));
  const service = new RhoService({ root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing', rscript: '/missing' });
  try {
    const csv = 'id,category,value,stage\n' + Array.from({ length: 110 }, (_, i) =>
      ['row-' + i, 'group-' + i % 4, 109 - i, 'stage-' + i % 3].join(',')).join('\n');
    await fs.mkdir(path.join(root, 'Sample'));
    await fs.writeFile(path.join(root, 'Sample/input.csv'), csv);
    await service.start();
    const client = new CheckedClient({ url: service.url, token: service.adminToken });
    const { id: projectId } = await client.call('project.open', { path: 'Sample' });
    const { id, version } = await client.call('resource.register', {
      projectId, expectedDigest: createHash('sha256').update(csv).digest('hex'),
      declaration: { kind: 'table', path: 'input.csv', format: {
        encoding: 'csv', columns: ['id', 'category', 'value', 'stage'].map(name => ({ name, type: name === 'value' ? 'number' : 'string', nullValues: [] })),
        key: { column: 'id', namespace: 'sample' },
      } },
    });
    const { catalog } = await client.call('observation.snapshot', { projectId });
    await client.call('composition.apply', {
      projectId, compositionId: 'workspace', changeId: 'open', expectedVersion: 0,
      operations: [{ op: 'replace', rootId: 'group', nodes: [
        { id: 'group', kind: 'group', children: ['table'] },
        { kind: 'view', id: 'table', component: 'rho.table', version: catalog.components.find(c => c.id === 'rho.table').version,
          props: { title: 'input.csv' }, bindings: { data: { id, version } } },
      ] }],
    });
    const ctx = await browser.newContext({ viewport: { width: 1040, height: 738 }, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const url = service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none';
    await run({ service, client, projectId, id, version, ctx, page, url });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('a paused Studio table keeps its rows through heartbeats and paints the latest notes on return', t =>
  withTable(t, async ({ service, client, projectId, id, version, ctx, page, url }) => {
    let title = 'First inspection';
    await page.route('**/api/v2/agent.sessions.list', route => route.fulfill({ json: { ok: true, value: {
      sessions: [{ id: 'x-sample', sessionId: 'sample', producer: 'workbuddy', title, state: 'completed',
        lastAt: '2025-01-01T00:00:00Z', observedAt: new Date().toISOString(), turns: 1, omittedTurns: 0, sourceCursor: 1 }],
      omitted: 0,
    } } }));
    // Check timers themselves. A callback that wakes up only to check
    // document.hidden would also look idle in a network-only assertion.
    await page.addInitScript(() => {
      const start = window.setInterval, stop = window.clearInterval;
      const intervals = new Map();
      window.setInterval = (fn, ms, ...args) => {
        if (ms === 3000) window.pollSessions = fn;
        const id = start(fn, ms, ...args);
        if ([700, 1000, 3000, 15000].includes(ms)) intervals.set(id, ms);
        return id;
      };
      window.clearInterval = id => { intervals.delete(id); stop(id); };
      window.studioIntervals = () => [...intervals.values()].sort((a, b) => a - b);
    });
    const peer = await ctx.newPage();
    await peer.route('**/writer', route => route.fulfill({ contentType: 'text/html', body: '<title>Other window</title>' }));
    await peer.goto(service.url + '/writer');
    await page.goto(url);
    const cell = page.getByText('row-1', { exact: true }).first();
    await expect(cell).toBeVisible({ timeout: 15000 });
    const intervals = () => page.evaluate(() => window.studioIntervals());
    // The grid also installs a temporary one-second root attachment check.
    await expect.poll(async () => (await intervals()).filter(ms => ms === 1000).length).toBe(1);
    const visible = await intervals();
    assert.ok(visible.includes(1000) && visible.includes(3000));
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
    // Only observedAt changes on an idle poll. Repainting the grid here left
    // destroyed focus handlers reachable even after garbage collection.
    const changedRows = await page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const rows = [...document.querySelectorAll('.ag-row')];
      for (let i = 0; i < 3; i++) {
        await window.pollSessions();
        await frame(); await frame(); await frame();
      }
      return rows.filter(row => !row.isConnected).length;
    });
    assert.equal(changedRows, 0, 'unchanged session polls replaced table rows');
    title = 'Updated inspection';
    await page.evaluate(() => window.pollSessions());
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
    // Headless Chrome normally keeps painting both tabs. Hold frames as a hidden WebView
    // would, without freezing storage events, React effects or the selection channel.
    const frames = await page.evaluateHandle(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
      let id = 0;
      const frames = new Map();
      window.requestAnimationFrame = fn => { frames.set(--id, fn); return id; };
      window.cancelAnimationFrame = key => { if (!frames.delete(key)) cancel(key); };
      window.resumePaint = () => {
        delete document.hidden;
        delete document.visibilityState;
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        document.dispatchEvent(new Event('visibilitychange'));
        for (const fn of frames.values()) request(fn);
        frames.clear();
      };
      return frames;
    });
    const changes = await page.evaluateHandle(() => {
      const grid = document.querySelector('.ag-root-wrapper');
      if (!grid?.querySelector('.ag-row')) throw new Error('No table rows to observe');
      const state = { events: 0, removed: 0 };
      window.addEventListener('storage', () => state.events++);
      new MutationObserver(list => {
        for (const change of list) {
          for (const node of change.removedNodes) if (node.matches?.('.ag-row')) state.removed++;
        }
      }).observe(grid, { subtree: true, childList: true });
      return state;
    });
    await peer.evaluate(async project => {
      for (let i = 1; i <= 12; i++) {
        localStorage.setItem('rho.window.leases.v1:elsewhere:workspace', JSON.stringify({ peer: { updatedAt: i } }));
        localStorage.setItem('rho.workspace.names.v1:' + project, JSON.stringify({ workspace: 'Review ' + i }));
        await new Promise(resolve => setTimeout(resolve, 30));
      }
    }, projectId);
    await expect.poll(() => changes.evaluate(state => state.events)).toBeGreaterThanOrEqual(24);
    assert.deepEqual(await intervals(), [], 'background polling timers are still armed');
    await expect(page.getByText('Review 12', { exact: true }).first()).toBeAttached();
    assert.equal(await changes.evaluate(state => state.removed), 0, 'unrelated shell updates replaced grid content');
    // Confirm each edit reached the shell while painting was suspended. Column
    // updates should reach the grid once, with the final count, on resume.
    let pending;
    for (let i = 1; i <= 4; i++) {
      await client.call('annotation.create', {
        projectId, annotationId: 'col-note-' + i, expectedVersion: 0, changeId: 'add-note-' + i,
        kind: 'note', pinned: true, text: 'Note ' + i,
        anchor: { kind: 'table', resource: { id, version }, path: 'input.csv', target: 'columns', columns: ['category'] },
      });
      await expect(page.getByTitle('Sticky notes on this view')).toHaveText(String(i));
      if (i === 2) pending = await frames.evaluate(queue => queue.size);
    }
    assert.equal(await changes.evaluate(state => state.removed), 0, 'pending column changes replaced rows before a frame');
    assert.ok(await frames.evaluate(queue => queue.size) <= pending, 'each new note queued more paint callbacks');
    await page.evaluate(() => window.resumePaint());
    await expect(cell).toBeVisible();
    assert.deepEqual(await intervals(), visible, 'polling did not resume exactly once');
    await expect(page.getByText('Review 12', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open sticky note on column category' })).toHaveText('4');
  }));

// Count shapes in Chrome's post-GC graph. A minified class name changes between
// builds and total bytes include the code Chrome compiles while the window moves.
// Keep the graph in memory only. It can contain a local service credential.
async function tableHeap(session) {
  await session.send('HeapProfiler.collectGarbage');
  const chunks = [];
  const receive = ({ chunk }) => chunks.push(chunk);
  session.on('HeapProfiler.addHeapSnapshotChunk', receive);
  try { await session.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }); }
  finally { session.off('HeapProfiler.addHeapSnapshotChunk', receive); }
  const { nodes, edges, strings, snapshot: { meta } } = JSON.parse(chunks.join(''));
  const nodeSize = meta.node_fields.length, edgeSize = meta.edge_fields.length;
  const edgeCount = meta.node_fields.indexOf('edge_count'), name = meta.node_fields.indexOf('name');
  const property = meta.edge_types[0].indexOf('property'), object = meta.node_types[0].indexOf('object');
  let active = 0, retired = 0, updates = 0;
  for (let i = 0, edge = 0; i < nodes.length; i += nodeSize) {
    const end = edge + nodes[i + edgeCount] * edgeSize;
    if (nodes[i] !== object) { edge = end; continue; }
    let focus = false, callbacks = false, destroyed, lane = false, eager = false;
    for (; edge < end; edge += edgeSize) {
      if (edges[edge] !== property) continue;
      switch (strings[edges[edge + 1]]) {
        case 'eFocusable': focus = true; break;
        case 'stopPropagationCallbacks': callbacks = true; break;
        case 'destroyed': destroyed = strings[nodes[edges[edge + 2] + name]]; break;
        case 'revertLane': lane = true; break;
        case 'hasEagerState': eager = true; break;
      }
    }
    if (focus && callbacks && destroyed === 'false') active++;
    if (focus && callbacks && destroyed === 'true') retired++;
    if (lane && eager) updates++;
  }
  return { active, retired, updates };
}

test('resizing a live table reuses its header, drains layout updates and preserves manual widths', t =>
  withTable(t, async ({ ctx, page, url }) => {
    await page.goto(url);
    const id = page.locator('.ag-header-cell[col-id="id"]');
    await expect(page.getByText('row-1', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    const grid = await page.locator('.ag-root-wrapper').elementHandle();
    const resize = async width => {
      await page.setViewportSize({ width, height: 720 });
      // Wait for real column layout at each extreme. A skipped resize or a
      // debounce that only handles the final width must not pass this check.
      await page.waitForFunction(narrow => {
        const cell = document.querySelector('.ag-header-cell[col-id="id"]');
        return cell && (narrow ? cell.offsetWidth < 180 : cell.offsetWidth > 180);
      }, width === 380, { timeout: 5000 });
    };
    const roundTrip = async () => { await resize(380); await resize(892); };
    await roundTrip();
    // Stay on the desktop layout too. Crossing the mobile breakpoint can
    // drain a shell queue that would otherwise keep identical view IDs.
    const wide = await id.evaluate(el => el.offsetWidth);
    const desktopRoundTrip = async () => {
      for (const width of [1192, 892]) {
        await page.setViewportSize({ width, height: 720 });
        await page.waitForFunction(({ grow, wide }) => {
          const cell = document.querySelector('.ag-header-cell[col-id="id"]');
          return cell && (grow ? cell.offsetWidth > wide : cell.offsetWidth === wide);
        }, { grow: width > 892, wide }, { timeout: 5000 });
      }
    };
    const settle = () => page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    await desktopRoundTrip();
    await settle();
    const session = await ctx.newCDPSession(page);
    await session.send('HeapProfiler.enable');
    const before = await tableHeap(session);
    const cycles = 12;
    for (let i = 0; i < cycles; i++) await roundTrip();
    for (let i = 0; i < cycles; i++) await desktopRoundTrip();
    await settle();
    const after = await tableHeap(session);
    await session.detach();
    t.diagnostic(JSON.stringify({ before, after }));
    assert.ok(before.active > 0 && before.active === after.active, 'no stable live grid focus handlers');
    assert.ok(after.retired <= before.retired, 'destroyed focus handlers accumulated across resizes');
    assert.ok(after.updates < before.updates + cycles, 'React retained an update per resize cycle');
    assert.ok(await grid.evaluate(el => el.isConnected), 'the original grid was replaced');
    const value = page.locator('.ag-header-cell[col-id="value"]');
    await value.locator('.ag-header-cell-text').click();
    await expect(value.locator('.rho-th-sort')).toHaveText('↑');
    await expect(page.locator('.ag-row[row-index="0"] .ag-cell[col-id="value"]')).toHaveText('0');
    const handle = await id.locator('.ag-header-cell-resize').boundingBox();
    const width = () => id.evaluate(el => el.offsetWidth);
    const automatic = await width();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x - 40, handle.y + handle.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(width).toBeLessThan(automatic - 20);
    const manual = await width();
    await page.setViewportSize({ width: 380, height: 720 });
    await page.waitForFunction(() => document.querySelector('.ag-grid-viewport')?.clientWidth < 400);
    await settle();
    assert.equal(await width(), manual);
  }));

// Width changes render the workspace and can drain both queues. Start a fresh
// table here so only the number of visible rows changes, never the width.
test('height-only resizes do not enqueue the same stage width or short table range', t =>
  withTable(t, async ({ ctx, page, url }) => {
    await page.setViewportSize({ width: 892, height: 720 });
    await page.goto(url);
    await expect(page.getByText('row-1', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    // A delayed initial render or the grid's temporary attachment check can
    // consume the very queue under test. Start after the table has settled.
    await page.waitForTimeout(2500);
    const grid = await page.locator('.ag-root-wrapper').elementHandle();
    const tall = await page.locator('.ag-row').count();
    const roundTrip = async () => {
      for (const height of [500, 720]) {
        await page.setViewportSize({ width: 892, height });
        await page.waitForFunction(({ shrink, tall }) => {
          const count = document.querySelectorAll('.ag-row').length;
          return shrink ? count > 0 && count < tall : count === tall;
        }, { shrink: height < 720, tall }, { timeout: 5000 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      }
    };
    await roundTrip();
    const session = await ctx.newCDPSession(page);
    await session.send('HeapProfiler.enable');
    const before = await tableHeap(session);
    const cycles = 24;
    for (let i = 0; i < cycles; i++) await roundTrip();
    const after = await tableHeap(session);
    await session.detach();
    t.diagnostic(JSON.stringify({ before, after }));
    assert.ok(await grid.evaluate(el => el.isConnected), 'the original grid was replaced');
    assert.ok(before.active > 0 && before.active === after.active, 'no stable live grid focus handlers');
    assert.ok(after.retired <= before.retired, 'destroyed focus handlers accumulated across height changes');
    assert.ok(after.updates < before.updates + cycles, 'React retained unchanged measurements on each resize');
  }));

test('a replaced table filter ignores a late failure and keeps the current rows and column actions', t =>
  withTable(t, async ({ page, url }) => {
    const late = Promise.withResolvers(), current = Promise.withResolvers();
    await page.route('**/api/v2/data.page', async route => {
      const value = route.request().postDataJSON().filter?.value;
      if (value === 'group-1') await current.promise;
      if (value !== 'group-0') return route.continue();
      await late.promise;
      await route.fulfill({ status: 400, json: { ok: false, error: { kind: 'invalid', message: 'Retired query failed' } } });
    });
    await page.goto(url);
    const row = page.locator('.ag-row[row-index="0"] .ag-cell[col-id="id"]').first();
    await expect(row).toContainText('row-0', { timeout: 15000 });
    const apply = async value => {
      await page.locator('.rho-table-filter-wrap > button').click();
      const form = page.locator('.rho-table-filter-pop');
      await form.locator('select').first().selectOption('category');
      await form.locator('input').last().fill(value);
      await form.locator('button[type="submit"]').click();
    };
    // The grid has one read slot. Hold the next page while inspecting the retired failure.
    const requested = value => page.waitForRequest(r => r.url().endsWith('/api/v2/data.page') && r.postDataJSON().filter?.value === value);
    try {
      const pending = requested('group-0');
      await apply('group-0');
      await pending;
      const next = requested('group-1');
      await apply('group-1');
      late.resolve();
      await next;
      await expect(page.locator('.rho-table-alert')).toHaveCount(0);
    } finally {
      late.resolve();
      current.resolve();
    }
    await expect(row).toContainText('row-1');
    await page.locator('.rho-table-cols-wrap > button').click();
    const column = page.locator('.rho-table-col-row').filter({ hasText: 'stage' });
    await column.getByRole('checkbox').uncheck();
    await expect(page.locator('.ag-header-cell[col-id="stage"]')).toHaveCount(0);
    await column.locator('.rho-table-col-jump').click();
    await expect(page.locator('.ag-header-cell[col-id="stage"]')).toBeVisible();
    await expect(page.locator('.rho-table-alert')).toHaveCount(0);
    await expect(row).toContainText('row-1');
    await page.locator('.rho-table-chip-clear').click();
    await expect(row).toContainText('row-0');
  }));

test('narrowing a desktop Studio window across 1023px folds navigation for the table while preserving manual reopen', t =>
  withTable(t, async ({ page, url }) => {
    await page.goto(url);
    const id = page.locator('.ag-header-cell[col-id="id"]');
    await expect(page.getByText('row-1', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.project-rail')).toBeVisible();
    await page.waitForFunction(() => {
      const cell = document.querySelector('.ag-header-cell[col-id="id"]');
      return cell && cell.offsetWidth > 0 && cell.offsetWidth < 180;
    }, { timeout: 5000 });
    // Resizing directly from 1040px to 892px crosses 1023px without crossing 767px.
    await page.setViewportSize({ width: 892, height: 720 });
    await expect(page.locator('.project-rail')).toHaveCount(0);
    await page.waitForFunction(() => {
      const cell = document.querySelector('.ag-header-cell[col-id="id"]');
      return cell && cell.offsetWidth > 180;
    }, { timeout: 5000 });
    // A manual reopen stays open across width tweaks inside 768–1023px.
    await page.locator('.topbar button[aria-expanded]').first().click();
    await expect(page.locator('.project-rail')).toBeVisible();
    await page.setViewportSize({ width: 960, height: 720 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('.project-rail')).toBeVisible();
    // Returning to Overview inside 768–1023px keeps navigation visible.
    await page.locator('.topbar button[aria-expanded]').first().click();
    await expect(page.locator('.project-rail')).toHaveCount(0);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(page.locator('.project-rail')).toBeVisible();
  }));
