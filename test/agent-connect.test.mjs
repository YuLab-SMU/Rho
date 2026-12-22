import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import { standIn, removeStandIn } from './support/stand-in.mjs';

// Stand-ins for the `claude` and `codex` CLIs: they record each `mcp` command and where it ran.
const cli = `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.RHO_CONNECT_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n');
if (process.env.RHO_CONNECT_FAIL && process.argv[3] !== 'remove' && process.argv[2] !== 'remove') { process.stderr.write('config is locked\\n'); process.exit(3); }
`;
async function setup(extra = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-connect-')));
  const log = path.join(root, 'calls.jsonl'), claude = await standIn(path.join(root, 'claude'), cli), codex = await standIn(path.join(root, 'codex'), cli);
  process.env.RHO_CONNECT_LOG = log;
  await fs.mkdir(path.join(root, 'ozone study'), { recursive: true });
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), coreBinary: path.join(root, 'absent-core'), rscript: 'Rscript', claude, codex, ...extra }).start();
  const operator = new CheckedClient({ url: service.url, token: service.adminToken }), person = new BrowserClient({ url: service.url });
  const project = await operator.call('project.open', { path: 'ozone study' });
  const calls = async () => (await fs.readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { root, service, operator, person, project, calls, call: (method, body = {}) => person.call(method, { projectId: project.id, ...body }) };
}

const stand = {};
test('the person adds Rho to their own Claude Code and Codex with each Agent\'s mcp add, and the grant is kept', stand, async () => {
  const s = await setup();
  try {
    const first = await s.call('session.connect', { agent: 'claude-code' });
    assert.equal(first.label, 'Claude Code'); assert.equal(first.granted, true); assert.ok(first.methods > 0);
    assert.deepEqual({ agent: first.added.agent, name: first.added.name, scope: first.added.scope }, { agent: 'claude-code', name: 'rho-ozone-study', scope: 'folder' });
    const [remove, add] = await s.calls();
    assert.deepEqual(remove.args, ['mcp', 'remove', '-s', 'local', 'rho-ozone-study']);
    assert.deepEqual(add.args.slice(0, 6), ['mcp', 'add', '-s', 'local', 'rho-ozone-study', '--']);
    assert.equal(add.cwd, s.project.root, 'Claude Code keeps the entry for the project folder');
    const connection = JSON.parse(await fs.readFile(add.args.at(-1), 'utf8'));
    assert.equal(connection.projectId, s.project.id); assert.equal(add.args.at(-2), '--mcp');

    const again = await s.call('session.connect', { agent: 'claude-code' });
    assert.equal(again.granted, false, 'a connected session keeps its grant and token');
    assert.equal(JSON.parse(await fs.readFile(add.args.at(-1), 'utf8')).token, connection.token);

    const codex = await s.call('session.connect', { agent: 'codex' });
    assert.equal(codex.added.scope, 'user');
    assert.deepEqual((await s.calls()).at(-1).args.slice(0, 4), ['mcp', 'add', 'rho-ozone-study', '--']);

    const agents = (await s.call('observation.snapshot')).agents.filter(a => a.added);
    assert.deepEqual(agents.map(a => [a.label, a.added.agent, a.conversationId]).sort(), [['Claude Code', 'claude-code', null], ['Codex', 'codex', null]]);
  } finally { await s.service.close(); }
});

test('a grant from rho --grant is the same Claude Code session, and only the person at this machine may add Rho', stand, async () => {
  const s = await setup();
  try {
    // A connection written for another service address is replaced, not kept.
    const before = await s.call('session.connect', { agent: 'codex' }), file = (await s.calls()).at(-1).args.at(-1);
    await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), url: 'http://127.0.0.1:1' }));
    const moved = await s.call('session.connect', { agent: 'codex' });
    assert.equal(before.granted, true); assert.equal(moved.granted, true);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).url, s.service.url);

    const granted = await s.operator.call('session.grant', { projectId: s.project.id, externalSessionId: 'claude-code' });
    const connected = await s.call('session.connect', { agent: 'claude-code' });
    assert.equal(connected.granted, false); assert.equal((await s.calls()).at(-1).args.at(-1), granted.connectionFile);
    const agent = new CheckedClient(JSON.parse(await fs.readFile(granted.connectionFile, 'utf8')));
    await assert.rejects(agent.call('session.connect', { projectId: s.project.id, agent: 'codex' }), error => ['unauthorized', 'scope'].includes(error.error?.kind ?? error.kind));
  } finally { await s.service.close(); }
});

test('whoever started the service adds Rho to Codex as the page does, and it shows under Codex', stand, async () => {
  const s = await setup();
  try {
    const connected = await s.operator.call('session.connect', { projectId: s.project.id, agent: 'codex' });
    assert.deepEqual([connected.label, connected.granted, connected.added.agent, connected.added.scope], ['Codex', true, 'codex', 'user']);
    assert.deepEqual((await s.calls()).at(-1).args.slice(0, 4), ['mcp', 'add', 'rho-ozone-study', '--']);
    const again = await s.call('session.connect', { agent: 'codex' });
    assert.equal(again.granted, false, 'the page and the operator add the same Codex session');
    const agents = (await s.call('observation.snapshot')).agents.filter(a => a.added);
    assert.deepEqual(agents.map(a => [a.label, a.added.agent]), [['Codex', 'codex']]);
  } finally { await s.service.close(); }
});

test('a restart keeps the address an Agent was given, and when that port is taken its connection follows', stand, async () => {
  const s = await setup();
  const config = s.service.config, first = s.service.url, port = Number(new URL(first).port);
  await s.call('session.connect', { agent: 'codex' });
  const file = (await s.calls()).at(-1).args.at(-1), token = JSON.parse(await fs.readFile(file, 'utf8')).token;
  await s.service.close();
  let service = await new RhoService(config).start(), blocker;
  try {
    assert.equal(service.url, first, 'a start that selects no port takes the last one');
    await service.close();
    blocker = http.createServer();
    await new Promise(resolve => blocker.listen(port, '127.0.0.1', resolve));
    service = await new RhoService(config).start();
    assert.notEqual(service.url, first);
    const moved = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual([moved.url, moved.token], [service.url, token], 'the connection names the new address and keeps its token');
    await assert.rejects(new RhoService({ ...config, stateDir: path.join(s.root, '.other'), port }).start(),
      error => error.kind === 'conflict' && error.message.startsWith(`Port ${port} on 127.0.0.1 is in use`), 'a selected port is refused, never replaced');
  } finally { await service.close(); blocker?.close(); }
});

test('an Agent that refuses, is missing or does not finish says so and leaves nothing marked added', stand, async () => {
  // Long enough for a stand-in that answers to start, through cmd.exe on Windows, on a busy machine;
  // the one that does not finish waits longer.
  const s = await setup({ connect: { timeoutMs: 3000 } });
  try {
    process.env.RHO_CONNECT_FAIL = '1';
    await assert.rejects(s.call('session.connect', { agent: 'claude-code' }), error => error.error.kind === 'unavailable' && /Claude Code could not add Rho: config is locked/.test(error.error.message));
    delete process.env.RHO_CONNECT_FAIL;
    assert.equal((await s.call('observation.snapshot')).agents.some(a => a.label === 'Claude Code'), false, 'a new grant the Agent refused is removed');
    await removeStandIn(path.join(s.root, 'codex'));
    await assert.rejects(s.call('session.connect', { agent: 'codex' }), error => error.error.kind === 'unavailable' && /Codex was not found on this machine/.test(error.error.message));
    await standIn(path.join(s.root, 'codex'), 'setTimeout(() => {}, 10000);\n');
    await assert.rejects(s.call('session.connect', { agent: 'codex' }), error => error.error.kind === 'limit' && /within 3 s/.test(error.error.message));
  } finally { delete process.env.RHO_CONNECT_FAIL; await s.service.close(); }
});

test('generic setup instructions are read-only, local, credential-free and usable for an arbitrary Agent identity', async () => {
  const s = await setup();
  let selectedRoot;
  try {
    const before = s.service.state.principals.length;
    const info = await s.call('session.instructions');
    // The prompt is the request and one command; `rho connect` tells the Agent the rest.
    assert.equal(info.prompt.split('\n').filter(Boolean).length, 3);
    assert.ok(info.prompt.endsWith(' --as NAME'));
    assert.deepEqual(info.command.slice(-4), ['connect', s.project.root, '--state-dir', s.service.state.directory]);
    assert.doesNotMatch(info.prompt, /--grant|connection\.json|mcp\.args/);
    assert.ok(!info.prompt.includes(s.service.adminToken));
    assert.deepEqual(await s.call('session.instructions'), info);
    assert.equal(s.service.state.principals.length, before, 'reading instructions grants nothing');
    assert.deepEqual(await s.calls(), [], 'no Agent CLI or runtime starts');

    const { execFile } = await import('node:child_process');
    const connect = (...extra) => new Promise(resolve => execFile(info.command[0], [...info.command.slice(1), ...extra], { timeout: 30000 }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));
    const unnamed = await connect();
    assert.equal(unnamed.code, 2);
    assert.match(unnamed.stderr, /Add --as and a short, stable name for yourself/);
    assert.equal((await connect('--as', 'NAME')).code, 2, 'the placeholder is not a name');
    const told = await connect('--as', 'research-agent');
    assert.equal(told.code, 0, told.stderr);
    for (const step of ['name: rho-', '- OpenCode: merge into', `scopeHint.projectId must be ${s.project.id}`, 'run this command again with the same --as name', 'You are connected only when rho_index answers through your own tools']) assert.ok(told.stdout.includes(step), step);
    assert.ok(!told.stdout.includes(s.service.adminToken));
    const connected = JSON.parse((await connect('--as', 'research-agent', '--json')).stdout);
    assert.equal(connected.projectId, s.project.id);
    const original = JSON.parse(await fs.readFile(connected.connectionFile, 'utf8'));
    const agent = new CheckedClient(original);
    const snapshot = await agent.call('observation.snapshot', { projectId: s.project.id });
    assert.ok(snapshot.agents.some(a => a.label === 'research-agent'));
    // Ready entries for the clients whose own mechanism was used with Rho, all the same server.
    const server = [connected.mcp.command, ...connected.mcp.args];
    assert.equal(connected.codex, connected.claude.replace(/^claude /, 'codex '));
    assert.deepEqual(connected.opencode.merge.mcp[connected.mcp.name], { type: 'local', command: server, enabled: true });
    assert.equal(connected.opencode.file, path.join(s.project.root, '.opencode', 'opencode.json'));
    assert.match(connected.dsh.file, /profiles[\\/]desktop[\\/]cordis\.patch\.yml$/);
    for (const part of [connected.mcp.name, '@deepseek-ai/dsh-mcp-client', 'stdio', ...server]) assert.ok(connected.dsh.append.includes(JSON.stringify(part)) || connected.dsh.append.includes(part), part);
    assert.ok(!JSON.stringify(connected).includes(original.token) && !told.stdout.includes(original.token), 'the reply holds no credential');
    // The MCP bridge names its client; the person's screen shows it with that grant.
    const named = await fetch(new URL('/api/v2/observation.snapshot', original.url), { method: 'POST', headers: { authorization: 'Bearer ' + original.token, 'content-type': 'application/json', 'x-rho-client': 'dsh-mcp-client/0.3.1' }, body: JSON.stringify({ projectId: s.project.id }) });
    assert.equal(named.status, 200);
    const shown = await s.call('observation.snapshot');
    assert.deepEqual(shown.agents.find(a => a.label === 'research-agent').client, { name: 'dsh-mcp-client', version: '0.3.1' });
    await fetch(new URL('/api/v2/observation.snapshot', original.url), { method: 'POST', headers: { authorization: 'Bearer ' + original.token, 'content-type': 'application/json', 'x-rho-client': 'bad%07name' }, body: JSON.stringify({ projectId: s.project.id }) });
    assert.deepEqual((await s.call('observation.snapshot')).agents.find(a => a.label === 'research-agent').client, { name: 'dsh-mcp-client', version: '0.3.1' }, 'an unprintable name is ignored');
    assert.equal((await connect('--as', 'research-agent')).code, 0);
    assert.equal(JSON.parse(await fs.readFile(connected.connectionFile, 'utf8')).token, original.token, 'retry preserves the active grant');
    await agent.call('observation.snapshot', { projectId: s.project.id });
    await assert.rejects(agent.call('session.instructions', { projectId: s.project.id }), e => e.error?.kind === 'unauthorized');
    const pairing = await s.service.browser.createPairing();
    const paired = new BrowserClient(await BrowserClient.pair(s.service.url, pairing.code, (url, init) => fetch(url, { ...init, headers: { ...init.headers, origin: s.service.url } })));
    await assert.rejects(paired.call('session.instructions', { projectId: s.project.id }), e => e.error?.kind === 'unauthorized');
    await fs.mkdir(path.join(s.root, 'other'));
    const other = await s.operator.call('project.open', { path: 'other' });
    await assert.rejects(agent.call('observation.snapshot', { projectId: other.id }), e => e.error?.kind === 'scope');
    selectedRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-selected-connect-')));
    {
      const selected = await s.service.state.openSelected(selectedRoot, s.service.state.principals.find(p => p.id === 'browser:local'), 256);
      const info = await s.person.call('session.instructions', { projectId: selected.id });
      const registered = await new Promise((resolve, reject) => execFile(info.command[0], [...info.command.slice(1), '--as', 'outside-root', '--json'], { timeout: 30000 }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
      assert.equal(registered.projectId, selected.id, 'existing projects chosen outside the service root connect by identity');
    }
    await s.operator.call('session.grant', { projectId: s.project.id, externalSessionId: 'research-agent', methods: ['document.read'] });
    assert.notEqual(JSON.parse(await fs.readFile(connected.connectionFile, 'utf8')).token, original.token, 'changing scope replaces the credential');
    await assert.rejects(agent.call('observation.snapshot', { projectId: s.project.id }), e => e.error?.kind === 'unauthorized');
  } finally { await s.service.close(); if (selectedRoot) await fs.rm(selectedRoot, { recursive: true, force: true }); }
});

test('rho connect finds the running Rho that holds the folder, so the prompt needs no state folder', async () => {
  const s = await setup();
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-running-')));
  const runningDir = path.join(scratch, 'running'), home = path.join(scratch, 'home');
  const before = process.env.RHO_RUNNING_DIR;
  process.env.RHO_RUNNING_DIR = runningDir;
  try {
    const { announce, withdraw } = await import('../dist/running.js');
    assert.ok((await s.call('session.instructions')).command.includes('--state-dir'), 'a Rho that left no note names its state folder');
    await announce({ stateDirectory: s.service.state.directory, url: s.service.url, pid: process.pid });
    const info = await s.call('session.instructions');
    assert.ok(!info.command.includes('--state-dir') && !info.prompt.includes('--state-dir'));
    assert.ok(!info.prompt.includes('connection.json'));
    // Keep discovery off the user's default service and profiles. Windows resolves
    // them through Local/Roaming AppData independently of HOME and USERPROFILE.
    const env = { ...process.env, RHO_RUNNING_DIR: runningDir, HOME: home, USERPROFILE: home,
      RHO_HOME: home, RHO_STATE_DIR: path.join(home, 'state'), RHO_CONFIG_DIR: path.join(home, 'config'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'), APPDATA: path.join(home, 'AppData', 'Roaming') };
    const { execFile } = await import('node:child_process');
    const run = (...extra) => new Promise(resolve => execFile(info.command[0], [...info.command.slice(1), ...extra],
      { env, timeout: 30000 }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));
    // The same state folder named through a link (as /tmp is /private/tmp on macOS) is one Rho.
    const link = path.join(scratch, 'link');
    await fs.symlink(s.root, link, 'junction');
    await announce({ stateDirectory: path.join(link, '.service'), url: s.service.url, pid: process.pid });
    const found = await run('--as', 'found-agent', '--json');
    assert.equal(found.code, 0, found.stderr);
    assert.equal(JSON.parse(found.stdout).projectId, s.project.id);
    await withdraw(path.join(link, '.service'));
    await withdraw(s.service.state.directory);
    const lost = await run('--as', 'found-agent');
    assert.equal(lost.code, 1);
    assert.match(lost.stderr, /Rho is not running on this machine/);
  } finally {
    if (before === undefined) delete process.env.RHO_RUNNING_DIR; else process.env.RHO_RUNNING_DIR = before;
    await s.service.close(); await fs.rm(scratch, { recursive: true, force: true });
  }
});
