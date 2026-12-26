// Only edit the selected package roots. Choosing a bundled Rho artifact is a
// separate step, so a desktop build never follows the newest npm version.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const read = file => JSON.parse(readFileSync(file, 'utf8'));
export const write = (file, object) => writeFileSync(file, JSON.stringify(object, null, 2) + '\n');
export function version(value) {
  assert.equal(typeof value, 'string', 'Specify a stable release version');
  assert.match(value, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'Use a stable x.y.z version');
  assert.ok(value.split('.').every(n => Number.isSafeInteger(Number(n))));
  return value;
}

export function compare(a, b) {
  const x = version(a).split('.').map(Number), y = version(b).split('.').map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function lanes(mode) {
  assert.ok(['rho', 'desktop', 'both'].includes(mode), 'Choose rho, desktop or both');
  return mode === 'both' ? ['rho', 'desktop'] : [mode];
}

function files(dir, lane) {
  const base = lane === 'desktop' ? join(dir, 'desktop') : dir;
  const pkg = join(base, 'package.json'), lock = join(base, 'package-lock.json');
  const manifest = read(pkg), locked = read(lock);
  const name = lane === 'desktop' ? 'rho-desktop' : '@rho-workspace/rho';
  for (const entry of [manifest, locked, locked.packages['']]) {
    assert.equal(entry.name, name);
    assert.equal(entry.version, version(manifest.version), name + ' lockfile version mismatch');
  }
  return { pkg, lock, manifest, locked };
}

export function current(lane, dir = root) {
  return files(dir, lane).manifest.version;
}

export function change(dir, mode, values) {
  const selected = lanes(mode);
  assert.equal(values.length, selected.length, 'Supply one version per selected package, Rho first');
  // Complete all validation before changing either lane.
  const edits = selected.map((lane, index) => {
    const entry = files(dir, lane), next = values[index];
    assert.ok(compare(next, entry.manifest.version) > 0, lane + ' version must advance');
    entry.manifest.version = entry.locked.version = entry.locked.packages[''].version = next;
    return entry;
  });
  for (const { pkg, lock, manifest, locked } of edits) {
    write(pkg, manifest);
    write(lock, locked);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...values] = process.argv.slice(2);
  if (mode) change(root, mode, values);
  for (const lane of lanes(mode ?? 'both')) console.log(lane, current(lane));
}
