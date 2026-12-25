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

test('a paused Studio table keeps its rows through heartbeats and paints the latest notes on return', async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser('auto')); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-grid-')));
  const service = new RhoService({ root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing', rscript: '/missing' });
  try {
    const csv = 'id,category\n' + Array.from({ length: 110 }, (_, i) => 'row-' + i + ',group-' + i % 4).join('\n');
    await fs.mkdir(path.join(root, 'Sample'));
    await fs.writeFile(path.join(root, 'Sample/input.csv'), csv);
    await service.start();
    const client = new CheckedClient({ url: service.url, token: service.adminToken });
    const { id: projectId } = await client.call('project.open', { path: 'Sample' });
    const { id, version } = await client.call('resource.register', {
      projectId, expectedDigest: createHash('sha256').update(csv).digest('hex'),
      declaration: { kind: 'table', path: 'input.csv', format: {
        encoding: 'csv', columns: ['id', 'category'].map(name => ({ name, type: 'string', nullValues: [] })),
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
    await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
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
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  }
});
