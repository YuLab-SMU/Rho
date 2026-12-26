// Consume pack-local --platform-release bytes. Don't run npm pack again, or
// resolve another copy of the application when making the desktop archive.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { platforms } from '../ci/platform-candidates.mjs';
import { root, read, write } from './versions.mjs';
import { hash } from './store.mjs';

export const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const sri = file => 'sha512-' + hash(file, 'sha512', 'base64');
const name = '@rho-workspace/rho';

export function candidate(dir, cores, version, pin) {
  const filename = 'rho-workspace-rho-' + version + '.tgz';
  const tarball = join(dir, filename);
  const external = pin ? null : read(join(dir, 'composition.json'));
  const artifact = pin ? {
    filename, sha256: hash(tarball), integrity: pin.integrity, bytes: fs.statSync(tarball).size,
  } : external.artifact;
  assert.equal(artifact.filename, filename);
  assert.equal(hash(tarball), artifact.sha256, 'Rho archive checksum');
  assert.equal(sri(tarball), artifact.integrity, 'Rho archive integrity');
  assert.equal(fs.statSync(tarball).size, artifact.bytes);
  const packed = path => JSON.parse(execFileSync('tar', ['-xOzf', tarball, 'package/' + path], { encoding: 'utf8' }));
  const pkg = packed('package.json');
  assert.deepEqual([pkg.name, pkg.version], [name, version]);
  assert.equal(pkg.private, undefined);
  assert.equal(pkg.publishConfig?.access, 'public');
  const composition = packed('vendor/composition.json');
  if (external) assert.deepEqual({ ...composition, artifact }, external, 'Rho composition differs from the packed copy');
  if (composition.application.version !== undefined) assert.equal(composition.application.version, version);
  assert.equal(composition.application.repository, 'https://github.com/YuLab-SMU/Rho');
  assert.equal(composition.distribution, 'npm-platform');
  assert.equal(composition.schemaVersion, 2);
  assert.deepEqual(composition.platforms, platforms);
  for (const key of ['application', 'core', 'plugins']) {
    assert.equal(composition[key].localOverride, null);
    assert.match(composition[key].commit, /^[a-f0-9]{40}$/);
    assert.match(composition[key].tree, /^[a-f0-9]{40}$/);
  }
  for (const plugin of composition.plugins.packages) {
    assert.equal(pkg.dependencies[plugin.package], plugin.version, plugin.package);
    assert.match(plugin.sha256, /^[a-f0-9]{64}$/);
  }
  const binaries = {};
  for (const platform of platforms) {
    const item = composition.core.artifacts[platform];
    assert.equal(item.package, '@rho-workspace/core-' + platform);
    assert.equal(item.version, version);
    assert.equal(pkg.optionalDependencies[item.package], item.version);
    binaries[platform] = join(cores, 'rho-workspace-core-' + platform + '-' + version + '.tgz');
  }
  return { composition, artifact, tarball, binaries, selection: { ...artifact, name, version } };
}

export function coreFor(rho, platform) {
  const file = rho.binaries[platform];
  assert.ok(file && platforms.includes(platform), 'Unknown Core target');
  assert.equal(sri(file), rho.composition.core.artifacts[platform].integrity, 'Core archive integrity');
  return file;
}

export function pinned(dir, version, targets) {
  const lock = read(join(root, 'desktop/package-lock.json')).packages;
  assert.equal(read(join(root, 'desktop/package.json')).devDependencies[name], version);
  const result = candidate(dir, dir, version, lock['node_modules/' + name]);
  for (const platform of targets)
    assert.equal(sri(coreFor(result, platform)), lock['node_modules/@rho-workspace/core-' + platform].integrity);
  return result;
}

export function stageRho(pack, staging, version) {
  const input = join(pack, 'platforms');
  const { composition, artifact, binaries, tarball } = candidate(join(pack, 'npm'), input, version);
  const selected = read(join(root, 'components.json'));
  assert.equal(composition.application.version, version);
  assert.equal(composition.application.commit, git('rev-parse', 'HEAD'), 'Repack from the selected commit');
  assert.equal(composition.application.tree, git('rev-parse', 'HEAD^{tree}'));
  for (const owner of ['core', 'plugins']) {
    for (const key of ['repository', 'commit']) assert.equal(composition[owner][key], selected[owner][key], owner);
  }
  const index = read(join(input, 'candidates.json'));
  assert.equal(index.publicApplication, true);
  assert.deepEqual(index.application, artifact);
  const dir = join(staging, 'platforms');
  fs.mkdirSync(dir);
  write(join(dir, 'candidates.json'), index);
  write(join(dir, 'composition.json'), { ...composition, artifact });
  fs.copyFileSync(tarball, join(dir, artifact.filename));
  for (const platform of platforms) {
    const file = binaries[platform], item = index.packages[platform];
    assert.equal(item.filename, 'rho-workspace-core-' + platform + '-' + version + '.tgz');
    assert.equal(item.metadata.rhoCoreCommit, selected.core.commit);
    assert.equal(sri(file), composition.core.artifacts[platform].integrity, platform);
    fs.copyFileSync(file, join(dir, item.filename));
  }
  // Exercise the actual npm dependency resolver against these files on loopback.
  execFileSync(process.execPath, [join(root, 'scripts/ci/platform-install-check.mjs'), staging],
    { stdio: 'inherit', cwd: root });
  return candidate(dir, dir, version);
}
