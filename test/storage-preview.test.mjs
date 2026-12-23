import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { canonical, digest } from '@rho-workspace/plugin-contracts';
import { KernelHost } from '@rho-workspace/plugin-kernel';
import { checkProjectFormat } from '../dist/project-format.js';
import { createSandbox, plan, upgrade, openRecords, inspectRecords, exportLegacy, rollback } from '../dist/storage/preview.js';
import { ProjectStore } from '../dist/storage/store.js';
import { ownerMetadata } from '../dist/storage/metadata.js';
import { OperationRecords } from '../dist/storage/operations.js';
import { Requests } from '../dist/requests.js';

const cleanup = (t, root) => t.after(() => fs.rm(root, { recursive: true, force: true }));
async function setup(t) {
  const lab = await createSandbox();
  cleanup(t, lab.root);
  await fs.writeFile(path.join(lab.root, 'project-notes.md'), '中文');
  const put = async (name, body) => {
    const file = path.join(lab.root, '.rho', name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(body));
  };
  await put('rho/events.json', { cursor: 73, events: [{ projectId: digest(lab.root).slice(0, 32),
    cursor: 73, type: 'activity.changed', subject: 'document.read', principal: 'a', at: 'today' }] });
  await put('rho/activity.json', { cursor: 9, entries: [{ cursor: 9, principal: 'a' }] });
  await put('rho/task-map.json', { id: 'original' });
  await put('plugins/documents/doc.json', { version: 1, text: '世界' });
  await put('plugins/documents/doc.base', 'base');
  await put('plugins/console/terminal-output/unchanged.json', { data: 'output' });
  await put('rho/workspace.json', { preserve: true });
  return lab;
}
test('opening a rehearsal rejects missing files and competing legacy activity', async t => {
  const lab = await setup(t);
  await upgrade(lab, 2);
  const state = path.join(lab.root, '.rho/db/state');
  await fs.rename(state, state + '-saved');
  await assert.rejects(openRecords(lab), { kind: 'storage' });
  await assert.rejects(fs.stat(state), { code: 'ENOENT' });

  const first = await setup(t);
  await upgrade(first, 1);
  await fs.writeFile(path.join(first.root, '.rho/rho/activity.json'), '[]');
  await assert.rejects(openRecords(first), { kind: 'conflict' });
});

test('unmigrated state changes prevent rollback even when the store version is unchanged', async t => {
  const lab = await setup(t);
  await upgrade(lab, 4);
  const dir = path.join(lab.root, '.rho/db');
  await fs.writeFile(path.join(dir, 'state/workspace.json'), '{"change":2}');
  await assert.rejects(rollback(lab), { kind: 'conflict' });
  await assert.rejects(fs.stat(path.join(dir, 'rollback.json')), { code: 'ENOENT' });
  const exported = await exportLegacy(lab);
  cleanup(t, exported);
  assert.equal(await fs.readFile(path.join(exported, '.rho/rho/workspace.json'), 'utf8'), '{"change":2}');
  assert.equal(await fs.readFile(path.join(dir, 'original/rho/workspace.json'), 'utf8'), '{"preserve":true}');
});

test('owner boundaries and the compute reader reject writes outside their scope', async t => {
  const lab = await setup(t);
  await upgrade(lab, 4);
  const session = await openRecords(lab);
  try {
    const files = ownerMetadata(lab.root, session.layout, 'documents');
    const file = path.join(lab.root, '.rho/db/state/task-map.json');
    await assert.rejects(files.readJson(file), { kind: 'scope' });
    await assert.rejects(files.atomicJson(file, { id: 'changed' }), { kind: 'scope' });
    const view = await ProjectStore.observe(lab.root, 4);
    try {
      const rho = view.owner('rho');
      const row = rho.read('metadata', 'rho/task-map.json');
      assert.equal(row.body.id, 'original');
      await assert.rejects(rho.commit({ changes: [{ ...row, expected: row.version, body: null }] }), { kind: 'scope' });
    } finally { await view.close(); }
    assert.deepEqual(session.layout.value('rho/task-map.json'), { id: 'original' });
  } finally { await session.close(); }
});

for (const point of ['planned', 'loaded', 'verified', 'published', 'moved', 'marker']) {
  test('resume interrupted migration after ' + point + ' and restore exact originals', async t => {
    const lab = await setup(t);
    const result = spawnSync(process.execPath, ['--input-type=module', '-e',
      "import {upgrade} from './dist/storage/preview.js'; await upgrade(JSON.parse(process.argv[1]), 4, p => { if(p === process.argv[2]) process.exit(72) });",
      JSON.stringify(lab), point], { encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 72, result.stderr);
    await upgrade(lab);
    await assert.rejects(checkProjectFormat(lab.root), { kind: 'unavailable' });
    const session = await openRecords(lab);
    try {
      assert.deepEqual(session.layout.value('rho/task-map.json'), { id: 'original' });
      assert.equal(session.layout.value('rho/events.json').events[0].principal, 'a');
      assert.equal(session.layout.value('rho/activity.json').cursor, 9);
      await assert.rejects(openRecords(lab), { kind: 'conflict' });
    } finally { await session.close(); }
    await rollback(lab);
    await checkProjectFormat(lab.root);
    assert.equal(await fs.readFile(path.join(lab.root, '.rho/rho/task-map.json'), 'utf8'), '{"id":"original"}');
  });
}
test('no upgrade of user folders or automatic merge across writers', async t => {
  await assert.rejects(plan({ root: process.cwd(), token: '' }), { kind: 'scope' });
  const lab = await setup(t);
  await assert.rejects(upgrade(lab, 4, point => { if (point === 'moved') throw Error('cut'); }), /cut/);
  await fs.mkdir(path.join(lab.root, '.rho/rho'));
  await assert.rejects(upgrade(lab), { kind: 'conflict' });
});

test('each incremental layout retains unselected metadata on export', async t => {
  for (const stage of [1, 2, 3, 4]) {
    const lab = await setup(t);
    const { files } = await plan(lab, stage);
    assert.equal(files.some(f => f.name === 'plugins/documents/doc.json'), stage === 4);
    await upgrade(lab, stage);
    const copy = await exportLegacy(lab);
    cleanup(t, copy);
    await checkProjectFormat(copy);
    assert.equal(await fs.readFile(path.join(copy, 'project-notes.md'), 'utf8'), '中文');
    for (const name of ['rho/workspace.json', 'plugins/documents/doc.base', 'plugins/documents/doc.json', 'plugins/console/terminal-output/unchanged.json']) {
      const file = path.join(copy, '.rho', name);
      assert.ok((await fs.stat(file)).isFile());
    }
  }
});

test('Notebook and request identity survive migration, retries and old-format export', async t => {
  const lab = await setup(t);
  const request = { language: 'python', code: 'print("saved" * 1024)', changeId: 'once', by: 'operator', waitMs: 25000 };
  const host = new KernelHost(lab.root, { limits: { outputBatchCells: 1 } });
  let first;
  try { first = (await host.run(request)).cell; } finally { await host.close({ detach: false }); }
  assert.equal(first.state, 'done');
  const index = '.rho/plugins/kernel/state.json';
  assert.equal(JSON.parse(await fs.readFile(path.join(lab.root, index), 'utf8')).cells.format, 2);
  await upgrade(lab);
  const { store, entry, close } = await openRecords(lab);
  const again = new KernelHost(lab.root, { records: store.owner('kernel') });
  try {
    assert.equal((await again.run(request)).cell.cellId, first.cellId);
    const operationId = 'original', principal = 'agent:reader', projectId = entry.projectId;
    const id = digest(canonical([principal, projectId, operationId]));
    const records = new OperationRecords(store.owner('rho'));
    const intent = { operationId, input: {} };
    const run = { principal, projectId, operationId, core: { requestId: id }, execution: 'completed',
      requestDigest: digest(canonical({ kind: 'action.submit', ...intent })), plan: { code: '1' }, acceptedAt: 'today' };
    await records.save(run, true);
    const requests = new Requests({ id: projectId, root: lab.root }, {}, async () => {}, {}, {}, records);
    assert.equal((await requests.submit({ id: principal }, intent)).core.requestId, id);
    assert.equal(store.receipt('rho', 'operation:' + id).result.requestId, id);
    await assert.rejects(requests.submit({ id: principal }, { ...intent, input: { x: 1 } }), { kind: 'conflict' });
    assert.equal((await requests.list({ id: principal }))[0].core.requestId, id);
  } finally { await again.close({ detach: false }); await close(); }
  await assert.rejects(rollback(lab), { kind: 'conflict' });
  const copy = await exportLegacy(lab);
  cleanup(t, copy);
  const inline = JSON.parse(await fs.readFile(path.join(copy, index), 'utf8'));
  assert.ok(Array.isArray(inline.cells));
  assert.deepEqual(inline.cells[0].outputs, first.outputs);
  const legacy = new KernelHost(copy, {});
  try { assert.equal((await legacy.run(request)).cell.cellId, first.cellId); }
  finally { await legacy.close({ detach: false }); }
});

test('an unpublished build is replanned after an older writer changes the source', async t => {
  const lab = await setup(t);
  await assert.rejects(upgrade(lab, 4, step => { if (step === 'published') throw Error('stop'); }), /stop/);
  const file = path.join(lab.root, '.rho/rho/task-map.json');
  await fs.writeFile(file, '{"id":"edited"}');
  await upgrade(lab);
  const session = await openRecords(lab);
  try { assert.deepEqual(session.layout.value('rho/task-map.json'), { id: 'edited' }); }
  finally { await session.close(); }
  await rollback(lab);
  assert.equal(await fs.readFile(file, 'utf8'), '{"id":"edited"}');
});

test('inspection leaves a closed store untouched and uses a live WAL only with its owner', async t => {
  const lab = await setup(t);
  const initial = await upgrade(lab);
  const dir = path.join(lab.root, '.rho/db');
  const names = await fs.readdir(dir);
  assert.equal((await inspectRecords(lab)).version, initial.version);
  assert.deepEqual(await fs.readdir(dir), names);
  const session = await openRecords(lab);
  try {
    await session.store.activity({ principal: 'agent:z', method: 'document.read', outcome: 'ok', at: 'now' });
    assert.equal((await inspectRecords(lab)).activity, 10);
  } finally { await session.close(); }
  await fs.writeFile(path.join(dir, 'records.sqlite.open'), 'abrupt');
  await assert.rejects(inspectRecords(lab), { kind: 'storage' });
});

test('real workspace restore publishes verified files before switching all metadata and recovering the journal', async t => {
  const { Plugins } = await import('../dist/plugins.js');
  const { Workspace } = await import('../dist/workspace.js');
  const { restorePreview } = await import('../dist/storage/restore.js');
  const src = await createSandbox(), lab = await createSandbox();
  cleanup(t, src.root);
  cleanup(t, lab.root);
  const plugins = await new Plugins({}).load();
  const id = digest(src.root).slice(0, 32);
  const owners = plugins.project(src.root, id);
  const workspace = new Workspace({ id, root: src.root, openedAt: new Date().toISOString() }, owners);
  await fs.writeFile(path.join(src.root, 'notes.md'), 'Keep this text.');
  await fs.writeFile(path.join(src.root, 'data.csv'), 'value\n123\n');
  await owners.documents.open('notes.md', 'browser:local');
  const resource = await owners.files.register('data.csv', {}, 'available');
  await workspace.export('archive', 3);
  await fs.cp(path.join(src.root, 'archive'), path.join(lab.root, 'archive'), { recursive: true });
  const { version } = await upgrade(lab);
  const restore = stage => restorePreview(lab, 'archive', 'restore-1', point => { if (stage === point) throw Error('cut-' + point); });
  await assert.rejects(restore('files'), /cut-files/);
  const file = path.join(lab.root, '.rho/plugins/restored', resource.id, resource.version);
  assert.equal(digest(await fs.readFile(file)), resource.version);
  assert.equal((await inspectRecords(lab)).version, version);
  await assert.rejects(restorePreview(lab, 'archive', 'other'), { kind: 'conflict' });
  await assert.rejects(restore('records'), /cut-records/);
  assert.equal((await inspectRecords(lab)).version, version + 1);
  const report = await restore();
  assert.equal(report.resources[0].state, 'available');
  assert.deepEqual(await restore(), report);
  assert.equal((await inspectRecords(lab)).version, version + 1);
  const exported = await exportLegacy(lab);
  cleanup(t, exported);
  const restored = plugins.project(exported, digest(lab.root).slice(0, 32));
  assert.equal((await restored.documents.list()).length, 1);
  assert.equal((await restored.files.list()).find(r => r.id === resource.id).version, resource.version);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(exported, '.rho/rho/restore-report.json'), 'utf8')), report);
});

test('actual Agent HTTP reads retain one activity and event each without a file sync on the request thread', async t => {
  const { RhoService } = await import('../dist/server.js');
  const { RhoClient } = await import('../dist/client.js');
  const { ProjectStore } = await import('../dist/storage/store.js');
  const { RecordLayout } = await import('../dist/storage/layout.js');
  const { measureWrites } = await import('../scripts/ci/foundation-metrics.mjs');
  const lab = await createSandbox();
  cleanup(t, lab.root);
  await fs.writeFile(path.join(lab.root, 'notes.md'), 'Readable');
  const entry = await upgrade(lab, 1);
  const home = await fs.mkdtemp(path.join(path.dirname(lab.root), 'rho-observer-'));
  cleanup(t, home);
  const config = { root: home, stateDir: path.join(home, '.service'), coreBinary: '/missing', rscript: '/missing', example: false };
  class Rehearsal extends RhoService {
    async openRecords(project, nonce) {
      assert.equal(project.root, lab.root);
      assert.equal(project.id, entry.projectId);
      const store = await ProjectStore.open({ nonce, format: 1, file: path.join(lab.root, '.rho/db/records.sqlite') });
      return new RecordLayout(store, project.id);
    }
  }
  const service = await new Rehearsal(config).start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const { id: projectId } = await admin.call('project.open', { path: lab.root });
    const { id: documentId } = await admin.call('document.open', { projectId, path: 'notes.md' });
    const agent = new RhoClient(await service.agentConnection(projectId, 'reader', path.join(home, 'agent.json')));
    const records = service.plugins.records.get(projectId);
    const before = records.store.revision();
    const costs = await measureWrites(lab.root, async () => {
      for (let i = 0; i < 60; i++)
        assert.equal((await agent.call('document.read', { projectId, documentId })).id, documentId);
    }, { writerThread: true });
    assert.equal(costs.syncs, 0);
    const after = records.store.revision();
    assert.equal(after.activity - before.activity, 60);
    assert.equal(after.cursor - before.cursor, 60);
    assert.equal(records.events().events.filter(e => e.cursor > before.cursor && e.type === 'activity.changed').length, 60);
    assert.equal(records.activity.read().entries.filter(e => e.documentId === documentId).length, 60);
    for (const file of ['events.json', 'activity.json'])
      await assert.rejects(fs.stat(path.join(lab.root, '.rho/rho', file)), { code: 'ENOENT' });
  } finally { await service.close(); }
  assert.equal((await inspectRecords(lab)).activity, 60);
});

for (const phase of ['intent', 'file', 'marker', 'directory']) {
  test('interrupted rollback resumes after ' + phase + ' without opening a half-restored store', async t => {
    const lab = await setup(t);
    await upgrade(lab);
    await assert.rejects(rollback(lab, point => { if (point === phase) throw Error('cut'); }), /cut/);
    await assert.rejects(openRecords(lab), { kind: 'conflict' });
    await rollback(lab);
    await checkProjectFormat(lab.root);
    assert.equal(await fs.readFile(path.join(lab.root, '.rho/plugins/documents/doc.json'), 'utf8'), '{"version":1,"text":"世界"}');
  });
}
