// By default serve only candidate bytes. With --published the application
// is still private, but npm must resolve the real platform packages.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { platforms, registryTarball } from './platform-candidates.mjs';

const dir = path.resolve(process.argv[2], 'platforms');
const published = process.argv[3] === '--published';
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const { packages, application, publisher, publicApplication } = await read(path.join(dir, 'candidates.json'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.deepEqual(Object.keys(packages), platforms);
assert.deepEqual(publisher.packages, platforms.map(p => '@rho-workspace/core-' + p));
assert.equal(publisher.configured, false);
const packs = new Map(), downloads = [];
for (const item of [application, ...Object.values(packages)]) {
  assert.equal(path.basename(item.filename), item.filename);
  const data = await fs.readFile(path.join(dir, item.filename));
  assert.equal(item.sha256, sha(data));
  assert.equal(item.bytes, data.length);
  packs.set('/' + item.filename, data);
}

const server = http.createServer((req, res) => {
  const key = decodeURIComponent(req.url);
  if (packs.has(key)) {
    downloads.push(key);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(packs.get(key));
    return;
  }
  const item = Object.values(packages).find(p => '/' + p.metadata.name === key);
  if (!item) { res.writeHead(404); res.end(); return; }
  const { metadata, filename, integrity } = item, { name, version } = metadata;
  const dist = { tarball: registry + filename, integrity };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ name, 'dist-tags': { latest: version }, versions: { [version]: { ...metadata, dist } } }));
});
// npm makes lockfile keys relative to --prefix but resolves the working
// directory first. Keep them identical even when /var points to /private/var.
const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'rho-platforms-'));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const registry = published ? 'https://registry.npmjs.org/' : 'http://127.0.0.1:' + server.address().port + '/';
const report = [];
try {
  const cli = /npm-cli\.js$/.test(process.env.npm_execpath ?? '') ? process.env.npm_execpath :
    process.platform === 'win32' ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined;
  const rc = path.join(root, 'npmrc');
  await fs.writeFile(rc, '@rho-workspace:registry=' + registry + '\n');
  for (const platform of platforms) {
    const [system, cpu] = platform.split('-');
    const cwd = path.join(root, platform);
    await fs.mkdir(cwd);
    const args = ['install', '--registry', registry, '--userconfig', rc, '--prefix', cwd, '--cache', path.join(cwd, 'cache'),
      '--os', system, '--cpu', cpu, '--include=optional', '--fetch-retries=0', '--ignore-scripts', '--no-audit', '--no-fund', path.join(dir, application.filename)];
    downloads.length = 0;
    await promisify(execFile)(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args, { cwd, timeout: 120000 });
    const selected = packages[platform];
    if (!published) assert.deepEqual(downloads, ['/' + selected.filename], 'download only ' + platform);
    const lock = await read(path.join(cwd, 'package-lock.json'));
    const entry = lock.packages['node_modules/' + selected.metadata.name];
    assert.ok(entry, 'missing npm lockfile entry for ' + selected.metadata.name);
    assert.equal(entry.integrity, selected.integrity, 'registry bytes match the tested tarball');
    assert.equal(entry.resolved, published
      ? registryTarball(selected.metadata.name, selected.metadata.version)
      : registry + selected.filename);
    const scope = path.join(cwd, 'node_modules/@rho-workspace'), app = path.join(scope, 'rho');
    assert.deepEqual((await fs.readdir(scope)).sort(), ['core-' + platform, 'rho']);
    const metadata = await read(path.join(app, 'package.json'));
    assert.equal(metadata.private, publicApplication ? undefined : true);
    assert.deepEqual(metadata.optionalDependencies, Object.fromEntries(publisher.packages.map(name => [name, metadata.version])));
    const manifest = await read(path.join(app, 'vendor/composition.json'));
    assert.equal(manifest.distribution, publicApplication ? 'npm-platform' : 'platform-candidate');
    const installed = path.join(scope, 'core-' + platform);
    const core = await read(path.join(installed, 'package.json'));
    for (const field of ['name', 'version', 'os', 'cpu', 'rhoCoreCommit']) assert.deepEqual(core[field], selected.metadata[field]);
    const file = path.join(installed, system === 'win32' ? 'rho-core.exe' : 'rho-core');
    const record = manifest.core.artifacts[platform];
    if (publicApplication) assert.equal(record.integrity, selected.integrity);
    assert.equal(record.package, selected.metadata.name);
    assert.equal(sha(await fs.readFile(file)), record.sha256);
    assert.equal(record.version, metadata.version);
    const native = platform === process.platform + '-' + process.arch;
    if (native) {
      if (system !== 'win32') await fs.access(file, fs.constants.X_OK);
      delete process.env.RHO_CORE_BINARY;
      const { runtime } = await import(pathToFileURL(path.join(app, 'dist/runtime.js')).href);
      assert.equal((await runtime()).coreBinary, await fs.realpath(file));
      const pkg = path.join(installed, 'package.json');
      await fs.writeFile(pkg, JSON.stringify({ ...selected.metadata, version: '0.0.0' }));
      await assert.rejects(runtime(), /identity/);
      await fs.writeFile(pkg, JSON.stringify(selected.metadata));
      await fs.appendFile(file, 'damage');
      await assert.rejects(runtime(), /digest/);
      await fs.rm(installed, { recursive: true });
      await assert.rejects(runtime(), /Missing @rho-workspace/);
    }
    const total = selected.bytes + application.bytes;
    report.push({ platform, native, application: application.bytes, core: selected.bytes, total });
  }
  await fs.writeFile(path.join(dir, published ? 'published-installs.json' : 'installs.json'), JSON.stringify(report, null, 2) + '\n');
  console.table(report);
} finally {
  server.close();
  await fs.rm(root, { recursive: true, force: true });
}
