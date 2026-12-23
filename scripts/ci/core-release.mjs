// Prepare Core packages from the bytes of an accepted offline Rho release.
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

export function checkOffline(bytes, source) {
  assert.match(source.version, /^\d+\.\d+\.\d+$/);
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
  assert.equal(composition.core.commit, pins.core.commit);
  for (const owner of ['application', 'core', 'plugins']) assert.equal(composition[owner].localOverride, null);
}

// A partially completed run may resume. Never overwrite a version, move
// a dist-tag backwards, or use the bootstrap credential for an existing name.
export function needsPublish(item, existing, mode) {
  const { name, version } = item.metadata;
  if (existing) assert.equal(existing.name, name);
  const prior = existing?.versions?.[version];
  if (prior) {
    assert.equal(prior.dist.integrity, item.integrity, name + ' already has different bytes');
    return false;
  }
  if (!existing) {
    assert.equal(mode, 'initial', name + ' has no registered publisher');
  } else {
    assert.equal(mode, 'trusted', name + ' already exists, use its trusted publisher');
    const latest = existing['dist-tags'].latest;
    assert.match(latest, /^\d+\.\d+\.\d+$/);
    assert.ok(version.localeCompare(latest, 'en', { numeric: true }) > 0, 'refuse to roll back ' + name);
  }
  return true;
}

async function prepare(destination, mode, local) {
  const source = await read(new URL('./core-source.json', import.meta.url));
  const pins = await read(new URL('../../components.json', import.meta.url));
  let bytes;
  if (mode === 'local') bytes = await fs.readFile(local);
  else {
    assert.ok(['initial', 'trusted'].includes(mode));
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
  const packages = await packPlatforms({
    stage, destination, composition, manifest, publicCore: true,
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
    if (needsPublish(item, current, mode)) pending.push(item);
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
  const [destination, mode, local] = process.argv.slice(2);
  await prepare(path.resolve(destination), mode, local);
}
