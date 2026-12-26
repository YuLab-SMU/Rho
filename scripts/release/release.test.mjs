import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { change, current, read, write } from './versions.mjs';
import { advance, hash, inspect, publishLocal, verify } from './store.mjs';

function temporary(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'rho-releases-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('independent versions change only the selected roots, validate both before writing', t => {
  const root = temporary(t);
  for (const [dir, name] of [[root, '@rho-workspace/rho'], [join(root, 'desktop'), 'rho-desktop']]) {
    fs.mkdirSync(dir, { recursive: true });
    const pkg = { name, version: '0.5.9', devDependencies: { tool: '1.0.0' } };
    write(join(dir, 'package.json'), pkg);
    write(join(dir, 'package-lock.json'), { ...pkg, packages: { '': pkg } });
  }
  const versions = () => [current('rho', root), current('desktop', root)];
  change(root, 'rho', ['0.5.10']);
  assert.deepEqual(versions(), ['0.5.10', '0.5.9']);
  change(root, 'desktop', ['1.0.0']);
  assert.deepEqual(versions(), ['0.5.10', '1.0.0']);
  for (const bad of ['0.9.0', '1.0.0', '1.00.1', '2', '2.0.0-beta.1', '../2.0.0']) {
    assert.throws(() => change(root, 'both', ['0.6.0', bad]));
    assert.deepEqual(versions(), ['0.5.10', '1.0.0']);
  }
  change(root, 'both', ['0.6.0', '1.0.1']);
  assert.deepEqual(versions(), ['0.6.0', '1.0.1']);
  const file = join(root, 'desktop/package-lock.json');
  const lock = read(file);
  assert.deepEqual(lock.packages[''].devDependencies, { tool: '1.0.0' });
  lock.packages[''].version = '1.0.0';
  write(file, lock);
  assert.throws(() => current('desktop', root), /mismatch/);
  assert.equal(current('rho', root), '0.6.0');
});

const mac = 'darwin-arm64', win = 'win32-x64';

test('desktop targets advance independently, grouped updates share one pointer swap', t => {
  const dir = temporary(t);
  const a = advance(verify(dir), 'rho', { rho: '1.1.0' }, 'a');
  assert.deepEqual(a.desktops, {});
  const v = { rho: '1.0.0', desktop: '3.0.0' };
  const b = advance(a, 'desktop', v, 'b', [mac]);
  assert.deepEqual(b.rho, a.rho);
  const c = advance(b, 'desktop', v, 'c', [win]);
  assert.deepEqual(c.desktops[mac], b.desktops[mac]);
  assert.equal(c.desktops[win].release, 'c');
  assert.throws(() => advance(c, 'desktop', v, 'd', [mac]), /already released/);
  assert.throws(() => advance(c, 'desktop', v, 'd', [mac, mac]), /Repeated/);
  assert.throws(() => advance(c, 'desktop', v, 'd', ['win32-arm64']), /Unsupported/);
  assert.throws(() => advance(c, 'desktop', v, 'd', []), /Select targets/);
  assert.throws(() => advance(c, 'desktop', { desktop: '3.0.1', rho: '0.9.0' }, 'd', [win]), /downgrade/);
  const d = advance(c, 'both', { desktop: '3.1.0', rho: '1.3.0' }, 'd', [mac, win]);
  for (const platform of [mac, win]) {
    assert.equal(d.rho.release, d.desktops[platform].release);
    assert.equal(d.desktops[platform].bundledRho, d.rho.version);
  }
  assert.throws(() => advance(d, 'both', { ...v, rho: '1.4.0' }, 'e', [win, mac]), /already released/);
  assert.deepEqual(advance(d, 'rho', { rho: '1.5.0' }, 'e').desktops, d.desktops);
});

test('failed promotions preserve both channels, changed receipts and archives fail verification', t => {
  const store = temporary(t), lock = join(store, '.lock');
  fs.mkdirSync(lock);
  const staging = join(lock, 'release');
  fs.mkdirSync(staging);
  fs.mkdirSync(join(staging, 'platforms'));
  const archive = join(staging, 'platforms/test.tgz');
  fs.writeFileSync(archive, 'frozen');
  const original = { mode: 'rho', versions: { rho: '1.0.0' }, rho: { version: '1.0.0', filename: 'test.tgz', sha256: hash(archive) } };
  const state = publishLocal(store, verify(store), staging, original);
  fs.mkdirSync(staging);
  const other = { ...original, mode: 'desktop', versions: { ...original.versions, desktop: '2.0.0' },
    desktops: { [mac]: { version: '2.0.0', bundledRhoSha256: 'b'.repeat(64) } } };
  assert.throws(() => publishLocal(store, state, staging, other), /must bundle/);
  other.rho = { ...other.rho, sha256: other.desktops[mac].bundledRhoSha256 };
  assert.throws(() => publishLocal(store, state, staging, other), /different bytes/);
  assert.deepEqual(verify(store), state);
  const { dir } = inspect(store, state.rho.release);
  fs.appendFileSync(join(dir, 'platforms/test.tgz'), 'changed');
  assert.throws(() => verify(store), /files changed/);
  fs.appendFileSync(join(dir, 'release.json'), ' ');
  assert.throws(() => verify(store), /record changed/);
});

test('a legacy history becomes a Mac lane and cannot be rebound to new desktop source or Rho bytes', t => {
  const store = temporary(t);
  const commit = 'a'.repeat(40), rho = { version: '1.0.0', sha256: 'b'.repeat(64) };
  const versions = { rho: rho.version, desktop: '2.0.0' };
  const receipt = { platform: mac, version: versions.desktop, bundledRhoSha256: rho.sha256 };
  const record = join(store, 'release.json');
  write(record, { format: 'rho.local-release/1', commit, mode: 'desktop', versions, rho, desktop: receipt, files: [] });
  const id = hash(record);
  fs.mkdirSync(join(store, id));
  fs.renameSync(record, join(store, id, 'release.json'));
  write(join(store, 'channels.json'), { format: 'rho.local-channels/1', history: [id],
    desktop: { version: versions.desktop, release: id, bundledRho: rho.version } });
  const pending = { mode: 'desktop', commit, versions, rho, desktops: { [win]: { ...receipt, platform: win } } };
  const state = verify(store, pending);
  assert.equal(state.desktops[mac].release, id);
  assert.throws(() => verify(store, { ...pending, commit: 'c'.repeat(40) }), /other inputs/);
  assert.throws(() => verify(store, { ...pending, versions: { ...versions, rho: '1.0.1' },
    rho: { ...rho, version: '1.0.1' } }), /other inputs/);
  assert.equal(read(join(store, 'channels.json')).format, 'rho.local-channels/1');
});

test('a bad second manifest cannot move any channel in a paired batch', t => {
  const store = temporary(t), staging = join(store, '.lock', 'release');
  fs.mkdirSync(join(staging, 'platforms'), { recursive: true });
  fs.writeFileSync(join(staging, 'platforms', 'test.tgz'), 'application');
  const commit = 'a'.repeat(40);
  const rho = { version: '1.0.0', filename: 'test.tgz', sha256: hash(join(staging, 'platforms', 'test.tgz')) };
  const batch = { commit, mode: 'both', rho, versions: { rho: rho.version, desktop: '2.0.0' }, desktops: {} };
  for (const platform of [mac, win]) {
    const dir = join(staging, 'desktop', platform);
    fs.mkdirSync(dir, { recursive: true });
    const serviceSha256 = 'c'.repeat(64), version = batch.versions.desktop;
    batch.desktops[platform] = { platform, version, bundledRhoSha256: rho.sha256, serviceSha256, archivesVerified: true };
    write(join(dir, 'desktop-composition.json'), { platform, desktop: { version, commit, localOverride: null }, rho, serviceSha256 });
    const url = platform === mac ? 'Rho-2.0.0-arm64.zip' : 'Rho-2.0.0-win32-x64.exe';
    fs.writeFileSync(join(dir, url), 'payload');
    const sha512 = hash(join(dir, url), 'sha512', 'base64');
    write(join(dir, platform === mac ? 'latest-mac.yml' : 'latest.yml'),
      { version, files: [{ url, size: 7, sha512: platform === win ? Buffer.alloc(64).toString('base64') : sha512 }] });
  }
  const before = verify(store);
  assert.throws(() => publishLocal(store, before, staging, batch), /payload checksum/);
  assert.deepEqual(verify(store), before);
  assert.ok(!fs.existsSync(join(store, 'channels.json')));
});
