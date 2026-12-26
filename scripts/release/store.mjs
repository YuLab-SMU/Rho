// Local rehearsals have one atomic pointer for both release channels.
// Everything it references is immutable. A failed build never moves a pointer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { compare, lanes, read, version, write } from './versions.mjs';
import { target } from '../../desktop/platform.cjs';
import { validOffer } from '../../desktop/updates.cjs';

export function hash(file, algorithm = 'sha256', encoding = 'hex') {
  const digest = createHash(algorithm);
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (let n; (n = fs.readSync(fd, chunk)) > 0;) digest.update(chunk.subarray(0, n));
    return digest.digest(encoding);
  } finally { fs.closeSync(fd); }
}

const empty = () => ({ format: 'rho.local-channels/2', desktops: {}, history: [] });
export function advance(state, mode, selected, id, platforms = []) {
  const selectedLanes = lanes(mode);
  assert.equal(platforms.length > 0, selectedLanes.includes('desktop'), 'Select targets for desktop batches only');
  assert.equal(new Set(platforms).size, platforms.length, 'Repeated desktop target');
  const next = { ...state, desktops: { ...state.desktops }, history: [...state.history, id] };
  const rho = version(selected.rho);
  if (selectedLanes.includes('rho')) {
    if (state.rho) assert.ok(compare(rho, state.rho.version) > 0, 'rho already released or newer');
    next.rho = { version: rho, release: id };
  }
  for (const platform of platforms) {
    target(platform);
    const previous = state.desktops[platform], desktop = version(selected.desktop);
    if (previous) {
      assert.ok(compare(desktop, previous.version) > 0, platform + ' already released or newer');
      assert.ok(compare(rho, previous.bundledRho) >= 0, 'Bundled Rho downgrade');
    }
    next.desktops[platform] = { version: desktop, release: id, bundledRho: rho };
  }
  return next;
}

function inventory(dir) {
  return fs.readdirSync(dir, { recursive: true }).sort().flatMap(name => {
    if (name === 'release.json') return [];
    const file = join(dir, name), stat = fs.lstatSync(file);
    if (stat.isDirectory()) return [];
    assert.ok(stat.isFile(), 'Only ordinary files in a release');
    return [{ file: name.replaceAll('\\', '/'), bytes: stat.size, sha256: hash(file) }];
  });
}

export function inspect(store, id) {
  assert.match(id, /^[a-f0-9]{64}$/);
  const dir = join(store, id), file = join(dir, 'release.json');
  assert.equal(hash(file), id, 'Release record changed');
  const release = read(file);
  assert.ok(['rho.local-release/1', 'rho.local-release/2'].includes(release.format));
  if (release.mode !== 'desktop') {
    const archive = release.files.find(f => f.file === 'platforms/' + release.rho.filename);
    assert.equal(archive?.sha256, release.rho.sha256, 'Rho archive must match the selected release');
  }
  assert.deepEqual(inventory(dir), release.files, 'Release files changed');
  if (release.format === 'rho.local-release/2') {
    for (const [platform, receipt] of Object.entries(release.desktops ?? {})) {
      const spec = target(platform), base = join(dir, 'desktop', platform);
      const record = read(join(base, 'desktop-composition.json'));
      assert.equal(record.platform, platform);
      assert.equal(receipt.platform, platform);
      assert.equal(receipt.archivesVerified, true);
      assert.equal(record.desktop.commit, release.commit);
      assert.equal(record.desktop.localOverride, null);
      assert.equal(record.desktop.version, release.versions.desktop);
      assert.equal(record.rho.sha256, release.rho.sha256);
      assert.equal(record.rho.version, release.versions.rho);
      assert.equal(record.serviceSha256, receipt.serviceSha256);
      const feed = read(join(base, spec.feed));
      assert.ok(validOffer(feed, platform) && feed.version === receipt.version, 'Unexpected update manifest');
      const file = join(base, feed.files[0].url);
      assert.equal(fs.statSync(file).size, feed.files[0].size);
      assert.equal(hash(file, 'sha512', 'base64'), feed.files[0].sha512, 'Update payload checksum');
      if (spec.os === 'win32') {
        for (const item of [file + '.blockmap', file.replace(/\.exe$/, '.zip')])
          assert.ok(fs.statSync(item).size > 0, 'Incomplete Windows package');
      }
    }
  }
  return { dir, release };
}

// There can be many desktop versions for one Rho version, but never two
// different Rho archives for the same version, even across separate batches.
function bind(known, release) {
  const { rho, versions, mode } = release;
  assert.equal(rho.version, versions.rho);
  assert.match(rho.sha256, /^[0-9a-f]{64}$/);
  if (known.has(rho.version)) assert.equal(known.get(rho.version), rho.sha256, 'Rho version already identifies different bytes');
  known.set(rho.version, rho.sha256);
  const receipts = release.format === 'rho.local-release/1' && release.desktop
    ? { 'darwin-arm64': release.desktop } : release.desktops ?? {};
  const platforms = Object.keys(receipts);
  assert.equal(platforms.length > 0, mode !== 'rho', 'Missing or unexpected desktop receipts');
  for (const receipt of Object.values(receipts)) {
    assert.equal(receipt.version, versions.desktop);
    assert.equal(receipt.bundledRhoSha256, rho.sha256, 'Desktop must bundle the selected Rho');
    assert.match(release.commit, /^[a-f0-9]{40}$/);
    // Completing a release on another platform must use the original
    // desktop sources and exact application, even across separate batches.
    const key = 'desktop-' + versions.desktop;
    const identity = [release.commit, rho.version, rho.sha256];
    if (known.has(key)) assert.deepEqual(known.get(key), identity, 'Desktop version already identifies other inputs');
    known.set(key, identity);
  }
  return platforms;
}

export function verify(store, pending) {
  const file = join(store, 'channels.json');
  const state = fs.existsSync(file) ? read(file) : empty();
  const known = new Map();
  let expected = empty();
  for (const id of state.history) {
    const { release } = inspect(store, id);
    expected = advance(expected, release.mode, release.versions, id, bind(known, release));
  }
  if (pending) bind(known, pending);
  if (state.format === 'rho.local-channels/1') {
    const { desktop, ...rest } = state;
    assert.deepEqual({ ...rest, format: expected.format, desktops: desktop ? { 'darwin-arm64': desktop } : {} },
      expected, 'Legacy channel history mismatch');
  } else assert.deepEqual(state, expected, 'Channel history mismatch');
  return expected;
}

export function publishLocal(store, state, staging, release) {
  assert.deepEqual(verify(store, release), state, 'Channels moved while preparing the release');
  const record = join(staging, 'release.json');
  write(record, { ...release, format: 'rho.local-release/2', files: inventory(staging) });
  const id = hash(record);
  const next = advance(state, release.mode, release.versions, id, Object.keys(release.desktops ?? {}));
  const target = join(store, id);
  if (!fs.existsSync(target)) fs.renameSync(staging, target);
  inspect(store, id);
  const pointer = join(store, '.lock', 'next.json');
  write(pointer, next);
  fs.renameSync(pointer, join(store, 'channels.json'));
  return next;
}
