import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { checkContract, requires } from './compatibility.cjs';
import { fingerprint } from './runtime.cjs';
import { target } from './platform.cjs';
import { read, write, root } from '../scripts/release/versions.mjs';

export const scope = 'node_modules/@rho-workspace';
const desktop = join(root, 'desktop');
export const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function checkedFile(base, record) {
  const file = resolve(base, record.path);
  assert.ok(file.startsWith(resolve(base) + sep), 'File outside package');
  assert.equal(statSync(file).size, record.bytes, record.path);
  assert.equal(digest(file), record.sha256, record.path);
  return file;
}

// Inspect the service copied into the app. The npm lock identifies the source
// archives. The service fingerprint separately identifies the installed files.
export function inspectService(service, install, selection, platform) {
  const spec = target(platform);
  const lock = read(join(install, 'package-lock.json')).packages;
  const rho = join(service, scope, 'rho');
  const pkg = read(join(rho, 'package.json'));
  const composition = read(join(rho, 'vendor/composition.json'));
  const { application, plugins, web, core, catalog } = composition;
  assert.equal(pkg.name, '@rho-workspace/rho');
  assert.equal(composition.schemaVersion, 2);
  assert.equal(composition.distribution, 'npm-platform');
  assert.equal(pkg.version, selection.version);
  if (application.version) assert.equal(application.version, pkg.version);
  for (const owner of [application, plugins, core]) assert.equal(owner.localOverride, null);
  const binary = core.artifacts[platform], coreDir = join(service, 'node_modules', binary.package);
  assert.equal(binary.package, '@rho-workspace/core-' + platform);
  for (const { name, version, integrity } of [selection, { name: binary.package, ...binary }]) {
    const installed = lock['node_modules/' + name];
    assert.match(integrity, /^sha512-[a-zA-Z0-9+/]{86}==$/);
    assert.equal(installed.version, version, name);
    assert.equal(installed.integrity, integrity, name);
  }
  const metadata = read(join(coreDir, 'package.json'));
  assert.equal(pkg.optionalDependencies[binary.package], binary.version);
  assert.deepEqual([metadata.name, metadata.version, metadata.rhoCoreCommit, metadata.os, metadata.cpu],
    [binary.package, binary.version, core.commit, [spec.os], [spec.arch]]);
  checkedFile(coreDir, { ...binary, path: spec.core });

  const expected = Object.keys(pkg.dependencies).filter(name => name.startsWith('@rho-workspace/plugin-'));
  assert.deepEqual(plugins.packages.map(p => p.package).sort(), expected.sort());
  for (const item of plugins.packages) {
    assert.match(item.package, /^@rho-workspace\/plugin-[a-z0-9-]+$/);
    const installed = read(join(rho, 'node_modules', item.package, 'package.json'));
    assert.equal(pkg.dependencies[item.package], item.version, item.package);
    assert.equal(installed.name, item.package);
    assert.equal(installed.version, item.version, item.package);
  }
  checkedFile(rho, catalog);
  const ui = join(rho, 'dist/web');
  assert.deepEqual(read(join(ui, 'composition.json')), web);
  for (const asset of web.assets) checkedFile(ui, asset);
  const protocol = join(rho, 'protocol'), api = read(join(protocol, 'index.json'));
  for (const method of requires.methods) {
    checkContract(api, method, read(checkedFile(protocol, api.operations[method])));
  }
  return {
    ...selection, application, protocol: { apiVersion: api.apiVersion, schemaVersion: api.schemaVersion,
      indexSha256: digest(join(protocol, 'index.json')) },
    core: { commit: core.commit, tree: core.tree, ...binary },
    plugins: { commit: plugins.commit, tree: plugins.tree, selected: plugins.selected, packages: plugins.packages },
    web: { uiProtocol: web.uiProtocol, rendererBuild: web.rendererBuild, assetsSha256: web.assetsSha256 },
    catalogSha256: catalog.sha256, compositionSha256: digest(join(rho, 'vendor/composition.json')),
  };
}

export function source() {
  const git = (...args) => execFileSync('git', args, { cwd: desktop, encoding: 'utf8' }).trim();
  return { commit: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD:desktop'),
    localOverride: git('status', '--porcelain', '--', '.') ? 'uncommitted desktop files' : null,
    lockSha256: digest(join(desktop, 'package-lock.json')) };
}

export function record(resources, version, install, selection, platform, runtime) {
  const service = join(resources, 'service');
  const pkg = read(join(desktop, 'package.json'));
  const tools = {};
  for (const name of ['electron', 'electron-builder', 'electron-updater']) {
    tools[name] = read(join(desktop, 'node_modules', name, 'package.json')).version;
    assert.equal(tools[name], pkg.dependencies[name] ?? pkg.devDependencies[name], name);
  }
  assert.equal(readFileSync(join(runtime.electronDist, 'version'), 'utf8').trim(), tools.electron);
  const rho = inspectService(service, install, selection, platform);
  const nodeSha = digest(join(service, 'bin', target(platform).node));
  assert.equal(nodeSha, digest(runtime.node));
  write(join(resources, 'desktop-composition.json'), {
    format: 'rho.desktop/1', platform, desktop: { version, ...source(), ...tools,
      electronArchiveSha256: runtime.electronArchiveSha256, asarSha256: digest(join(resources, 'app.asar')), requires },
    rho, node: { version: runtime.version, sha256: nodeSha },
    serviceSha256: fingerprint(service, target(platform).os === 'win32'),
  });
}
