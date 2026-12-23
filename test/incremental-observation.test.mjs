import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { digest } from '@rho-workspace/plugin-contracts';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { protocol } from '../dist/protocol.js';
import { changedParts } from '../dist/snapshot-refresh.js';
import { eventParts, snapshotParts } from '../dist/observation-parts.js';
import { applyDelta, readWindow } from '../dist/conversation-window.js';
import { validateEvent } from '../dist/contract-runtime.js';
import { refreshKey } from '../dist/observation.js';

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-interval-')));
  const service = await new RhoService({ root, example: false, stateDir: path.join(root, '.service'), coreBinary: '/missing', rscript: '/missing' }).start();
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const admin = new CheckedClient({ url: service.url, token: service.adminToken });
  const p = await admin.call('project.create', { name: 'Sample' });
  return { root, service, admin, p, projectId: p.id };
}

test('only requested parts travel, mixed changes fold without revealing other principals, gaps return the full snapshot', async t => {
  const { admin, projectId, service, p } = await fixture(t);
  const snapshot = (options = {}) => admin.call('observation.snapshot', { projectId, ...options });
  const full = await snapshot();
  for (const part of snapshotParts) {
    const value = await snapshot({ parts: [part] });
    assert.equal(value.refresh, 'parts');
    assert.equal(value.catalogDigest, full.catalogDigest);
    assert.deepEqual(Object.keys(value).sort(), ['catalogDigest', 'cursor', 'changes', 'refresh', part].sort());
  }
  await assert.rejects(snapshot({ parts: ['unknown'] }), error => error.error?.kind === 'invalid');
  await service.emit(p, 'kernel.changed', 'hidden', 'another');
  await service.emit(p, 'document.changed', 'sample');
  await service.emit(p, 'selection.changed', 'sample');
  const mixed = await snapshot({ after: full.cursor, knownCatalogDigest: full.catalogDigest });
  assert.deepEqual(mixed.changes, ['document.changed', 'selection.changed']);
  assert.ok(mixed.documents && mixed.interactions && 'selection' in mixed);
  assert.ok(!('activity' in mixed || 'agents' in mixed || 'catalog' in mixed));
  assert.ok((await snapshot({ after: mixed.cursor + 1, knownCatalogDigest: full.catalogDigest })).catalog);
  assert.ok((await snapshot({ after: full.cursor, knownCatalogDigest: '0'.repeat(64) })).catalog);
  assert.equal(changedParts({ cursor: 3, events: [{ cursor: 1, type: 'kernel.changed' }] }, 2, 'me'), null);
  const graph = await admin.call('project.graph.read', { projectId });
  const claims = await admin.call('project.graph.read', { projectId, claimsOnly: true });
  assert.deepEqual(claims.claims, graph.claims);
  assert.ok(!('turns' in claims));
  assert.deepEqual(await admin.call('project.graph.read', { projectId, knownRevision: claims.revision }), { revision: claims.revision, unchanged: true });
});

test('one step at a time, including Unicode and truncated or out-of-order observations', async () => {
  const event = { type: 'conversation.delta', projectId: 'p', conversationId: 'c', turnId: 't', at: 'now', index: 0, offset: 0, text: '🚲' };
  assert.ok(validateEvent(event));
  assert.ok(!validateEvent({ ...event, cursor: 1 }));
  const page = { conversation: { conversationId: 'c', version: 4 }, turns: [{ id: 't', state: 'running', steps: [] }], first: 0 };
  const first = applyDelta(page, event);
  assert.equal(applyDelta(first, { ...event, offset: 1 }), null);
  const next = applyDelta(first, { ...event, offset: 2, text: '你好' });
  assert.equal(next.turns[0].steps[0].text, '🚲你好');
  assert.equal(first.turns[0].steps[0].text, '🚲');
  assert.equal(applyDelta(next, { ...event, index: 3 }), null);
  assert.equal(applyDelta(next, { ...event, turnId: 'unrelated' }), next);
  const value = await readWindow({ call: async (method, input) => {
    assert.equal(input.afterVersion, 4);
    return { first: 1, conversation: { conversationId: 'c', turns: 2, version: 5 }, turns: [{ id: 't2' }] };
  } }, 'p', 'c', 50, next);
  assert.deepEqual(value.turns.map(t => t.id), ['t', 't2']);
});

test('Chrome observes each declared invalidation, reconnect and gap and converges with the full owner snapshot', async t => {
  const { service, p, root, projectId } = await fixture(t);
  const agent = new CheckedClient(await service.agentConnection(projectId, 'reader', path.join(root, 'agent.json')));
  const person = new BrowserClient({ url: service.url });
  const { browser } = await launchCaptureBrowser();
  try {
    const page = await browser.newPage();
    // Serve only the compiled transport and client. No test code in the product.
    await page.route('**/observer-test/**', route => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1);
      return name === 'index.html' ? route.fulfill({ contentType: 'text/html', body: '<output></output>' })
        : route.fulfill({ contentType: 'text/javascript', path: path.resolve('dist', name) });
    });
    await page.goto(service.url + '/observer-test/index.html');
    await page.evaluate(async id => {
      const { BrowserClient } = await import('./browser.js');
      const client = new BrowserClient({ url: location.origin });
      window.deltas = [];
      client.onConversationDelta(event => window.deltas.push(event));
      window.state = null;
      window.count = 0;
      window.stop = new AbortController();
      void (async () => {
        for await (const s of client.observe(id, { reconnectDelayMs: 5 }).observe(window.stop.signal)) {
          window.state = s;
          window.count++;
          document.querySelector('output').textContent = s.documents.map(doc => doc.path).join(' ');
        }
      })();
    }, projectId);
    await page.waitForFunction(() => window.state !== null);
    const doc = await agent.call('document.open', { path: '实验.md' });
    await page.waitForFunction(() => document.querySelector('output').textContent.includes('实验.md'));
    await agent.call('document.edit', { documentId: doc.id, expectedVersion: doc.version, edits: [{ from: 0, to: 0, insert: 'new' }], undoGroup: 'edit' });
    const compare = async () => {
      const full = await person.call('observation.snapshot', { projectId });
      await page.waitForFunction(cursor => window.state.cursor >= cursor, full.cursor);
      return page.evaluate(full => {
        const current = window.state;
        for (const key of Object.keys(full)) {
          if (key === 'catalog' || key === 'host') continue; // observed at different times
          if (JSON.stringify(current[key]) !== JSON.stringify(full[key])) throw Error('Different ' + key);
        }
        return { refreshBase: current.refreshBase, refreshes: current.refreshes, cursor: current.cursor };
      }, full);
    };
    let previous = await compare();
    const localPath = 'sibling.md';
    await person.call('document.open', { projectId, path: localPath });
    await page.waitForFunction(name => window.state.documents.some(d => d.path === name), localPath);
    const opened = await compare();
    assert.ok(refreshKey(opened, 'document.changed') > refreshKey(previous, 'document.changed'));
    await person.call('document.open', { projectId, path: localPath });
    assert.equal((await compare()).cursor, opened.cursor);
    await fs.writeFile(path.join(p.root, localPath), 'on disk');
    const adopted = await person.call('document.open', { projectId, path: localPath });
    assert.equal(adopted.content, 'on disk');
    assert.ok(refreshKey(await compare(), 'document.changed') > refreshKey(opened, 'document.changed'));

    const csv = 'id,x,y\n001,2,3\n';
    await fs.writeFile(path.join(p.root, 'input.csv'), csv);
    const table = await agent.call('resource.register', { expectedDigest: digest(csv), declaration: {
      path: 'input.csv', kind: 'table', format: { encoding: 'csv', key: { column: 'id', namespace: 'samples' },
        columns: ['id', 'x', 'y'].map(name => ({ name, type: name === 'id' ? 'string' : 'number', nullValues: [] })) },
    } });
    const ref = { id: table.id, version: table.version };
    const registered = await compare();
    const result = await agent.call('data.compare', { left: ref, right: ref, options: {
      leftKey: 'id', rightKey: 'id', leftNamespace: 'samples', rightNamespace: 'samples',
      mapping: 'equal-string', join: 'inner', leftField: 'x', rightField: 'y',
    } });
    previous = await compare();
    assert.ok(refreshKey(previous, 'resource.changed') > refreshKey(registered, 'resource.changed'));
    assert.equal(refreshKey(previous, 'document.changed'), refreshKey(registered, 'document.changed'));
    assert.ok(await page.evaluate(id => window.state.resources.some(item => item.id === id), result.id));
    for (const type of protocol.eventTypes.filter(t => t !== 'conversation.delta')) {
      await service.emit(p, type, 'fixture');
      const current = await compare();
      if (type === 'workspace.restored') assert.ok(current.refreshBase > previous.refreshBase);
      else {
        assert.ok(Object.hasOwn(eventParts, type), type);
        assert.ok(refreshKey(current, type) > refreshKey(previous, type), type);
        if (type !== 'kernel.changed' && type !== 'capability.changed') assert.equal(refreshKey(current, 'kernel.changed'), refreshKey(previous, 'kernel.changed'), type);
      }
      previous = current;
    }
    const change = { projectId, conversationId: 'test', turnId: 't1', index: 0, offset: 0, text: '🚲', at: new Date().toISOString() };
    assert.ok(service.sendDelta(p, change));
    await page.waitForFunction(() => window.deltas.length === 1);
    assert.deepEqual(await page.evaluate(() => window.deltas[0]), { ...change, type: 'conversation.delta' });
    assert.equal((await person.call('observation.snapshot', { projectId })).cursor, previous.cursor);
    for (const frame of ['event: gap\ndata: {}\n\n', '']) {
      await page.waitForFunction(() => !!window.state);
      const sub = [...service.subscribers].find(s => s.projectId === projectId);
      assert.ok(sub);
      sub.response.end(frame);
      await page.waitForFunction(base => window.state.refreshBase > base, previous.refreshBase);
      previous = await compare();
    }
    assert.equal(await page.evaluate(() => window.deltas.length), 1);
    await page.evaluate(() => window.stop.abort());
  } finally { await browser.close(); }
});
