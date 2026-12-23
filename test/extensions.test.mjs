import { inspect } from './support/records.mjs';
import { query } from './support/presentation.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Extensions, extensionWorkerEnv } from '../dist/extensions.js';
import { RhoService, layeredGrantLimits } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { pluginCli } from '../dist/plugin-cli.js';

async function fixture(t, limits = {}) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-ext-')), source = path.join(root, 'source');
  await pluginCli(['create', source, '--id', 'test-plugin']);
  const pkg = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
  pkg.scripts = { postinstall: `node -e "require('fs').writeFileSync(${JSON.stringify(path.join(root, 'HOOK-RAN'))},'bad')"` };
  await fs.writeFile(path.join(source, 'package.json'), JSON.stringify(pkg));
  const file = path.join(source, 'rho-plugin.json'), manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  manifest.operations.push(...['write', 'crash', 'delegate', 'after-delegate', 'slow'].map(id => ({ id, title: id, description: id, effect: 'native', methods: ['delegate', 'after-delegate'].includes(id) ? ['kernel.run'] : [], inputSchema: { type: 'object', additionalProperties: true } })));
  await fs.writeFile(file, JSON.stringify(manifest));
  await fs.writeFile(path.join(source, 'host.mjs'), `import fs from 'node:fs/promises';
export async function run(op, input, ctx) {
 if(op==='greet') return {greeting:'Hello, '+input.name+'!'};
 if(op==='delegate') return ctx.call('kernel.run',input);
 if(op==='after-delegate') { await ctx.call('kernel.run',input); process.exit(9); }
 if(op==='crash') { await fs.appendFile(ctx.projectRoot+'/writes','x'); process.exit(9); }
 if(op==='slow') await new Promise(r=>setTimeout(r,200));
 await fs.appendFile(ctx.projectRoot+'/writes','x'); return {written:true};
}`);
  const manager = new Extensions(path.join(root, 'state'), { timeoutMs: 5000, ...limits }); await manager.init();
  const cleanup = [];
  t.after(async () => { for (const close of cleanup) await close(); await manager.close(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, source, manager, manifest, manifestFile: file, cleanup };
}
const request = p => ({ pluginId: p.id, expectedDigest: p.digest, projectId: 'project', operation: 'write', input: {}, changeId: 'original' });

test('plugin check accepts a Skill without a host but still checks its files and requires hosts for operations', async t => {
  const { source, manager, manifest, manifestFile } = await fixture(t);
  delete manifest.host;
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  await assert.rejects(manager.check(source), /host entry/);
  manifest.operations = [];
  manifest.views = [];
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const result = JSON.parse(execFileSync(process.execPath, [cli, 'plugin', 'check', source], { encoding: 'utf8' }));
  assert.equal(result.valid, true);
  assert.deepEqual(result.runtime, { host: 'skipped', operations: [] });
  manifest.skills[0].file = '../outside.md';
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  await assert.rejects(manager.check(source), /relative file/);
});

test('dry runs check method declarations per operation even when the host catches a failed delegation', async t => {
  const { source, manager, manifest, manifestFile } = await fixture(t);
  const [first, second] = manifest.operations;
  second.methods = ['graph.read'];
  manifest.operations = [first, second];
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  await fs.writeFile(path.join(source, 'host.mjs'), `export async function run(op, input, ctx) {
    const result = await ctx.call('graph.read', {}).catch(() => null);
    if (op === 'read-status' && !result?.checked) throw new Error('Missing synthetic reply');
  }`);
  const runtime = await manager.checkRuntime(source, await manager.check(source));
  assert.deepEqual(runtime.operations.map(op => [op.id, op.state]), [['greet', 'failed'], ['read-status', 'passed']]);
  assert.match(runtime.operations[0].error, /graph\.read/);
});

test('a completed read releases the worker directory before returning', async t => {
  const { root, source, manager } = await fixture(t);
  const plugin = await manager.install(source);
  const cwd = await fs.mkdtemp(path.join(root, 'empty-'));
  const receipt = await manager.call({ ...request(plugin), operation: 'greet', input: { name: 'Rho' } }, 'person', cwd, () => assert.fail());
  assert.equal(receipt.state, 'completed');
  assert.equal(receipt.value.greeting, 'Hello, Rho!');
  await fs.rmdir(cwd);
});

test('shutdown releases an active worker and retains its unanswered invocation as unknown', async t => {
  const { root, source, manager } = await fixture(t);
  await fs.writeFile(path.join(source, 'host.mjs'), `export async function run(op, input, ctx) {
    await ctx.call('kernel.run', input);
    await new Promise(() => {});
  }`);
  const plugin = await manager.install(source);
  const cwd = await fs.mkdtemp(path.join(root, 'active-'));
  const started = Promise.withResolvers();
  const call = manager.call({ ...request(plugin), operation: 'delegate' }, 'person', cwd, async () => {
    started.resolve('delegated');
    return { cellId: 'original' };
  });
  assert.equal(await Promise.race([started.promise, call]), 'delegated');
  await manager.close();
  await fs.rmdir(cwd);
  const receipt = await call;
  assert.equal(receipt.state, 'unknown');
  assert.equal((await manager.read(receipt.invocationId, 'person', 'project')).state, 'unknown');
});

test('runtime check imports the host and runs generated operation samples', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-check-')), source = path.join(root, 'source');
  await pluginCli(['create', source, '--id', 'check-plugin']);
  const manager = new Extensions(path.join(root, 'state'));
  await manager.init();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const checked = await manager.check(source);
  const runtime = await manager.checkRuntime(source, checked);
  assert.equal(runtime.host, 'passed');
  assert.deepEqual(runtime.operations.map(operation => operation.state), ['passed', 'passed']);
  await fs.writeFile(path.join(source, 'host.mjs'), 'export async function run( {');
  const broken = await manager.checkRuntime(source, checked);
  assert.equal(broken.host, 'failed');
  assert.match(broken.operations[0].error, /Unexpected end|host/i);
});

test('independent package installs without hooks; update stages, disable/remove preserve results, tampering refuses', async t => {
  const { root, source, manager, manifest, manifestFile } = await fixture(t);
  const p = await manager.install(source);
  await assert.rejects(fs.access(path.join(root, 'HOOK-RAN')));
  assert.equal(manager.list().plugins[0].enabled, true);
  assert.match((await manager.content(p.id, p.digest, 'view', 'main')).text, /rho.call/);
  const b = request(p), first = await manager.call(b, 'person', root, () => assert.fail());
  assert.equal(first.state, 'completed');
  await assert.rejects(manager.call({ ...b, input: { changed: true } }, 'person', root, () => assert.fail()), /different/);
  manifest.host = '../escape.mjs'; await fs.writeFile(manifestFile, JSON.stringify(manifest));
  await assert.rejects(manager.install(source, p.id, p.digest), /relative file/);
  assert.equal(manager.describe(p.id).digest, p.digest);
  manifest.host = 'host.mjs'; await fs.writeFile(manifestFile, JSON.stringify(manifest));
  await fs.appendFile(path.join(source, 'host.mjs'), '\n// new revision\n');
  const updated = await manager.install(source, p.id, p.digest); assert.notEqual(updated.digest, p.digest);
  assert.deepEqual(await manager.call(b, 'person', root, () => assert.fail()), first, 'update still observes the original package invocation');
  await assert.rejects(manager.call({ ...b, changeId: 'new' }, 'person', root, () => assert.fail()), /changed/);
  await manager.manage(p.id, updated.digest, 'disable');
  await assert.rejects(manager.call({ ...request(updated), changeId: 'disabled' }, 'person', root, () => assert.fail()), /disabled/);
  await manager.manage(p.id, updated.digest, 'remove');
  assert.deepEqual(await manager.call(b, 'person', root, () => assert.fail()), first);
  assert.equal(await fs.readFile(path.join(root, 'writes'), 'utf8'), 'x');
  const again = await manager.install(source);
  await fs.appendFile(path.join(manager.directory, 'versions', again.digest, 'node_modules', again.name, 'host.mjs'), '// tamper');
  await assert.rejects(manager.content(again.id, again.digest, 'view', 'main'), /bytes changed/);
});

test('concurrent same identity runs once; crash/restart remain unknown and caller scoped', async t => {
  const { root, source, manager } = await fixture(t); const p = await manager.install(source);
  const b = { ...request(p), operation: 'slow' };
  const [first, second] = await Promise.all([manager.call(b, 'person', root, () => assert.fail()), manager.call(b, 'person', root, () => assert.fail())]);
  assert.equal(first.invocationId, second.invocationId); assert.equal(await fs.readFile(path.join(root, 'writes'), 'utf8'), 'x');
  const crash = { ...b, changeId: 'crash', operation: 'crash' }, unknown = await manager.call(crash, 'person', root, () => assert.fail());
  assert.equal(unknown.state, 'unknown'); assert.match(unknown.error, /exited/);
  const delegated = await manager.call({ ...b, changeId: 'delegated', operation: 'after-delegate', input: { changeId: 'native-original' } }, 'person', root, async () => ({ cell: { cellId: 'native-cell', state: 'running' } }));
  assert.equal(delegated.state, 'unknown');
  assert.equal(delegated.delegations[0].request.changeId, 'native-original');
  assert.equal(delegated.delegations[0].value.cell.cellId, 'native-cell');
  const restarted = new Extensions(manager.directory); await restarted.init();
  assert.deepEqual(await restarted.call(crash, 'person', root, () => assert.fail()), unknown);
  assert.equal(await fs.readFile(path.join(root, 'writes'), 'utf8'), 'xx');
  await assert.rejects(restarted.read(unknown.invocationId, 'other', b.projectId), /another caller/);
  const pendingFile = path.join(manager.directory, 'receipts', unknown.invocationId + '.json');
  await fs.writeFile(pendingFile, JSON.stringify({ ...unknown, state: 'pending' }));
  await restarted.init(); assert.equal((await restarted.read(unknown.invocationId, 'person', b.projectId)).state, 'unknown');
});

test('service discovers plugins without starting sessions, preserves grants and rejects cross-project delegation', async t => {
  const { root, source, cleanup } = await fixture(t);
  await fs.mkdir(path.join(root, 'project')); await fs.mkdir(path.join(root, 'other'));
  const service = await new RhoService({ root, stateDir: path.join(root, 'service'), rscript: '/missing', extensions: { timeoutMs: 2000 } }).start();
  cleanup.push(() => service.close());
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.open', { path: 'project' }), other = await admin.call('project.open', { path: 'other' });
  const runtime = () => service.runtimes.get(service.state.projects.find(p => p.id === project.id));
  const beforeInstall = runtime();
  const p = await admin.call('extension.install', { source });
  assert.notEqual(runtime(), beforeInstall);
  const grant = path.join(root, 'agent.json');
  const connection = await service.agentConnection(project.id, 'plugin-test', grant, undefined, undefined, 'layered-business');
  assert.ok(connection.methods.length <= layeredGrantLimits.maxMethods);
  assert.ok(connection.methods.includes('extension.call')); assert.ok(!connection.methods.includes('extension.install'));
  const agent = await RhoClient.fromFile(grant);
  const catalog = await agent.call('extension.list', { projectId: project.id }); assert.equal(catalog.plugins.length, 1);
  assert.deepEqual((await agent.call('kernel.read', { projectId: project.id })).sessions, []);
  const discovered = await agent.call('capability.index', { projectId: project.id, role: 'business', query: { ...query, owner: 'rho' } }); assert.ok(JSON.stringify(discovered).includes('extension'));
  await assert.rejects(agent.call('extension.manage', { pluginId: p.id, expectedDigest: p.digest, action: 'disable' }), /authoriz|grant|permitted|scope/i);
  const written = await agent.call('extension.call', { ...request(p), projectId: project.id, changeId: 'write-test' });
  assert.equal(await fs.readFile(path.join(project.root, 'writes'), 'utf8'), 'x', JSON.stringify(written));
  const log = (await inspect(project.root, records => records.events()));
  assert.ok(log.events.some(e => e.type === 'project.files.changed' && e.subject === project.id));
  const denied = await agent.call('extension.call', { ...request(p), projectId: project.id, operation: 'delegate', input: { projectId: other.id, language: 'r', code: '1', changeId: 'wrong' } });
  assert.equal(denied.state, 'unknown'); assert.match(denied.error, /another project/);
  assert.deepEqual((await admin.call('kernel.read', { projectId: other.id })).sessions, []);
});

test('runtime HTML views are digest-bound Studio leaves and retain a stale reference', async t => {
  const { root, source, cleanup } = await fixture(t);
  await fs.mkdir(path.join(root, 'project'));
  const service = await new RhoService({ root, stateDir: path.join(root, 'service'), rscript: '/missing', extensions: { timeoutMs: 2000 } }).start();
  cleanup.push(() => service.close());
  const client = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await client.call('project.open', { path: 'project' });
  const installed = await client.call('extension.install', { source });
  const view = { id: 'task-panel', kind: 'view', component: 'rho.extension.html', version: '1', props: { title: 'Task panel', pluginId: installed.id, expectedDigest: installed.digest, entryId: 'main' }, bindings: {} };
  const first = await client.call('composition.apply', { projectId: project.id, compositionId: 'workspace', expectedVersion: 0, changeId: 'runtime-view', operations: [{ op: 'replace', rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: [view.id] }, view] }] });
  assert.equal(first.availability[view.id].state, 'entry-installed');
  assert.deepEqual(first.views[0].props, view.props);
  const updatedSource = path.join(root, 'updated'); await fs.cp(source, updatedSource, { recursive: true });
  await fs.appendFile(path.join(updatedSource, 'host.mjs'), '\n// updated runtime\n');
  const updated = await client.call('extension.install', { source: updatedSource, replace: installed.id, expectedDigest: installed.digest });
  assert.notEqual(updated.digest, installed.digest);
  const stale = await client.call('composition.apply', { projectId: project.id, compositionId: 'workspace', expectedVersion: first.version, changeId: 'runtime-stale', operations: [{ op: 'props', id: view.id, props: view.props }] });
  assert.equal(stale.availability[view.id].state, 'unavailable');
  assert.match(stale.availability[view.id].reason, /changed|digest/i);
  const current = await client.call('composition.read', { projectId: project.id, compositionId: 'workspace' });
  assert.equal(current.views[0].props.expectedDigest, installed.digest);
  assert.equal(current.receipts.some(receipt => receipt.changeId === 'runtime-view'), true);
});

test('runtime check passes context.check=true with schema defaults/examples and forwards safe proxy/config env without secrets', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-ext-dx-')), source = path.join(root, 'source');
  await pluginCli(['create', source, '--id', 'dx-plugin']);
  const manifestPath = path.join(source, 'rho-plugin.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.operations = [{
    id: 'inspect',
    title: 'Inspect',
    description: 'Inspect check flag, sample inputs and worker env.',
    effect: 'read',
    methods: [],
    inputSchema: {
      type: 'object',
      properties: {
        session: { type: 'string', pattern: '^gpu-[0-9]+$', examples: ['gpu-1'] },
        gpu: { type: 'string', default: 'T4' },
        files: { type: 'array', minItems: 1, items: { type: 'string', examples: ['train.py'] } }
      },
      required: ['session', 'gpu', 'files'],
      additionalProperties: false
    }
  }];
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  await fs.writeFile(path.join(source, 'host.mjs'), `export async function run(op, input, ctx) {
  if (op !== 'inspect') throw new Error('Unknown');
  if (ctx.check) {
    if (input.session !== 'gpu-1' || input.gpu !== 'T4' || input.files[0] !== 'train.py') {
      throw new Error('Unexpected check sample: ' + JSON.stringify(input));
    }
    return { checked: true, check: ctx.check };
  }
  return {
    check: ctx.check,
    httpsProxy: process.env.HTTPS_PROXY ?? null,
    xdgConfig: process.env.XDG_CONFIG_HOME ?? null,
    secretLeaked: Boolean(process.env.RHO_SECRET_TEST_TOKEN)
  };
}\n`);
  const filtered = extensionWorkerEnv({
    PATH: '/usr/bin',
    HOME: '/home/u',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    XDG_CONFIG_HOME: '/tmp/xdg',
    USERPROFILE: 'C:\\Users\\u',
    APPDATA: 'C:\\Users\\u\\AppData\\Roaming',
    SSL_CERT_FILE: '/etc/ssl/cert.pem',
    RHO_ADMIN_TOKEN: 'secret-admin',
    OPENAI_API_KEY: 'sk-secret',
    RHO_SECRET_TEST_TOKEN: 'nope'
  });
  assert.equal(filtered.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.equal(filtered.XDG_CONFIG_HOME, '/tmp/xdg');
  assert.equal(filtered.USERPROFILE, 'C:\\Users\\u');
  assert.equal(filtered.APPDATA, 'C:\\Users\\u\\AppData\\Roaming');
  assert.equal(filtered.SSL_CERT_FILE, '/etc/ssl/cert.pem');
  assert.equal('RHO_ADMIN_TOKEN' in filtered, false);
  assert.equal('OPENAI_API_KEY' in filtered, false);
  assert.equal('RHO_SECRET_TEST_TOKEN' in filtered, false);

  const prevProxy = process.env.HTTPS_PROXY, prevXdg = process.env.XDG_CONFIG_HOME, prevSecret = process.env.RHO_SECRET_TEST_TOKEN;
  process.env.HTTPS_PROXY = 'http://127.0.0.1:7890';
  process.env.XDG_CONFIG_HOME = '/tmp/rho-xdg-test';
  process.env.RHO_SECRET_TEST_TOKEN = 'must-not-forward';
  const manager = new Extensions(path.join(root, 'state'));
  await manager.init();
  t.after(async () => {
    if (prevProxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = prevProxy;
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevXdg;
    if (prevSecret === undefined) delete process.env.RHO_SECRET_TEST_TOKEN; else process.env.RHO_SECRET_TEST_TOKEN = prevSecret;
    await manager.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const checked = await manager.check(source);
  const runtime = await manager.checkRuntime(source, checked);
  assert.equal(runtime.host, 'passed');
  assert.equal(runtime.operations[0].state, 'passed');
  const installed = await manager.install(source);
  const receipt = await manager.call({
    pluginId: installed.id,
    expectedDigest: installed.digest,
    projectId: 'project',
    operation: 'inspect',
    input: { session: 'gpu-2', gpu: 'L4', files: ['eval.py'] },
    changeId: 'dx-live'
  }, 'person', root, () => assert.fail());
  assert.equal(receipt.state, 'completed');
  assert.deepEqual(receipt.value, {
    check: false,
    httpsProxy: 'http://127.0.0.1:7890',
    xdgConfig: '/tmp/rho-xdg-test',
    secretLeaked: false
  });
});
