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

// The application stays private here. Only the separate Core promotion
// from a pinned offline release may prepare public binary packages.
export async function packPlatforms({ stage, destination, composition, manifest, run, publicCore = false }) {
  const dir = path.join(destination, 'platforms');
  assert.deepEqual(composition.platforms, platforms);
  await fs.mkdir(dir);
  const pack = async (cwd, metadata, binary) => {
    await write(path.join(cwd, 'package.json'), metadata);
    const [packed] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], cwd));
    assert.ok(!packed.files.some(f => f.path.startsWith('vendor/core/') || f.path.endsWith('.tgz')));
    if (binary) assert.deepEqual(packed.files.map(f => f.path).sort(), ['LICENSE', 'package.json', binary]);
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
  return packages;
}
