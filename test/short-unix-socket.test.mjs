import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { CoreBridge, shortCoreSocketFilename, trustedCoreRuntimeDirs } from '../dist/bridge.js';
import { ensureFoundationPaths, foundationPaths } from '../dist/foundation.js';
import { inspectRhoProcesses, pruneRhoProcesses } from '../dist/processes.js';
import { runtime } from '../dist/runtime.js';

const windows = process.platform === 'win32';
const maxUnixSocketBytes = process.platform === 'darwin' ? 103 : 107;

async function resolveCoreBinary() {
  const fromRuntime = await runtime();
  const rscript = path.isAbsolute(fromRuntime.rscript) ? fromRuntime.rscript : '/bin/sh';
  if (fromRuntime.coreBinary) return { coreBinary: fromRuntime.coreBinary, rscript };
  const localDebug = fileURLToPath(new URL('../../Rho-core/target/debug/rho-core', import.meta.url));
  const exists = await fs.access(localDebug, fs.constants.X_OK).then(() => true, () => false);
  return { coreBinary: exists ? localDebug : undefined, rscript };
}

async function makeDeepProject(prefix) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), prefix)));
  const project = path.join(
    base,
    '深层实验分析目录_单细胞测序结果验证_2026年12月',
    'nested_workspace_segment_alpha_beta_gamma',
    '子项目工作区',
  );
  await fs.mkdir(project, { recursive: true });
  const realProject = await fs.realpath(project);
  assert.ok(
    Buffer.byteLength(path.join(realProject, '.rho/host.sock'), 'utf8') > 140,
    'fixture logical socket path must exceed 140 UTF-8 bytes',
  );
  return { base, project: realProject };
}

test('CoreBridge starts, adopts without replacing, blocks on stale relocated socket, and recovers via lookup on >140B UTF-8 paths', { skip: windows && 'POSIX short Unix socket relocation test', timeout: 60000 }, async t => {
  const { coreBinary, rscript } = await resolveCoreBinary();
  if (!coreBinary) { t.skip('requires RHO_CORE_BINARY or ../Rho-core/target/debug/rho-core'); return; }

  const { base, project } = await makeDeepProject('rho-short-sock-');
  const events = [];
  const bridge = new CoreBridge(coreBinary, rscript, event => { events.push(event); });
  let externalHost;
  let adoptedBridge;
  let recoveryBridge;
  try {
    // 1. Owned startup on >140B UTF-8 path relocates cleanly and emits register with short socket path.
    const started = await bridge.ensureOwnedHost(project);
    assert.equal(started.ownership, 'service');
    const boundSocket = started.capability.socket;
    assert.equal(typeof boundSocket, 'string');
    assert.ok(Buffer.byteLength(boundSocket, 'utf8') <= maxUnixSocketBytes, boundSocket);
    assert.equal(path.basename(boundSocket), shortCoreSocketFilename(path.join(project, '.rho')));
    await assert.rejects(fs.lstat(path.join(project, '.rho/host.sock')), { code: 'ENOENT' });
    assert.equal(events.some(e => e.action === 'register' && e.socketPath === boundSocket && e.pid === started.capability.host.pid), true);

    // 2. A second bridge adopts the existing Host without starting a replacement or stopping it on close().
    adoptedBridge = new CoreBridge(coreBinary, rscript);
    const adopted = await adoptedBridge.ensureOwnedHost(project);
    assert.equal(adopted.ownership, 'existing-owner');
    assert.equal(adopted.capability.host.pid, started.capability.host.pid);
    assert.equal(adopted.capability.socket, boundSocket);
    assert.deepEqual(await adoptedBridge.close(), []);
    assert.equal((await bridge.capability(project)).exitCode, 0, 'adopter close() must never stop existing owner Host');

    // 3. Clean shutdown removes both the relocated short socket and host.endpoint.json.
    const closed = await bridge.close();
    assert.equal(closed.length, 1);
    assert.equal(closed[0].confirmed, true);
    assert.equal(events.some(e => e.action === 'unregister' && e.pid === started.capability.host.pid), true);
    await assert.rejects(fs.lstat(boundSocket), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(project, '.rho/host.endpoint.json')), { code: 'ENOENT' });
    assert.equal((await bridge.capability(project)).exitCode, 3);

    // 4. External Host SIGKILL leaves a stale relocated socket; bridge refuses silent replacement
    // until explicit operator cleanup, and after recovery lookup retrieves the original identity.
    externalHost = spawn(coreBinary, [
      'serve', '--project', project, '--state-dir', path.join(project, '.rho'),
      '--executor', 'r=' + rscript, '--executor-arg', 'r=--vanilla',
      '--executor', 'sh=/bin/sh',
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    const readyLine = await new Promise((resolve, reject) => {
      let buf = '';
      const onData = chunk => {
        buf += chunk.toString();
        const nl = buf.indexOf('\n');
        if (nl >= 0) { externalHost.stdout.off('data', onData); resolve(JSON.parse(buf.slice(0, nl)).ready); }
      };
      externalHost.stdout.on('data', onData);
      externalHost.once('exit', () => reject(new Error('external host exited before ready')));
    });
    assert.equal(readyLine.socket, boundSocket);

    recoveryBridge = new CoreBridge(coreBinary, rscript);
    const submitted = await recoveryBridge.call(
      project, 'submit', 'wp03-caller', 'wp03-req-1',
      ['--executor', 'sh', '--workdir', '.', '--code-file', '-'],
      'printf "ok\\n"\n',
    );
    assert.equal(submitted.exitCode, 0, JSON.stringify(submitted));
    const originalRunId = submitted.reply.value.run.run_id;
    const waited = await recoveryBridge.call(project, 'wait', 'wp03-caller', 'wp03-req-1', ['--timeout', '15']);
    assert.equal(waited.exitCode, 0);
    assert.equal(waited.reply.value.terminal, true);

    externalHost.kill('SIGKILL');
    await once(externalHost, 'exit');
    externalHost = null;

    assert.equal((await recoveryBridge.capability(project)).exitCode, 3);
    await assert.rejects(
      recoveryBridge.ensureOwnedHost(project),
      e => e.kind === 'condition' && /prior Host socket remains/i.test(e.message),
    );

    // Explicit operator recovery: remove stale relocated socket, then start Host and lookup same identity.
    await fs.rm(boundSocket, { force: true });
    const recovered = await recoveryBridge.ensureOwnedHost(project);
    assert.equal(recovered.ownership, 'service');
    const lookedUp = await recoveryBridge.call(project, 'lookup', 'wp03-caller', 'wp03-req-1', ['--record']);
    assert.equal(lookedUp.exitCode, 0, JSON.stringify(lookedUp));
    assert.equal(lookedUp.reply.value.run_id, originalRunId);
    await recoveryBridge.close();
  } finally {
    if (externalHost && externalHost.exitCode === null) {
      externalHost.kill('SIGKILL');
      await once(externalHost, 'exit').catch(() => {});
    }
    await adoptedBridge?.close().catch(() => {});
    await recoveryBridge?.close().catch(() => {});
    await bridge.close().catch(() => {});
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('processes.ts diagnoses and prunes dead relocated Core Host short sockets without touching live ones', { skip: windows && 'POSIX short Unix socket diagnostics test', timeout: 60000 }, async t => {
  const { coreBinary, rscript } = await resolveCoreBinary();
  if (!coreBinary) { t.skip('requires RHO_CORE_BINARY or ../Rho-core/target/debug/rho-core'); return; }

  const { base, project } = await makeDeepProject('rho-short-diag-');
  const fRoot = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-short-fnd-')));
  const env = {
    ...process.env,
    RHO_HOME: path.join(fRoot, 'home'),
    RHO_CONFIG_DIR: path.join(fRoot, 'config'),
    RHO_DATA_DIR: path.join(fRoot, 'data'),
    RHO_STATE_DIR: path.join(fRoot, 'state'),
    RHO_RUNTIME_DIR: path.join(fRoot, 'runtime'),
    RHO_CACHE_DIR: path.join(fRoot, 'cache'),
    RHO_LOG_DIR: path.join(fRoot, 'logs'),
    RHO_PROJECTS_DIR: path.join(fRoot, 'projects'),
    RHO_HOST_ROOT: path.join(fRoot, 'hosts'),
    RHO_RUNNING_DIR: path.join(fRoot, 'runtime', 'running'),
  };
  const paths = foundationPaths(env);
  await ensureFoundationPaths(paths);

  const bridge = new CoreBridge(coreBinary, rscript);
  let deadCoreSock = null;
  try {
    // Start a real live Host on a deep path so trusted runtime dir exists and has a live socket.
    const started = await bridge.ensureOwnedHost(project);
    const liveSocket = started.capability.socket;
    const dirs = await trustedCoreRuntimeDirs();
    assert.ok(dirs.length >= 1, 'trusted short runtime dir exists');

    // Create a dead (ECONNREFUSED) short socket file in the same runtime dir and backdate mtime > 10s.
    const fakeHex = ('deadbeef' + String(process.pid).padStart(8, '0')).padEnd(32, '0').slice(0, 32);
    deadCoreSock = path.join(path.dirname(liveSocket), `h-${fakeHex}.sock`);
    await fs.rm(deadCoreSock, { force: true }).catch(() => {});
    const maker = spawn(process.execPath, ['-e', `
      const net = require('node:net');
      const s = net.createServer();
      s.listen(${JSON.stringify(deadCoreSock)}, () => process.kill(process.pid, 'SIGKILL'));
    `], { stdio: 'ignore' });
    await once(maker, 'exit');
    const oldDate = new Date(Date.now() - 25_000);
    await fs.lutimes(deadCoreSock, oldDate, oldDate);

    const report = await inspectRhoProcesses(paths, { scanOs: false, scanOrphanSockets: true });
    const realLive = await fs.realpath(liveSocket);
    const realDead = await fs.realpath(deadCoreSock);
    const foundReal = await Promise.all(report.orphanSockets.map(s => fs.realpath(s).catch(() => path.resolve(s))));
    assert.ok(foundReal.includes(realDead), `expected dead core socket in orphanSockets: ${JSON.stringify(report.orphanSockets)}`);
    assert.equal(foundReal.includes(realLive), false, 'live relocated Core Host socket must never be reported as orphaned');

    const dry = await pruneRhoProcesses(paths, { scanOs: false, scanOrphanSockets: true, apply: false });
    const cand = dry.candidates.find(c => c.kind === 'orphan-socket' && c.target.endsWith(`h-${fakeHex}.sock`));
    assert.ok(cand, 'dry-run prune lists dead Core Host socket');
    assert.match(cand.reason, /Core Host Unix socket/);

    const applied = await pruneRhoProcesses(paths, { scanOs: false, scanOrphanSockets: true, apply: true });
    assert.equal(applied.applied.find(a => a.target.endsWith(`h-${fakeHex}.sock`))?.result, 'removed');
    await assert.rejects(fs.lstat(deadCoreSock), { code: 'ENOENT' });
    deadCoreSock = null;
    assert.equal((await bridge.capability(project)).exitCode, 0, 'live Host remained completely unaffected by prune');
  } finally {
    if (deadCoreSock) await fs.rm(deadCoreSock, { force: true }).catch(() => {});
    await bridge.close().catch(() => {});
    await fs.rm(base, { recursive: true, force: true });
    await fs.rm(fRoot, { recursive: true, force: true });
  }
});
