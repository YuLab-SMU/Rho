// Local rehearsals have one atomic pointer for both release channels.
// Everything it references is immutable. A failed build never moves a pointer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { compare, lanes, read, version, write } from './versions.mjs';

export function hash(file, algorithm = 'sha256', encoding = 'hex') {
  const digest = createHash(algorithm);
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (let n; (n = fs.readSync(fd, chunk)) > 0;) digest.update(chunk.subarray(0, n));
    return digest.digest(encoding);
  } finally { fs.closeSync(fd); }
}

const empty = () => ({ format: 'rho.local-channels/1', history: [] });
export function advance(state, mode, selected, id) {
  const next = { ...state, history: [...state.history, id] };
  for (const lane of lanes(mode)) {
    const value = version(selected[lane]);
    if (state[lane]) assert.ok(compare(value, state[lane].version) > 0, lane + ' already released or newer');
    next[lane] = { version: value, release: id };
  }
  if (mode !== 'rho') {
    next.desktop.bundledRho = version(selected.rho);
    if (state.desktop) assert.ok(compare(selected.rho, state.desktop.bundledRho) >= 0, 'Bundled Rho downgrade');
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
  assert.equal(release.format, 'rho.local-release/1');
  if (release.mode !== 'desktop') {
    const archive = release.files.find(f => f.file === 'platforms/' + release.rho.filename);
    assert.equal(archive?.sha256, release.rho.sha256, 'Rho archive must match the selected release');
  }
  assert.deepEqual(inventory(dir), release.files, 'Release files changed');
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
  if (mode !== 'rho') {
    assert.equal(release.desktop.version, versions.desktop);
    assert.equal(release.desktop.bundledRhoSha256, rho.sha256, 'Desktop must bundle the selected Rho');
  }
}

export function verify(store, pending) {
  const file = join(store, 'channels.json');
  const state = fs.existsSync(file) ? read(file) : empty();
  const known = new Map();
  let expected = empty();
  for (const id of state.history) {
    const { release } = inspect(store, id);
    bind(known, release);
    expected = advance(expected, release.mode, release.versions, id);
  }
  if (pending) bind(known, pending);
  assert.deepEqual(state, expected, 'Channel history mismatch');
  return state;
}

export function publishLocal(store, state, staging, release) {
  assert.deepEqual(verify(store, release), state, 'Channels moved while preparing the release');
  const record = join(staging, 'release.json');
  write(record, { format: 'rho.local-release/1', ...release, files: inventory(staging) });
  const id = hash(record);
  const next = advance(state, release.mode, release.versions, id);
  const target = join(store, id);
  if (!fs.existsSync(target)) fs.renameSync(staging, target);
  inspect(store, id);
  const pointer = join(store, '.lock', 'next.json');
  write(pointer, next);
  fs.renameSync(pointer, join(store, 'channels.json'));
  return next;
}
