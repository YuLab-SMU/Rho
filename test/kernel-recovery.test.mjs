import { inspect, withWriter } from './support/records.mjs';
import { exportLegacy } from '../dist/storage/migration.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { readKernelHistory } from '@rho-workspace/plugin-kernel';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';

async function project(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rho-retry-')));
  await fs.mkdir(path.join(root, 'case'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
async function open(root, options = {}) {
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), example: false,
    keepSessions: true, ephemeralState: false, python: process.env.RHO_PYTHON, ...options }).start();
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const p = await admin.call('project.open', { path: 'case' });
  const person = new BrowserClient({ url: service.url });
  return { service, projectId: p.id, call: (method, body = {}) => person.call(method, { projectId: p.id, ...body }) };
}
const code = "with open('counter.txt', 'a') as f:\n    f.write('x')\nprint('kept')";
const input = { language: 'python', code, changeId: 'once', waitMs: 10000 };
for (const [phase, expected] of [
  ['before-dispatch', 'not-run'], ['dispatch-intent', 'unknown'], ['before-result', 'done'], ['after-reply', 'done'],
]) test('kernel.run keeps the original request across service exit at ' + phase, { timeout: 60000 }, async t => {
  const root = await project(t);
  const child = fork(new URL('./fixtures/kernel-exit.mjs', import.meta.url), [root, phase, code], { timeout: 40000 });
  let reply;
  child.once('message', m => { reply = m; });
  const [exit] = await once(child, 'exit');
  const { service, call } = await open(root);
  try {
    assert.equal(exit, 42, 'the child reached the selected fault');
    const original = (await call('kernel.read')).cells.find(c => c.changeId === 'once');
    assert.ok(original, 'request survives the crash');
    if (phase === 'after-reply') {
      assert.deepEqual(reply, { id: original.cellId, session: original.sessionId });
      assert.equal(original.state, 'done');
    }
    const { cell } = await call('kernel.run', input);
    assert.equal(cell.cellId, original.cellId);
    assert.equal(cell.state, expected);
    if (expected === 'done') assert.equal(cell.outputs.map(o => o.text).join('').trim(), 'kept');
    await assert.rejects(call('kernel.run', { ...input, code: '0' }), /already names a different cell/);
    assert.equal(await fs.readFile(path.join(root, 'case/counter.txt'), 'utf8').catch(e => {
      if (e.code === 'ENOENT') return '';
      throw e;
    }), expected === 'done' ? 'x' : '');
  } finally { await service.close({ stopSessions: true }); }
});

test('cold history and timeline reads leave a detached Python session with its original supervisor', async t => {
  const root = await project(t);
  const first = await open(root);
  const { session } = await first.call('kernel.run', { ...input, code: 'answer = 42' });
  await first.service.close();
  const registered = [];
  let owner;
  try {
    const cold = await open(root, { keepSessions: false, processRegistry: {
      register: async e => { if (e.role === 'kernel-supervisor') registered.push(e.sessionId); },
      unregister: async () => {},
    } });
    try {
      assert.equal((await cold.call('kernel.read')).sessions[0].pid, session.pid);
      const { events } = await cold.call('kernel.events');
      assert.deepEqual(events.map(e => [e.label, e.outcome]), [['answer = 42', 'done']]);
      assert.equal((await cold.call('kernel.read')).sessions[0].pid, session.pid);
    } finally { await cold.service.close(); }
    owner = await open(root);
    assert.deepEqual(registered, []);
    process.kill(session.pid, 0);
    const resumed = await owner.call('kernel.run', { ...input, changeId: 'check', code: 'print(answer)' });
    assert.equal(resumed.session.pid, session.pid);
    assert.equal(resumed.cell.outputs[0].text.trim(), '42');
  } finally {
    owner ??= await open(root);
    await owner.service.close({ stopSessions: true });
  }
});

test('a late kernel.checkpoint retry names the expired snapshot and keeps its replacement', async t => {
  const root = await project(t);
  const { service, call } = await open(root, { keepSessions: false });
  const save = changeId => call('kernel.checkpoint', { language: 'python', changeId });
  try {
    const run = v => call('kernel.run', { ...input, changeId: 'set-' + v, code: 'v = ' + v });
    await run(1);
    const a = await save('A');
    assert.deepEqual(await save('A'), a);
    await run(2);
    const b = await save('B');
    await run(3);
    await assert.rejects(save('A'), e => e.message.includes(a.checkpoint.checkpointId) && /replaced or discarded/.test(e.message));
    assert.deepEqual((await call('kernel.read')).checkpoints, [b.checkpoint]);
  } finally { await service.close({ stopSessions: true }); }
});

test('simultaneous first retries after restart share the project writer lease', { timeout: 60000 }, async t => {
  const root = await project(t);
  const { service, projectId, call } = await open(root, { keepSessions: false });
  const command = { changeId: 'echo-once', command: 'echo hit>> hits.txt' };
  let cellId, commandId;
  try {
    cellId = (await call('kernel.run', input)).cell.cellId;
    commandId = (await call('console.run', command)).command.commandId;
    const until = Date.now() + 10000;
    while ((await call('console.list')).commands[0].state === 'running') {
      assert.ok(Date.now() < until, 'the original command did not finish');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  } finally { await service.close(); }

  // Do not open the project first. The concurrent calls must take the service's first lease.
  const next = await new RhoService({ root, stateDir: path.join(root, '.service'), example: false, keepSessions: false }).start();
  try {
    const retry = (op, body) => new BrowserClient({ url: next.url }).call(op, { projectId, ...body });
    const results = await Promise.allSettled(Array.from({ length: 8 }, () =>
      [retry('kernel.run', input), retry('console.run', command)]).flat());
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      if (result.value.cell) assert.equal(result.value.cell.cellId, cellId);
      else assert.equal(result.value.command.commandId, commandId);
    }
    assert.equal(await fs.readFile(path.join(root, 'case/counter.txt'), 'utf8'), 'x');
    assert.equal((await fs.readFile(path.join(root, 'case/hits.txt'), 'utf8')).trim(), 'hit');
  } finally { await next.close(); }
});

for (const phase of ['page-staged', 'page-published']) {
  test('large Python result across service exit at ' + phase, { timeout: 60000 }, async t => {
    const root = await project(t);
    const request = { ...input, code: code + '\nprint("x" * 8192)' };
    const child = fork(new URL('./fixtures/kernel-exit.mjs', import.meta.url), [root, phase, request.code], { timeout: 40000 });
    const [exit] = await once(child, 'exit');
    // Opening the service can intentionally reattach a retained supervisor.
    // Observe the disk generation before that recovery starts.
    const cold = await inspect(path.join(root, 'case'), layout => readKernelHistory(path.join(root, 'case'), layout.notebookRecords));
    const { service, call } = await open(root, { kernel: { outputBatchCells: 1 } });
    try {
      assert.equal(exit, 42, 'service reached the selected write');
      const original = cold.cells.find(c => c.changeId === 'once');
      assert.equal((await call('kernel.read')).cells.find(c => c.changeId === 'once').cellId, original.cellId);
      assert.ok(original);
      if (phase === 'page-published') {
        assert.equal(original.state, 'done');
        assert.equal(original.outputs.map(o => o.text).join(''), 'kept\n' + 'x'.repeat(8192) + '\n');
      } else assert.notEqual(original.state, 'done');
      const retries = await Promise.all(Array.from({ length: 8 }, () => call('kernel.run', request)));
      for (const { cell } of retries) {
        assert.equal(cell.cellId, original.cellId);
        assert.equal(cell.state, 'done');
        assert.equal(cell.outputs.map(o => o.text).join(''), 'kept\n' + 'x'.repeat(8192) + '\n');
      }
      const graph = await call('project.graph.read');
      const step = graph.turns.flatMap(t => t.turn.steps).find(s => s.id === original.cellId);
      assert.equal(step.output.text, 'kept\n' + 'x'.repeat(8192) + '\n');
      assert.equal(await fs.readFile(path.join(root, 'case/counter.txt'), 'utf8'), 'x');
      const pages = await fs.readdir(path.join(root, 'case/.rho/plugins/kernel/outputs'));
      assert.equal(pages.length, 1);
    } finally { await service.close({ stopSessions: true }); }
  });
}

test('an interrupted early-reply Notebook stays observable without accepting missing identities', async t => {
  const root = await project(t);
  const first = await open(root, { keepSessions: false });
  let warm;
  try {
    warm = (await first.call('kernel.run', { ...input, changeId: 'warm', code: 'v = 1' })).cell;
  } finally { await first.service.close({ stopSessions: true }); }

  // Only older writers could send code before recording the queued request.
  // Simulate an interrupted replacement with no usable identity in the index.
  const folder = path.join(root, 'case');
  const copy = await exportLegacy({ root: folder }, path.join(root, 'previous'));
  await fs.rename(folder, path.join(root, 'before'));
  await fs.rename(copy, folder);
  const dir = path.join(root, 'case/.rho/plugins/kernel');
  const file = path.join(dir, 'state.json'), saved = JSON.parse(await fs.readFile(file, 'utf8'));
  delete saved.notebookGeneration;
  delete saved.checkpointReceipts;
  delete saved.dispatchPhases;
  const old = JSON.stringify(saved);
  await fs.writeFile(file, old);
  const temp = path.join(dir, 'state.json.11111111-2222-3333-4444-555555555555.tmp');
  await fs.writeFile(temp, '{"cells":[');
  await fs.writeFile(path.join(root, 'case/counter.txt'), 'x');

  const { call, service } = await open(root);
  try {
    const refused = err => err.error?.kind === 'unavailable' && /older Notebook/.test(err.message);
    await Promise.all(Array.from({ length: 8 }, () => assert.rejects(call('kernel.run', input), refused)));
    const snapshot = await call('kernel.read');
    assert.deepEqual(snapshot.cells.map(c => c.cellId), [warm.cellId]);
    assert.match(snapshot.sessions[0].problem, /older Notebook/);
    const graph = await call('project.graph.read');
    assert.ok(graph.turns.some(t => t.turn.steps.some(s => s.id === warm.cellId)));
  } finally { await service.close({ stopSessions: true }); }
  assert.equal(await fs.readFile(path.join(folder, '.rho/db/original/plugins/kernel/state.json'), 'utf8'), old);
  assert.equal(await fs.readFile(temp, 'utf8'), '{"cells":[');
  assert.equal(await fs.readFile(path.join(root, 'case/counter.txt'), 'utf8'), 'x');
});

test('32 sealed cells without the index cannot run, lose pages or look empty to a returning Agent', { timeout: 60000 }, async t => {
  const root = await project(t), projectDir = path.join(root, 'case');
  const first = await open(root);
  const request = { ...input, code: code + '\nprint("x" * 8192)' };
  let id;
  try {
    id = (await first.call('kernel.run', request)).cell.cellId;
    for (let i = 1; i < 32; ++i)
      assert.equal((await first.call('kernel.run', { ...input, changeId: 'fill-' + i, code: 'print("x"*8192)' })).cell.state, 'done');
  } finally { await first.service.close({ stopSessions: true }); }
  const dir = path.join(projectDir, '.rho/plugins/kernel');
  const saved = await inspect(projectDir, records => records.kernel.read());
  const [name] = await fs.readdir(path.join(dir, 'outputs'));
  const file = path.join(dir, 'outputs', name), bytes = await fs.readFile(file);
  await withWriter(projectDir, async layout => {
    const kernel = layout.store.owner('kernel');
    const changes = kernel.list('notebook').map(({ kind, id, version }) => ({ kind, id, expected: version, body: null }));
    assert.equal((await kernel.commit({ changes })).state, 'committed');
  });
  const again = await open(root);
  try {
    await assert.rejects(again.call('kernel.read'), /without a saved index/);
    await Promise.all(Array.from({ length: 8 }, () => assert.rejects(again.call('kernel.run', request), /without a saved index/)));
    assert.deepEqual(await fs.readFile(file), bytes);
    await again.service.plugins.records.get(again.projectId).kernel.save(saved);
    await fs.unlink(file);
    await assert.rejects(again.call('kernel.run', request), /missing or damaged/);
    const graph = await again.call('project.graph.read');
    assert.match(graph.agentDigest, /Kernel history unavailable/);
    const admin = new RhoClient({ url: again.service.url, token: again.service.adminToken });
    const digest = await admin.call('graph.digest', { projectId: again.projectId });
    assert.match(digest.digest, /Incomplete observation/);
    const { execFileSync } = await import('node:child_process');
    const hook = JSON.parse(execFileSync(process.execPath, [path.resolve('dist/cli.js'), 'graph', 'digest',
      projectDir, '--state-dir', path.join(root, '.service'), '--hook-json'], { encoding: 'utf8' }));
    assert.match(hook.hookSpecificOutput.additionalContext, /Kernel history unavailable/);
    assert.doesNotMatch(hook.hookSpecificOutput.additionalContext, /No prior work/);
    await fs.writeFile(file, bytes);
    assert.equal((await again.call('kernel.read')).cells.length, 32);
    assert.equal((await again.call('kernel.run', request)).cell.cellId, id);
    assert.equal(await fs.readFile(path.join(projectDir, 'counter.txt'), 'utf8'), 'x');
    assert.equal((await again.call('project.graph.read')).observationIssues, undefined);
  } finally { await again.service.close({ stopSessions: true }); }
});

test('a closing owner cannot prevent other owners or the service lease from being released', async t => {
  const root = await project(t);
  const { service } = await open(root);
  const closed = [];
  service.hosts.kernels.set('failed', { close: async () => { throw Error('failed host'); } });
  service.hosts.kernels.set('next', { close: async () => { closed.push('next'); } });
  service.hosts.skillHosts.set('skill', { close: async () => { closed.push('skill'); } });
  await assert.rejects(service.close({ stopSessions: true }), AggregateError);
  assert.deepEqual(closed, ['next', 'skill']);
  const reopened = await open(root);
  await reopened.service.close({ stopSessions: true });
});
