import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const write = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');

export const platforms = ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64'];

// npm pack includes the scope in the local filename. The registry uses
// the unscoped name after /-/ for both Rho and its platform packages.
export function registryTarball(name, version) {
  assert.ok(['@rho-workspace/rho', ...platforms.map(p => '@rho-workspace/core-' + p)].includes(name));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  return 'https://registry.npmjs.org/' + name + '/-/' + name.split('/')[1] + '-' + version + '.tgz';
}

export function checkPlatformRelease(manifest, composition, reports) {
  assert.equal(manifest.name, '@rho-workspace/rho');
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.publishConfig?.access, 'public');
  assert.equal(composition.distribution, 'npm-platform');
  assert.deepEqual(composition.platforms, platforms);
  assert.deepEqual(manifest.optionalDependencies, Object.fromEntries(
    platforms.map(platform => ['@rho-workspace/core-' + platform, manifest.version])));
  for (const owner of ['application', 'plugins', 'core']) assert.equal(composition[owner].localOverride, null);
  for (const platform of platforms) {
    const name = '@rho-workspace/core-' + platform;
    const version = manifest.version;
    const { package: id, path: embedded, version: selected, integrity, sha256 } = composition.core.artifacts[platform];
    assert.equal(embedded, undefined);
    assert.deepEqual([id, selected], [name, version]);
    assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
    assert.match(sha256, /^[a-f0-9]{64}$/);
    const report = reports[platform];
    assert.equal(report?.passed, true, platform + ' installation required');
    assert.equal(report.platform, platform);
    assert.equal(report.artifact.sha256, composition.artifact.sha256);
    assert.deepEqual(report.core, { name, version, integrity, sha256, resolved: registryTarball(name, version) });
    assert.deepEqual(report.registryTarballs, [report.core.resolved]);
  }
}

// Private rehearsal, Core promotion, and the application release all use
// the same binaries and optional dependency selection.
export async function packPlatforms({ stage, destination, composition, manifest, run, publicCore = false, publicApplication = false }) {
  if (publicApplication) {
    assert.ok(publicCore);
    assert.equal(manifest.private, undefined);
    assert.equal(manifest.name, '@rho-workspace/rho');
    assert.equal(manifest.publishConfig.access, 'public');
  }
  const dir = path.join(destination, 'platforms');
  assert.deepEqual(composition.platforms, platforms);
  await fs.mkdir(dir);
  const pack = async (cwd, metadata, binary) => {
    await write(path.join(cwd, 'package.json'), metadata);
    const [packed] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], cwd));
    assert.ok(!packed.files.some(f => f.path.startsWith('vendor/core/') || f.path.includes('node_modules/@rho-workspace/core-') || f.path.endsWith('.tgz')));
    if (binary) assert.deepEqual(packed.files.map(f => f.path).sort(), ['LICENSE', 'package.json', binary]);
    const bytes = await fs.readFile(path.join(dir, packed.filename));
    return { filename: packed.filename, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), integrity: packed.integrity, files: packed.files.length };
  };
  const { version, repository, license } = manifest;
  const main = { ...manifest, optionalDependencies: {} };
  if (!publicApplication) {
    main.private = true;
    delete main.publishConfig;
  }
  const scoped = structuredClone(composition);
  scoped.distribution = publicApplication ? 'npm-platform' : 'platform-candidate';
  const packages = {};
  for (const platform of platforms) {
    const [os, cpu] = platform.split('-');
    const name = '@rho-workspace/core-' + platform;
    const { path: file, ...artifact } = composition.core.artifacts[platform];
    const binary = os === 'win32' ? 'rho-core.exe' : 'rho-core';
    assert.equal(file, 'vendor/core/' + platform + '/' + binary);
    const bytes = await fs.readFile(path.join(stage, file));
    assert.equal(bytes.length, artifact.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256, platform);
    const part = path.join(dir, platform);
    await fs.mkdir(part);
    await fs.writeFile(path.join(part, binary), bytes, { mode: 0o755 });
    await fs.copyFile(path.join(stage, 'vendor/CORE-LICENSE'), path.join(part, 'LICENSE'));
    const metadata = {
      name, version, os: [os], cpu: [cpu], repository, license,
      description: 'Rho managed execution binary for ' + platform,
      rhoCoreCommit: composition.core.commit,
      ...(publicCore ? { publishConfig: { access: 'public' } } : { private: true }),
    };
    packages[platform] = { metadata, ...await pack(part, metadata, binary) };
    scoped.core.artifacts[platform] = { ...artifact, package: name, version, integrity: packages[platform].integrity };
    main.optionalDependencies[name] = version;
  }
  const slim = path.join(dir, 'application');
  await fs.cp(stage, slim, { recursive: true, filter: file => file !== path.join(stage, 'vendor/core') });
  await write(path.join(slim, 'vendor/composition.json'), scoped);
  const application = await pack(slim, main);
  if (publicApplication) {
    const release = path.join(destination, 'npm');
    await fs.mkdir(release);
    await fs.copyFile(path.join(dir, application.filename), path.join(release, application.filename));
    await write(path.join(release, 'composition.json'), { ...scoped, artifact: application });
    await fs.writeFile(path.join(release, 'SHA256SUMS'), application.sha256 + '  ' + application.filename + '\n');
  }
  // Offline description of the intended trust bindings. No registry changes
  // or credentials are needed to assemble or exercise these packages.
  const publisher = {
    type: 'github', claims: { repository: 'YuLab-SMU/Rho', workflow_ref: { file: 'release.yml' }, environment: 'npm' },
    packages: Object.keys(main.optionalDependencies), configured: false,
  };
  await write(path.join(dir, 'candidates.json'), { packages, application, publisher, publicApplication });
  return packages;
}
