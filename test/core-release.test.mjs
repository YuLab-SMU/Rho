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
  const source = { version: '0.5.35', packageVersion: '0.5.36', commit: 'app', run: '123', sha256: createHash('sha256').update('checked').digest('hex') };
  checkOffline(Buffer.from('checked'), source);
  for (const packageVersion of [undefined, 'latest', '0.5.036', '0.5.36-rc.1']) {
    assert.throws(() => checkOffline(Buffer.from('checked'), { ...source, packageVersion }));
  }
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

test('trusted Core publication requires registered names and skips identical bytes on retry', () => {
  for (const platform of platforms) {
    const name = '@rho-workspace/core-' + platform;
    const item = { metadata: { name, version: '0.5.10' }, integrity: 'expected' };
    assert.throws(() => needsPublish(item, null));
    const registered = { name, versions: {}, 'dist-tags': { latest: '0.5.9' } };
    assert.throws(() => needsPublish(item, { ...registered, name: 'other' }));
    assert.equal(needsPublish(item, registered), true);
    registered['dist-tags'].latest = '0.5.11';
    assert.throws(() => needsPublish(item, registered));
    const dist = { integrity: 'expected' };
    registered.versions[item.metadata.version] = { dist };
    assert.equal(needsPublish(item, registered), false);
    dist.integrity = 'different';
    assert.throws(() => needsPublish(item, registered));
  }
});
