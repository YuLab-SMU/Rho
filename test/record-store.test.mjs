import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { lease } from '../dist/state.js';
import { ProjectStore } from '../dist/storage/store.js';
import { reader, storeLimits } from '../dist/storage/policy.js';
import { mountedVolume, volume } from '../dist/storage/volume.js';

async function fixture(t, limits) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-store-')));
  const dir = path.join(root, '.rho'), file = path.join(dir, 'db/records.sqlite');
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const release = await lease(dir);
  const opts = { file, nonce: release.nonce, format: 4, limits };
  const stores = [];
  const open = async (overrides = {}) => {
    const store = await ProjectStore.open({ ...opts, ...overrides });
    stores.push(store);
    return store;
  };
  t.after(async () => { for (const store of stores) await store.close(); await release(); await fs.rm(root, { recursive: true, force: true }); });
  return { open, root, file, dir };
}
const row = (id, body, expected = null) => ({ kind: 'note', id, body, expected });
const batch = {
  changes: [row('a', { text: '中文' }), row('b', true)],
  receipt: { changeId: 'once', digest: 'one', result: { ok: true } },
  events: [{ type: 'notes.changed', subject: 'a', principal: 'operator' }],
};

test('local removable media, network mounts and project ownership are distinct', async t => {
  const mounts = '/dev/disk1 on / (apfs, local)\n/dev/disk2 on /Volumes/USB (exfat, local)\nuser on /Volumes/USB/share (smbfs, nodev)';
  assert.equal(mountedVolume('/Volumes/USB/project', mounts), 'local');
  assert.equal(mountedVolume('/Volumes/USB/share/project', mounts), 'network');
  const { root, dir } = await fixture(t);
  assert.equal(await volume(root), 'local');
  await assert.rejects(lease(dir), { kind: 'conflict' });
});

if (process.platform === 'win32') test('Windows verifies a local project without PowerShell on PATH', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'Rho 测试 01-'));
  t.after(() => fs.rmdir(root));
  const previous = process.env.PATH;
  try {
    process.env.PATH = root;
    assert.equal(await volume(root), 'local');
    assert.equal(await volume(path.join(root, 'missing')), 'unknown');
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
});

test('one receipt, transaction, event and version, with owner isolation and bounded reads', async t => {
  const { open, file } = await fixture(t, { ...storeLimits, pending: 1, retainActivity: 2, retainEvents: 2 });
  const seen = [];
  const store = await open({ create: true, onCommit: n => seen.push(n) });
  const owner = store.owner('rho');
  const first = owner.commit(batch);
  await assert.rejects(owner.commit(batch), { kind: 'limit' });
  const result = await first;
  assert.deepEqual(result, { state: 'committed', version: 1, cursor: 1 });
  assert.deepEqual(await owner.commit(batch), { state: 'repeated', result: { ok: true } });
  assert.equal((await owner.commit({ ...batch, receipt: { ...batch.receipt, digest: 'two' } })).state, 'conflict');
  assert.equal((await owner.commit({ changes: [row('c', 1), row('a', false)] })).state, 'stale');
  assert.equal(owner.read('note', 'c'), null);
  assert.deepEqual(seen, [1]);
  assert.equal(store.owner('kernel').read('note', 'a'), null);
  const value = owner.read('note', 'a');
  value.body.text = 'changed';
  assert.equal(owner.read('note', 'a').body.text, '中文');
  await owner.commit({ changes: [row('a', null, 1)] });
  await owner.commit({ changes: [row('a', { text: 'new' })] });
  assert.equal(owner.read('note', 'a').body.text, 'new');
  assert.equal((await owner.commit({ changes: [row('a', false, 1)] })).state, 'stale');
  for (let i = 0; i < 3; i++) await store.activity({ principal: 'agent:p', method: 'document.read', outcome: 'returned', at: String(i) });
  assert.deepEqual(store.events('p').map(e => e.cursor), [3, 4]);
  assert.deepEqual(owner.list('activity').map(e => e.body.cursor), [2, 3]);
  const backup = await store.backup();
  assert.equal(await store.backup(), backup);
  const copy = reader(path.join(path.dirname(file), backup), 4);
  try {
    assert.throws(() => copy.exec('DELETE FROM record'));
    assert.equal(copy.prepare('SELECT COUNT(*) n FROM receipt').get().n, 1);
  } finally { copy.close(); }
  await store.close();
  const reopened = await open();
  assert.equal(reopened.owner('rho').read('note', 'a').body.text, 'new');
});

test('a full database and oversized record roll back the complete transaction', async t => {
  const { open } = await fixture(t, { databaseBytes: 131072, recordBytes: 300000 });
  const store = await open({ create: true });
  const owner = store.owner('rho');
  await owner.commit(batch);
  for (const bytes of [200000, 400000]) {
    await assert.rejects(owner.commit({ changes: [row('a', false, 1), row('too-large', 'x'.repeat(bytes))] }), { kind: 'limit' });
    assert.equal(owner.read('note', 'a').body.text, '中文');
    assert.equal(owner.read('note', 'too-large'), null);
  }
});

for (const stopAt of ['row', 'event', 'receipt', 'before-commit', 'after-commit']) {
  test('writer loss at ' + stopAt + ' leaves one observable outcome and no replay', async t => {
    const { open } = await fixture(t);
    const store = await open({ create: true, stopAt });
    await assert.rejects(store.owner('rho').commit(batch), { kind: 'unknown' });
    await store.close();
    const reopened = await open();
    const committed = stopAt === 'after-commit';
    assert.equal(!!reopened.receipt('rho', 'once'), committed);
    assert.equal(reopened.owner('rho').list('note').length, committed ? 2 : 0);
    assert.equal(reopened.events('p').length, committed ? 1 : 0);
  });
}

test('a checkpointed WAL shrinks on reuse so old space does not trigger another checkpoint on every read', async t => {
  const { open, file } = await fixture(t, { checkpointPages: 128 });
  const store = await open({ create: true });
  const owner = store.owner('rho');
  const bytes = 'a'.repeat(192 * 1024);
  assert.equal((await owner.commit({ changes: [row('large', bytes)] })).state, 'committed');
  assert.ok((await fs.stat(file + '-wal')).size >= 128 * 1024);
  assert.equal((await owner.commit(batch)).state, 'committed');
  assert.ok((await fs.stat(file + '-wal')).size < 128 * 1024);
  await store.close();
  const next = await open();
  assert.equal(next.owner('rho').read('note', 'large').body, bytes);
  assert.deepEqual(next.receipt('rho', 'once').result, { ok: true });
});

test('corruption and a disappeared live WAL never create an empty replacement', async t => {
  const { open, file } = await fixture(t);
  const store = await open({ create: true });
  await store.owner('rho').commit(batch);
  await store.close();
  const before = await fs.readFile(file);
  await fs.writeFile(file + '.open', 'unclean-stop');
  await assert.rejects(open(), { kind: 'storage' });
  assert.deepEqual(await fs.readFile(file), before);
  await fs.unlink(file + '.open');
  const broken = Buffer.from(before);
  broken.fill(0, 0, 80);
  await fs.writeFile(file, broken);
  await assert.rejects(open(), { kind: 'storage' });
  assert.deepEqual(await fs.readFile(file), broken);
});

test('backup refuses an externally linked file and never changes its contents', async t => {
  const { open, root, file } = await fixture(t);
  const store = await open({ create: true });
  const target = path.join(root, 'external');
  await fs.writeFile(target, 'keep me');
  await fs.link(target, path.join(path.dirname(file), 'backup-' + new Date().toISOString().slice(0, 10) + '.sqlite'));
  await assert.rejects(store.backup(), { kind: 'scope' });
  assert.equal(await fs.readFile(target, 'utf8'), 'keep me');
});

test('service metadata swaps multiple owners with one receipt and rejects a stale component', async t => {
  const { open } = await fixture(t);
  const store = await open({ create: true });
  const rows = [
    { owner: 'rho', name: 'rho/selection.json', expected: null, body: { n: 1 } },
    { owner: 'documents', name: 'plugins/documents/item.json', expected: null, body: { text: 'edit' } },
  ];
  const a = store.owner('rho'), b = store.owner('documents');
  assert.equal((await store.commitMetadata('first', rows)).state, 'committed');
  assert.equal((await store.commitMetadata('first', rows)).state, 'repeated');
  assert.equal(a.read('metadata', rows[0].name).version, 1);
  assert.equal(b.read('metadata', rows[1].name).version, 1);
  const changes = [{ ...rows[0], expected: 1, body: { n: 2 } }, rows[1]];
  assert.equal((await store.commitMetadata('first', changes)).state, 'conflict');
  assert.equal((await store.commitMetadata('second', changes)).state, 'stale');
  assert.equal(a.read('metadata', rows[0].name).body.n, 1);
  assert.equal(store.events('p').length, 1);
  assert.equal(store.receipt('rho', 'restore:second'), undefined);
});

test('the record byte budget evicts older rows, bypasses oversized values and resets on close', async t => {
  const limit = Buffer.byteLength(JSON.stringify('中文'));
  const { open } = await fixture(t, { cachedBytes: limit });
  const store = await open({ create: true });
  const notes = store.owner('rho');
  const values = [row('a', '中文'), row('b', 'second'), row('large', '中文。')];
  assert.equal((await notes.commit({ changes: values })).state, 'committed');
  for (const name of ['a', 'b', 'large']) {
    assert.equal(notes.read('note', name).body, values.find(item => item.id === name).body);
    assert.equal(store.used, limit);
    assert.deepEqual([...store.cache.values()].map(item => item.row.id), [name === 'a' ? 'a' : 'b']);
  }
  const old = notes.read('note', 'b');
  await notes.commit({ changes: [row('b', 'new', old.version)] });
  assert.equal(notes.read('note', 'b').body, 'new');
  assert.equal(store.used, Buffer.byteLength(JSON.stringify('new')));
  await store.close();
  assert.equal(store.cache.size, 0);
  assert.equal(store.used, 0);
});

test('idle WAL checkpoint folds commits into the main database, waits out pinned readers, and preserves crash reopen', async t => {
  const { open, root, file } = await fixture(t, { idleCheckpointMs: 80, backupCheckMs: 60_000 });
  const store = await open({ create: true });
  const owner = store.owner('rho');
  assert.equal((await owner.commit(batch)).state, 'committed');
  const waitFor = async (check, label) => {
    for (let i = 0; i < 60; i++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('Timed out waiting for ' + label);
  };
  const standaloneCount = async tag => {
    const copy = path.join(root, `standalone-${tag}.sqlite`);
    await fs.copyFile(file, copy);
    try {
      const view = reader(copy, 4);
      try { return view.prepare('SELECT COUNT(*) n FROM record').get().n; }
      finally { view.close(); }
    } catch {
      return null;
    } finally { await fs.rm(copy, { force: true }); }
  };
  assert.equal(await standaloneCount('before'), null);
  await waitFor(async () => (await standaloneCount('first')) === 2, 'idle checkpoint to fold first commit');
  assert.ok((await fs.stat(file + '-wal')).size > 0);
  const pinned = reader(file, 4);
  try {
    pinned.exec('BEGIN');
    assert.equal(pinned.prepare('SELECT COUNT(*) n FROM record').get().n, 2);
    assert.equal((await owner.commit({ changes: [row('c', { text: 'held' })] })).state, 'committed');
    await waitFor(() => store.warning === 'A reader is delaying WAL checkpoint.', 'pinned reader warning');
    assert.equal(await standaloneCount('held'), 2);
    pinned.exec('ROLLBACK');
  } finally { pinned.close(); }
  await waitFor(async () => store.warning === undefined && (await standaloneCount('released')) === 3, 'idle checkpoint retry after reader release');
  // Simulate an abrupt process stop after idle checkpoint (leaving .open behind): reopen must still succeed.
  await store.worker.terminate();
  const reopened = await open();
  assert.equal(reopened.owner('rho').read('note', 'c').body.text, 'held');
  assert.deepEqual(reopened.receipt('rho', 'once').result, { ok: true });
});

test('a continuously open store creates daily backups as UTC days advance and trims old copies', async t => {
  let day = '2026-12-20';
  const { open, file } = await fixture(t, { idleCheckpointMs: 30, backupCheckMs: 40, backupDays: 2 });
  const store = await open({ create: true, today: () => day });
  const owner = store.owner('rho');
  const dir = path.dirname(file);
  const backups = async () => (await fs.readdir(dir)).filter(name => /^backup-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort();
  const waitBackups = async expected => {
    for (let i = 0; i < 60; i++) {
      const list = await backups();
      if (JSON.stringify(list) === JSON.stringify(expected)) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.deepEqual(await backups(), expected);
  };
  assert.equal((await owner.commit({ changes: [row('d1', 1)] })).state, 'committed');
  await waitBackups(['backup-2026-12-20.sqlite']);
  day = '2026-12-21';
  assert.equal((await owner.commit({ changes: [row('d2', 2)] })).state, 'committed');
  await waitBackups(['backup-2026-12-20.sqlite', 'backup-2026-12-21.sqlite']);
  day = '2026-12-22';
  // No new write on day 3: no redundant backup should be created.
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.deepEqual(await backups(), ['backup-2026-12-20.sqlite', 'backup-2026-12-21.sqlite']);
  assert.equal((await owner.commit({ changes: [row('d3', 3)] })).state, 'committed');
  await waitBackups(['backup-2026-12-21.sqlite', 'backup-2026-12-22.sqlite']);
  const newest = reader(path.join(dir, 'backup-2026-12-22.sqlite'), 4);
  try {
    assert.equal(newest.prepare('SELECT COUNT(*) n FROM record').get().n, 3);
  } finally { newest.close(); }
});
