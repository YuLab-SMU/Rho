// Local-only promotion. No tags, registry writes, publication tokens or signing account.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { root, current, lanes, version } from './versions.mjs';
import { inspect, verify, advance, publishLocal } from './store.mjs';
import { git, candidate, pinned, stageRho } from './candidate.mjs';
import { host, target } from '../../desktop/platform.cjs';

const { values, positionals } = parseArgs({ allowPositionals: true,
  options: Object.fromEntries(['store', 'pack', 'rho', 'archives', 'targets', 'runtime'].map(key => [key, { type: 'string' }])) });
const [mode] = positionals;
assert.equal(positionals.length, 1, 'Select rho, desktop, both or verify');
const store = resolve(values.store ?? join(root, 'work/local-releases'));
const targets = ['both', 'desktop'].includes(mode) ? (values.targets ?? host).split(',') : [];
for (const platform of targets) target(platform);
if (!targets.length) assert.ok(!values.targets && !values.runtime, 'Desktop options require a desktop batch');
assert.equal(targets.includes('win32-x64'), !!values.runtime, 'Supply --runtime only for a Windows target');
const runtime = values.runtime && resolve(values.runtime);

function existing(state, selected) {
  if (values.archives) return pinned(resolve(values.archives), selected, targets);
  for (const id of state.history) {
    const { dir, release } = inspect(store, id);
    if (release.mode !== 'desktop' && release.versions.rho === selected) {
      const files = join(dir, 'platforms');
      return candidate(files, files, selected);
    }
  }
  throw new Error('Select a Rho release in this store or supply the lockfile package with --archives.');
}

async function rehearse() {
  const selected = lanes(mode);
  const versions = Object.fromEntries(selected.map(lane => [lane, current(lane)]));
  if (mode === 'desktop') {
    assert.ok(!values.pack, 'Select one Rho with --rho');
    versions.rho = version(values.rho);
  } else {
    assert.ok(values.pack && !values.rho && !values.archives, 'Supply --pack from pack-local --platform-release');
  }
  const commit = git('rev-parse', 'HEAD');
  const clean = () => {
    assert.equal(git('rev-parse', 'HEAD'), commit, 'Source changed while preparing the release');
    assert.equal(git('status', '--porcelain'), '', 'Commit the selected source before a release rehearsal');
  };
  clean();
  fs.mkdirSync(store, { recursive: true });
  const lock = join(store, '.lock');
  fs.mkdirSync(lock);
  try {
    const state = verify(store);
    advance(state, mode, versions, 'pending', targets);
    const staging = join(lock, 'release');
    fs.mkdirSync(staging);
    const rho = mode === 'desktop' ? existing(state, versions.rho) : stageRho(resolve(values.pack), staging, versions.rho);
    const release = { mode, versions, commit, rho: rho.selection };
    if (mode !== 'rho') {
      const { stageDesktop } = await import('../../desktop/release.mjs');
      release.desktops = {};
      for (const platform of targets) {
        const work = join(lock, platform);
        fs.mkdirSync(work);
        release.desktops[platform] = await stageDesktop(work, staging, versions.desktop, rho, platform, runtime);
      }
    }
    clean();
    return publishLocal(store, state, staging, release);
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

if (mode === 'verify') assert.ok(fs.existsSync(join(store, 'channels.json')), 'Missing local release history');
const state = mode === 'verify' ? verify(store) : await rehearse();
console.log(JSON.stringify({ store, ...state }, null, 2));
