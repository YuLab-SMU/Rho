import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { atomicJson, canonical, digest, readJson } from '@rho-workspace/plugin-contracts';
import { auditArtifacts } from '../dist/artifact-audit.js';
import { lease } from '../dist/state.js';
import { openProject } from './fixtures/artifact-fault.mjs';

const operator = { id: 'operator', methods: [] };
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-outputs-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, '.rho/rho/operations'), { recursive: true });
  const { owners, requests } = await openProject(root);
  async function setup(principal, values = ['one', 'two']) {
    const requestId = digest(canonical([principal.id, 'test', 'run']));
    const folder = '.rho/plugins/runs/' + requestId;
    await fs.mkdir(path.join(root, folder), { recursive: true });
    const file = path.join(root, '.rho/rho/operations', requestId + '.json');
    const items = values.map((v, i) => ({ path: i + '.txt', bytes: Buffer.byteLength(v), sha256: digest(v) }));
    const artifacts = items.map(({ path }) => ({ path, kind: 'file', format: { mimeType: 'text/plain' } }));
    const run = { principal: principal.id, projectId: 'test', operationId: 'run', requestDigest: digest('input'),
      core: { caller: principal.id, requestId }, execution: 'completed', delivery: 'answered',
      plan: { output: folder, code: 'retained', source: { artifacts }, completion: folder + '/inventory.json' },
      integrity: { state: 'unchecked' }, domain: { state: 'unchecked' } };
    for (const [i, item] of items.entries()) await fs.writeFile(path.join(root, folder, item.path), values[i]);
    await atomicJson(path.join(root, run.plan.completion), { schemaVersion: 1, complete: true, artifacts: items });
    await atomicJson(file, run);
    return { run, file, items };
  }
  return { root, owners, requests, setup, ...await setup(operator) };
}

test('a whole set becomes visible at exactly one original operation replacement', { timeout: 90000 }, async t => {
  for (const phase of ['snapshot-1', 'snapshot-2', 'before', 'after', 'pre-notify']) {
    const { root, file, items } = await fixture(t);
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('./fixtures/artifact-fault.mjs', import.meta.url)),
      'exit-during-check', root, phase], { encoding: 'utf8', timeout: 15000 });
    assert.equal(child.status, 42, phase + child.stderr);
    const { owners, requests } = await openProject(root);
    const published = ['after', 'pre-notify'].includes(phase);
    const saved = await readJson(file);
    assert.equal(!!saved.binding, published);
    assert.equal(saved.evidence, undefined, 'the inventory is independent of the optional execution report');
    const expected = published ? items.map(i => i.sha256) : [];
    assert.deepEqual((await owners.retainedResources()).map(r => r.version), expected);
    assert.deepEqual((await (await openProject(root, [])).owners.retainedResources()).map(r => r.version), expected);
    const before = await fs.readFile(file, 'utf8');
    const replies = await Promise.all(Array.from({ length: 8 }, () => requests.check(operator, 'run')));
    for (const reply of replies) assert.deepEqual(reply.resources.map(r => r.version), items.map(i => i.sha256));
    if (published) assert.equal(await fs.readFile(file, 'utf8'), before);
    assert.deepEqual((await fs.readdir(path.join(root, '.rho/plugins/snapshots'))).sort(), items.map(i => i.sha256).sort());
  }
});

test('write failure leaves partial observations intact and a lost rename acknowledgement resolves by identity', async t => {
  const { requests, owners, run, file, root, items } = await fixture(t);
  const last = path.join(root, run.plan.output, '1.txt');
  await fs.unlink(last);
  assert.equal((await requests.artifacts(operator, 'run')).resources.length, 1);
  await fs.writeFile(last, 'two');
  const rename = fs.rename;
  let phase = 'before', attempted = 0;
  fs.rename = async (from, to) => {
    if (to !== file) return rename(from, to);
    attempted++;
    if (phase === 'after') await rename(from, to);
    throw Object.assign(new Error('simulated storage failure'), { code: 'ENOSPC' });
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(requests.check(operator, 'run'), { code: 'ENOSPC' });
    assert.equal(attempted, 1);
    assert.equal((await readJson(file)).binding, undefined);
    assert.equal((await owners.files.list()).length, 1);
    phase = 'after';
    assert.equal((await requests.check(operator, 'run')).integrity.state, 'verified');
    assert.equal(attempted, 2);
  } finally { fs.rename = rename; syncBuiltinESMExports(); }
  assert.deepEqual((await owners.files.list()).map(r => r.version), items.map(i => i.sha256));
});

test('same operation labels have separate callers and the old catalog is audited before any repair', async t => {
  const { requests, owners, root, setup, file, run, items } = await fixture(t);
  const agent = { id: 'agent:two', methods: [] };
  await setup(agent, ['red', 'tan']);
  await requests.check(agent, 'run');
  await requests.check(operator, 'run');
  const first = await readJson(file);
  const rows = (await owners.files.list()).filter(r => r.provenance.core.requestId === run.core.requestId);
  assert.equal(rows.length, 2);
  const registry = path.join(root, '.rho/plugins/resources.json');
  const changed = digest('bad');
  const replacement = { ...rows[0], version: changed, storage: '.rho/plugins/snapshots/' + changed };
  await fs.writeFile(path.join(root, replacement.storage), 'bad');
  await fs.writeFile(path.join(root, run.plan.output, '0.txt'), 'bad');
  await atomicJson(registry, [replacement, rows[1]]);
  delete first.binding;
  await atomicJson(file, first);
  const original = await fs.readFile(file, 'utf8');
  const audit = async repair => auditArtifacts(root, 'test', repair);
  const review = await audit(false);
  assert.deepEqual(review.conflict, [run.core.requestId]);
  assert.equal(review.consistent.length, 1);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  assert.equal((await requests.artifacts(operator, 'run')).integrity.binding, 'conflict');
  assert.deepEqual((await requests.artifacts(operator, 'run')).resources, []);
  assert.equal((await owners.files.list()).length, 2);
  assert.equal((await requests.artifacts(agent, 'run')).resources[0].version, digest('red'));
  const release = await lease(path.join(root, '.rho'));
  try { await assert.rejects(audit(true), { kind: 'conflict' }); } finally { await release(); }
  const manifest = path.join(root, run.plan.completion), inventory = await readJson(manifest);
  await fs.unlink(manifest);
  assert.deepEqual((await audit(true)).unknown, [run.core.requestId]);
  assert.equal((await requests.artifacts(operator, 'run')).integrity.binding, 'unknown');
  await atomicJson(manifest, inventory);
  assert.deepEqual((await audit(true)).repaired, [run.core.requestId]);
  const after = await fs.readFile(file, 'utf8');
  assert.deepEqual((await audit(true)).repaired, []);
  assert.equal(await fs.readFile(file, 'utf8'), after);
  assert.equal((await readJson(registry))[0].version, changed);
  const selected = (await requests.artifacts(operator, 'run')).resources;
  assert.deepEqual(selected.map(r => r.version), items.map(i => i.sha256));
  await assert.rejects(owners.files.read(selected[0], 0), { kind: 'stale' });
  await fs.unlink(path.join(root, rows[1].storage));
  assert.deepEqual((await audit(true)).unknown, [run.core.requestId]);
  await assert.rejects(owners.files.read(selected[1], 0), { code: 'ENOENT' });
});

test('a truncated operation cannot shadow an unrelated registered CSV, leak old rows or authorize cleanup', async t => {
  const { root, requests, owners, file } = await fixture(t);
  await fs.writeFile(path.join(root, 'data.csv'), 'value\n42\n');
  const row = await owners.files.register('data.csv', { operationId: 'independent' }, 'available');
  await requests.check(operator, 'run');
  const original = await fs.readFile(file);
  const managed = (await owners.files.list()).filter(r => r.provenance.core);
  await atomicJson(path.join(root, '.rho/plugins/resources.json'), [row, ...managed]);
  const pending = path.join(root, '.rho/plugins/pending-snapshots.json');
  await atomicJson(pending, [managed[0].version]);
  await fs.writeFile(file, original.subarray(0, 180));
  const diagnostics = [];
  assert.deepEqual(await requests.list(operator, diagnostics), []);
  assert.ok(diagnostics.length);
  const { resources, observationIssues } = await owners.files.observeCatalog();
  assert.deepEqual(resources.map(r => r.id), [row.id]);
  assert.match(observationIssues.join(' '), /withheld/);
  assert.equal(Buffer.from((await owners.files.read(row, 0)).data, 'base64').toString(), 'value\n42\n');
  await assert.rejects(owners.files.read(managed[0], 0), { kind: 'unavailable' });
  await assert.rejects(owners.files.register('data.csv', { operationId: 'second' }, 'available'));
  await fs.access(path.join(root, managed[0].storage));
  await fs.writeFile(file, original);
  assert.equal((await owners.files.observeCatalog()).resources.length, 3);
  const retained = path.join(root, managed[0].storage);
  const bytes = await fs.readFile(retained);
  await fs.unlink(retained);
  const incomplete = await requests.artifacts(operator, 'run');
  assert.equal(incomplete.integrity.state, 'verified');
  assert.equal(incomplete.resources[0].availability, 'missing');
  const presence = await owners.files.observeCatalog(undefined, 'presence');
  assert.equal(presence.resources.find(r => r.id === managed[0].id).availability, 'missing');
  assert.equal(incomplete.resources[1].availability, 'available');
  await fs.writeFile(retained, Buffer.alloc(bytes.length));
  assert.equal((await requests.artifacts(operator, 'run')).resources[0].availability, 'unknown');
  await fs.writeFile(retained, bytes);
  assert.equal((await requests.artifacts(operator, 'run')).resources[0].availability, 'available');
});
