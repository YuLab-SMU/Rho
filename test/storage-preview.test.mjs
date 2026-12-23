import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { canonical, digest } from '@rho-workspace/plugin-contracts';
import { KernelHost } from '@rho-workspace/plugin-kernel';
import { checkProjectFormat } from '../dist/project-format.js';
import { createSandbox, plan, upgrade, openRecords, exportLegacy, rollback } from '../dist/storage/preview.js';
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
  const request = { language: 'python', code: 'print("saved")', changeId: 'once', by: 'operator', waitMs: 25000 };
  const host = new KernelHost(lab.root, {});
  let first;
  try { first = (await host.run(request)).cell; } finally { await host.close({ detach: false }); }
  assert.equal(first.state, 'done');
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
  const legacy = new KernelHost(copy, {});
  try { assert.equal((await legacy.run(request)).cell.cellId, first.cellId); }
  finally { await legacy.close({ detach: false }); }
});
