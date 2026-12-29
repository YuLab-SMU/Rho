// Prepare Core packages from the bytes of an accepted offline Rho release,
// or from a digest-pinned YuLab-SMU/Rho-core release when components.json advances Core.
// No publish credentials or registry writes. A local tarball is for tests only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { packPlatforms, platforms, registryTarball } from './platform-candidates.mjs';

const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const registry = 'https://registry.npmjs.org/';
const get = url => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120000) });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export function executableTarget(bytes) {
  if (bytes.length >= 8 && bytes.readUInt32LE(0) === 0xfeedfacf) {
    return { platform: 'darwin', arch: { 0x0100000c: 'arm64', 0x01000007: 'x64' }[bytes.readUInt32LE(4)], format: 'mach-o' };
  }
  if (bytes.length >= 64 && bytes.readUInt32BE(0) === 0x7f454c46 && bytes[4] === 2 && bytes[5] === 1) {
    const offset = Number(bytes.readBigUInt64LE(32)), size = bytes.readUInt16LE(54), count = bytes.readUInt16LE(56);
    let interpreter = false;
    for (let i = 0; i < count; i++) {
      if (offset + i * size + 4 <= bytes.length && bytes.readUInt32LE(offset + i * size) === 3) interpreter = true;
    }
    return { platform: 'linux', arch: { 0x3e: 'x64', 0xb7: 'arm64' }[bytes.readUInt16LE(18)], format: 'elf', linkage: interpreter ? 'dynamic' : 'static' };
  }
  if (bytes.length >= 64 && bytes.readUInt16LE(0) === 0x5a4d) {
    const pe = bytes.readUInt32LE(0x3c);
    if (bytes.length >= pe + 6 && bytes.readUInt32LE(pe) === 0x4550) {
      return { platform: 'win32', arch: { 0x8664: 'x64', 0xaa64: 'arm64' }[bytes.readUInt16LE(pe + 4)], format: 'pe' };
    }
  }
  return null;
}

export function checkCoreReleaseBinary(platform, bytes, expected) {
  assert.ok(expected && Number.isSafeInteger(expected.bytes) && expected.bytes > 0, 'missing expected bytes for ' + platform);
  assert.match(expected.sha256, /^[0-9a-f]{64}$/, 'missing expected sha256 for ' + platform);
  assert.equal(bytes.length, expected.bytes, 'unexpected byte length for ' + platform);
  assert.equal(sha(bytes), expected.sha256, 'unexpected sha256 for ' + platform);
  const target = executableTarget(bytes);
  assert.ok(target && target.platform + '-' + target.arch === platform, 'executable header mismatch for ' + platform);
  if (platform.startsWith('linux-')) assert.equal(target.linkage, 'static', 'Linux Core binary must be statically linked: ' + platform);
  return target;
}

export function checkOffline(bytes, source) {
  assert.match(source.version, /^\d+\.\d+\.\d+$/);
  assert.match(source.packageVersion, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.equal(sha(bytes), source.sha256, 'unexpected offline package');
}

export function checkSelection(manifest, composition, source, pins) {
  assert.equal(manifest.name, '@rho-workspace/rho');
  assert.equal(manifest.version, source.version);
  assert.equal(manifest.repository.url, 'git+https://github.com/YuLab-SMU/Rho.git');
  assert.equal(composition.application.commit, source.commit);
  assert.equal(composition.build.run, 'https://github.com/YuLab-SMU/Rho/actions/runs/' + source.run);
  assert.deepEqual(composition.platforms, platforms);
  assert.equal(composition.core.repository, pins.core.repository);
  for (const owner of ['application', 'core', 'plugins']) assert.equal(composition[owner].localOverride, null);
  if (source.coreRelease) {
    assert.equal(pins.core.repository, 'https://github.com/YuLab-SMU/Rho-core');
    assert.match(source.coreRelease.commit, /^[0-9a-f]{40}$/);
    assert.equal(source.coreRelease.commit, pins.core.commit);
    assert.equal(source.coreRelease.tag, 'core-' + pins.core.commit);
    assert.match(source.coreRelease.licenseSha256, /^[0-9a-f]{64}$/);
    for (const platform of platforms) {
      const item = source.coreRelease.artifacts?.[platform];
      assert.ok(item && Number.isSafeInteger(item.bytes) && item.bytes > 0, 'missing Core release bytes for ' + platform);
      assert.match(item.sha256, /^[0-9a-f]{64}$/, 'missing Core release sha256 for ' + platform);
    }
  } else {
    assert.equal(composition.core.commit, pins.core.commit);
  }
}

async function applyCoreRelease(stage, composition, source, pins, mode, localCoreDir) {
  const licensePath = path.join(stage, 'vendor/CORE-LICENSE');
  let licenseBytes = await fs.readFile(licensePath);
  if (sha(licenseBytes) !== source.coreRelease.licenseSha256) {
    if (mode === 'local') {
      assert.ok(localCoreDir, 'local Core release directory required when LICENSE differs');
      licenseBytes = await fs.readFile(path.join(localCoreDir, 'LICENSE'));
    } else {
      const licRes = await get(`https://raw.githubusercontent.com/YuLab-SMU/Rho-core/${pins.core.commit}/LICENSE`);
      assert.equal(licRes.status, 200, 'Core LICENSE must be downloadable');
      licenseBytes = Buffer.from(await licRes.arrayBuffer());
    }
    assert.equal(sha(licenseBytes), source.coreRelease.licenseSha256, 'unexpected Core LICENSE');
    await fs.writeFile(licensePath, licenseBytes, { mode: 0o644 });
  }
  await fs.chmod(licensePath, 0o644);
  for (const platform of platforms) {
    const asset = platform === 'win32-x64' ? 'rho-core-win32-x64.exe' : 'rho-core-' + platform;
    const binary = platform === 'win32-x64' ? 'rho-core.exe' : 'rho-core';
    let bytes;
    if (mode === 'local') {
      assert.ok(localCoreDir, 'local Core release directory required');
      bytes = await fs.readFile(path.join(localCoreDir, asset));
    } else {
      const url = `${pins.core.repository}/releases/download/${source.coreRelease.tag}/${asset}`;
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000) });
      assert.equal(res.status, 200, 'Core release binary unavailable: ' + asset);
      bytes = Buffer.from(await res.arrayBuffer());
    }
    const expected = source.coreRelease.artifacts[platform];
    const target = checkCoreReleaseBinary(platform, bytes, expected);
    const relPath = 'vendor/core/' + platform + '/' + binary;
    const outPath = path.join(stage, relPath);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, bytes, { mode: 0o755 });
    await fs.chmod(outPath, 0o755);
    composition.core.artifacts[platform] = {
      path: relPath,
      sha256: expected.sha256,
      bytes: bytes.length,
      format: target.format,
      ...(target.linkage ? { linkage: target.linkage } : {}),
    };
  }
  composition.core.commit = pins.core.commit;
}

// Resume partial uploads without replacing an existing version or moving
// latest backwards. All four names must already be registered.
export function needsPublish(item, existing) {
  const { name, version } = item.metadata;
  assert.equal(existing?.name, name, name + ' must have a registered publisher');
  const prior = existing.versions[version];
  if (prior) {
    assert.equal(prior.dist.integrity, item.integrity, name + ' already has different bytes');
    return false;
  }
  const latest = existing['dist-tags'].latest;
  assert.match(latest, /^\d+\.\d+\.\d+$/);
  assert.ok(version.localeCompare(latest, 'en', { numeric: true }) > 0, 'refuse to roll back ' + name);
  return true;
}

async function prepare(destination, mode, local, localCoreDir) {
  const source = await read(new URL('./core-source.json', import.meta.url));
  const pins = await read(new URL('../../components.json', import.meta.url));
  let bytes;
  if (mode === 'local') bytes = await fs.readFile(local);
  else {
    assert.equal(mode, 'trusted');
    const result = await get(registryTarball('@rho-workspace/rho', source.version));
    assert.equal(result.status, 200, 'Rho must be available from npm first');
    bytes = Buffer.from(await result.arrayBuffer());
  }
  checkOffline(bytes, source);
  await fs.mkdir(destination);
  const stage = path.join(destination, 'stage');
  await fs.mkdir(stage);
  execFileSync('tar', ['-xzf', '-', '--strip-components=1', '-C', stage], { input: bytes });
  const manifest = await read(path.join(stage, 'package.json'));
  const composition = await read(path.join(stage, 'vendor/composition.json'));
  checkSelection(manifest, composition, source, pins);
  if (source.coreRelease) await applyCoreRelease(stage, composition, source, pins, mode, localCoreDir);
  const packages = await packPlatforms({
    // The source release identifies the binaries. Only the Core packages
    // and their private installation fixture take the new version.
    stage, destination, composition, manifest: { ...manifest, version: source.packageVersion }, publicCore: true,
    run: (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }),
  });
  if (mode === 'local') return;

  // Check the entire set before handing any files to the publication job.
  const pending = [];
  for (const platform of platforms) {
    const item = packages[platform];
    const result = await get(registry + item.metadata.name.replace('/', '%2f'));
    assert.ok([200, 404].includes(result.status), 'registry preflight failed for ' + platform);
    const current = result.status === 404 ? null : await result.json();
    if (needsPublish(item, current)) pending.push(item);
  }
  const dir = path.join(destination, 'publish');
  await fs.mkdir(dir);
  for (const item of pending) {
    await fs.copyFile(path.join(destination, 'platforms', item.filename), path.join(dir, item.filename));
  }
  await fs.writeFile(path.join(dir, 'SHA256SUMS'), pending.map(i => i.sha256 + '  ' + i.filename + '\n').join(''));
  console.log('Pending Core packages', pending.map(i => i.metadata.name));
  if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, 'count=' + pending.length + '\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [destination, mode, local, localCoreDir] = process.argv.slice(2);
  await prepare(path.resolve(destination), mode, local, localCoreDir ? path.resolve(localCoreDir) : undefined);
}
