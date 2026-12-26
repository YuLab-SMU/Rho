import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { build } from 'electron-builder';
import { desktopBuild } from './build.mjs';
import { digest, scope } from './composition.mjs';
import { fingerprint } from './runtime.cjs';
import { validOffer } from './updates.cjs';
import { read, write, root } from '../scripts/release/versions.mjs';
import { hash } from '../scripts/release/store.mjs';
import { host, target } from './platform.cjs';
import { coreFor } from '../scripts/release/candidate.mjs';
import { windowsRuntime, unpackWindows } from './windows.mjs';

export function installRho(work, rho, platform = host) {
  const install = join(work, 'install');
  fs.mkdirSync(install);
  // Keep Core optional for npm's --os/--cpu resolution. We require that
  // exact package and verify its files ourselves, even on a cross build.
  write(join(install, 'package.json'), { private: true,
    dependencies: { '@rho-workspace/rho': 'file:' + rho.tarball },
    optionalDependencies: { ['@rho-workspace/core-' + platform]: 'file:' + coreFor(rho, platform) } });
  // Never consult a registry or install into the source checkout.
  const { os, arch } = target(platform);
  const npm = process.env.npm_execpath;
  execFileSync(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'install', '--offline', '--prefix', install, '--cache', join(work, 'cache'),
    '--os', os, '--cpu', arch, '--no-bin-links', '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier'],
  { cwd: install, stdio: 'inherit' });
  const selected = read(join(install, scope, 'rho/vendor/composition.json'));
  assert.deepEqual(selected, rho.composition, 'Installed composition differs from the selected archive');
  assert.deepEqual(fs.readdirSync(join(install, scope)).sort(), ['core-' + platform, 'rho']);
  return { install, selection: rho.selection };
}

function unpackMac(work, output, file) {
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', join(output, 'mac-arm64/Rho.app'), file]);
  const test = join(work, 'unpacked'), app = join(test, 'Rho.app');
  execFileSync('/usr/bin/ditto', ['-x', '-k', file, test]);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  return [app];
}

export async function stageDesktop(work, staging, version, rho, platform, runtimeDir) {
  const spec = target(platform), windows = spec.os === 'win32';
  const output = join(work, 'build'), dir = join(staging, 'desktop', platform);
  const runtime = windows ? windowsRuntime(runtimeDir, work) : undefined;
  const selected = installRho(work, rho, platform);
  await build(desktopBuild(undefined, output, selected, platform, runtime));
  fs.mkdirSync(dir, { recursive: true });

  const url = spec.artifact(version), file = join(dir, url);
  const apps = windows ? await unpackWindows(work, output, dir, url) : unpackMac(work, output, file);
  let record;
  for (const app of apps) {
    const resources = join(app, windows ? 'resources' : 'Contents/Resources');
    const actual = read(join(resources, 'desktop-composition.json'));
    if (record) assert.deepEqual(record, actual, 'Installer and ZIP disagree');
    record = actual;
    assert.equal(record.platform, platform);
    assert.equal(record.desktop.localOverride, null);
    assert.equal(record.desktop.version, version);
    assert.equal(record.desktop.asarSha256, digest(join(resources, 'app.asar')));
    assert.equal(record.serviceSha256, fingerprint(join(resources, 'service'), windows));
    assert.equal(record.node.sha256, digest(runtime?.node ?? process.execPath));
    assert.equal(record.rho.sha256, rho.artifact.sha256);
    assert.equal(record.rho.version, rho.selection.version);
    assert.deepEqual(record.rho.application, rho.composition.application);
    assert.equal(record.rho.core.sha256, rho.composition.core.artifacts[platform].sha256);
    assert.ok(!fs.existsSync(join(resources, 'app-update.yml')), 'A local rehearsal cannot enable an update feed');
  }
  if (host === platform) {
    execFileSync(process.execPath, ['--test', 'test/desktop.test.mjs'], {
      cwd: join(root, 'desktop'), stdio: 'inherit', env: { ...process.env, RHO_DESKTOP_TEST_APP: apps[0] },
    });
  }
  // The manifest is last. It references a real, already checked local payload.
  const feed = { version, files: [{ url, size: fs.statSync(file).size, sha512: hash(file, 'sha512', 'base64') }] };
  assert.ok(validOffer(feed, platform));
  write(join(dir, 'desktop-composition.json'), record);
  write(join(dir, spec.feed), feed);
  return { platform, signature: windows ? 'unsigned' : 'ad-hoc', archivesVerified: true,
    smokeTest: host === platform ? 'passed' : 'not-run-cross-build',
    version, bundledRhoSha256: record.rho.sha256, serviceSha256: record.serviceSha256 };
}
