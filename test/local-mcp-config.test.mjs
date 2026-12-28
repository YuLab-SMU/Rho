import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseTOML, getStaticTOMLValue } from 'toml-eslint-parser';
import * as mcp from '../dist/local-mcp.js';

async function setup(t) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-config-')));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await fs.mkdir(path.join(home, '.codex'));
  const options = { home, projectRoot: home, env: {} };
  const file = source => path.join(home, source === 'codex' ? '.codex/config.toml' : '.mcp.json');
  const read = (source = 'codex') => fs.readFile(file(source), 'utf8');
  const write = (text, source = 'codex') => fs.writeFile(file(source), text, { mode: 0o600 });
  const toggle = (enabled, sourceId = 'codex', name = 'demo', expectedVersion) =>
    mcp.toggleLocalMcpServer({ sourceId, name, enabled, expectedVersion }, options);
  return { home, options, file, read, write, toggle };
}

test('Codex toggles preserve unmodeled fields, comments, quoted names, multiline arguments and CRLF', async t => {
  const { write, read, toggle, file } = await setup(t);
  const text = ['[mcp_servers."a.b"] # mine', 'command = "echo"', 'args = [', '  "#1", # arg', '  "二"', ']',
    'startup_timeout_sec = 40', '# keep', '[display] # view', 'style = "minimal"', '[[other]]', 'level = 4', ''].join('\r\n');
  await write(text);
  const result = await toggle(false, 'codex', 'a.b');
  assert.deepEqual(result.servers[0].args, ['#1', '二']);
  assert.equal(result.servers[0].enabled, false);
  assert.equal((await read()).replace('enabled = false\r\n', ''), text);
  await toggle(true, 'codex', 'a.b');
  assert.equal((await read()).replace('enabled = true\r\n', ''), text);
  if (process.platform !== 'win32') assert.equal((await fs.stat(file('codex'))).mode & 0o777, 0o600);
});

test('Codex save and rename touch only owned fields and table segments, preserve nested options and redact secrets', async t => {
  const { options, write, read } = await setup(t);
  await write('[mcp_servers.demo]\ncommand = "echo" # executable\nstartup_timeout_sec = 40\nenv = { TOKEN = "private", DROP = "old" }\n[mcp_servers.demo.custom]\nvalue = 42\n[display] # view\nstyle = "minimal"\n');
  const result = await mcp.saveLocalMcpServer({ sourceId: 'codex', previousName: 'demo', name: 'a.b', transport: 'stdio',
    command: 'node', env: { DROP: null, ADD: 'value' } }, options);
  assert.ok(!JSON.stringify(result).includes('private'));
  const after = await read();
  assert.match(after, /command = "node" # executable/);
  const model = getStaticTOMLValue(parseTOML(after));
  assert.deepEqual(model.mcp_servers, { 'a.b': { command: 'node', startup_timeout_sec: 40, env: { TOKEN: 'private', ADD: 'value' }, custom: { value: 42 } } });
  await mcp.removeLocalMcpServer({ sourceId: 'codex', name: 'a.b' }, options);
  assert.equal((await read()).trim(), '[display] # view\nstyle = "minimal"');
});

test('JSON toggle, rename and sync preserve the destination, nonstandard fields and existing secrets', async t => {
  const { options, write, read, toggle } = await setup(t);
  const entry = { command: 'echo', enabled: true, customFlag: { top: ['keep'] }, env: { TOKEN: 'secret' } };
  await write(JSON.stringify({ mcpServers: { demo: entry, other: { command: 'cat' } } }), 'project-mcp');
  await toggle(false, 'project-mcp');
  const state = async () => JSON.parse(await read('project-mcp')).mcpServers;
  assert.deepEqual((await state()).demo, { ...entry, enabled: false });
  const data = { sourceId: 'project-mcp', previousName: 'demo', name: 'other', transport: 'stdio', command: 'node' };
  await assert.rejects(mcp.saveLocalMcpServer(data, options), { kind: 'conflict' });
  await mcp.saveLocalMcpServer({ ...data, name: 'renamed' }, options);
  assert.deepEqual((await state()).renamed.customFlag, entry.customFlag);
  assert.equal((await state()).renamed.env.TOKEN, 'secret');
  assert.equal((await state()).demo, undefined);
  await write('[mcp_servers.source]\ncommand="tool"\n');
  await mcp.syncLocalMcpServer({ fromSourceId: 'codex', name: 'source', toSourceId: 'project-mcp', targetName: 'renamed' }, options);
  const after = await state();
  assert.deepEqual(after.other, { command: 'cat' });
  assert.equal(after.renamed.command, 'tool');
  assert.deepEqual(after.renamed.customFlag, entry.customFlag);
});

test('conflicts, malformed configs and limits leave original files intact and diagnostics omit secrets', async t => {
  const { options, write, read, toggle } = await setup(t);
  const original = '[mcp_servers.demo]\ncommand="echo"\n';
  await write(original);
  const version = (await mcp.listLocalMcpServers(options)).sources.find(s => s.id === 'codex').version;
  assert.ok(version);
  await write(original + '# external\n');
  await assert.rejects(toggle(false, 'codex', 'demo', version), { kind: 'conflict' });
  assert.equal(await read(), original + '# external\n');
  await write(original);
  await assert.rejects(mcp.toggleLocalMcpServer({ sourceId: 'codex', name: 'demo', enabled: false },
    { ...options, limits: { maxConfigFileBytes: Buffer.byteLength(original) } }), { kind: 'limit' });
  assert.equal(await read(), original);
  for (const [sourceId, invalid] of [['codex', original + 'command = "private-value"'],
    ['project-mcp', '{"mcpServers":"private-value"}'], ['project-mcp', '{"mcpServers":{},"mcpServers":{}}'],
    ['project-mcp', '{"mcpServers":private-value}']]) {
    await write(invalid, sourceId);
    await assert.rejects(mcp.saveLocalMcpServer({ sourceId, name: 'demo', transport: 'stdio', command: 'x' }, options));
    assert.equal(await read(sourceId), invalid);
    assert.ok(!JSON.stringify(await mcp.listLocalMcpServers(options)).includes('private-value'));
  }
});

test('DeepSeek reads flags by YAML item with reordered keys, escaped values and nested arguments', () => {
  const text = '- insert:\n    - id: one\n      config:\n        serverName: "first"\n        command: echo\n        args: [a, "b,c"]\n      disabled: true\n    - id: two\n      config:\n        serverName: "second"\n        command: echo\n';
  const rows = mcp.parseDshYamlMcp(text);
  assert.deepEqual(rows.map(r => [r.name, r.enabled]), [['first', false], ['second', true]]);
  assert.deepEqual(rows[0].args, ['a', 'b,c']);
  assert.throws(() => mcp.parseDshYamlMcp('- insert: ['));
});

test('new files, project scopes and sync respect source and destination versions and nested configuration', async t => {
  const { home, options, read } = await setup(t);
  await fs.mkdir(path.join(home, '.opencode'));
  const old = await mcp.listLocalMcpServers(options);
  const version = (list, id) => list.sources.find(s => s.id === id).version;
  const sourceId = 'claude-project';
  const fresh = await mcp.saveLocalMcpServer({ sourceId, name: 'a', transport: 'stdio', command: 'echo',
    args: ['中文'], env: { FOO: 'bar' }, expectedVersion: version(old, sourceId) }, options);
  const target = 'opencode-project';
  const copy = { fromSourceId: sourceId, name: 'a', toSourceId: target, expectedVersion: version(old, target) };
  await assert.rejects(mcp.syncLocalMcpServer({ ...copy, fromVersion: version(old, sourceId) }, options), { kind: 'conflict' });
  await mcp.syncLocalMcpServer({ ...copy, fromVersion: version(fresh, sourceId) }, options);
  await assert.rejects(mcp.syncLocalMcpServer(copy, options), { kind: 'conflict' });
  const result = JSON.parse(await fs.readFile(path.join(home, '.opencode/opencode.json'), 'utf8'));
  assert.deepEqual(result.mcp.a.command, ['echo', '中文']);
  assert.deepEqual(result.mcp.a.environment, { FOO: 'bar' });
  await mcp.syncLocalMcpServer({ ...copy, toSourceId: 'codex', expectedVersion: version(old, 'codex') }, options);
  assert.equal(getStaticTOMLValue(parseTOML(await read())).mcp_servers.a.env.FOO, 'bar');
});

test('partial lists, linked project folders and malformed JSON aliases cannot be rewritten', async t => {
  const { home, options, write, read } = await setup(t);
  const text = '{"mcpServers":{"A":{"command":"echo"},"B":{"command":"cat"}}}';
  await write(text, 'project-mcp');
  const limited = { ...options, limits: { maxServersPerSource: 1 } };
  assert.equal((await mcp.listLocalMcpServers(limited)).servers.length, 1);
  await assert.rejects(mcp.removeLocalMcpServer({ sourceId: 'project-mcp', name: 'A' }, limited), { kind: 'limit' });
  assert.equal(await read('project-mcp'), text);
  await fs.symlink(home, path.join(home, '.cursor'), 'junction');
  await assert.rejects(mcp.saveLocalMcpServer({ sourceId: 'cursor-project', name: 'a', transport: 'stdio', command: 'echo' }, options), { kind: 'invalid' });
  await assert.rejects(fs.stat(path.join(home, 'mcp.json')), { code: 'ENOENT' });
  const malformed = '{"mcpServers":{"demo":{"command":"echo","env":[]}}}';
  await write(malformed, 'project-mcp');
  await assert.rejects(mcp.saveLocalMcpServer({ sourceId: 'project-mcp', name: 'demo', transport: 'stdio', command: 'x' }, options), { kind: 'invalid' });
  assert.equal(await read('project-mcp'), malformed);
});

test('stdio list errors and truncated lists never appear as a confirmed empty inventory', async t => {
  const { options, write } = await setup(t);
  const script = String.raw`const lines = require('node:readline').createInterface({ input: process.stdin });
  lines.on('line', line => {
    const { method, id } = JSON.parse(line);
    if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: {
      protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'local', version: '1' }
    } }));
    if (method === 'tools/list') console.log(JSON.stringify({ jsonrpc: '2.0', id, ...JSON.parse(process.env.REPLY) }));
  });`;
  for (const [reply, note] of [
    [{ error: { code: -32600, message: 'private' } }, /Could not list/],
    [{ result: { tools: [{ name: 'first' }], nextCursor: 'page2' } }, /part of/],
    [{ result: { tools: [] } }, null],
  ]) {
    await write(JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: ['-e', script],
      env: { REPLY: JSON.stringify(reply) } } } }), 'project-mcp');
    const result = await mcp.testLocalMcpServer({ sourceId: 'project-mcp', name: 'probe' }, options);
    assert.equal(result.ok, true);
    assert.equal(result.toolCount, note ? undefined : 0);
    if (note) assert.match(result.note, note);
    if (reply.result?.nextCursor) assert.equal(result.tools[0].name, 'first');
    assert.equal(JSON.stringify(result).includes('private'), false);
  }
});
