import { inspect } from './support/records.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { digest } from '@rho-workspace/plugin-contracts';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { catalogDigest, onlyReadActivity } from '../dist/snapshot-refresh.js';
import { ObservationClient, httpObservation } from '../dist/observation.js';

test('catalog reuse ignores only the time of a native availability probe', () => {
  const catalog = { plugins: [{ id: 'sample', nativeAvailability: { state: 'unknown', checkedAt: 'earlier' } }], methods: ['document.read'] };
  const first = catalogDigest(catalog);
  assert.equal(catalog.plugins[0].nativeAvailability.checkedAt, 'earlier');
  catalog.plugins[0].nativeAvailability.checkedAt = 'later';
  assert.equal(catalogDigest(catalog), first);
  catalog.plugins[0].nativeAvailability.state = 'present';
  assert.notEqual(catalogDigest(catalog), first);
  catalog.plugins[0].nativeAvailability.state = 'unknown';
  catalog.methods.length = 0;
  assert.notEqual(catalogDigest(catalog), first);
});

test('only contiguous retained document reads permit a partial refresh', () => {
  const read = cursor => ({ cursor, type: 'activity.changed', subject: 'document.read' });
  const log = { cursor: 4, events: [read(3), read(4)] };
  assert.equal(onlyReadActivity(log, 2), true);
  for (const after of [0, 1, 4, 5]) assert.equal(onlyReadActivity(log, after), false);
  for (const first of [read(2), { ...read(3), subject: 'document.open' }, { ...read(3), type: 'unrecognized' }]) {
    assert.equal(onlyReadActivity({ ...log, events: [first, read(4)] }, 2), false);
  }
});

test('real reads coalesce without hiding an intervening edit or a capability change', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-refresh-')));
  const service = await new RhoService({ root, stateDir: path.join(root, '.state'), coreBinary: '/missing', rscript: '/missing' }).start();
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const admin = new CheckedClient({ url: service.url, token: service.adminToken });
  const { id: projectId, root: folder } = await admin.call('project.create', { name: 'sample' });
  const agent = new CheckedClient(await service.agentConnection(projectId, 'reader', path.join(root, 'reader.json')));
  const d = await agent.call('document.open', { path: 'draft.md' });
  const events = async () => (await inspect(folder, layout => layout.events())).events;
  assert.ok((await events()).some(e => e.type === 'document.changed' && e.subject === d.id));
  const read = () => agent.call('document.read', { documentId: d.id });
  const snapshot = (options = {}) => admin.call('observation.snapshot', { projectId, ...options });
  const initial = await snapshot();
  const reuse = { knownCatalogDigest: initial.catalogDigest, activityAfter: initial.cursor };
  assert.ok(initial.catalog && initial.catalogDigest);
  assert.equal((await snapshot(reuse)).refresh, 'workspace');
  await read();
  await read();
  const partial = await snapshot(reuse);
  assert.equal(partial.refresh, 'activity');
  assert.deepEqual(Object.keys(partial).sort(), ['activity', 'agents', 'catalogDigest', 'cursor', 'refresh']);
  const host = await snapshot({ ...reuse, includeHost: true });
  assert.ok(host.host && host.refresh === 'activity');
  const full = await snapshot();
  assert.deepEqual(partial.agents, full.agents);
  assert.deepEqual(partial.activity, full.activity);
  assert.equal(partial.cursor, full.cursor);
  const paired = await service.browser.pair((await service.browser.createPairing()).code);
  const limited = await new CheckedClient({ url: service.url, token: paired.token }).call('observation.snapshot', { projectId, ...reuse });
  assert.ok(limited.catalog);
  assert.notEqual(limited.catalogDigest, initial.catalogDigest);
  await admin.call('document.edit', { projectId, documentId: d.id, expectedVersion: d.version, edits: [{ from: 0, to: 0, insert: 'new' }], undoGroup: 'first' });
  await read();
  const workspace = await snapshot(reuse);
  assert.equal(workspace.refresh, 'workspace');
  assert.ok(!('catalog' in workspace));
  assert.equal(workspace.documents.find(document => document.id === d.id).version, d.version + 1);
  const csv = 'id,x,y\n001,2,3\n';
  await fs.writeFile(path.join(folder, 'input.csv'), csv);
  const table = await admin.call('resource.register', { projectId, expectedDigest: digest(csv), declaration: {
    path: 'input.csv', kind: 'table', format: { encoding: 'csv', key: { column: 'id', namespace: 'samples' },
      columns: ['id', 'x', 'y'].map(name => ({ name, type: name === 'id' ? 'string' : 'number', nullValues: [] })) },
  } });
  const ref = { id: table.id, version: table.version };
  const result = await admin.call('data.compare', { projectId, left: ref, right: ref, options: {
    leftKey: 'id', rightKey: 'id', leftNamespace: 'samples', rightNamespace: 'samples',
    mapping: 'equal-string', join: 'inner', leftField: 'x', rightField: 'y',
  } });
  assert.ok((await events()).some(e => e.type === 'resource.changed' && e.subject === result.id));
  await admin.call('capability.configure', { projectId, expectedVersion: 0, changeId: 'configure', enabled: ['documents', 'agent'] });
  const changed = await snapshot(reuse);
  assert.ok(changed.catalog);
  assert.notEqual(changed.catalogDigest, initial.catalogDigest);
});

test('the browser merges partial observations but reloads everything on gaps and disconnects', async () => {
  const requests = [];
  const full = cursor => ({ cursor, project: { id: 'p' }, catalog: { label: 'catalog' }, catalogDigest: 'id', observationIssues: ['old'] });
  const values = [full(1), { cursor: 3, refresh: 'activity', activity: { entries: [1, 2] }, catalogDigest: 'id' },
    { cursor: 4, refresh: 'workspace', project: { id: 'p' }, catalogDigest: 'id' }, full(7), full(9)];
  const events = ['event: activity.changed\ndata: {"cursor":2,"subject":"document.read"}\n\nevent: activity.changed\ndata: {"cursor":3,"subject":"document.read"}\n\nevent: document.changed\ndata: {"cursor":4}\n\nevent: gap\ndata: {}\n\n', ''];
  const transport = httpObservation('http://localhost', undefined, 'p', undefined, async (url, init) => {
    if (url.pathname.endsWith('/events')) return new Response(events.shift());
    requests.push(JSON.parse(init.body));
    return Response.json({ ok: true, value: values.shift() });
  });
  const iterator = new ObservationClient(transport, { reconnectDelayMs: 0 }).observe();
  const next = async () => (await iterator.next()).value;
  const initial = await next(), activity = await next(), workspace = await next();
  assert.equal(activity.project, initial.project);
  assert.equal(activity.workspaceCursor, 1);
  assert.equal(activity.externalCursor, 1);
  assert.deepEqual(activity.activity.entries, [1, 2]);
  assert.equal(workspace.catalog, initial.catalog);
  assert.notEqual(workspace.project, initial.project);
  assert.ok(!('observationIssues' in workspace));
  assert.equal((await next()).cursor, 7);
  assert.equal((await next()).cursor, 9);
  assert.deepEqual(requests, [{ projectId: 'p' }, { projectId: 'p', knownCatalogDigest: 'id', activityAfter: 1 },
    { projectId: 'p', knownCatalogDigest: 'id', after: 3 }, { projectId: 'p' }, { projectId: 'p' }]);
  await iterator.return();
});
