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

test('each lane advances monotonically, a combined release moves both pointers together', t => {
  const dir = temporary(t);
  const a = advance(verify(dir), 'rho', { rho: '1.1.0' }, 'a');
  assert.equal(a.desktop, undefined);
  const b = advance(a, 'desktop', { rho: '1.0.0', desktop: '3.0.0' }, 'b');
  assert.deepEqual(b.rho, a.rho);
  const c = advance(b, 'rho', { rho: '1.2.0' }, 'c');
  assert.deepEqual(c.desktop, b.desktop);
  assert.throws(() => advance(c, 'desktop', { desktop: '3.0.1', rho: '0.9.0' }, 'd'), /downgrade/);
  assert.throws(() => advance(c, 'both', { desktop: '3.0.0', rho: '1.3.0' }, 'd'), /already released/);
  const d = advance(c, 'both', { desktop: '3.1.0', rho: '1.3.0' }, 'd');
  assert.equal(d.rho.release, d.desktop.release);
  assert.equal(d.desktop.bundledRho, d.rho.version);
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
    desktop: { version: '2.0.0', bundledRhoSha256: 'b'.repeat(64) } };
  assert.throws(() => publishLocal(store, state, staging, other), /must bundle/);
  other.rho = { ...other.rho, sha256: other.desktop.bundledRhoSha256 };
  assert.throws(() => publishLocal(store, state, staging, other), /different bytes/);
  assert.deepEqual(verify(store), state);
  const { dir } = inspect(store, state.rho.release);
  fs.appendFileSync(join(dir, 'platforms/test.tgz'), 'changed');
  assert.throws(() => verify(store), /files changed/);
  fs.appendFileSync(join(dir, 'release.json'), ' ');
  assert.throws(() => verify(store), /record changed/);
});
