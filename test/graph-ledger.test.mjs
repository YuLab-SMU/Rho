import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { WorkLayersService } from '../dist/graph/service.js';
import { lease } from '../dist/state.js';

const notes = (...files) => '# Project notes\n\n## Analysis\n\n### Key results\n' +
  files.map((item, i) => '- ' + item + ' count = ' + (i + 1) + ' (`' + item + '.csv`).\n').join('');
const cli = path.resolve(import.meta.dirname, '../dist/cli.js');
const exists = file => fs.access(file).then(() => true, () => false);
async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-graph-ledger-')));
  const root = path.join(dir, 'project'), stateDir = path.join(dir, '.service');
  const project = { root, id: 'isolated' };
  await fs.mkdir(root);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const put = (file, text) => fs.writeFile(path.join(root, file), text);
  const write = (...files) => put('project-notes.md', notes(...files));
  for (const item of ['first', 'prior', 'latest']) await put(item + '.csv', 'v\n1\n');
  const file = path.join(root, '.rho/rho/claims-ledger.json');
  const rows = async () => JSON.parse(await fs.readFile(file, 'utf8')).entries;
  const reader = ledgerLimits => {
    const graph = new WorkLayersService({ ledgerLimits });
    t.after(() => graph.close());
    return ports => graph.syncProject(project, ports);
  };
  const args = (sub = 'read', ...flags) => [cli, 'graph', sub, root, '--state-dir', stateDir, '--json', ...flags];
  const cold = (...options) => JSON.parse(execFileSync(process.execPath, args(...options), { encoding: 'utf8' }));
  return { dir, root, stateDir, file, rows, write, put, reader, args, cold };
}

for (const online of [true, false]) {
  test('an old CLI proposal cannot replace a newer ' + (online ? 'service' : 'offline CLI') + ' binding', async t => {
    const { dir, stateDir, write, rows: legacyRows, args, cold } = await fixture(t);
    let read = cold, rows = legacyRows;
    if (online) {
      const service = await new RhoService({ root: dir, stateDir, example: false }).start();
      t.after(() => service.close());
      const client = new RhoClient({ url: service.url, token: service.adminToken });
      const project = await client.call('project.open', { path: 'project' });
      rows = () => service.plugins.records.get(project.id).value('rho/claims-ledger.json').entries;
      read = () => client.call('project.graph.read', { projectId: project.id });
    }
    await write('first');
    await read();
    const birth = (await rows())[0].firstSeenAt;
    await write('prior');
    const child = spawn(process.execPath, ['--import', new URL('./fixtures/graph-claim-barrier.mjs', import.meta.url).href, ...args()],
      { env: { ...process.env, RHO_TEST_BARRIER: dir }, stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.on('data', b => { output += b; });
    const done = once(child, 'close');
    try {
      while (!await exists(path.join(dir, 'waiting'))) {
        assert.equal(child.exitCode, null, 'CLI did not reach the barrier');
        await pause(10);
      }
      await write('latest');
      await read();
      const committed = await rows();
      assert.ok(committed.some(row => row.boundResourcesJson.includes('latest.csv')));
      assert.equal(committed[0].firstSeenAt, birth);
      await fs.writeFile(path.join(dir, 'continue'), '');
      assert.equal((await done)[0], 0);
      if (online) assert.match(JSON.parse(output).observationIssues.join(' '), /not persisted/);
      assert.deepEqual(await rows(), committed);
    } finally {
      if (child.exitCode == null) { child.kill(); await done; }
    }
  });
}

test('observe-only and hooks leave a plain folder alone. Offline CLI baselines survive a busy lease and a content change', async t => {
  const { root, rows, write, put, cold } = await fixture(t);
  await write('first');
  const dir = path.join(root, '.rho');
  assert.match(cold('read', '--read-only').observationIssues.join(' '), /not persisted/);
  assert.match(cold('digest', '--hook-json').hookSpecificOutput.additionalContext, /not persisted/);
  assert.equal(await exists(dir), false);
  assert.equal(cold().observationIssues, undefined);
  assert.deepEqual(await fs.readdir(dir), ['rho']);
  const initial = await rows();
  const release = await lease(dir);
  try {
    await write('latest');
    assert.match(cold().observationIssues.join(' '), /not persisted/);
    assert.deepEqual(await rows(), initial);
  } finally { await release(); }
  await write('first');
  await put('first.csv', 'v\n2\n');
  assert.equal(cold().counts.staleClaims, 1);
});

test('changed notes source, equal-size file replacement and workspace restore invalidate pending proposals', async t => {
  const { reader, rows, file, put } = await fixture(t);
  let source = 'disk', version = 1;
  const read = reader();
  const modifiedAt = Date.now();
  const buffer = () => ({ text: notes('first'), modifiedAt, source, version });
  const blocked = await read({ readNotesBuffer: async () => ({ ...buffer(), version: version++ }) });
  assert.match(blocked.projection.observationIssues.join(' '), /unconfirmed/);
  assert.equal(await exists(file), false);
  let current = true;
  const restoring = await read({ currentEpoch: () => current, readNotesBuffer: async () => buffer(),
    readTerminalCommands: async () => { current = false; return []; } });
  assert.ok(restoring.projection.observationIssues);
  assert.equal(await exists(file), false);
  let changed = false;
  const ports = { readNotesBuffer: async () => buffer(), readConsoleCommands: async () => {
    if (!changed) {
      changed = true;
      source = 'buffer';
      await put('first.csv', 'v\n2\n');
    }
    return [];
  } };
  const final = await read(ports);
  assert.equal(final.projection.observationIssues, undefined);
  const pin = JSON.parse((await rows())[0].boundResourcesJson)['first.csv'];
  assert.equal(pin.sha256, createHash('sha256').update('v\n2\n').digest('hex'));
  assert.equal((await read(ports)).l2Hit, true);
});

test('corruption, future formats, unreadable paths and budgets preserve the original ledger', async t => {
  const { reader, file, write } = await fixture(t);
  await write('first');
  const read = reader();
  await read();
  const valid = await fs.readFile(file, 'utf8');
  const broken = JSON.parse(valid);
  broken.entries[0].boundResourcesJson = '{';
  for (const [raw, issue, limits] of [['{', /corrupt/], [JSON.stringify(broken), /corrupt/],
    [valid.replace('"schemaVersion":1', '"schemaVersion":9'), /unsupported/],
    [valid, /byte limit/, { maxBytes: 10 }], [valid, /deadline/, { maxReadMs: 0 }]]) {
    await fs.writeFile(file, raw);
    const observe = limits ? reader(limits) : read;
    const first = await observe();
    assert.match(first.projection.observationIssues.join(' '), issue);
    assert.equal(first.projection.claims[0].staleFiles[0].reason, 'unverified');
    assert.equal((await observe()).l2Hit, false);
    assert.equal(await fs.readFile(file, 'utf8'), raw);
  }
  await fs.rm(file);
  await fs.mkdir(file);
  assert.match((await read()).projection.observationIssues.join(' '), /unsafe path/);
  assert.ok((await fs.stat(file)).isDirectory());
});

test('capacity retires inactive claims but never silently discards an active binding', async t => {
  const { reader, write, rows } = await fixture(t);
  const read = reader({ maxEntries: 1 });
  await write('first');
  await read();
  const old = await rows();
  await write('first', 'latest');
  assert.match((await read()).projection.observationIssues.join(' '), /capacity.*lines/);
  assert.deepEqual(await rows(), old);
  await write();
  await read();
  await write('A wholly different result with its own context and purpose');
  const next = await read();
  assert.equal(next.projection.observationIssues, undefined);
  assert.equal((await rows()).length, 1);
  assert.notEqual((await rows())[0].boundResourcesJson, old[0].boundResourcesJson);
});

test('a disposable schema upgrade preserves uncommitted SQLite history through a failed migration and retry', async t => {
  const { reader, write, file, cold, root, rows } = await fixture(t);
  const { WorkGraphSqliteStore } = await import('../dist/graph/sqlite-store.js');
  const { DatabaseSync: Database } = await import('node:sqlite');
  await write('first');
  await reader()();
  const initial = await rows();
  const sql = new WorkGraphSqliteStore(root);
  if (sql.degradedInMemory) { sql.close(); t.skip('No native SQLite'); return; }
  sql.upsertClaimLedger(initial);
  sql.close();
  const db = new Database(sql.dbPath);
  db.exec('PRAGMA user_version = 201');
  db.close();
  await fs.rm(file);
  await fs.writeFile(path.join(root, 'first.csv'), 'v\n3\n');
  const release = await lease(path.join(root, '.rho'));
  try {
    const observed = cold();
    assert.equal(observed.counts.staleClaims, 1);
    assert.equal(await exists(file), false);
  } finally { await release(); }
  assert.equal(cold().counts.staleClaims, 1);
  assert.equal((await rows())[0].boundResourcesJson, initial[0].boundResourcesJson);
});

test('a visual scan by an observation-only client leaves the baseline to the author', async t => {
  const { dir, stateDir, write } = await fixture(t);
  const service = await new RhoService({ root: dir, stateDir, example: false, port: 0 }).start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const { id: projectId } = await admin.call('project.open', { path: 'project' });
    const scoped = new RhoClient(await service.agentConnection(projectId, 'observer', path.join(dir, 'grant.json'),
      ['visual.read', 'graph.read']));
    await write('first');
    // Stop after constructing the scan input. No browser or image is needed.
    let observed = false;
    service.visualLens.read = async (_url, _project, _body, context) => {
      observed = !!context?.perspective;
      return {};
    };
    await scoped.call('visual.read', { projectId, mode: 'scan', preset: 'integrity' });
    assert.ok(observed);
    assert.equal(service.plugins.records.get(projectId).value('rho/claims-ledger.json'), undefined);
    const read = await scoped.call('graph.read', { projectId });
    assert.match(read.observationIssues.join(' '), /not persisted/);
    assert.equal(service.plugins.records.get(projectId).value('rho/claims-ledger.json'), undefined);
    await admin.call('project.graph.read', { projectId });
    assert.ok(service.plugins.records.get(projectId).value('rho/claims-ledger.json').entries.length);
  } finally { await service.close({ stopSessions: true }); }
});
