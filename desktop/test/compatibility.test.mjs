import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { connect } from '../service.cjs';
import { checkContract, requires, IncompatibleService } from '../compatibility.cjs';

const list = { method: 'project.list', inputSchema: { type: 'object' }, outputSchema: { type: 'array' } };
const open = { method: 'project.open', inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  outputSchema: { properties: { id: { type: 'string' } }, required: ['id'] } };

test('a different service revision can implement the same desktop boundary', () => {
  for (const contract of [list, open]) checkContract({ ...requires, revision: 'different' }, contract.method, contract);
  for (const changed of [{ schemaVersion: 3 }, { apiVersion: '3.0' }]) {
    assert.throws(() => checkContract({ ...requires, ...changed }, list.method, list), IncompatibleService);
  }
  for (const changed of [null, list, { ...open, outputSchema: {} },
    { ...open, inputSchema: { ...open.inputSchema, required: ['path', 'newField'] } }]) {
    assert.throws(() => checkContract(requires, open.method, changed), IncompatibleService);
  }
});

test('an incompatible running service is left in place and receives no folder registration', async t => {
  let schemaVersion = 3;
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const contract = JSON.parse(data).method === list.method ? list : open;
    const value = req.url.endsWith('project.list') ? [{ id: 'sample' }] : { ...requires, schemaVersion, contract };
    res.end(JSON.stringify({ ok: true, apiVersion: '2.0', value }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const calls = [];
  const cli = async command => {
    calls.push(command);
    return { status: { running: true, answers: 200, pid: 42, lock: { pid: 42 }, version: '1.0.0',
      url: 'http://127.0.0.1:' + server.address().port } };
  };
  await assert.rejects(connect(cli), IncompatibleService);
  await assert.rejects(connect(cli, '/unused'), IncompatibleService);
  assert.deepEqual(calls, ['--status', '--status']);
  schemaVersion = 2;
  assert.deepEqual((await connect(cli)).projects, new Set(['sample']));

  cli.start = () => cli('start');
  calls.length = 0;
  assert.deepEqual((await connect(cli)).projects, new Set(['sample']));
  schemaVersion = 3;
  await assert.rejects(connect(cli), IncompatibleService);
  await assert.rejects(connect(cli, '/unused'), IncompatibleService);
  assert.deepEqual(calls, ['start', 'start', '--status']);
});

test('an initial launch never retries an unknown start or replaces a previous service', async () => {
  const calls = [];
  const cli = async (...args) => {
    calls.push(args);
    return { status: { state: args[2] ?? 'default', running: false } };
  };
  cli.start = async () => { throw new Error('No acknowledgement'); };
  await assert.rejects(connect(cli), /No acknowledgement/);
  cli.start = async () => ({ status: { running: true, answers: 200, pid: 1, lock: { pid: 2 }, url: 'http://127.0.0.1:8888' } });
  await assert.rejects(connect(cli), /No verified local Rho service/);
  assert.deepEqual(calls, []);
  await assert.rejects(connect(cli, undefined, 'other'), /No verified local Rho service/);
  assert.deepEqual(calls, [['--status'], ['--status', '--state-dir', 'other']]);
});
