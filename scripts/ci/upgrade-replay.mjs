// Run against two trusted, unpacked @rho-workspace/rho directories. Exercise
// receipts saved before an orderly shutdown, without touching a user project.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [before, after] = process.argv.slice(2);
assert.ok(before && after, 'usage: node scripts/ci/upgrade-replay.mjs OLD_PACKAGE NEW_PACKAGE');
async function installation(dir) {
  const read = name => import(pathToFileURL(path.resolve(dir, 'dist', name + '.js')));
  const manifest = JSON.parse(await fs.readFile(path.resolve(dir, 'package.json'), 'utf8'));
  assert.equal(manifest.name, '@rho-workspace/rho');
  const { RhoService } = await read('server');
  const { BrowserClient } = await read('browser');
  const { RhoClient } = await read('client');
  return { version: manifest.version, RhoService, BrowserClient, RhoClient };
}
const old = await installation(before), next = await installation(after);
const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-upgrade-')));
const project = path.join(root, 'case');
const cell = { changeId: 'write-once', language: 'python', waitMs: 15000,
  code: "with open('count.txt','a') as f:\n    f.write('x')\nprint('saved')" };
const command = { changeId: 'append-once', command: 'echo saved>> log.txt' };

async function visit({ RhoService, BrowserClient, RhoClient }, check) {
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'),
    example: false, keepSessions: false, port: 0, python: process.env.RHO_PYTHON }).start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const { id } = await admin.call('project.open', { path: 'case' });
    const client = new BrowserClient({ url: service.url });
    return await check(id, (op, args) => client.call(op, { projectId: id, ...args }));
  } finally {
    await service.close({ stopSessions: true });
  }
}
async function checkFiles() {
  assert.equal(await fs.readFile(path.join(project, 'count.txt'), 'utf8'), 'x');
  assert.match(await fs.readFile(path.join(project, 'log.txt'), 'utf8'), /^saved\r?\n$/);
}
try {
  await fs.mkdir(project);
  const saved = await visit(old, async (id, call) => {
    const { cell: original } = await call('kernel.run', cell);
    assert.equal(original.state, 'done');
    const { command: { commandId } } = await call('console.run', command);
    const until = Date.now() + 15000;
    for (;;) {
      const record = (await call('console.list')).commands.find(c => c.commandId === commandId);
      if (record?.state === 'exited') {
        assert.equal(record.exit.code, 0);
        break;
      }
      assert.ok(Date.now() < until, 'initial command did not exit');
      await delay(50);
    }
    assert.ok(id && original.cellId && original.sessionId && commandId);
    return { id, original, commandId };
  });
  await checkFiles();
  await visit(next, async (id, call) => {
    assert.equal(id, saved.id);
    const { cell: retry } = await call('kernel.run', cell);
    assert.equal(retry.cellId, saved.original.cellId);
    assert.equal(retry.sessionId, saved.original.sessionId);
    assert.equal(retry.state, 'done');
    assert.deepEqual(retry.outputs, saved.original.outputs);
    const { command: replay } = await call('console.run', command);
    assert.equal(replay.commandId, saved.commandId);
    assert.equal(replay.state, 'exited');
    assert.equal(replay.exit.code, 0);
    await assert.rejects(call('kernel.run', { ...cell, code: '0' }), /already names a different cell/);
    await assert.rejects(call('console.run', { ...command, command: 'echo other' }), /already names a different command/);
  });
  await checkFiles();
  console.log(JSON.stringify({ from: old.version, to: next.version, sameProject: true,
    sameSessionAndCell: true, sameCommand: true, writesPerFile: 1, changedInputsRejected: true }));
} finally {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
}
