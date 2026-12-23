import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { standIn } from './support/stand-in.mjs';
import { reply } from '../scripts/ci/reply-stream.mjs';
import { feedbackFixture } from './support/feedback.mjs';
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

async function fixture(t, live = false) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-interval-')));
  const options = live ? {
    claude: await standIn(path.join(root, 'agent.mjs'), reply, { exe: true }),
    agentBackend: 'claude-cli', rscript: process.env.RHO_RSCRIPT ?? 'Rscript',
  } : { rscript: '/missing' };
  const service = await new RhoService({ root, example: false, stateDir: path.join(root, '.service'), coreBinary: '/missing', ...options }).start();
  t.after(async () => { await service.close({ stopSessions: true }); await fs.rm(root, { recursive: true, force: true }); });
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

async function observeInChrome(t, live, exercise) {
  const { service, p, root, projectId, admin } = await fixture(t, live);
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
    const compare = async () => {
      // The journal can advance between the full read and Chrome's next
      // animation frame. Compare only the same cursor. Never retry a mismatch
      // in owner data at that cursor.
      for (let i = 0; i < 8; i++) {
        const full = await person.call('observation.snapshot', { projectId });
        await page.waitForFunction(cursor => window.state.cursor >= cursor, full.cursor);
        const state = await page.evaluate(full => {
          const current = window.state;
          if (current.cursor > full.cursor) return null;
          for (const key of Object.keys(full)) {
            if (key === 'catalog' || key === 'host') continue; // observed at different times
            if (JSON.stringify(current[key]) !== JSON.stringify(full[key])) throw Error('Different ' + key);
          }
          return { refreshBase: current.refreshBase, refreshes: current.refreshes, cursor: current.cursor };
        }, full);
        if (state) return state;
      }
      assert.fail('Chrome and the full snapshot did not reach a common cursor');
    };
    await exercise({ page, compare, service, p, root, projectId, admin, agent, person });
    await page.evaluate(() => window.stop.abort());
  } finally { await browser.close(); }
}

test('Chrome observes each declared invalidation, reconnect and gap and converges with the full owner snapshot', t =>
  observeInChrome(t, false, async ({ page, compare, service, p, projectId, person }) => {
    let previous = await compare();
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
  }));

test('Chrome follows changes by other project participants at the same journal cursor', t =>
  observeInChrome(t, true, async ({ page, compare, service, p, root, projectId, admin, agent, person }) => {
    const local = (method, body) => person.call(method, { projectId, ...body });
    const control = (method, body) => admin.call(method, { projectId, ...body });
    const changed = async (types, change) => {
      const before = await compare();
      const result = await change();
      // Console and Kernel publish their owner notifications asynchronously.
      for (const type of types.split(' ')) {
        await page.waitForFunction(({ type, key }) =>
          Math.max(window.state.refreshBase, window.state.refreshes?.[type] ?? 0) > key,
          { type, key: refreshKey(before, type) }, { timeout: 8000 });
      }
      const after = await compare();
      const events = service.plugins.records.get(projectId).store.events(projectId, before.cursor)
        .filter(event => event.cursor <= after.cursor).map(event => event.type);
      for (const type of types.split(' ')) {
        assert.ok(events.includes(type), 'owner did not commit ' + type);
        assert.ok(refreshKey(after, type) > refreshKey(before, type), 'missing ' + type);
      }
      if (!events.some(type => ['workspace.restored', 'kernel.changed', 'capability.changed'].includes(type))) {
        assert.equal(refreshKey(after, 'kernel.changed'), refreshKey(before, 'kernel.changed'), types);
      }
      return result;
    };
    const original = await admin.call('project.create', { name: 'Source' });
    await admin.call('document.open', { projectId: original.id, path: 'retained.md' });
    await admin.call('workspace.export', { projectId: original.id, destination: 'backup' });
    await fs.cp(path.join(original.root, 'backup'), path.join(p.root, 'import'), { recursive: true });
    await changed('workspace.restored', () => control('workspace.restore', { source: 'import' }));
    assert.ok(await page.evaluate(() => window.state.documents.some(d => d.path === 'retained.md')));
    const doc = await agent.call('document.open', { path: '实验.md' });
    await page.waitForFunction(() => document.querySelector('output').textContent.includes('实验.md'));
    await changed('activity.changed', () => agent.call('document.read', { documentId: doc.id }));
    await agent.call('document.edit', { documentId: doc.id, expectedVersion: doc.version, edits: [{ from: 0, to: 0, insert: 'new' }], undoGroup: 'edit' });
    let previous = await compare();
    const localPath = 'sibling.md';
    await person.call('document.open', { projectId, path: localPath });
    await page.waitForFunction(name => window.state.documents.some(d => d.path === name), localPath);
    const opened = await compare();
    assert.ok(refreshKey(opened, 'document.changed') > refreshKey(previous, 'document.changed'));
    await person.call('document.open', { projectId, path: localPath });
    const reopened = await compare();
    const updates = service.plugins.records.get(projectId).store.events(projectId, opened.cursor).map(e => e.type);
    assert.ok(!updates.includes('document.changed'), 'unchanged buffer emitted ' + updates.join(', '));
    assert.equal(refreshKey(reopened, 'document.changed'), refreshKey(opened, 'document.changed'));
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
    await changed('selection.changed', () => control('selection.set', { resource: ref, entities: ['001'] }));
    const position = { documentId: doc.id, version: 2, from: 0, to: 3 };
    await changed('interaction.selection.changed', () => local('interaction.selection.set', {
      scope: { kind: 'caller' }, selection: { document: position }, expectedVersion: 0, changeId: 'cursor',
    }));
    await changed('annotation.changed', () => control('annotation.create', {
      annotationId: 'note', expectedVersion: 0, changeId: 'annotate', kind: 'question', pinned: true,
      text: 'Keep this sentence?', anchor: { kind: 'document', ...position, path: '实验.md', lines: [1, 1] },
    }));
    await changed('context.changed', () => local('context.create', { document: { documentId: doc.id, version: 2 } }));
    await changed('preview.changed', () => control('workspace.preview.set', {
      previewId: 'expected', kind: 'upcoming-view', title: 'Results', statusText: 'Opening next',
      expectedPath: 'results.png', icon: 'chart', ttlMs: 120000,
    }));
    const layout = await changed('composition.changed', () => control('composition.apply', {
      compositionId: 'draft', expectedVersion: 0, changeId: 'create', operations: [{ op: 'replace', rootId: 'root', nodes: [
        { id: 'root', kind: 'group', children: ['editor'] },
        { id: 'editor', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'Text' },
          bindings: { document: { documentId: adopted.id, version: adopted.version } } },
      ] }],
    }));
    await changed('view.closed', () => control('view.close', {
      compositionId: 'draft', viewId: 'editor', expectedVersion: layout.version, changeId: 'close',
    }));
    await changed('task.map.changed', () => control('task.map.declare', {
      expectedVersion: 0, changeId: 'map', question: 'What changed?', items: [],
    }));
    await changed('skills.changed', () => agent.call('skills.change', {
      name: 'pair-donor', description: 'Pair samples by donor.', body: 'Always pair by donor.',
      reason: 'Initial rule', expectedVersion: null, changeId: 'initial',
    }));
    const source = path.join(root, 'external-source');
    await fs.mkdir(source);
    service.folderPicker.choose = async () => source;
    await changed('project.sources.changed', () => local('project.source.add'));
    await fs.writeFile(path.join(p.root, 'project-notes.md'), '# Project notes\n\n- Dates?\n');
    const notes = await local('document.open', { path: 'project-notes.md' });
    await changed('notes.changed', () => agent.call('notes.propose', {
      expectedVersion: notes.version, expectedRevision: notes.revision, baseDigest: notes.diskDigest,
      changeId: 'dates', changes: [{ line: 3, text: '- Dates checked' }],
    }));
    const feedback = await changed('binding.changed task.routing.changed feedback.changed', () => feedbackFixture(root, service, 'sample', p));
    assert.equal(await page.evaluate(() => window.state.feedback?.draftDocumentId), feedback.draft.id);
    await changed('feedback.changed', () => feedback.submit());
    await changed('binding.native.changed', () => feedback.append([{
      sourceSeq: 0, kind: 'tool.requested', nativeToolUseId: 'boundary', tool: 'Read',
      at: new Date().toISOString(), detailsRef: null, outcome: 'requested',
    }]));
    await changed('console.changed', () => local('console.run', { command: 'echo result', changeId: 'print' }));
    await changed('kernel.changed', () => local('kernel.run', { language: 'python', code: 'print(42)', changeId: 'cell', waitMs: 30000 }));
    await changed('conversation.changed', async () => {
      const { conversation } = await local('conversation.start', { text: 'Start', changeId: 'start' });
      await page.waitForFunction(id => window.deltas.some(delta => delta.conversationId === id && delta.text === 'Earlier result'),
        conversation.conversationId);
      // A delta may precede the durable final state. Compare the completed
      // turn with a full snapshot only after the browser has both.
      await page.waitForFunction(id => window.state.conversations.some(c => c.conversationId === id && c.state === 'completed'),
        conversation.conversationId);
    });
    await changed('capability.changed', () => control('capability.configure', {
      expectedVersion: 0, changeId: 'select', enabled: ['documents', 'agent'],
    }));
  }));

const rscript = process.env.RHO_RSCRIPT ?? 'Rscript';
const plotPackages = spawnSync(rscript, ['-e',
  'cat(all(vapply(c("ggplot2","svglite","xml2","jsonlite"), requireNamespace, TRUE, quietly=TRUE)))',
], { encoding: 'utf8' }).stdout?.trim() === 'TRUE';

test('Chrome receives an Agent selection on a real R plot', { skip: !plotPackages && 'R plot packages unavailable' }, t =>
  observeInChrome(t, true, async ({ compare, projectId, agent, person }) => {
    const { cell } = await person.call('kernel.run', { projectId, language: 'r', waitMs: 120000,
      changeId: 'plot', code: 'library(ggplot2); ggplot(data.frame(x=1:3,y=4:6),aes(x,y))+geom_point()' });
    assert.equal(cell.state, 'done');
    const plot = { cellId: cell.cellId, plot: 1 };
    const selected = await agent.call('figure.read', { ...plot, where: [{ column: 'x', op: 'lt', value: 3 }], limit: 10 });
    assert.ok(selected.matched.marks.length);
    const before = await compare();
    await agent.call('figure.select', { ...plot, marks: selected.matched.marks, note: 'First two', changeId: 'mark' });
    const after = await compare();
    assert.ok(refreshKey(after, 'figure.changed') > refreshKey(before, 'figure.changed'));
    assert.equal(refreshKey(after, 'document.changed'), refreshKey(before, 'document.changed'));
    const result = await person.call('figure.read', { projectId, ...plot, form: 'selections' });
    assert.equal(result.selections[0].note, 'First two');
  }));
