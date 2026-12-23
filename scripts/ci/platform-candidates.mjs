import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const write = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');

// Sibling of the offline tarball. The normal release job never receives
// these files. Each rehearsal manifest is private even on a maintainer's disk.
export async function packPlatforms({ stage, destination, composition, manifest, run }) {
  const dir = path.join(destination, 'platforms');
  const platforms = ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64'];
  assert.deepEqual(composition.platforms, platforms);
  await fs.mkdir(dir);
  const pack = async (cwd, metadata) => {
    await write(path.join(cwd, 'package.json'), metadata);
    const [packed] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], cwd));
    assert.ok(!packed.files.some(f => f.path.startsWith('vendor/core/') || f.path.endsWith('.tgz')));
    const bytes = await fs.readFile(path.join(dir, packed.filename));
    return { filename: packed.filename, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), integrity: packed.integrity };
  };
  const { version, repository, license } = manifest;
  const main = { ...manifest, private: true, optionalDependencies: {} };
  delete main.publishConfig;
  const scoped = structuredClone(composition);
  scoped.distribution = 'platform-candidate';
  const packages = {};
  for (const platform of platforms) {
    const [os, cpu] = platform.split('-');
    const name = '@rho-workspace/core-' + platform;
    const { path: file, ...artifact } = composition.core.artifacts[platform];
    const part = path.join(dir, platform);
    await fs.mkdir(part);
    await fs.copyFile(path.join(stage, file), path.join(part, path.basename(file)));
    await fs.copyFile(path.join(stage, 'vendor/CORE-LICENSE'), path.join(part, 'LICENSE'));
    const metadata = { name, version, os: [os], cpu: [cpu], repository, license, private: true };
    packages[platform] = { metadata, ...await pack(part, metadata) };
    scoped.core.artifacts[platform] = { ...artifact, package: name, version };
    main.optionalDependencies[name] = version;
  }
  const slim = path.join(dir, 'application');
  await fs.cp(stage, slim, { recursive: true, filter: file => file !== path.join(stage, 'vendor/core') });
  await write(path.join(slim, 'vendor/composition.json'), scoped);
  const application = await pack(slim, main);
  // Offline description of the intended trust bindings. No registry changes
  // or credentials are needed to assemble or exercise these packages.
  const publisher = {
    type: 'github', claims: { repository: 'YuLab-SMU/Rho', workflow_ref: { file: 'release.yml' }, environment: 'npm' },
    packages: Object.keys(main.optionalDependencies), configured: false,
  };
  await write(path.join(dir, 'candidates.json'), { packages, application, publisher });
}
