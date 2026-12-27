import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';

const original = '{"cursor":0,"events":[]}\n';
const raw = 'unmanaged 雪\n';
async function fixture(t) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-v4-')));
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const root = path.join(home, 'project'), old = path.join(root, '.rho/rho'), db = path.join(root, '.rho/db');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'draft.md'), 'first');
  async function legacy() {
    await fs.mkdir(old, { recursive: true });
    await fs.writeFile(path.join(old, 'events.json'), original);
    await fs.writeFile(path.join(old, 'private.txt'), raw);
  }
  async function visit(folder, run) {
    const svc = await new RhoService({ root: folder, stateDir: path.join(home, 'service'), example: false,
      coreBinary: '/missing', rscript: '/missing' }).start();
    try {
      const admin = new RhoClient({ url: svc.url, token: svc.adminToken });
      const { id } = await admin.call('project.open', { path: folder });
      await run?.((op, input) => admin.call(op, { projectId: id, ...input }));
    } finally { await svc.close(); }
  }
  return { home, root, old, db, legacy, visit };
}
const invoke = (...args) => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30_000 });
function cli(action, root, to) {
  const result = invoke('dist/cli.js', 'storage', action, root, ...(to ? ['--to', to] : []));
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function blocked(action, root, to) {
  const result = invoke('dist/cli.js', 'storage', action, root, ...(to ? ['--to', to] : []));
  assert.ifError(result.error);
  assert.ok(result.status > 0 && result.stderr, result.stdout);
}
const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));

test('a project nested in a Syncthing folder warns before relying on a live copy', async t => {
  const { home, root } = await fixture(t);
  const { storageWarnings } = await import('../dist/storage/warnings.js');
  await fs.mkdir(path.join(home, '.stfolder'));
  const warnings = (await storageWarnings(root)).filter(row => row.id === 'project-sync');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].remedy, /rho storage backup/);
  assert.deepEqual(await fs.readdir(root), ['draft.md']);
});

if (process.platform === 'win32') test('an external Windows file lock refuses open and leaves the original draft recoverable', { timeout: 90000 }, async t => {
  const { root, old, db, visit } = await fixture(t);
  let documentId;
  await visit(root, async call => {
    documentId = (await call('document.open', { path: 'draft.md' })).id;
    await call('document.edit', { documentId, expectedVersion: 1, edits: [{ from: 0, to: 0, insert: '雪 ' }], undoGroup: 'lock' });
  });
  const file = path.join(db, 'records.sqlite');
  const bytes = await fs.readFile(file), marker = await fs.readFile(old);
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const holder = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference = "Stop"; $file = [IO.File]::Open($env:RHO_TEST_LOCK, "Open", "Read", "None"); ' +
    'try { [Console]::WriteLine("locked"); [Console]::ReadLine() | Out-Null } finally { $file.Dispose() }'],
  { env: { ...process.env, RHO_TEST_LOCK: file }, windowsHide: true });
  const done = once(holder, 'close');
  try {
    const ready = await Promise.race([once(holder.stdout, 'data', { signal: AbortSignal.timeout(15000) }), done]);
    assert.equal(String(ready[0]).trim(), 'locked');
    blocked('check', root);
    await assert.rejects(visit(root));
  } finally {
    holder.stdin.end('\n');
    await done;
  }
  assert.deepEqual(await fs.readFile(file), bytes);
  assert.deepEqual(await fs.readFile(old), marker);
  await visit(root, async call => assert.equal((await call('document.read', { documentId })).content, '雪 first'));
});

test('the shipping service creates a sealed store, preserves drafts in backup and exports later edits', async t => {
  const { root, home, old, db, visit } = await fixture(t);
  assert.equal(cli('plan', root).state, 'new');
  assert.deepEqual(await fs.readdir(root), ['draft.md']);
  const backup = path.join(home, 'backup'), exported = path.join(home, 'legacy');
  let documentId;
  await visit(root, async call => {
    const header = await json(old);
    assert.equal(header.storage, 'rho-sqlite');
    assert.equal(header.format, 4);
    assert.equal(header.minimumRhoVersion, '0.5.34');
    assert.match(header.signature, /^[0-9a-f]{64}$/);
    documentId = (await call('document.open', { path: 'draft.md' })).id;
    await call('document.edit', { documentId, expectedVersion: 1, edits: [{ from: 0, to: 0, insert: '雪 ' }], undoGroup: 'a' });
    assert.equal(cli('check', root).state, 'current');
    blocked('export', root, exported);
    blocked('backup', root, backup);
    blocked('rollback', root);
  });
  blocked('rollback', root);
  blocked('export', root, path.join(root, 'nested'));
  assert.equal(cli('backup', root, backup).state, 'copied');
  assert.deepEqual(cli('check', backup), { ...cli('check', root), root: backup });
  assert.deepEqual(await fs.readFile(path.join(backup, '.rho/db/records.sqlite')), await fs.readFile(path.join(db, 'records.sqlite')));
  assert.equal(cli('export', root, exported).state, 'exported');
  blocked('export', root, exported);
  assert.equal(cli('plan', exported).state, 'legacy');
  for (const folder of [backup, exported]) {
    await visit(folder, async call => assert.equal((await call('document.read', { documentId })).content, '雪 first'));
    assert.equal(await fs.readFile(path.join(folder, 'draft.md'), 'utf8'), 'first');
  }
});

test('legacy plan leaves sources untouched and interrupted rollback restores originals byte for byte', async t => {
  const { root, old, db, legacy, visit } = await fixture(t);
  await legacy();
  const plan = cli('plan', root);
  assert.deepEqual(plan.files.map(f => f.name), ['rho/events.json']);
  assert.deepEqual(await fs.readdir(path.dirname(old)), ['rho']);
  assert.equal(cli('upgrade', root).retained, 1);
  assert.equal(cli('upgrade', root).state, 'current');
  const cut = invoke('--input-type=module', '-e',
    "import { rollback } from './dist/storage/migration.js'; await rollback({root:process.argv[1]},p=>{if(p==='marker') process.exit(72)})", root);
  assert.equal(cut.status, 72, cut.stderr);
  await assert.rejects(visit(root));
  assert.equal(cli('rollback', root).state, 'rolled-back');
  assert.equal(await fs.readFile(path.join(old, 'events.json'), 'utf8'), original);
  assert.equal(await fs.readFile(path.join(old, 'private.txt'), 'utf8'), raw);
  const exit = invoke('--input-type=module', '-e',
    "import { upgrade } from './dist/storage/migration.js'; await upgrade({root:process.argv[1]},4,p=>{if(p==='moved') process.exit(72)})", root);
  assert.equal(exit.status, 72, exit.stderr);
  assert.equal(cli('plan', root).state, 'interrupted');
  await visit(root);
  assert.equal(cli('check', root).state, 'current');
  assert.equal(await fs.readFile(path.join(db, 'original/rho/events.json'), 'utf8'), original);
  assert.equal(await fs.readFile(path.join(db, 'state/private.txt'), 'utf8'), raw);
});

test('damaged imports and misplaced databases stop open without replacing the source or fabricating history', async t => {
  const { root, home, old, db, legacy, visit } = await fixture(t);
  await legacy();
  const events = path.join(old, 'events.json');
  await fs.writeFile(events, '{broken');
  await assert.rejects(visit(root));
  assert.equal(await fs.readFile(events, 'utf8'), '{broken');
  await fs.writeFile(events, original);
  await visit(root);
  const second = path.join(home, 'second');
  await fs.mkdir(second);
  cli('upgrade', second);
  const file = path.join(db, 'records.sqlite'), journal = path.join(db, 'migration.json');
  for (const name of [file, path.join(db, 'state'), journal, old]) {
    await fs.rename(name, name + '-saved');
    await assert.rejects(visit(root));
    await assert.rejects(fs.lstat(name), { code: 'ENOENT' });
    await fs.rename(name + '-saved', name);
  }
  const saved = await fs.readFile(journal);
  await fs.writeFile(journal, JSON.stringify({ ...await json(journal), files: [] }));
  await assert.rejects(visit(root));
  await fs.copyFile(path.join(second, '.rho/db/records.sqlite'), file);
  await fs.writeFile(journal, saved);
  blocked('check', root);
  await assert.rejects(visit(root));
  assert.equal(await fs.readFile(path.join(db, 'original/rho/events.json'), 'utf8'), original);
});

test('a pre-guard reader on PATH is identified from local metadata without running it', async t => {
  const { home } = await fixture(t);
  const { unsafeReader } = await import('../dist/storage/warnings.js');
  const win = process.platform === 'win32';
  const base = win ? path.join(home, 'node_modules/@rho-workspace/rho') : home;
  const dir = win ? home : path.join(home, 'dist');
  await fs.mkdir(win ? base : dir, { recursive: true });
  await fs.writeFile(path.join(dir, win ? 'rho.cmd' : 'rho'), 'exit 1', { mode: 0o700 });
  for (const version of ['0.5.32', '0.5.33', '0.5.34']) {
    await fs.writeFile(path.join(base, 'package.json'), JSON.stringify({ name: '@rho-workspace/rho', version }));
    assert.equal(await unsafeReader(dir), version === '0.5.32' ? version : undefined);
  }
});
