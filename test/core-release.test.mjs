import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkOffline, checkSelection, needsPublish } from '../scripts/ci/core-release.mjs';
import { platforms, registryTarball } from '../scripts/ci/platform-candidates.mjs';

test('npm registry URLs use unscoped tarball filenames and exact release versions', () => {
  assert.equal(registryTarball('@rho-workspace/rho', '0.5.35'),
    'https://registry.npmjs.org/@rho-workspace/rho/-/rho-0.5.35.tgz');
  for (const platform of platforms) {
    assert.equal(registryTarball('@rho-workspace/core-' + platform, '0.5.35'),
      `https://registry.npmjs.org/@rho-workspace/core-${platform}/-/core-${platform}-0.5.35.tgz`);
  }
  assert.throws(() => registryTarball('@rho-workspace/other', '0.5.35'));
  assert.throws(() => registryTarball('@rho-workspace/rho', 'latest'));
});

test('Core promotion pins the offline bytes, source, workflow and selected Core', () => {
  const source = { version: '0.5.35', commit: 'app', run: '123', sha256: createHash('sha256').update('checked').digest('hex') };
  checkOffline(Buffer.from('checked'), source);
  assert.throws(() => checkOffline(Buffer.from('changed'), source));
  const manifest = { name: '@rho-workspace/rho', version: source.version, repository: { url: 'git+https://github.com/YuLab-SMU/Rho.git' } };
  const pins = { core: { repository: 'https://github.com/YuLab-SMU/Rho-core', commit: 'core' } };
  const selection = {
    platforms, application: { commit: 'app', localOverride: null }, plugins: { localOverride: null },
    core: { ...pins.core, localOverride: null }, build: { run: 'https://github.com/YuLab-SMU/Rho/actions/runs/123' },
  };
  checkSelection(manifest, selection, source, pins);
  for (const changed of [
    { platforms: platforms.slice(1) }, { build: { run: 'another' } },
    { application: { ...selection.application, commit: 'other' } },
    { core: { ...selection.core, commit: 'other' } }, { plugins: { localOverride: true } },
  ]) assert.throws(() => checkSelection(manifest, { ...selection, ...changed }, source, pins));
  assert.throws(() => checkSelection({ ...manifest, version: '0.5.36' }, selection, source, pins));
});

test('only unregistered Core names accept initial publication, and a retry skips identical bytes', () => {
  for (const platform of platforms) {
    const name = '@rho-workspace/core-' + platform;
    const item = { metadata: { name, version: '0.5.10' }, integrity: 'expected' };
    assert.equal(needsPublish(item, null, 'initial'), true);
    assert.throws(() => needsPublish(item, null, 'trusted'));
    const registered = { name, versions: {}, 'dist-tags': { latest: '0.5.9' } };
    assert.throws(() => needsPublish(item, registered, 'initial'));
    assert.equal(needsPublish(item, registered, 'trusted'), true);
    registered['dist-tags'].latest = '0.5.11';
    assert.throws(() => needsPublish(item, registered, 'trusted'));
    const dist = { integrity: 'expected' };
    registered.versions[item.metadata.version] = { dist };
    for (const mode of ['initial', 'trusted']) assert.equal(needsPublish(item, registered, mode), false);
    dist.integrity = 'different';
    for (const mode of ['initial', 'trusted']) assert.throws(() => needsPublish(item, registered, mode));
  }
});
