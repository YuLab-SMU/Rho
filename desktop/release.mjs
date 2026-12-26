import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { build } from 'electron-builder';
import { desktopBuild } from './build.mjs';
import { digest, scope } from './composition.mjs';
import { fingerprint } from './runtime.cjs';
import { macZip } from './updates.cjs';
import { read, write, root } from '../scripts/release/versions.mjs';
import { hash } from '../scripts/release/store.mjs';

export function installRho(work, rho) {
  const install = join(work, 'install');
  fs.mkdirSync(install);
  write(join(install, 'package.json'), { private: true });
  // Never consult a registry or install into the source checkout.
  execFileSync('npm', ['install', '--offline', '--prefix', install, '--cache', join(work, 'cache'),
    '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', rho.tarball, rho.core],
  { cwd: install, stdio: 'inherit' });
  const selected = read(join(install, scope, 'rho/vendor/composition.json'));
  assert.deepEqual(selected, rho.composition, 'Installed composition differs from the selected archive');
  return { install, selection: rho.selection };
}

export async function stageDesktop(work, staging, version, rho) {
  const output = join(work, 'build');
  await build(desktopBuild(undefined, output, installRho(work, rho)));

  const dir = join(staging, 'desktop');
  fs.mkdirSync(dir);
  const url = `Rho-${version}-arm64.zip`, file = join(dir, url);
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', join(output, 'mac-arm64/Rho.app'), file]);
  const feed = { version, files: [{ url, size: fs.statSync(file).size, sha512: hash(file, 'sha512', 'base64') }] };
  assert.ok(macZip(feed));
  write(join(dir, 'latest-mac.yml'), feed);

  // Validate the archived copy. A successful build alone doesn't exercise the
  // app a recipient gets, including its executable modes and relative links.
  const test = join(work, 'unpacked'), app = join(test, 'Rho.app');
  execFileSync('/usr/bin/ditto', ['-x', '-k', file, test]);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  const resources = join(app, 'Contents/Resources');
  const record = read(join(resources, 'desktop-composition.json'));
  assert.equal(record.desktop.localOverride, null);
  assert.equal(record.desktop.version, version);
  assert.equal(record.desktop.asarSha256, digest(join(resources, 'app.asar')));
  assert.equal(record.serviceSha256, fingerprint(join(resources, 'service')));
  assert.equal(record.node.sha256, digest(process.execPath));
  assert.equal(record.rho.sha256, rho.artifact.sha256);
  assert.equal(record.rho.version, rho.selection.version);
  assert.deepEqual(record.rho.application, rho.composition.application);
  write(join(dir, 'desktop-composition.json'), record);
  execFileSync(process.execPath, ['--test', 'test/desktop.test.mjs'], {
    cwd: join(root, 'desktop'), stdio: 'inherit', env: { ...process.env, RHO_DESKTOP_TEST_APP: app },
  });
  return { platform: record.platform, signature: 'ad-hoc', smokeTest: 'passed',
    version, bundledRhoSha256: record.rho.sha256, serviceSha256: record.serviceSha256 };
}
