import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { digest } from '@rho-workspace/plugin-contracts';
import { RhoService, layeredGrantLimits } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
// A Unix Host's socket lies under its project, within the socket path limit; Windows Hosts use pipes.
const shortTemp = process.platform === 'win32' ? tmpdir() : '/tmp';

test('browser observes only its project and selected caller; reads never create a Host or widen default Agent grants', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(shortTemp, 'rho-activity-api-')));
  const binary = process.env.RHO_CORE_BINARY;
  assert.ok(binary, 'Select the activity-capable public Core binary');
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), coreBinary: binary, rscript: '/missing' }).start();
  let host;
  try {
    const admin = new CheckedClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: 'one' });
    const other = await admin.call('project.create', { name: 'other' });
    const pairing = await admin.call('session.browser.pair', { path: path.relative(root, project.root) });
    const response = await fetch(service.url + '/api/browser/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: service.url }, body: JSON.stringify({ code: pairing.code }) });
    const paired = (await response.json()).value;
    const person = new CheckedClient({ url: service.url, token: paired.token });
    const call = (method, args = {}) => person.call(method, { projectId: project.id, ...args });
    await assert.rejects(call('agent.activity.read'), /Host/);
    await assert.rejects(fs.stat(path.join(project.root, '.rho/host.sock')), { code: 'ENOENT' });
    await assert.rejects(person.call('agent.activity.read', { projectId: other.id }), /scope|outside|authorized|include/i);
    const connection = await service.agentConnection(project.id, 'default-grant', path.join(root, 'connection.json'));
    assert.ok(connection.methods.length <= layeredGrantLimits.maxMethods);
    assert.ok(connection.methods.every(m => !m.startsWith('agent.activity.')));
    let socket = path.join(project.root, '.rho/host.sock');
    host = spawn(binary, ['serve', '--project', project.root, '--state-dir', path.join(project.root, '.rho')], { stdio: ['ignore', 'pipe', 'ignore'] });
    const ready = JSON.parse(String((await once(host.stdout, 'data'))[0]).split('\n')[0]).ready;
    // A Windows Host serves the named pipe its ready line names, not a socket in its state folder.
    if (process.platform === 'win32') socket = ready.socket;
    const core = async (caller, method, args = [], value) => {
      let r = spawnSync(binary, [method, '--socket', socket, '--caller', caller, ...args], { input: value ? JSON.stringify(value) : undefined, encoding: 'utf8' });
      for (let attempt = 1; process.platform === 'win32' && attempt < 5 && r.status === 3; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 25 * attempt));
        r = spawnSync(binary, [method, '--socket', socket, '--caller', caller, ...args], { input: value ? JSON.stringify(value) : undefined, encoding: 'utf8' });
      }
      assert.equal(r.status, 0, r.stdout); return JSON.parse(r.stdout).value;
    };
    for (const caller of ['rho-agent-observe', 'someone-else']) await core(caller, 'activity-open', ['--source-file', '-'], { stream_id: caller, producer: 'claude', session_id: 'native', metadata: { normalizer: 'rho-agent-activity/1' } });
    await core('rho-agent-observe', 'activity-append', ['--id', 'rho-agent-observe', '--events-file', '-'], [{ sequence: 0, kind: 'tool.requested', data: { call_id: 'call', tool: 'Bash', input: { command: 'python3 analysis.py' } } }]);
    const read = await call('agent.activity.read', { streamId: 'rho-agent-observe', after: 0 });
    assert.equal(read.streams.length, 1); assert.equal(read.page.entries.length, 1);
    assert.deepEqual((await core('rho-agent-observe', 'list')).runs, []);
    await assert.rejects(call('agent.activity.read', { streamId: 'someone-else' }), /not available/);
    await fs.mkdir(path.join(project.root, 'outputs'));
    const csv = 'id,value\n001,NA\n'; await fs.writeFile(path.join(project.root, 'outputs/a.csv'), csv);
    assert.equal((await call('agent.activity.outputs', { directory: 'outputs' })).files.length, 1);
    const captured = await call('agent.activity.capture', { path: 'outputs/a.csv', expectedDigest: digest(csv) });
    assert.deepEqual((await call('data.page', { resource: { id: captured.id, version: captured.version }, offset: 0, limit: 10 })).rows, [{ id: '001', value: 'NA' }]);
    host.kill('SIGKILL'); await once(host, 'exit'); host = null;
    await assert.rejects(call('agent.activity.read'), /Host/);
  } finally { if (host && host.exitCode === null) { host.kill(); await once(host, 'exit'); } await service.close(); await fs.rm(root, { recursive: true, force: true }); }
});
