import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient } from './checked-client.mjs';
import {
  checkForRhoUpdate,
  compareSemver,
  detectInstallTarget,
  normalizeUpgradeSpec,
  readCachedUpdate,
  writeCachedUpdate,
} from '../dist/update-check.js';
import { foundationPathsForState } from '../dist/foundation.js';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const runRho = (args, env = {}) =>
  execFileAsync(process.execPath, [cliPath, ...args], { env: { ...process.env, ...env } }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    err => ({ code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' }),
  );

async function mockRegistry(handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

test('compareSemver, detectInstallTarget, and normalizeUpgradeSpec handle edge cases cleanly', () => {
  assert.equal(compareSemver('0.5.16', '0.5.15'), 1);
  assert.equal(compareSemver('0.5.15', '0.5.15'), 0);
  assert.equal(compareSemver('0.5.14', '0.5.15'), -1);
  assert.equal(compareSemver('0.5.15', '0.5.15-rc.1'), 1);
  assert.equal(compareSemver('0.5.15-rc.2', '0.5.15-rc.1'), 1);
  assert.equal(compareSemver('1.0.0', '0.99.99'), 1);

  assert.deepEqual(
    detectInstallTarget('/usr/local/lib/node_modules/@rho-workspace/rho', '@rho-workspace/rho', 'darwin'),
    { mode: 'global-npm', prefix: '/usr/local', packageName: '@rho-workspace/rho', packageRoot: '/usr/local/lib/node_modules/@rho-workspace/rho' },
  );
  assert.deepEqual(
    detectInstallTarget('/Users/alice/.rho-app/node_modules/@rho-workspace/rho', '@rho-workspace/rho', 'darwin'),
    { mode: 'local-prefix', prefix: '/Users/alice/.rho-app', packageName: '@rho-workspace/rho', packageRoot: '/Users/alice/.rho-app/node_modules/@rho-workspace/rho' },
  );
  assert.deepEqual(
    detectInstallTarget('C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@rho-workspace\\rho', '@rho-workspace/rho', 'win32'),
    { mode: 'global-npm', prefix: 'C:\\Users\\alice\\AppData\\Roaming\\npm', packageName: '@rho-workspace/rho', packageRoot: 'C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@rho-workspace\\rho' },
  );
  assert.equal(detectInstallTarget('/Users/alice/Projects/Rho', '@rho-workspace/rho', 'darwin').mode, 'source-checkout');

  assert.equal(normalizeUpgradeSpec(undefined), '@rho-workspace/rho@latest');
  assert.equal(normalizeUpgradeSpec('@rho-workspace/rho'), '@rho-workspace/rho@latest');
  assert.equal(normalizeUpgradeSpec('@rho-workspace/rho@0.5.16'), '@rho-workspace/rho@0.5.16');
  assert.equal(normalizeUpgradeSpec('./rho.tgz'), './rho.tgz');
});

test('checkForRhoUpdate caches registry replies, honors --force, handles offline errors honestly, and respects RHO_NO_UPDATE_CHECK', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-update-unit-')));
  const paths = foundationPathsForState(path.join(dir, 'state'), path.join(dir, 'projects'));
  paths.cache = path.join(dir, 'cache');

  let hits = 0;
  let servedVersion = '9.9.9';
  const reg = await mockRegistry((req, res) => {
    hits += 1;
    if (req.url === '/%40rho-workspace/rho/latest') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: '@rho-workspace/rho', version: servedVersion }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const prevDisable = process.env.RHO_NO_UPDATE_CHECK;
  delete process.env.RHO_NO_UPDATE_CHECK;
  try {
    const first = await checkForRhoUpdate({ paths, registryUrl: reg.url });
    assert.equal(first.status, 'checked');
    assert.equal(first.latestVersion, '9.9.9');
    assert.equal(first.updateAvailable, true);
    assert.ok(first.recommendedCommand);
    assert.equal(hits, 1);

    // Second check within TTL hits local cache with zero network requests.
    const second = await checkForRhoUpdate({ paths, registryUrl: reg.url });
    assert.equal(second.status, 'cached');
    assert.equal(second.latestVersion, '9.9.9');
    assert.equal(hits, 1);

    // Force bypasses cache and picks up an up-to-date registry version.
    servedVersion = '0.0.1';
    const forced = await checkForRhoUpdate({ paths, registryUrl: reg.url, force: true });
    assert.equal(forced.status, 'checked');
    assert.equal(forced.latestVersion, '0.0.1');
    assert.equal(forced.updateAvailable, false);
    assert.equal(forced.recommendedCommand, null);
    assert.equal(hits, 2);

    // Offline / unreachable registry returns honest status: 'unknown' without throwing.
    const offline = await checkForRhoUpdate({ paths, registryUrl: 'http://127.0.0.1:1', force: true, timeoutMs: 300 });
    assert.equal(offline.status, 'unknown');
    assert.equal(offline.updateAvailable, false);
    assert.equal(offline.latestVersion, null);
    assert.ok(offline.error);

    // RHO_NO_UPDATE_CHECK=1 disables both network and cached reads.
    process.env.RHO_NO_UPDATE_CHECK = '1';
    const disabled = await checkForRhoUpdate({ paths, registryUrl: reg.url, force: true });
    assert.equal(disabled.status, 'disabled');
    assert.equal(await readCachedUpdate(paths), null);
    assert.equal(hits, 2);
  } finally {
    if (prevDisable === undefined) delete process.env.RHO_NO_UPDATE_CHECK;
    else process.env.RHO_NO_UPDATE_CHECK = prevDisable;
    await reg.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('rho upgrade --check, rho doctor --check-update, capability.index scopeHint, and project.doctor surface update freshness', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-update-e2e-')));
  const home = path.join(dir, 'home');
  const cacheDir = path.join(dir, 'cache');
  const stateDir = path.join(dir, 'state');
  const root = path.join(dir, 'projects');
  await fs.mkdir(path.join(root, 'p1'), { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(cacheDir, { recursive: true });

  const reg = await mockRegistry((req, res) => {
    if (req.url === '/%40rho-workspace/rho/latest') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: '@rho-workspace/rho', version: '9.8.7' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const env = {
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    RHO_HOME: home,
    RHO_APP_DIR: path.join(dir, 'app'),
    RHO_CONFIG_DIR: path.join(dir, 'config'),
    RHO_DATA_DIR: path.join(dir, 'data'),
    RHO_RUNTIME_DIR: path.join(dir, 'runtime'),
    RHO_LOG_DIR: path.join(dir, 'logs'),
    RHO_HOST_ROOT: path.join(dir, 'hosts'),
    // npm run passes its global prefix to children. Keep the fixture's
    // installation manifest independent of any installed Rho commands.
    npm_config_prefix: path.join(dir, 'prefix'),
    RHO_CACHE_DIR: cacheDir,
    RHO_STATE_DIR: stateDir,
    RHO_PROJECTS_DIR: root,
    RHO_UPDATE_REGISTRY_URL: reg.url,
    RHO_NO_UPDATE_CHECK: '',
  };

  const prevCache = process.env.RHO_CACHE_DIR;
  const prevNoCheck = process.env.RHO_NO_UPDATE_CHECK;
  try {
    // Initialize foundation directories in the isolated temp HOME first.
    const installed = await runRho(['install', '--json'], env);
    assert.equal(installed.code, 0, installed.stderr);

    // 1. CLI `rho upgrade --check --json` reports newer release and recommended next step.
    const checkJson = await runRho(['upgrade', '--check', '--json'], env);
    assert.equal(checkJson.code, 0, checkJson.stderr);
    const parsed = JSON.parse(checkJson.stdout);
    assert.equal(parsed.upgrade.check, true);
    assert.equal(parsed.upgrade.latestVersion, '9.8.7');
    assert.equal(parsed.upgrade.updateAvailable, true);
    assert.ok(parsed.upgrade.next.length >= 1);

    // Human-readable output names installed vs latest and mentions restart safety note.
    const checkText = await runRho(['upgrade', '--check'], env);
    assert.equal(checkText.code, 0, checkText.stderr);
    assert.match(checkText.stdout, /Latest:\s+9\.8\.7/);
    assert.match(checkText.stdout, /Update available/);

    // 2. CLI `rho doctor --check-update --json` emits a `rho-update` warning with remedy.
    const doc = await runRho(['doctor', '--check-update', '--json'], env);
    assert.equal(doc.code, 0, doc.stderr);
    const docJson = JSON.parse(doc.stdout);
    const updCheck = docJson.checks.find(c => c.id === 'rho-update');
    assert.equal(updCheck?.state, 'warn');
    assert.match(updCheck?.detail ?? '', /9\.8\.7/);

    // 3. In-process RhoService surfaces `rhoVersion` and cached `updateAvailable` in `scopeHint` and `project.doctor`
    //    without touching the network.
    process.env.RHO_CACHE_DIR = cacheDir;
    delete process.env.RHO_NO_UPDATE_CHECK;
    await writeCachedUpdate({ cache: cacheDir }, {
      schemaVersion: 1,
      checkedAt: new Date().toISOString(),
      packageName: '@rho-workspace/rho',
      latestVersion: '9.8.7',
      registryUrl: reg.url,
    });

    const service = new RhoService({ root, stateDir, coreBinary: '/missing', rscript: '/missing' });
    await service.start();
    try {
      const operator = new CheckedClient({ url: service.url, token: service.adminToken });
      const p1 = await operator.call('project.open', { path: 'p1' });
      const browser = new BrowserClient({ url: service.url });
      const pdoc = await browser.call('project.doctor', { projectId: p1.id });
      const verCheck = pdoc.checks.find(c => c.id === 'rho-version');
      assert.equal(verCheck?.state, 'warn');
      assert.match(verCheck?.detail ?? '', /9\.8\.7/);
      assert.match(verCheck?.remedy ?? '', /rho upgrade/);

      const grant = await operator.call('session.grant', { projectId: p1.id, externalSessionId: 'upd-agent' });
      const agent = await RhoClient.fromFile(grant.connectionFile);
      const idx = await agent.call('capability.index', {
        projectId: p1.id,
        role: 'business',
        query: { after: 0, cursor: null, limit: 50, maxBytes: 16384 },
      });
      assert.ok(typeof idx.scopeHint.rhoVersion === 'string' && idx.scopeHint.rhoVersion.length > 0);
      assert.equal(idx.scopeHint.updateAvailable, '9.8.7');
    } finally {
      await service.close();
    }
  } finally {
    if (prevCache === undefined) delete process.env.RHO_CACHE_DIR;
    else process.env.RHO_CACHE_DIR = prevCache;
    if (prevNoCheck === undefined) delete process.env.RHO_NO_UPDATE_CHECK;
    else process.env.RHO_NO_UPDATE_CHECK = prevNoCheck;
    await reg.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
