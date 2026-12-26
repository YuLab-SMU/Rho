// Package locally without publishing. Keep Rho's npm installation intact outside Electron's ASAR.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, Platform, Arch } from 'electron-builder';

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Build on Apple Silicon with arm64 Node.js.');
const direct = resolve(process.argv[1]) === fileURLToPath(import.meta.url);
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const manifest = file => JSON.parse(readFileSync(file, 'utf8'));
const scope = 'node_modules/@rho-workspace';
const rho = manifest(scope + '/rho/package.json');
const composition = manifest(scope + '/rho/vendor/composition.json');
const core = composition.core.artifacts['darwin-arm64'];
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
if (rho.version !== manifest('package.json').devDependencies['@rho-workspace/rho'] || digest(scope + '/core-darwin-arm64/rho-core') !== core.sha256)
  throw new Error('Check the desktop Rho and Core selection. Install the lockfile with optional dependencies.');

const node = process.execPath;
const license = join(dirname(node), '../LICENSE');
const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' });
run('codesign', '--verify', node);
if (!readFileSync(license, 'utf8').includes('Node.js')) throw new Error('Use an official Node.js macOS tarball with its LICENSE.');
mkdirSync('dist', { recursive: true });
run('sips', '-s', 'format', 'png', 'icon.svg', '--out', 'dist/icon.png');

export function desktopBuild(feed, output = 'dist') {
  return {
    targets: Platform.MAC.createTarget(feed ? 'zip' : 'dir', Arch.arm64),
    publish: 'never',
    config: {
      appId: 'org.yulab.rho.desktop',
      electronDist: 'node_modules/electron/dist',
      directories: { output },
      files: ['main.cjs', 'service.cjs', 'runtime.cjs', 'updates.cjs'],
      publish: feed ? { provider: 'generic', url: feed, channel: 'latest' } : null,
      artifactName: 'Rho-${version}-${arch}.${ext}',
      npmRebuild: false,
      mac: {
        category: 'public.app-category.productivity',
        icon: 'dist/icon.png',
        identity: '-',
        hardenedRuntime: false,
        notarize: false,
        signIgnore: ['/Contents/Resources/service/'],
      },
      afterPack({ appOutDir }) {
        const resources = join(appOutDir, 'Rho.app/Contents/Resources');
        const service = join(resources, 'service');
        cpSync('node_modules/electron/dist/LICENSE', join(resources, 'ELECTRON-LICENSE'));
        cpSync('node_modules/electron/dist/LICENSES.chromium.html', join(resources, 'LICENSES.chromium.html'));
        mkdirSync(join(service, 'bin'), { recursive: true });
        cpSync(node, join(service, 'bin/node'));
        cpSync(license, join(service, 'NODE-LICENSE'));
        // Preserve the distribution's bundled modules, hidden example data and relative links.
        for (const name of ['rho', 'core-darwin-arm64']) {
          const pkg = join(scope, name);
          cpSync(pkg, join(service, pkg), { recursive: true, verbatimSymlinks: true });
        }
        symlinkSync('../' + scope + '/rho/dist/cli.js', join(service, 'bin/rho'));
      },
    },
  };
}

// Only a build-time HTTPS directory can select a public feed. Never let a
// project, renderer or launch argument select an update server.
if (direct) {
  const feed = process.env.RHO_DESKTOP_UPDATE_URL;
  if (feed) {
    const url = new URL(feed);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/'))
      throw new Error('Use a public HTTPS directory for the update feed.');
  }
  await build(desktopBuild(feed));
  const app = 'dist/mac-arm64/Rho.app';
  const service = app + '/Contents/Resources/service';
  run('codesign', '--verify', '--deep', '--strict', app);
  if (digest(service + '/bin/node') !== digest(node) || digest(join(service, scope, 'core-darwin-arm64/rho-core')) !== core.sha256)
    throw new Error('Packaging changed the Node.js or Core executable.');
  run(service + '/bin/node', service + '/bin/rho', '--version');
}
