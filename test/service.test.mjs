import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { runtime } from '../dist/runtime.js';
const native = await runtime();
test('HTTP auth, origins, scope, project read has no Host, and two callers share one buffer', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-service-'));
  const unavailableR = await runtime(native.coreBinary, path.join(root, 'missing-Rscript'));
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), ...unavailableR, eventRetention: 2 }).start();
  try {
    const human = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await human.call('project.create', { name: 'project' });
    const opened = await human.call('project.open', { path: 'project' });
    assert.equal(opened.host.exitCode, 3);
    assert.equal((await human.call('requirements.check', { projectId: project.id, requirements: [] })).status, 'unknown');
    await assert.rejects(human.call('action.submit', { projectId: project.id, operationId: 'missing-r', action: 'r.execute', actionVersion: '0.2.0', input: { args: [], requirements: [], artifacts: [], completion: null, script: { kind: 'disk', path: 'script.R', digest: 'a'.repeat(64) } } }), e => e.error.kind === 'condition');
    await assert.rejects(fs.stat(path.join(project.root, '.rho/host.sock')), { code: 'ENOENT' });
    let response = await fetch(service.url + '/api/v2/project.list', { method: 'POST', headers: { authorization: 'Bearer ' + service.adminToken, 'content-type': 'application/json', origin: 'http://unrelated.invalid' }, body: '{}' });
    assert.equal(response.status, 403);
    // A same-origin request that carries no credential is this machine's own person, not a refusal.
    response = await fetch(service.url + '/api/v2/project.list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 200);
    // A credential that is present must still be valid: a stale or forged one never becomes the machine.
    response = await fetch(service.url + '/api/v2/project.list', { method: 'POST', headers: { authorization: 'Bearer ' + 'b'.repeat(64), 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 401);
    // A browser request from another site is refused even on loopback.
    response = await fetch(service.url + '/api/v2/project.list', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: '{}' });
    assert.equal(response.status, 403);
    const descriptor = await service.agentConnection(project.id, 'external-a', path.join(root, 'agent.json'), ['protocol.describe', 'binding.activity', 'document.open', 'document.read', 'document.edit', 'action.lookup']);
    const agent = new RhoClient(descriptor);
    await assert.rejects(agent.call('project.open', { path: '..' }), e => e.error.kind === 'unauthorized');
    await assert.rejects(agent.call('document.open', { path: '.rho/rho/operations/secret.json' }), e => e.error.kind === 'scope');
    await assert.rejects(agent.call('document.open', { path: '.git/config' }), e => e.error.kind === 'scope');
    await assert.rejects(human.call('project.open', { path: 'project/.rho' }), e => e.error.kind === 'scope');
    const first = await human.call('document.open', { projectId: project.id, path: 'analysis.R' });
    const edited = await agent.call('document.edit', { documentId: first.id, expectedVersion: first.version, edits: [{ from: 0, to: 0, insert: '# 中文 🧬\nx <- 1\n' }], undoGroup: 'agent-1' });
    assert.equal((await human.call('document.read', { projectId: project.id, documentId: first.id })).content, edited.content);
    await assert.rejects(agent.call('document.edit', { documentId: first.id, expectedVersion: first.version, edits: [{ from: 0, to: 0, insert: 'stale' }], undoGroup: 'old' }), e => e.error.kind === 'stale');
    // A request the schema refuses is recorded as the caller's, with nothing from its body.
    await assert.rejects(agent.call('document.edit', { documentId: first.id, operationId: 'not-in-schema' }), e => e.error.kind === 'invalid');
    const activity = await agent.call('binding.activity', {});
    assert.ok(activity.entries.some(e => e.method === 'document.edit' && e.returnedVersion === edited.version));
    assert.ok(activity.entries.some(e => e.method === 'document.edit' && e.errorKind === 'stale'));
    assert.deepEqual(Object.keys(activity.entries.find(e => e.errorKind === 'invalid')).sort(), ['at', 'cursor', 'errorKind', 'method', 'outcome', 'principal']);
    assert.ok(activity.entries.every(e => !('input' in e) && !('token' in e)));
    const other = await human.call('project.create', { name: 'other' });
    await assert.rejects(agent.call('document.read', { projectId: other.id, documentId: first.id }), e => e.error.kind === 'scope');
    await fs.symlink(root, path.join(project.root, 'linked'));
    await assert.rejects(agent.call('document.open', { path: 'linked/agent.json' }), e => e.error.kind === 'scope');
  } finally { await service.close(); }
});

test('one writer per service and project; failed startup releases its own locks', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-leases-'));
  const first = await new RhoService({ root, stateDir: path.join(root, 'one'), ...native }).start();
  let second, third;
  try {
    const c = new RhoClient({ url: first.url, token: first.adminToken });
    await c.call('project.create', { name: 'project' });
    await assert.rejects(new RhoService({ root, stateDir: path.join(root, 'one'), ...native }).start(), e => e.kind === 'conflict');
    second = await new RhoService({ root, stateDir: path.join(root, 'two'), ...native }).start();
    const d = new RhoClient({ url: second.url, token: second.adminToken });
    await assert.rejects(d.call('project.open', { path: 'project' }), e => e.error.kind === 'conflict');
    // A listen failure must not leave a live helper holding the new state lock.
    const port = Number(new URL(first.url).port);
    await assert.rejects(new RhoService({ root, stateDir: path.join(root, 'three'), ...native, port }).start(), e => e.kind === 'conflict' && e.details.port === port);
    third = await new RhoService({ root, stateDir: path.join(root, 'three'), ...native }).start();
    await first.close();
    const reopened = await d.call('project.open', { path: 'project' });
    assert.equal(reopened.host.exitCode, 3);
  } finally {
    if (first.server.listening) await first.close();
    await second?.close(); await third?.close();
  }
});

// A Windows Host serves a named pipe, which has no such path limit.
// On POSIX/macOS, projects whose `.rho/host.sock` exceeds sun_path relocate to a short 0700 user-private runtime socket.
test('long native socket paths relocate to a short private Unix socket and clean up on close', { skip: process.platform === 'win32' && 'Windows Hosts serve named pipes' }, async t => {
  if (!native.coreBinary) { t.skip('requires RHO_CORE_BINARY or bundled rho-core'); return; }
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-long-'));
  const project = path.join(root, 'project-深层目录-' + 'x'.repeat(80));
  await fs.mkdir(project);
  const realProject = await fs.realpath(project);
  const { CoreBridge } = await import('../dist/bridge.js');
  const rscript = path.isAbsolute(native.rscript) ? native.rscript : '/bin/sh';
  const bridge = new CoreBridge(native.coreBinary, rscript);
  try {
    const started = await bridge.ensureOwnedHost(realProject);
    assert.equal(started.ownership, 'service');
    const boundSocket = started.capability.socket;
    assert.equal(typeof boundSocket, 'string');
    const maximumBytes = process.platform === 'darwin' ? 103 : 107;
    assert.ok(Buffer.byteLength(boundSocket, 'utf8') <= maximumBytes, boundSocket);
    assert.notEqual(boundSocket, path.join(realProject, '.rho/host.sock'));
    await assert.rejects(fs.stat(path.join(realProject, '.rho/host.sock')), { code: 'ENOENT' });
    const meta = JSON.parse(await fs.readFile(path.join(realProject, '.rho/host.endpoint.json'), 'utf8'));
    assert.equal(meta.socket_path, boundSocket);
    const reports = await bridge.close();
    assert.equal(reports.length, 1);
    assert.equal(reports[0].confirmed, true);
    await assert.rejects(fs.lstat(boundSocket), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(realProject, '.rho/host.endpoint.json')), { code: 'ENOENT' });
  } finally {
    await bridge.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
