import { inspect } from './support/records.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { request } from 'node:http';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';

// Folders chosen outside the service root, under /tmp as the system resolves it (/private/tmp on
// macOS); Windows has none and uses its temporary folder.
const windows = process.platform === 'win32';
const temporaryRoot = windows ? tmpdir() : realpathSync('/tmp');
const temporary = prefix => path.join(temporaryRoot, prefix);

async function fixture(options = {}) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-browser-'));
  const config = { root, stateDir: path.join(root, '.service'), coreBinary: '/missing', rscript: '/missing', ...options };
  const service = await new RhoService(config).start();
  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const pair = code => fetch(service.url + '/api/browser/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: service.url }, body: JSON.stringify({ code }) });
  return { root, config, service, operator, pair, cleanup: async () => { if (service.server.listening) await service.close(); await fs.rm(root, { recursive: true, force: true }); } };
}

test('one-use pairing grants a narrowed root, never operator/native/session authority', async () => {
  const f = await fixture();
  try {
    await fs.mkdir(path.join(f.root, 'selected')); await fs.mkdir(path.join(f.root, 'outside'));
    const outside = await f.operator.call('project.open', { path: 'outside' });
    const selected = await f.operator.call('session.browser.pair', { path: 'selected' });
    const replies = await Promise.all([f.pair(selected.code), f.pair(selected.code)]);
    assert.deepEqual(replies.map(r => r.status).sort(), [200, 401]);
    const { value: grant } = await replies.find(r => r.status === 200).json();
    assert.notEqual(grant.token, f.service.adminToken);
    assert.ok(grant.methods.every(m => !m.startsWith('session.') && !m.startsWith('requirements.')));
    // A person submits from an Agent's proposed form, reads bounded output, may stop a run (decisions 2, 3)
    // and exports a run's files; nothing else, and never a retry.
    assert.deepEqual(grant.methods.filter(m => m.startsWith('action.')).sort(), ['action.cancel', 'action.export', 'action.output', 'action.submit']);
    const browser = new BrowserClient({ url: f.service.url, ...grant });
    const p = await browser.call('project.create', { name: 'project 中文' });
    const reopened = await browser.call('project.open', { path: 'project 中文' }); assert.equal(reopened.id, p.id);
    // The browser tells an existing folder and a missing one apart from scope refusals.
    await assert.rejects(browser.call('project.create', { name: 'project 中文' }), e => e.error.kind === 'conflict');
    await assert.rejects(browser.call('project.open', { path: 'missing' }), e => e.error.kind === 'not_found');
    // Windows reads the home folder from USERPROFILE, and its temporary folder lies inside it.
    assert.equal(grant.rootLabel, windows ? '~/' + path.relative(homedir(), grant.root).split(path.sep).join('/') : grant.root);
    const home = process.env.HOME, profile = process.env.USERPROFILE; process.env.HOME = f.root; process.env.USERPROFILE = f.root;
    try {
      const labelled = await f.operator.call('session.browser.pair', { path: 'selected' });
      assert.equal((await (await f.pair(labelled.code)).json()).value.rootLabel, '~/selected');
    } finally { process.env.HOME = home; process.env.USERPROFILE = profile; }
    assert.deepEqual((await browser.call('project.list', {})).map(p => p.id), [p.id]);
    for (const path of ['../outside', '..', '.rho', 'project 中文/.rho']) await assert.rejects(browser.call('project.open', { path }), e => e.error.kind === 'scope');
    await assert.rejects(browser.call('observation.snapshot', { projectId: outside.id }), e => e.error.kind === 'scope');
    const direct = new RhoClient({ url: f.service.url, token: grant.token });
    // U2 grants identity-bearing edits and saves, without global undo or execution.
    assert.ok(grant.principalId.startsWith('browser:'));
    for (const method of ['document.edit', 'document.save', 'document.undoOwn', 'document.revert', 'data.page', 'interaction.selection.set', 'context.create', 'document.open', 'annotation.create', 'annotation.reply', 'annotation.update', 'annotation.delete']) assert.ok(grant.methods.includes(method), method);
    for (const method of ['session.grant', 'session.browser.pair', 'session.browser.revoke', 'action.retry', 'action.lookup', 'capability.configure', 'document.abandonSave', 'document.undo', 'workspace.preview.set', 'composition.put', 'view.close']) await assert.rejects(direct.call(method, {}), e => e.error.kind === 'unauthorized', method);
    assert.equal((await browser.call('observation.snapshot', { projectId: p.id })).host.exitCode, 3);
    assert.equal(f.service.bridge.owned.size, 0);
    await assert.rejects(fs.stat(path.join(p.root, '.rho/host.sock')), { code: 'ENOENT' });
    await fs.symlink(path.join(f.root, 'outside'), path.join(f.root, 'selected', 'link'));
    await assert.rejects(browser.call('project.open', { path: 'link' }), e => e.error.kind === 'scope');
  } finally { await f.cleanup(); }
});

test('static serving and pairing reject foreign origins, URL credentials, wrong codes and invalid bodies', async () => {
  const f = await fixture();
  try {
    const pairing = await f.service.browser.createPairing();
    const hostile = await fetch(f.service.url + '/api/browser/pair', { method: 'POST', headers: { origin: 'https://foreign.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ code: pairing.code }) }); assert.equal(hostile.status, 403);
    const hostileHost = await new Promise((resolve, reject) => {
      const req = request(f.service.url + '/', { headers: { host: 'foreign.invalid' } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end();
    }); assert.equal(hostileHost, 403);
    const missingOrigin = await fetch(f.service.url + '/api/browser/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pairing.code }) }); assert.equal(missingOrigin.status, 403);
    assert.equal((await f.pair('x'.repeat(32))).status, 401);
    const invalid = await fetch(f.service.url + '/api/browser/pair', { method: 'POST', headers: { origin: f.service.url, 'content-type': 'application/json' }, body: JSON.stringify({ code: pairing.code, methods: ['session.grant'] }) }); assert.equal(invalid.status, 400);
    const oversized = await fetch(f.service.url + '/api/browser/pair', { method: 'POST', headers: { origin: f.service.url, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'x'.repeat(1100) }) }); assert.equal(oversized.status, 413);
    assert.equal((await f.pair(pairing.code)).status, 200);
    for (const route of ['/../connection.json', '/.service/connection.json', '/assets/../connection.json', '/?token=secret', '/assets/no.js', '/composition.json']) assert.equal((await fetch(f.service.url + route)).status, 404);
    const html = await fetch(f.service.url + '/'); assert.equal(html.status, 200);
    assert.match(html.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(html.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(html.headers.get('cross-origin-resource-policy'), 'same-origin');
    const text = await html.text(); assert.ok(!text.includes(f.service.adminToken));
    assert.equal((await fetch(f.service.url + '/', { headers: { origin: 'https://foreign.invalid' } })).status, 403);
    const asset = text.match(/src="([^"]+\.js)"/)[1];
    const js = await fetch(f.service.url + asset); assert.equal(js.status, 200); assert.match(js.headers.get('content-type'), /javascript/);
    const bytes = await js.text(); assert.ok(!bytes.includes(f.service.adminToken)); assert.ok(!bytes.includes(pairing.code));
    const badClient = new BrowserClient({ url: f.service.url, token: '0'.repeat(64), methods: [], expiresAt: new Date(Date.now() + 1000).toISOString() });
    await assert.rejects(badClient.call('project.list', {}), e => e.error.kind === 'unauthorized');
    const fakeAssets = path.join(f.root, 'static'); await fs.mkdir(path.join(fakeAssets, 'assets'), { recursive: true });
    const outside = path.join(f.root, 'not-an-asset.js'); await fs.writeFile(outside, 'private-bytes');
    await fs.symlink(outside, path.join(fakeAssets, 'assets/leak.js')); f.service.config.webRoot = fakeAssets;
    assert.equal((await fetch(f.service.url + '/assets/leak.js')).status, 403);
  } finally { await f.cleanup(); }
});

test('browser session resumes on service restart, revocation ends observation, and close never starts a Host', async () => {
  const f = await fixture(); let restarted;
  try {
    const p = await f.operator.call('project.create', { name: 'project' });
    const pairing = await f.service.browser.createPairing(); const { value } = await (await f.pair(pairing.code)).json();
    const oldUrl = f.service.url; await f.service.close();
    restarted = await new RhoService({ ...f.config, port: Number(new URL(oldUrl).port) }).start();
    const c = new BrowserClient({ url: oldUrl, ...value });
    assert.equal((await c.call('observation.snapshot', { projectId: p.id })).project.id, p.id);
    const observer = c.observe(p.id).observe(); await observer.next();
    // Establish the SSE reader before revocation, rather than only reading a snapshot.
    const next = observer.next();
    for (let n = 0; n < 50 && !restarted.subscribers.size; n++) await new Promise(r => setTimeout(r, 10));
    assert.equal(restarted.subscribers.size, 1);
    const admin = new RhoClient({ url: restarted.url, token: restarted.adminToken });
    const principal = restarted.state.principals.find(p => p.kind === 'browser' && p.id !== 'browser:local');
    await admin.call('session.browser.revoke', { sessionId: principal.id });
    await assert.rejects(next, /credential/);
    await assert.rejects(c.call('project.list', {}), e => e.error.kind === 'unauthorized');
    assert.equal(restarted.bridge.owned.size, 0);
  } finally { await restarted?.close(); await f.cleanup(); }
});

test('browser pairing/session budgets reject new work and retain existing grants', async () => {
  const f = await fixture({ browser: { maxSessions: 1, maxPairings: 1, maxPairAttempts: 8, pairingTtlMs: 100, sessionTtlMs: 1000 } });
  try {
    const p = await f.service.browser.createPairing();
    await assert.rejects(f.service.browser.createPairing(), e => e.kind === 'limit');
    const { value } = await (await f.pair(p.code)).json();
    const second = await f.service.browser.createPairing(); assert.equal((await f.pair(second.code)).status, 413);
    const c = new BrowserClient({ url: f.service.url, ...value }); assert.deepEqual(await c.call('project.list', {}), []);
    await new Promise(r => setTimeout(r, 120)); assert.equal((await f.pair(second.code)).status, 401);
  } finally { await f.cleanup(); }
});

test('browser SDK imports without Node/DOM or optional renderer packages', async () => {
  for (const file of ['browser.js', 'observation.js', 'task-frame.js']) {
    const source = await fs.readFile(new URL('../dist/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from ['"](?:node:|react|@rho-workspace\/plugin)/);
    // Protocol strings such as 'document.read' are not DOM accesses.
    assert.doesNotMatch(source, /(?<!['"])\b(?:window|document|sessionStorage|localStorage)\./);
  }
  assert.equal(typeof BrowserClient, 'function');
});

test('browser SDK calls Fetch without a client receiver and reuses it for observation', async () => {
  const calls = [];
  const fetcher = function(url) {
    assert.equal(this, undefined);
    calls.push(new URL(url).pathname);
    return Promise.resolve(new Response(JSON.stringify({ ok: true, value: calls.length === 1 ? [] : { cursor: 1 } }), { headers: { 'content-type': 'application/json' } }));
  };
  const client = new BrowserClient({ url: 'http://127.0.0.1:1000', token: 'private', expiresAt: new Date(Date.now() + 10000).toISOString(), methods: [] }, fetcher);
  assert.deepEqual(await client.call('project.list', {}), []);
  const observer = client.observe('project').observe();
  assert.deepEqual((await observer.next()).value, { cursor: 1, refreshBase: 1 }); await observer.return();
  assert.deepEqual(calls, ['/api/v2/project.list', '/api/v2/observation.snapshot']);
});

test('expired live subscriptions cannot receive a later project event', async () => {
  const f = await fixture({ browser: { sessionTtlMs: 1000 } });
  try {
    const project = await f.operator.call('project.create', { name: 'project' });
    const pairing = await f.service.browser.createPairing(), { value } = await (await f.pair(pairing.code)).json();
    const client = new BrowserClient({ url: f.service.url, ...value });
    const observer = client.observe(project.id).observe(); await observer.next(); const next = observer.next();
    for (let n = 0; n < 50 && !f.service.subscribers.size; n++) await new Promise(r => setTimeout(r, 10));
    assert.equal(f.service.subscribers.size, 1);
    await new Promise(r => setTimeout(r, Math.max(0, Date.parse(value.expiresAt) - Date.now() + 10)));
    await f.service.emit(project, 'document.changed', 'must-not-be-delivered');
    await assert.rejects(next, /expired/); assert.equal(f.service.subscribers.size, 0);
  } finally { await f.cleanup(); }
});

test('concurrent Agent grants and browser pairing persist the same principal list', async () => {
  const f = await fixture();
  try {
    const project = await f.operator.call('project.create', { name: 'project' });
    const pairings = await Promise.all(Array.from({ length: 8 }, () => f.service.browser.createPairing()));
    await Promise.all(pairings.flatMap((p, index) => [
      f.pair(p.code).then(response => assert.equal(response.status, 200)),
      f.operator.call('session.grant', { projectId: project.id, externalSessionId: 'concurrent-' + index, methods: ['document.read'] }),
    ]));
    const persisted = JSON.parse(await fs.readFile(path.join(f.config.stateDir, 'principals.json'), 'utf8'));
    assert.deepEqual(persisted, f.service.state.principals);
    // Eight paired tabs, plus the identity this machine itself uses.
    assert.equal(persisted.filter(p => p.kind === 'browser' && p.id !== 'browser:local').length, 8);
    assert.ok(persisted.some(p => p.id === 'browser:local' && !p.expiresAt));
    assert.equal(persisted.filter(p => p.id.startsWith('agent:')).length, 8);
  } finally { await f.cleanup(); }
});

test('revocation is rechecked after receiving a request body, before a scoped operation', async () => {
  const f = await fixture(); let release = () => {};
  try {
    await fs.mkdir(path.join(f.root, 'project'));
    const pairing = await f.service.browser.createPairing(), { value } = await (await f.pair(pairing.code)).json();
    let reached; const reading = new Promise(resolve => { reached = resolve; });
    const body = f.service.readBody.bind(f.service), gate = new Promise(resolve => { release = resolve; });
    f.service.readBody = async (req, max) => { const input = await body(req, max); if (req.url.endsWith('/project.open')) { reached(); await gate; } return input; };
    const client = new BrowserClient({ url: f.service.url, ...value });
    const pending = client.call('project.open', { path: 'project' });
    const rejected = assert.rejects(pending, e => e.error.kind === 'unauthorized');
    await reading;
    await f.operator.call('session.browser.revoke', { sessionId: f.service.state.principals.find(p => p.kind === 'browser' && p.id !== 'browser:local').id });
    release(); await rejected;
    assert.deepEqual(await f.operator.call('project.list', {}), []);
  } finally { release(); await f.cleanup(); }
});

test('native folder selection grants only the selected project to that browser and survives restart', async () => {
  const f = await fixture({ nativeFolders: { maxProjects: 1 } });
  const outside = await fs.mkdtemp(temporary('rho-native-'));
  let restarted;
  try {
    const chosen = path.join(outside, 'project 中文 🧬'); await fs.mkdir(chosen);
    const sibling = path.join(outside, 'sibling'); await fs.mkdir(sibling);
    const nested = path.join(chosen, 'nested'); await fs.mkdir(nested);
    let calls = 0; f.service.folderPicker.choose = async () => { calls++; return chosen; };
    async function tab() { const pairing = await f.service.browser.createPairing(); return (await (await f.pair(pairing.code)).json()).value; }
    const grant = await tab(), other = await tab();
    const client = new BrowserClient({ url: f.service.url, ...grant });
    const stranger = new BrowserClient({ url: f.service.url, ...other });
    await assert.rejects(f.operator.call('project.pick', {}), e => e.error.kind === 'unauthorized');
    await assert.rejects(client.call('project.pick', { path: chosen }), e => e.error.kind === 'invalid');
    assert.equal(calls, 0);
    const result = await client.call('project.pick', {});
    assert.equal(result.cancelled, false); assert.equal(result.project.root, await fs.realpath(chosen));
    assert.equal((await client.call('observation.snapshot', { projectId: result.project.id })).project.id, result.project.id);
    assert.deepEqual((await client.call('project.list', {})).map(p => p.id), [result.project.id]);
    assert.deepEqual(await stranger.call('project.list', {}), []);
    await assert.rejects(stranger.call('observation.snapshot', { projectId: result.project.id }), e => e.error.kind === 'scope');
    for (const target of [chosen, sibling, nested]) await assert.rejects(client.call('project.open', { path: target }), e => e.error.kind === 'scope');
    f.service.folderPicker.choose = async () => sibling;
    await assert.rejects(client.call('project.pick', {}), e => e.error.kind === 'limit');
    await assert.rejects(fs.stat(path.join(sibling, '.rho')), { code: 'ENOENT' });
    f.service.folderPicker.choose = async () => chosen;
    assert.equal((await client.call('project.pick', {})).project.id, result.project.id);
    f.service.folderPicker.choose = async () => null;
    assert.deepEqual(await client.call('project.pick', {}), { cancelled: true, project: null });
    assert.equal(f.service.bridge.owned.size, 0);
    const port = Number(new URL(f.service.url).port); await f.service.close();
    restarted = await new RhoService({ ...f.config, port }).start();
    assert.equal((await client.call('observation.snapshot', { projectId: result.project.id })).project.id, result.project.id);
    assert.deepEqual(await stranger.call('project.list', {}), []);
  } finally { await restarted?.close(); await f.cleanup(); await fs.rm(outside, { recursive: true, force: true }); }
});

test('a folder the person at this machine chose stays in their list after a restart, and only theirs', async () => {
  const f = await fixture();
  const outside = await fs.mkdtemp(temporary('rho-native-local-'));
  let restarted;
  try {
    const chosen = path.join(outside, 'chosen'); await fs.mkdir(chosen);
    f.service.folderPicker.choose = async () => chosen;
    const local = (url, method, body) => fetch(url + '/api/v2/' + method, { method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: JSON.stringify(body) }).then(r => r.json());
    const picked = (await local(f.service.url, 'project.pick', {})).value.project;
    assert.ok((await local(f.service.url, 'project.list', {})).value.some(p => p.id === picked.id));
    const port = Number(new URL(f.service.url).port); await f.service.close();
    restarted = await new RhoService({ ...f.config, port }).start();
    assert.ok((await local(restarted.url, 'project.list', {})).value.some(p => p.id === picked.id), 'the choice survives the restart');
    const pairing = await restarted.browser.createPairing();
    const grant = (await (await fetch(restarted.url + '/api/browser/pair', { method: 'POST', headers: { origin: restarted.url, 'content-type': 'application/json' }, body: JSON.stringify({ code: pairing.code }) })).json()).value;
    assert.deepEqual((await new BrowserClient({ url: restarted.url, ...grant }).call('project.list', {})).map(p => p.id).filter(id => id === picked.id), [], 'a linked tab is not given it');
  } finally { await restarted?.close(); await f.cleanup(); await fs.rm(outside, { recursive: true, force: true }); }
});

test('native selection cancellation, concurrent windows, revocation and internal-state refusal grant nothing', async () => {
  const f = await fixture();
  const outside = await fs.mkdtemp(temporary('rho-native-revoke-'));
  let finish = () => {};
  try {
    const pairing = await f.service.browser.createPairing(), { value } = await (await f.pair(pairing.code)).json();
    const client = new BrowserClient({ url: f.service.url, ...value });
    f.service.folderPicker.choose = async () => null;
    assert.deepEqual(await client.call('project.pick', {}), { cancelled: true, project: null });
    for (const selected of [f.config.stateDir, f.root]) {
      f.service.folderPicker.choose = async () => selected;
      await assert.rejects(client.call('project.pick', {}), e => e.error.kind === 'scope');
    }
    let reached; const started = new Promise(r => { reached = r; });
    f.service.folderPicker.choose = () => { reached(); return new Promise(r => { finish = r; }); };
    const pending = client.call('project.pick', {}), refused = assert.rejects(pending, e => e.error.kind === 'unauthorized');
    await started;
    await assert.rejects(client.call('project.pick', {}), e => e.error.kind === 'conflict');
    await f.operator.call('session.browser.revoke', { sessionId: value.principalId });
    finish(outside); await refused;
    assert.deepEqual(await f.operator.call('project.list', {}), []);
    await assert.rejects(fs.stat(path.join(outside, '.rho')), { code: 'ENOENT' });
    assert.equal(f.service.bridge.owned.size, 0);
  } finally { finish(null); await f.cleanup(); await fs.rm(outside, { recursive: true, force: true }); }
});

test('named projects combine source folders, allow duplicate display names and add sources without creating user directories', async () => {
  const f = await fixture(); const source = await fs.mkdtemp(temporary('rho-project-sources-')); let restarted;
  try {
    const a = path.join(source, 'a'), b = path.join(source, 'b'), c = path.join(source, 'c');
    for (const root of [a, b, c]) { await fs.mkdir(root); await fs.writeFile(path.join(root, 'same.txt'), root.at(-1)); }
    const pairing = await f.service.browser.createPairing(), { value } = await (await f.pair(pairing.code)).json();
    const client = new BrowserClient({ url: f.service.url, ...value });
    const select = async root => { f.service.folderPicker.choose = async () => root; return (await client.call('project.source.pick', {})).selection.selectionId; };
    const input = { name: 'Project / 中文', selectionIds: [await select(a), await select(b)], changeId: 'create-1' };
    const project = await client.call('project.createWorkspace', input);
    assert.equal(project.name, input.name); assert.equal(project.sources.length, 2);
    assert.equal((await client.call('project.createWorkspace', input)).id, project.id);
    assert.equal((await client.call('observation.snapshot', { projectId: project.id })).project.sources.length, 2);
    const docA = await f.operator.call('document.open', { projectId: project.id, path: '@' + project.sources[0].id + '/same.txt' });
    const docB = await f.operator.call('document.open', { projectId: project.id, path: '@' + project.sources[1].id + '/same.txt' });
    assert.equal(docA.content, 'a'); assert.equal(docB.content, 'b'); assert.notEqual(docA.id, docB.id);
    const observer = client.observe(project.id).observe(); await observer.next(); const changed = observer.next();
    f.service.folderPicker.choose = async () => c;
    const added = await client.call('project.source.add', { projectId: project.id });
    assert.equal((await changed).value.project.sources.length, 3); await observer.return();
    assert.equal(added.project.id, project.id); assert.equal(added.project.sources.length, 3);
    assert.equal((await client.call('project.source.add', { projectId: project.id })).project.sources.length, 3);
    const second = await client.call('project.createWorkspace', { name: input.name, selectionIds: [await select(a)], changeId: 'create-2' });
    assert.notEqual(second.id, project.id);
    for (const root of [a, b, c]) assert.deepEqual(await fs.readdir(root), ['same.txt']);
    const port = Number(new URL(f.service.url).port); await f.service.close();
    restarted = await new RhoService({ ...f.config, port }).start();
    const operator = new RhoClient({ url: restarted.url, token: restarted.adminToken });
    assert.equal((await client.call('observation.snapshot', { projectId: project.id })).project.sources.length, 3);
    assert.equal((await operator.call('document.open', { projectId: project.id, path: '@' + project.sources[0].id + '/same.txt' })).id, docA.id);
    const fresh = await restarted.browser.createPairing();
    const grant = await (await fetch(restarted.url + '/api/browser/pair', { method: 'POST', headers: { origin: restarted.url, 'content-type': 'application/json' }, body: JSON.stringify({ code: fresh.code }) })).json();
    assert.ok((await new BrowserClient({ url: restarted.url, ...grant.value }).call('project.list', {})).some(p => p.id === project.id));
    assert.equal(restarted.bridge.owned.size, 0);
  } finally { await restarted?.close(); await f.cleanup(); await fs.rm(source, { recursive: true, force: true }); }
});

test('project display helpers read owner paths with either separator', async () => {
  const { lastSegment, beneath } = await import('../dist/browser.js');
  // A name with no explicit project.name falls back to the final path segment.
  assert.equal(lastSegment('/Users/me/projects/tumor-io'), 'tumor-io');
  assert.equal(lastSegment('C:\\work\\atlas'), 'atlas');
  assert.equal(lastSegment('/Users/me/projects/notes 中文'), 'notes 中文');
  assert.equal(lastSegment('/'), '');
  // Trailing separators and repeated separators do not produce an empty name.
  assert.equal(lastSegment('/Users/me/projects/atlas/'), 'atlas');
  assert.equal(lastSegment('C:\\work\\\\atlas\\'), 'atlas');
  // Containment compares whole segments on both platforms.
  assert.equal(beneath('/home/me/projects/atlas/data', '/home/me/projects'), true);
  assert.equal(beneath('C:\\work\\atlas\\data', 'C:\\work'), true);
  assert.equal(beneath('C:\\work\\atlas', 'C:\\work\\'), true);
  // A sibling that merely shares a prefix is not contained.
  assert.equal(beneath('/home/me/projects/atlas-old', '/home/me/projects/atlas'), false);
  assert.equal(beneath('C:\\work\\atlas-old', 'C:\\work\\atlas'), false);
  // A project equal to the tab root is not shown as sitting beneath itself.
  assert.equal(beneath('/home/me/projects', '/home/me/projects'), false);
  assert.equal(beneath('/home/me/projects/atlas', ''), false);
});

test('platformKind reads both the deprecated and replacement spellings', async () => {
  const { platformKind } = await import('../dist/browser.js');
  // userAgentData.platform values.
  assert.equal(platformKind('macOS'), 'macos');
  assert.equal(platformKind('iOS'), 'ios');
  assert.equal(platformKind('Windows'), 'other');
  assert.equal(platformKind('Linux'), 'other');
  assert.equal(platformKind('Chrome OS'), 'other');
  assert.equal(platformKind('Android'), 'other');
  // navigator.platform values, including iPadOS reporting MacIntel.
  assert.equal(platformKind('MacIntel'), 'macos');
  assert.equal(platformKind('iPad'), 'ios');
  assert.equal(platformKind('iPhone'), 'ios');
  assert.equal(platformKind('iPod'), 'ios');
  assert.equal(platformKind('Win32'), 'other');
  assert.equal(platformKind('Linux x86_64'), 'other');
  // A missing or empty report falls back to the neutral interface.
  assert.equal(platformKind(undefined), 'other');
  assert.equal(platformKind(''), 'other');
});

test("a browser sees what the project's own Agents did, and is told each time they do something", async () => {
  const f = await fixture();
  try {
    await fs.mkdir(path.join(f.root, 'work'));
    const p = await f.operator.call('project.open', { path: 'work' }), other = await f.operator.call('project.create', { name: 'other' });
    const grant = async (projectId, session) => new RhoClient(await f.service.agentConnection(projectId, session, path.join(f.root, session + '.json'), ['document.open', 'document.read', 'document.edit']));
    const agent = await grant(p.id, 'in-project'), elsewhere = await grant(other.id, 'elsewhere');
    const pairing = await f.service.browser.createPairing();
    const browser = new BrowserClient({ url: f.service.url, ...(await (await f.pair(pairing.code)).json()).value });
    const before = await browser.call('observation.snapshot', { projectId: p.id });
    assert.deepEqual(before.activity.entries, []);
    // A read changes no owner state, yet it is an event and an entry.
    const d = await agent.call('document.open', { path: 'notes.md' });
    await assert.rejects(agent.call('document.edit', { documentId: d.id, expectedVersion: d.version + 1, edits: [{ from: 0, to: 0, insert: 'x' }], undoGroup: 'late' }), e => e.error.kind === 'stale');
    await elsewhere.call('document.open', { path: 'notes.md' });
    const after = await browser.call('observation.snapshot', { projectId: p.id });
    assert.deepEqual(after.activity.entries.map(e => [e.method, e.outcome, e.errorKind ?? null]), [['document.open', 'returned', null], ['document.edit', 'rejected', 'stale']]);
    assert.equal(new Set(after.activity.entries.map(e => e.principal)).size, 1);
    assert.ok(after.activity.entries.every(e => !('input' in e) && !('token' in e) && !('content' in e)));
    assert.ok(after.cursor > before.cursor);
    const events = (await inspect(p.root, records => records.events())).events.filter(e => e.type === 'activity.changed');
    assert.deepEqual(events.map(e => e.subject), ['document.open', 'document.edit']);
    // Verify the actual browser transport, not just the on-disk event journal.
    const abort = new AbortController(), observed = browser.observe(p.id).observe(abort.signal);
    try {
      await observed.next();
      const pending = observed.next();
      await agent.call('document.read', { documentId: d.id });
      const next = await Promise.race([pending, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Browser did not receive the Agent read invalidation')), 5000); timer.unref(); })]);
      assert.equal(next.value.activity.entries.at(-1).method, 'document.read');
      assert.equal(next.value.activity.entries.at(-1).documentId, d.id);
    } finally { abort.abort(); await observed.return(); }
  } finally { await f.cleanup(); }
});

test('opening the service on this machine is the access: no link, no credential, no expiry', async () => {
  const f = await fixture();
  try {
    const post = (method, body, headers = {}) => fetch(f.service.url + '/api/v2/' + method, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: f.service.url, ...headers }, body: JSON.stringify(body)
    });
    // A tab opened here carries no credential and is answered as the local person.
    const listed = await post('project.list', {});
    assert.equal(listed.status, 200);
    const { value: projects } = await listed.json();
    assert.ok(Array.isArray(projects));
    // The local person is a browser principal: it may select a folder and read a project.
    const created = await post('project.create', { name: 'local 中文' });
    assert.equal(created.status, 200);
    const { value: project } = await created.json();
    assert.equal((await post('observation.snapshot', { projectId: project.id })).status, 200);
    // Opening a plain url never mints a link, so no one-time code exists to leak.
    assert.equal((await fetch(f.service.url + '/api/browser/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: f.service.url }, body: JSON.stringify({ code: 'x'.repeat(32) }) })).status, 401);
    // A credential that is present must still be valid: no silent widening.
    const wrong = await post('project.list', {}, { authorization: 'Bearer ' + 'a'.repeat(64) });
    assert.equal(wrong.status, 401);
    // A browser request that says it came from another site is refused.
    const crossSite = await post('project.list', {}, { 'sec-fetch-site': 'cross-site' });
    assert.equal(crossSite.status, 403);
    // A foreign Origin is refused, and no Origin-dependent operation is reachable by another site.
    const crossOrigin = await post('project.list', {}, { origin: 'https://example.invalid' });
    assert.equal(crossOrigin.status, 403);
  } finally { await f.cleanup(); }
});

test('a narrower link still narrows: the same request without it is the machine, with it is the grant', async () => {
  const f = await fixture();
  try {
    await fs.mkdir(path.join(f.root, 'narrow'));
    const grant = await f.operator.call('session.browser.pair', { path: 'narrow' });
    const { value } = await (await f.pair(grant.code)).json();
    const browser = new BrowserClient({ url: f.service.url, ...value });
    const local = new BrowserClient({ url: f.service.url });
    // The link is confined to its folder; the local tab is not.
    assert.equal(value.root, await fs.realpath(path.join(f.root, 'narrow')));
    assert.deepEqual(await local.call('project.list', {}), []);
    await assert.rejects(browser.call('project.open', { path: '..' }), e => ['scope', 'not_found'].includes(e.error.kind));
  } finally { await f.cleanup(); }
});

test('an expired link is refused, never treated as this machine', async () => {
  // A one-millisecond session: the grant is real, then it is not.
  const f = await fixture({ browser: { sessionTtlMs: 1 } });
  try {
    await fs.mkdir(path.join(f.root, 'narrow'));
    const grant = await f.operator.call('session.browser.pair', { path: 'narrow' });
    const { value } = await (await f.pair(grant.code)).json();
    await new Promise(resolve => setTimeout(resolve, 40));
    const expired = new BrowserClient({ url: f.service.url, ...value });
    await assert.rejects(expired.call('project.list', {}), e => e.error.kind === 'unauthorized');
    // The same request without the stale credential is still the machine, which still works.
    assert.deepEqual(await new BrowserClient({ url: f.service.url }).call('project.list', {}), []);
  } finally { await f.cleanup(); }
});

test('project.create works under a ~/.rho default root and creates real folders directly or as subfolders with optional sources', async () => {
  const base = await fs.mkdtemp(temporary('rho-home-root-'));
  const dotRhoRoot = path.join(base, '.rho');
  const stateDir = path.join(base, 'state');
  const outside = await fs.mkdtemp(temporary('rho-user-projects-'));
  await fs.mkdir(dotRhoRoot, { recursive: true });
  let service = await new RhoService({ root: dotRhoRoot, stateDir, coreBinary: '/missing', rscript: '/missing' }).start();
  let restarted;
  try {
    const local = new BrowserClient({ url: service.url });
    // Creating a project under a ~/.rho service root succeeds without tripping the internal .rho state guard.
    const inDotRho = await local.call('project.create', { name: 'in-dot-rho' });
    assert.equal(inDotRho.root, await fs.realpath(path.join(dotRhoRoot, 'in-dot-rho')));
    // Opening ~/.rho itself or a project's nested .rho directory remains refused.
    await assert.rejects(local.call('project.open', { path: '.' }), e => e.error.kind === 'scope');
    await assert.rejects(local.call('project.open', { path: 'in-dot-rho/.rho' }), e => e.error.kind === 'scope');

    // Direct mode: picking an empty folder (like creating P1-bulkRNA-seq in macOS Finder) uses it as project.root.
    const directDir = await fs.realpath(await fs.mkdtemp(path.join(outside, 'P1-bulkRNA-seq-')));
    let lastPurpose = null;
    service.folderPicker.choose = async (_initial, purpose) => { lastPurpose = purpose; return directDir; };
    const pickedDirect = await local.call('project.source.pick', { purpose: 'project' });
    assert.equal(lastPurpose, 'project');
    assert.equal(pickedDirect.selection.empty, true);

    const extraData = await fs.realpath(await fs.mkdtemp(path.join(outside, 'raw-data-')));
    await fs.writeFile(path.join(extraData, 'counts.csv'), 'g,v\na,1\n');
    service.folderPicker.choose = async (_initial, purpose) => { lastPurpose = purpose; return extraData; };
    const pickedExtra = await local.call('project.source.pick', { purpose: 'source' });
    assert.equal(lastPurpose, 'source');
    assert.equal(pickedExtra.selection.empty, false);

    const directProject = await local.call('project.create', {
      name: 'P1-bulk RNA-seq',
      parentSelectionId: pickedDirect.selection.selectionId,
      useSelectedFolder: true,
      sourceSelectionIds: [pickedExtra.selection.selectionId],
      changeId: 'create-direct-1',
    });
    assert.equal(directProject.root, directDir);
    assert.equal(directProject.name, 'P1-bulk RNA-seq');
    assert.equal(directProject.workspace, undefined);
    assert.equal(directProject.sources.length, 1);
    assert.equal(directProject.sources[0].root, extraData);
    // Idempotent retry with the same changeId returns the same project.
    const retried = await local.call('project.create', {
      name: 'P1-bulk RNA-seq',
      parentSelectionId: pickedDirect.selection.selectionId,
      useSelectedFolder: true,
      sourceSelectionIds: [pickedExtra.selection.selectionId],
      changeId: 'create-direct-1',
    });
    assert.equal(retried.id, directProject.id);

    // Subfolder mode: picking a non-empty parent folder creates the named project folder inside it.
    service.folderPicker.choose = async () => outside;
    const pickedParent = await local.call('project.source.pick', { purpose: 'project' });
    assert.equal(pickedParent.selection.empty, false);
    const subProject = await local.call('project.create', {
      name: 'RNA Study 2',
      parentSelectionId: pickedParent.selection.selectionId,
      useSelectedFolder: false,
      changeId: 'create-sub-1',
    });
    assert.equal(subProject.root, await fs.realpath(path.join(outside, 'RNA Study 2')));
    assert.equal(subProject.workspace, undefined);

    // Agent instructions include attached external source folder paths when sources exist.
    const { projectSourcesInstructions } = await import('../dist/project-notes.js');
    const sourcePrompt = projectSourcesInstructions(directProject);
    assert.ok(sourcePrompt.includes(directDir));
    assert.ok(sourcePrompt.includes(extraData));
    assert.equal(projectSourcesInstructions(subProject), '');

    // Both natively created projects remain visible to browser:local after a service restart.
    const port = Number(new URL(service.url).port);
    await service.close();
    restarted = await new RhoService({ root: dotRhoRoot, stateDir, port, coreBinary: '/missing', rscript: '/missing' }).start();
    const afterRestart = await new BrowserClient({ url: restarted.url }).call('project.list', {});
    assert.ok(afterRestart.some(p => p.id === directProject.id && p.root === directDir));
    assert.ok(afterRestart.some(p => p.id === subProject.id && p.root === subProject.root));
  } finally {
    await restarted?.close();
    if (service.server.listening) await service.close();
    await fs.rm(base, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test('local default project creation under ~/.rho falls back to visible ~/Documents/Rho and persists across restart', async () => {
  const base = await fs.realpath(await fs.mkdtemp(temporary('rho-visible-default-')));
  const dotRhoRoot = path.join(base, '.rho');
  const stateDir = path.join(base, 'state');
  await fs.mkdir(dotRhoRoot, { recursive: true });
  const prevRhoHome = process.env.RHO_HOME;
  const prevProjectsDir = process.env.RHO_PROJECTS_DIR;
  process.env.RHO_HOME = base;
  delete process.env.RHO_PROJECTS_DIR;
  let service;
  let restarted;
  try {
    service = await new RhoService({ root: dotRhoRoot, stateDir, coreBinary: '/missing', rscript: '/missing' }).start();
    const defaultsRes = await fetch(new URL('/api/browser/projects/defaults', service.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(defaultsRes.status, 200);
    const defaultsBody = await defaultsRes.json();
    assert.equal(defaultsBody.ok, true);
    assert.equal(defaultsBody.value.root, path.join(base, 'Documents', 'Rho'));
    assert.equal(defaultsBody.value.label, '~/Documents/Rho');
    // Reading defaults must stay strictly read-only.
    assert.equal(await fs.access(defaultsBody.value.root).then(() => true, () => false), false);

    const local = new BrowserClient({ url: service.url });
    const created = await local.call('project.create', { name: 'AirQuality' });
    assert.equal(created.root, await fs.realpath(path.join(base, 'Documents', 'Rho', 'AirQuality')));
    assert.equal(created.nativeSelected, true);

    const port = Number(new URL(service.url).port);
    await service.close();
    restarted = await new RhoService({ root: dotRhoRoot, stateDir, port, coreBinary: '/missing', rscript: '/missing' }).start();
    const listed = await new BrowserClient({ url: restarted.url }).call('project.list', {});
    assert.ok(listed.some(p => p.id === created.id && p.root === created.root));
  } finally {
    await restarted?.close();
    if (service?.server.listening) await service.close();
    if (prevRhoHome === undefined) delete process.env.RHO_HOME; else process.env.RHO_HOME = prevRhoHome;
    if (prevProjectsDir === undefined) delete process.env.RHO_PROJECTS_DIR; else process.env.RHO_PROJECTS_DIR = prevProjectsDir;
    await fs.rm(base, { recursive: true, force: true });
  }
});
