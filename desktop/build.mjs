// Package locally without publishing. Keep the service outside Electron's ASAR.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, Platform, Arch } from 'electron-builder';
import { digest, record, scope } from './composition.mjs';
import { host, target } from './platform.cjs';
import { read, root } from '../scripts/release/versions.mjs';

const desktop = join(root, 'desktop');
const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' });
function preview() {
  const name = '@rho-workspace/rho';
  const version = read(join(desktop, 'package.json')).devDependencies[name];
  const { integrity } = read(join(desktop, 'package-lock.json')).packages['node_modules/' + name];
  return { install: desktop, selection: { name, version, integrity } };
}

function macRuntime() {
  assert.equal(host, 'darwin-arm64', 'Build the Mac app on Apple Silicon');
  const node = process.execPath;
  const license = join(dirname(node), '../LICENSE');
  run('codesign', '--verify', node);
  if (!readFileSync(license, 'utf8').includes('Node.js')) throw new Error('Use an official Node.js macOS tarball with its LICENSE.');
  mkdirSync(join(desktop, 'dist'), { recursive: true });
  run('sips', '-s', 'format', 'png', join(desktop, 'icon.svg'), '--out', join(desktop, 'dist/icon.png'));
  return { node, license, version: process.version, electronDist: join(desktop, 'node_modules/electron/dist') };
}

export function desktopBuild(feed, output = 'dist', { install, selection } = preview(), platform = host, runtime) {
  const spec = target(platform), windows = spec.os === 'win32';
  if (windows) {
    assert.ok(runtime?.electronArchiveSha256, 'Select verified Windows inputs through release:local');
    assert.ok(!feed, 'Unsigned Windows previews cannot have an update provider');
  } else runtime = macRuntime();
  return {
    projectDir: desktop,
    targets: windows ? Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.x64) : Platform.MAC.createTarget(feed ? 'zip' : 'dir', Arch.arm64),
    publish: 'never',
    config: {
      appId: 'org.yulab.rho.desktop',
      electronDist: runtime.electronDist,
      directories: { output },
      files: ['main.cjs', 'chrome.cjs', 'language.cjs', 'preload.cjs', 'platform.cjs', 'service.cjs', 'runtime.cjs', 'verify.cjs', 'updates.cjs', 'compatibility.cjs'],
      publish: feed ? { provider: 'generic', url: feed, channel: 'latest' } : null,
      artifactName: windows ? 'Rho-${version}-win32-x64.${ext}' : 'Rho-${version}-${arch}.${ext}',
      npmRebuild: false,
      win: { icon: 'icon.svg', signExecutable: false },
      nsis: { oneClick: true, perMachine: false, runAfterFinish: false, differentialPackage: true },
      mac: {
        extendInfo: { CFBundleLocalizations: ['en', 'zh-Hans'] },
        category: 'public.app-category.productivity',
        icon: 'dist/icon.png',
        identity: '-',
        hardenedRuntime: false,
        notarize: false,
        signIgnore: ['/Contents/Resources/service/'],
      },
      afterPack({ appOutDir, packager }) {
        const resources = join(appOutDir, windows ? 'resources' : 'Rho.app/Contents/Resources');
        const service = join(resources, 'service');
        for (const name of ['LICENSE', 'LICENSES.chromium.html'])
          cpSync(join(runtime.electronDist, name), join(resources, name === 'LICENSE' ? 'ELECTRON-LICENSE' : name));
        mkdirSync(join(service, 'bin'), { recursive: true });
        cpSync(runtime.node, join(service, 'bin', spec.node));
        cpSync(runtime.license, join(service, 'NODE-LICENSE'));
        for (const name of ['rho', 'core-' + platform]) {
          // Omit TypeScript declarations only from the private Windows
          // runtime, before recording its digest. Keep the npm install intact.
          const filter = windows && name === 'rho'
            ? file => !/\.d\.[cm]?ts$/.test(file) || !lstatSync(file).isFile() : undefined;
          cpSync(join(install, scope, name), join(service, scope, name), { recursive: true, verbatimSymlinks: true, filter });
        }
        if (!windows) symlinkSync('../' + scope + '/rho/dist/cli.js', join(service, 'bin/rho'));
        record(resources, packager.appInfo.version, install, selection, platform, runtime);
      },
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const feed = process.env.RHO_DESKTOP_UPDATE_URL;
  if (feed) {
    const url = new URL(feed);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/'))
      throw new Error('Use a public HTTPS directory for the update feed.');
  }
  await build(desktopBuild(feed));
  const app = join(desktop, 'dist/mac-arm64/Rho.app');
  const service = join(app, 'Contents/Resources/service');
  run('codesign', '--verify', '--deep', '--strict', app);
  const { rho: { core } } = read(join(app, 'Contents/Resources/desktop-composition.json'));
  assert.equal(digest(join(service, 'bin/node')), digest(process.execPath));
  assert.equal(digest(join(service, scope, 'core-' + host, target().core)), core.sha256);
  run(join(service, 'bin/node'), join(service, 'bin/rho'), '--version');
}
