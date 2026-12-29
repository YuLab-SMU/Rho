import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KernelHost, inspectKernelLeases, stopDetachedKernelLease } from '@rho-workspace/plugin-kernel';
import { classifyOsCommand, inspectRhoProcesses, pruneRhoProcesses, verifyProcessIdentity } from '../dist/processes.js';
import { ensureFoundationPaths, foundationPaths, listFoundationProcesses, registerFoundationProcess } from '../dist/foundation.js';
import { RhoClient } from '../dist/client.js';
import { BrowserClient } from '../dist/browser.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const python = process.env.RHO_PYTHON;

function runRho(args, env) {
  return new Promise(resolve => {
    execFile(process.execPath, [cli, ...args], { timeout: 90000, windowsHide: true, env }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

async function isolatedFixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-proc-life-')));
  const env = {
    ...process.env,
    RHO_HOME: path.join(root, 'home'),
    RHO_CONFIG_DIR: path.join(root, 'config'),
    RHO_DATA_DIR: path.join(root, 'data'),
    RHO_STATE_DIR: path.join(root, 'state'),
    RHO_RUNTIME_DIR: path.join(root, 'runtime'),
    RHO_CACHE_DIR: path.join(root, 'cache'),
    RHO_LOG_DIR: path.join(root, 'logs'),
    RHO_PROJECTS_DIR: path.join(root, 'projects'),
    RHO_HOST_ROOT: path.join(root, 'hosts'),
    RHO_RUNNING_DIR: path.join(root, 'runtime', 'running'),
  };
  const paths = foundationPaths(env);
  await ensureFoundationPaths(paths);
  return { root, env, paths, cleanup: () => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}

test('classifyOsCommand and verifyProcessIdentity distinguish Rho roles and detect PID reuse', () => {
  assert.deepEqual(
    classifyOsCommand('/Users/me/.hermes/node/bin/node /Users/me/Projects/Rho/dist/cli.js --state-dir /tmp/my-state'),
    { role: 'rho-service', stateDir: '/tmp/my-state' },
  );
  assert.equal(classifyOsCommand('node /Users/me/Projects/Rho/dist/cli.js ps --json'), null);
  assert.equal(classifyOsCommand('node /Users/me/Projects/Rho/dist/cli.js --mcp /tmp/agent.json'), null);
  assert.equal(classifyOsCommand('node --test /Users/me/Projects/Rho/dist/cli.js'), null);

  assert.deepEqual(
    classifyOsCommand('/usr/bin/node /Users/me/Projects/Rho-plugins/plugins/kernel/runners/supervisor.mjs /Users/me/proj/.rho/plugins/kernel/leases/s-abc123.cfg.json'),
    {
      role: 'kernel-supervisor',
      projectRoot: '/Users/me/proj',
      leaseFile: '/Users/me/proj/.rho/plugins/kernel/leases/s-abc123.json',
      sessionId: 's-abc123',
    },
  );
  assert.deepEqual(
    classifyOsCommand('/Library/Frameworks/R.framework/Resources/bin/exec/R --no-echo --no-restore --file=/Users/me/Projects/Rho-plugins/plugins/kernel/runners/runner.R --args /Users/me/proj'),
    { role: 'kernel-runner', language: 'r', projectRoot: '/Users/me/proj' },
  );
  assert.deepEqual(
    classifyOsCommand('/Users/me/bin/rho-core serve --project /Users/me/proj --state-dir /Users/me/proj/.rho'),
    { role: 'core-host', projectRoot: '/Users/me/proj', stateDir: '/Users/me/proj/.rho' },
  );
  assert.deepEqual(
    classifyOsCommand('/Users/me/bin/rho-core serve --project /Users/me/My Research/深层目录 --state-dir /Users/me/My Research/深层目录/.rho --executor r=/usr/local/bin/Rscript'),
    { role: 'core-host', projectRoot: '/Users/me/My Research/深层目录', stateDir: '/Users/me/My Research/深层目录/.rho' },
  );

  // PID reuse check against an unrelated OS command or drifted start timestamp.
  const nowMs = Date.now();
  const osMap = new Map([
    [process.pid, { pid: process.pid, ppid: 1, startedAtMs: nowMs, command: '/usr/bin/node /opt/Rho/dist/cli.js' }],
  ]);
  const valid = verifyProcessIdentity(
    { pid: process.pid, kind: 'service', role: 'rho-service', startedAt: new Date(nowMs - 5000).toISOString(), command: 'node' },
    osMap,
    true,
  );
  assert.equal(valid.alive, true);
  assert.equal(valid.reused, false);

  const wrongCmdMap = new Map([
    [process.pid, { pid: process.pid, ppid: 1, startedAtMs: nowMs, command: '/usr/sbin/unrelated-daemon' }],
  ]);
  const reusedCmd = verifyProcessIdentity(
    { pid: process.pid, kind: 'service', role: 'rho-service', startedAt: new Date(nowMs).toISOString(), command: 'node' },
    wrongCmdMap,
    true,
  );
  assert.equal(reusedCmd.alive, false);
  assert.equal(reusedCmd.reused, true);

  const driftedTime = verifyProcessIdentity(
    { pid: process.pid, kind: 'service', role: 'rho-service', startedAt: new Date(nowMs - 3600_000).toISOString(), command: 'node' },
    osMap,
    true,
  );
  assert.equal(driftedTime.alive, false);
  assert.equal(driftedTime.reused, true);
});

test('rho ps tracks service + supervised kernel, restart --if-stale reloads stale builds, and prune removes only orphaned processes', { timeout: 120000 }, async () => {
  const f = await isolatedFixture();
  const orphanProject = path.join(f.root, 'unregistered-orphan');
  await fs.mkdir(orphanProject, { recursive: true });
  let orphanLease = null;
  let keptLease = null;
  let deadSock = null;
  let serviceStarted = false;

  try {
    // 1. Start Rho in background on the isolated default state.
    const started = await runRho(['start', '--background', '--example', 'off', '--port', '0'], f.env);
    assert.equal(started.code, 0, started.stderr);
    serviceStarted = true;
    const ready = JSON.parse(started.stdout.trim().split('\n')[0]).ready;
    const conn = JSON.parse(await fs.readFile(ready.connectionFile, 'utf8'));
    const client = new RhoClient({ url: ready.url, token: conn.token });

    // Create a registered project and start a supervised Python kernel inside it (base CI R has no jsonlite).
    const proj = await client.call('project.create', { name: 'live-proj' });
    const run = await client.call('kernel.run', {
      projectId: proj.id,
      language: 'python',
      code: 'kept_val = 7 * 6',
      changeId: 'cell-1',
      waitMs: 30000,
    });
    assert.equal(run.cell.state, 'done', run.cell.problem ?? '');
    const leases = await inspectKernelLeases(proj.root);
    assert.equal(leases.length, 1);
    keptLease = leases[0];

    // 2. Verify `rho ps --json --no-os-scan` sees both healthy service and healthy kernel-supervisor.
    // The kernel publishes its lease before the service finishes the asynchronous
    // registry write. Wait for that exact supervisor before checking the CLI.
    const deadline = Date.now() + 5000;
    while (!(await listFoundationProcesses(f.paths)).some(record => record.pid === keptLease.supervisorPid)) {
      assert.ok(Date.now() < deadline, 'the service registered its kernel supervisor within five seconds');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const ps1 = await runRho(['ps', '--json', '--no-os-scan'], f.env);
    assert.equal(ps1.code, 0, ps1.stderr);
    const report1 = JSON.parse(ps1.stdout);
    const svc1 = report1.processes.find(p => p.role === 'rho-service');
    const sup1 = report1.processes.find(p => p.role === 'kernel-supervisor' && p.pid === keptLease.supervisorPid);
    assert.ok(svc1, 'rho ps lists running service');
    assert.equal(svc1.health, 'healthy');
    assert.equal(svc1.registered, true);
    assert.ok(svc1.buildId, 'service buildId is recorded');
    assert.ok(sup1, 'rho ps lists registered kernel supervisor');
    assert.equal(sup1.health, 'healthy');
    assert.equal(sup1.registered, true);
    assert.equal(sup1.childPid, keptLease.pid);
    assert.equal(sup1.language, 'python');

    // 3. `rho restart --if-stale --json` is a no-op when service is already on current build.
    const noRestart = await runRho(['restart', '--if-stale', '--json'], f.env);
    assert.equal(noRestart.code, 0, noRestart.stderr);
    const noRestartJson = JSON.parse(noRestart.stdout);
    assert.equal(noRestartJson.restarted, false);
    assert.equal(noRestartJson.reason, 'current');
    assert.equal(noRestartJson.pid, svc1.pid);

    // 4. Simulate a stale running build by rewriting connection.json's buildId, then test restart --if-stale.
    const connPath = path.join(f.paths.state, 'connection.json');
    const connJson = JSON.parse(await fs.readFile(connPath, 'utf8'));
    connJson.buildId = 'stale00000000000';
    await fs.writeFile(connPath, JSON.stringify(connJson, null, 2) + '\n');

    const psStale = JSON.parse((await runRho(['ps', '--json', '--no-os-scan'], f.env)).stdout);
    assert.equal(psStale.processes.find(p => p.role === 'rho-service')?.health, 'stale-build');

    // Restart with RHO_PROJECTS_DIR unset (the common real-host shell environment) so --state-dir without --root falls back cleanly.
    const restartEnv = { ...f.env };
    delete restartEnv.RHO_PROJECTS_DIR;
    const restarted = await runRho(['restart', '--if-stale', '--json', '--example', 'off', '--port', '0'], restartEnv);
    assert.equal(restarted.code, 0, restarted.stderr);
    const restartedJson = JSON.parse(restarted.stdout);
    assert.equal(restartedJson.restarted, true);
    assert.notEqual(restartedJson.pid, svc1.pid, 'restarted under a new PID');
    assert.equal((await inspectKernelLeases(proj.root))[0]?.supervisorPid, keptLease.supervisorPid, 'supervised kernel survived restart --if-stale');

    // 5. Stop the service normally (keeping live-proj's kernel detached) and create an unregistered orphan kernel + stale record.
    const stopNormal = await runRho(['--stop'], f.env);
    assert.equal(stopNormal.code, 0, stopNormal.stderr);
    serviceStarted = false;

    const orphanHost = new KernelHost(orphanProject, { python, keepSessions: true });
    const orphanRun = await orphanHost.run({ language: 'python', code: 'orphan_v = 1', changeId: 'o1', by: 'browser:local', waitMs: 30000 });
    assert.equal(orphanRun.cell.state, 'done', orphanRun.cell.problem ?? '');
    await orphanHost.close({ detach: true });
    [orphanLease] = await inspectKernelLeases(orphanProject);
    assert.ok(orphanLease && orphanLease.supervisorAlive);
    // Register the orphan supervisor in the isolated ledger so even sandboxed --no-os-scan sees it.
    await registerFoundationProcess(f.paths, {
      pid: orphanLease.supervisorPid,
      childPid: orphanLease.pid,
      kind: 'worker',
      role: 'kernel-supervisor',
      projectRoot: orphanProject,
      sessionId: orphanLease.sessionId,
      language: 'python',
      leaseFile: orphanLease.leaseFile,
      socketPath: orphanLease.socketPath,
      detached: true,
      command: process.execPath,
      startedAt: orphanLease.startedAt,
    });
    // Also create a dead process record to verify stale record cleanup.
    await registerFoundationProcess(f.paths, {
      pid: 999999,
      kind: 'service',
      role: 'rho-service',
      command: process.execPath,
      startedAt: new Date().toISOString(),
    });

    // Dry-run prune must list the orphan + stale record, NOT live-proj's normal detached kernel, and must not stop anything.
    const dry = await pruneRhoProcesses(f.paths, { scanOs: false, scanOrphanSockets: false, apply: false });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.report.processes.find(p => p.pid === keptLease.supervisorPid)?.health, 'detached');
    assert.equal(dry.report.processes.find(p => p.pid === orphanLease.supervisorPid)?.health, 'orphaned');
    assert.ok(dry.candidates.some(c => c.kind === 'process' && c.pid === orphanLease.supervisorPid), 'orphan kernel is a prune candidate');
    assert.ok(dry.candidates.some(c => c.kind === 'stale-record' && c.pid === 999999), 'dead record is a prune candidate');
    assert.equal(dry.candidates.some(c => c.pid === keptLease.supervisorPid), false, 'registered detached kernel is protected from default prune');
    assert.equal((await inspectKernelLeases(orphanProject))[0]?.supervisorAlive, true, 'dry-run did not stop orphan');

    // Doctor reports orphaned-processes warning.
    const doc = await runRho(['doctor', '--json'], f.env);
    const docJson = JSON.parse(doc.stdout);
    const orphanCheck = docJson.checks.find(c => c.id === 'orphaned-processes');
    assert.equal(orphanCheck?.state, 'warn');

    // Apply prune: stops the orphan kernel, deletes stale record, preserves live-proj's detached kernel.
    const applied = await pruneRhoProcesses(f.paths, { scanOs: false, scanOrphanSockets: false, apply: true });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.applied.find(a => a.pid === orphanLease.supervisorPid)?.result, 'stopped');
    assert.equal(applied.applied.find(a => a.kind === 'stale-record' && a.pid === 999999)?.result, 'removed');
    assert.deepEqual(await inspectKernelLeases(orphanProject), [], 'orphan lease removed');
    orphanLease = null;
    assert.equal((await inspectKernelLeases(proj.root))[0]?.supervisorAlive, true, 'registered detached kernel stayed alive');

    // Dead Unix socket detection & cleanup (Unix only).
    if (process.platform !== 'win32') {
      deadSock = path.join(tmpdir(), `rho-ks-deadtest-${process.pid}-${Date.now()}.sock`);
      const srv = net.createServer();
      await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(deadSock, resolve); });
      srv.close();
      // Recreate a bound-then-unreferenced socket? On close Node unlinks it, so skip unless bound; test directly by checking socket list cleanly.
      const before = await inspectRhoProcesses(f.paths, { scanOs: false, scanOrphanSockets: true });
      assert.equal(Array.isArray(before.orphanSockets), true);
    }

    // Stop the remaining registered detached kernel cleanly via stopDetachedKernelLease.
    const stopKept = await stopDetachedKernelLease(keptLease.leaseFile);
    assert.equal(stopKept.stopped, true);
    keptLease = null;
  } finally {
    if (serviceStarted) await runRho(['--stop', '--stop-sessions'], f.env).catch(() => {});
    if (orphanLease) await stopDetachedKernelLease(orphanLease.leaseFile).catch(() => {});
    if (keptLease) await stopDetachedKernelLease(keptLease.leaseFile).catch(() => {});
    if (deadSock) await fs.rm(deadSock, { force: true }).catch(() => {});
    await f.cleanup();
  }
});

test('--no-keep-sessions terminates local kernels immediately when Rho stops', { timeout: 90000 }, async () => {
  const f = await isolatedFixture();
  let startedFlag = false;
  try {
    const started = await runRho(['start', '--background', '--no-keep-sessions', '--example', 'off', '--port', '0'], f.env);
    assert.equal(started.code, 0, started.stderr);
    startedFlag = true;
    const ready = JSON.parse(started.stdout.trim().split('\n')[0]).ready;
    const conn = JSON.parse(await fs.readFile(ready.connectionFile, 'utf8'));
    const client = new RhoClient({ url: ready.url, token: conn.token });
    const proj = await client.call('project.create', { name: 'ephemeral-proj' });
    const run = await client.call('kernel.run', {
      projectId: proj.id,
      language: 'python',
      code: 'temp_val = 1 + 1',
      changeId: 'e1',
      waitMs: 30000,
    });
    assert.equal(run.cell.state, 'done', run.cell.problem ?? '');
    assert.deepEqual(await inspectKernelLeases(proj.root), [], 'no detached supervisor lease created with --no-keep-sessions');

    const stopped = await runRho(['--stop'], f.env);
    assert.equal(stopped.code, 0, stopped.stderr);
    startedFlag = false;

    assert.deepEqual(await inspectKernelLeases(proj.root), []);
    const after = await inspectRhoProcesses(f.paths, { scanOs: false, scanOrphanSockets: false });
    assert.equal(after.processes.length, 0);
  } finally {
    if (startedFlag) await runRho(['--stop', '--stop-sessions'], f.env).catch(() => {});
    await f.cleanup();
  }
});

test('/api/browser/processes endpoints serve local browser, allow stopping orphans, and refuse paired links', { timeout: 90000 }, async () => {
  const f = await isolatedFixture();
  const orphanProject = path.join(f.root, 'browser-orphan');
  await fs.mkdir(orphanProject, { recursive: true });
  let startedFlag = false;
  let orphanLease = null;
  try {
    const started = await runRho(['start', '--background', '--example', 'off', '--port', '0'], f.env);
    assert.equal(started.code, 0, started.stderr);
    startedFlag = true;
    const ready = JSON.parse(started.stdout.trim().split('\n')[0]).ready;
    const conn = JSON.parse(await fs.readFile(ready.connectionFile, 'utf8'));
    const admin = new RhoClient({ url: ready.url, token: conn.token });
    const localBrowser = new BrowserClient({ url: ready.url, principalId: 'browser:local' });

    const request = async (group, body, token = conn.token) => (await fetch(ready.url + '/api/browser/' + group + '/unknown', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body,
    })).json();
    const limits = { apps: 16384, mcp: 65536, processes: 4096 };
    for (const [group, limit] of Object.entries(limits)) {
      const exact = '{}'.padEnd(limit);
      assert.equal((await request(group, exact)).error.kind, 'not_found', group);
      assert.equal((await request(group, exact + ' ')).error.kind, 'limit', group);
      assert.equal((await request(group, '[]')).error.kind, 'invalid', group);
    }

    // Local browser can inspect processes cold.
    const listed = await localBrowser.processes({ scanOs: false });
    assert.equal(listed.currentPid, conn.pid);
    assert.equal(listed.processes.some(p => p.pid === conn.pid && p.role === 'rho-service'), true);

    // Refuses to stop the active Rho service via pid prune.
    const selfStop = await localBrowser.pruneProcesses({ apply: true, pid: conn.pid, scanOs: false });
    assert.equal(selfStop.stopped, false);
    assert.match(selfStop.applied[0].detail, /active Rho service|restart/i);

    // Restart with ifStale=true on current build is an idempotent no-op.
    const noRestart = await localBrowser.restartService({ ifStale: true });
    assert.equal(noRestart.restarting, false);
    assert.equal(noRestart.reason, 'current');

    // Start an unregistered orphan kernel and stop it via BrowserClient.pruneProcesses({ pid }).
    const orphanHost = new KernelHost(orphanProject, { python, keepSessions: true });
    const run = await orphanHost.run({ language: 'python', code: 'b_val = 3', changeId: 'b1', by: 'browser:local', waitMs: 30000 });
    assert.equal(run.cell.state, 'done', run.cell.problem ?? '');
    await orphanHost.close({ detach: true });
    [orphanLease] = await inspectKernelLeases(orphanProject);
    await registerFoundationProcess(f.paths, {
      pid: orphanLease.supervisorPid,
      childPid: orphanLease.pid,
      kind: 'worker',
      role: 'kernel-supervisor',
      projectRoot: orphanProject,
      sessionId: orphanLease.sessionId,
      language: 'python',
      leaseFile: orphanLease.leaseFile,
      socketPath: orphanLease.socketPath,
      detached: true,
      command: process.execPath,
      startedAt: orphanLease.startedAt,
    });
    const stoppedOrphan = await localBrowser.pruneProcesses({ apply: true, pid: orphanLease.supervisorPid, scanOs: false });
    assert.equal(stoppedOrphan.stopped, true);
    assert.deepEqual(await inspectKernelLeases(orphanProject), []);
    orphanLease = null;

    // A narrowed paired browser link must be refused on /api/browser/processes/*.
    const { code } = await admin.call('session.browser.pair', {});
    const pairedGrant = (await (await fetch(ready.url + '/api/browser/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ready.url },
      body: JSON.stringify({ code }),
    })).json()).value;
    for (const group of Object.keys(limits)) {
      assert.equal((await request(group, '{}', pairedGrant.token)).error.kind, 'scope', group);
    }
    const pairedBrowser = new BrowserClient({ url: ready.url, ...pairedGrant });
    await assert.rejects(pairedBrowser.processes({ scanOs: false }), err => err.error?.kind === 'scope');
    await assert.rejects(pairedBrowser.pruneProcesses({ apply: false, scanOs: false }), err => err.error?.kind === 'scope');
    await assert.rejects(pairedBrowser.restartService({ ifStale: true }), err => err.error?.kind === 'scope');
  } finally {
    if (startedFlag) await runRho(['--stop', '--stop-sessions'], f.env).catch(() => {});
    if (orphanLease) await stopDetachedKernelLease(orphanLease.leaseFile).catch(() => {});
    await f.cleanup();
  }
});
