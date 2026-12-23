// Exercise a previous writer and a candidate installation with R and Python.
// Run with no Core override. Each service owns its temporary project.
// node scripts/ci/upgrade-evidence.mjs PREVIOUS_PACKAGE CANDIDATE_PACKAGE [GUARDED_READER]
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [from, to, guardedReader] = process.argv.slice(2);
assert.ok(from && to, 'Pass the previous and candidate installation directories.');
const hash = (data) => createHash('sha256').update(data).digest('hex');
async function load(dir) {
  const read = (name) => import(pathToFileURL(path.resolve(dir, 'dist', name + '.js')));
  const { RhoService } = await read('server');
  const { RhoClient } = await read('client');
  const { runtime } = await read('runtime');
  const { version, name } = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(name, '@rho-workspace/rho');
  const kernel = await import(
    pathToFileURL(path.resolve(dir, 'node_modules/@rho-workspace/plugin-kernel/dist/index.js'))
  );
  return { RhoService, RhoClient, kernel, version, runtime, read };
}
assert.ok(!process.env.RHO_CORE_BINARY, 'Unset RHO_CORE_BINARY to check the selected installations.');
const old = await load(from),
  next = await load(to);
// 0.5.32 can create the input and read the legacy export. Only the
// intervening release can safely exercise refusal on the new layout.
const guard = guardedReader ? await load(guardedReader) : old;
assert.equal(guard.version, '0.5.33', 'Use the released 0.5.33 reader to check format refusal.');
const base = await fs.realpath(
  await fs.mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rho-replay-')),
);
// Older releases reported the declaration from resource.list even after the
// original operation recorded a successful check. They also stored the file
// digest in the ledger without projecting it in the graph response.
const legacyProjection = ['0.5.24', '0.5.25'].includes(old.version);
const root = path.join(base, 'projects'),
  folder = path.join(root, 'case'),
  stateDir = path.join(base, 'state');
const note = '# Project notes\n\n## Analysis\n\n### Key results\n- Count = 1 (`data.csv`).\n';
const text = 'value\n1\n',
  draft = '保留原始数据。\n';
const code = `a <- commandArgs(TRUE)
f <- file.path(a[1],"result.csv")
writeLines(c("value","1"), f)
item <- sprintf('{"path":"result.csv","sha256":"%s","bytes":%d}', unname(tools::sha256sum(f)),as.integer(file.size(f)))
writeLines(sprintf('{"schemaVersion":1,"complete":true,"artifacts":[%s]}', item),file.path(dirname(a[1]),"inventory.json"))
cat(sprintf('RHO_EVIDENCE_V1 {"runtime":{"name":"R","version":"%s","platform":"%s"},"inputs":[],"outputs":[%s]}\\n',as.character(getRversion()),R.version$platform,item))
`;
const operationId = 'retained-CSV';
const action = {
  operationId,
  action: 'r.execute',
  actionVersion: '0.2.0',
  input: {
    script: { kind: 'disk', path: 'analysis.R', digest: hash(code) },
    requirements: [],
    args: [],
    completion: 'inventory.json',
    artifacts: [{ path: 'result.csv', kind: 'file', format: { mimeType: 'text/csv' } }],
  },
};
const run = {
  language: 'python',
  changeId: 'before-upgrade',
  waitMs: 20000,
  code: "with open('one','a') as f: f.write('x')\nprint('x'*8192)",
};

const second = { ...run, changeId: 'after-upgrade', code: "with open('two','a') as f: f.write('y')\nprint('y'*8192)" };
const write = (file, data) => fs.writeFile(path.join(folder, file), data);
let id;
async function visit(install, check) {
  const service = await new install.RhoService({
    root,
    stateDir,
    example: false,
    port: 0,
    keepSessions: false,
    kernel: { outputBatchCells: 2 },
    ...(await install.runtime()),
  }).start();
  try {
    const admin = new install.RhoClient({ url: service.url, token: service.adminToken });
    const p = await admin.call('project.open', { path: 'case' });
    id ??= p.id;
    assert.equal(p.id, id);
    return await check((name, args = {}) => admin.call(name, { projectId: id, ...args }));
  } finally {
    await service.close({ stopSessions: true });
  }
}
let done = false;
try {
  await fs.mkdir(folder, { recursive: true });
  await write('data.csv', text);
  await write('project-notes.md', note);
  await write('analysis.R', code);
  await write('draft.txt', '');
  const before = await visit(old, async (call) => {
    const { cell } = await call('kernel.run', run);
    assert.equal(cell.state, 'done');
    const { checkpoint } = await call('kernel.checkpoint', { language: 'python', changeId: 'before-save' });
    const submit = await call('action.submit', action);
    const end = Date.now() + 45000;
    for (;;) {
      const result = await call('action.observe', { operationId });
      if (result.execution === 'completed') break;
      assert.notEqual(result.execution, 'failed');
      assert.ok(Date.now() < end);
      await delay(50);
    }
    const checked = await call('artifact.check', { operationId });
    assert.equal(checked.integrity.state, 'verified');
    const listing = await call('resource.list', { operationId });
    assert.equal(listing.integrity.state, legacyProjection ? 'declared' : 'verified');
    assert.equal(listing.resources[0].version, hash(text));
    const claim = (await call('project.graph.read')).claims[0];
    assert.equal(claim.stale, false);
    if (!legacyProjection) assert.equal(claim.fileVersions[0].boundSha256, hash(text));
    const doc = await call('document.open', { path: 'draft.txt' });
    const dirty = await call('document.edit', {
      documentId: doc.id,
      expectedVersion: doc.version,
      expectedRevision: doc.revision,
      undoGroup: 'first',
      changeId: 'first',
      edits: [{ from: 0, to: 0, insert: draft }],
    });
    assert.equal(dirty.dirty, true);
    return { cell, dirty, claim, request: submit.core.requestId, checkpoint };
  });
  const index = path.join(folder, '.rho/plugins/kernel/state.json');
  const legacy = await fs.readFile(index);
  const cold = await next.kernel.readKernelHistory(folder);
  assert.equal(cold.cells[0].cellId, before.cell.cellId);
  assert.equal(cold.cells[0].sessionId, before.cell.sessionId);
  assert.deepEqual(cold.cells[0].outputs, before.cell.outputs);
  assert.ok(cold.checkpoints.some((c) => c.checkpointId === before.checkpoint.checkpointId));
  const readClaim = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.resolve(to, 'dist/cli.js'),
          'graph',
          'read',
          folder,
          '--state-dir',
          stateDir,
          '--read-only',
          '--mode',
          'support',
          '--claim',
          before.claim.id,
          '--json',
        ],
        { encoding: 'utf8', timeout: 30000 },
      ),
    ).claim;
  const originalClaim = readClaim();
  assert.equal(originalClaim.id, before.claim.id);
  assert.equal(originalClaim.fileVersions[0].boundSha256, hash(text));
  const { auditArtifacts } = await next.read('artifact-audit');
  const report = await auditArtifacts(folder, id);
  assert.deepEqual(report.consistent, [before.request]);
  assert.deepEqual(await fs.readFile(index), legacy);
  const needsBinding = legacyProjection || old.version === '0.5.32';
  assert.deepEqual((await auditArtifacts(folder, id, true)).repaired, needsBinding ? [before.request] : []);
  assert.deepEqual((await auditArtifacts(folder, id, true)).repaired, []);
  const migrate = action => JSON.parse(execFileSync(process.execPath,
    [path.resolve(to, 'dist/cli.js'), 'storage', action, folder], { encoding: 'utf8' }));
  const plan = migrate('plan');
  assert.ok(plan.files.length > 0);
  assert.equal(migrate('upgrade').retained, plan.files.length);
  assert.equal(migrate('rollback').state, 'rolled-back');
  for (const row of plan.files) assert.equal(hash(await fs.readFile(path.join(folder, '.rho', row.name))), row.sha256);
  assert.deepEqual(await fs.readFile(index), legacy);
  await write('data.csv', 'value\n2\n');
  async function check(call, legacy = false) {
    const listed = await call('resource.list', { operationId });
    assert.equal(listed.integrity.state, legacy ? 'declared' : 'verified');
    assert.equal(listed.resources[0].version, hash(text));
    const result = await call('action.submit', action);
    assert.equal(result.core.requestId, before.request);
    const claim = (await call('project.graph.read')).claims[0];
    assert.equal(claim.id, before.claim.id);
    assert.ok(claim.stale);
    if (!legacy) assert.equal(claim.fileVersions[0].boundSha256, hash(text));
    const read = await call('document.open', { path: 'draft.txt' });
    assert.equal(read.content, draft);
    assert.equal(read.dirty, true);
    assert.equal(read.id, before.dirty.id);
    const history = await call('kernel.read');
    assert.ok(history.checkpoints.some((c) => c.checkpointId === before.checkpoint.checkpointId));
    const { cell } = await call('kernel.run', run);
    assert.equal(cell.cellId, before.cell.cellId);
    assert.deepEqual(cell.outputs, before.cell.outputs);
    return read;
  }
  const newer = await visit(next, async (call) => {
    await check(call);
    return (await call('kernel.run', second)).cell;
  });
  assert.equal(newer.state, 'done');
  const storage = (...args) => JSON.parse(execFileSync(process.execPath,
    [path.resolve(to, 'dist/cli.js'), 'storage', args[0], folder, ...args.slice(1)], { encoding: 'utf8' }));
  assert.equal(storage('check').format, 4);
  assert.deepEqual(await fs.readFile(path.join(folder, '.rho/db/original/plugins/kernel/state.json')), legacy);
  const audit = await auditArtifacts(folder, id);
  assert.deepEqual(audit.consistent, [before.request]);
  const beforeRefusal = storage('check');
  await assert.rejects(visit(guard, () => assert.fail('old service opened format 4')), /Upgrade Rho/i);
  assert.throws(() => execFileSync(process.execPath, [path.resolve(guardedReader ?? from, 'dist/cli.js'),
    'graph', 'read', folder, '--state-dir', stateDir, '--json'], { stdio: 'pipe' }), /Upgrade Rho/i);
  assert.deepEqual(storage('check'), beforeRefusal);
  assert.throws(() => execFileSync(process.execPath, [path.resolve(to, 'dist/cli.js'),
    'storage', 'rollback', folder], { stdio: 'pipe' }), /export/i);
  const exported = path.join(base, 'legacy');
  assert.equal(storage('export', '--to', exported).path, exported);
  const full = await next.kernel.exportInlineKernelState(exported);
  assert.deepEqual(full.cells.map(c => c.cellId), [before.cell.cellId, newer.cellId]);
  // Reuse the original path and caller identities on this disposable copy.
  const backup = path.join(base, 'sqlite');
  await fs.cp(stateDir, path.join(base, 'sqlite-state'), { recursive: true });
  await fs.rename(folder, backup);
  await fs.rename(exported, folder);
  assert.deepEqual(await fs.readFile(path.join(backup, '.rho/db/original/plugins/kernel/state.json')), legacy);
  await visit(old, async (call) => {
    const read = await check(call, legacyProjection);
    const { cell } = await call('kernel.run', second);
    assert.equal(cell.cellId, newer.cellId);
    assert.deepEqual(cell.outputs, newer.outputs);
    const undone = await call('document.undoOwn', {
      documentId: read.id,
      expectedVersion: read.version,
      expectedRevision: read.revision,
      changeId: 'undo-first',
    });
    assert.equal(undone.content, '');
  });
  const rolledBack = readClaim();
  assert.ok(rolledBack.stale);
  assert.equal(rolledBack.fileVersions[0].boundSha256, hash(text));
  assert.equal(rolledBack.fileVersions[0].currentSha256, hash('value\n2\n'));
  for (const [file, once] of [
    ['one', 'x'],
    ['two', 'y'],
  ])
    assert.equal(await fs.readFile(path.join(folder, file), 'utf8'), once);
  const exitResults = {};
  // The old writer's first running snapshot can follow execution. Test the
  // actual file replacement boundaries without presuming old dispatch order.
  const { BrowserClient } = await next.read('browser');
  for (const [phase, expected] of [
    ['before-dispatch', 'not-run'],
    ['dispatch-intent', 'unknown'],
    ['before-result', 'done'],
    ['after-reply', 'done'],
  ]) {
    const crash = path.join(base, 'p' + Object.keys(exitResults).length);
    const project = path.join(crash, 'case');
    await fs.mkdir(project, { recursive: true });
    const code = "with open('counter.txt','x') as f: f.write('x')\nimport time\ntime.sleep(0.25)\nprint('kept')";
    const child = fork(
      new URL('../../test/fixtures/kernel-exit.mjs', import.meta.url),
      [crash, phase, code, from, legacyProjection ? 'early-reply' : 'durable'],
      {
        timeout: 45000,
      },
    );
    let reply;
    child.once('message', (m) => {
      reply = m;
    });
    const [exit] = await once(child, 'exit');
    const stored = path.join(project, '.rho/plugins/kernel/state.json');
    const savedIndex = await fs.readFile(stored);
    const cold = await next.kernel.readKernelHistory(project);
    const service = await new next.RhoService({
      root: crash,
      stateDir: path.join(crash, '.service'),
      port: 0,
      keepSessions: true,
      ephemeralState: false,
      example: false,
      python: process.env.RHO_PYTHON,
      ...(await next.runtime()),
    }).start();
    try {
      const admin = new next.RhoClient({ url: service.url, token: service.adminToken });
      const { id } = await admin.call('project.open', { path: 'case' });
      assert.equal(exit, 42, phase);
      const original = cold.cells.find((c) => c.changeId === 'once');
      const client = new BrowserClient({ url: service.url });
      const run = (changeId, code) =>
        client.call('kernel.run', { projectId: id, language: 'python', waitMs: 15000, changeId, code });
      if (legacyProjection) {
        const expectRefusal = (error) => error.error?.kind === 'unavailable' && /older Notebook/.test(error.message);
        const observed = await client.call('kernel.read', { projectId: id });
        assert.match(observed.sessions[0].problem, /older Notebook/);
        assert.ok(observed.cells.some((c) => c.changeId === 'warm'));
        if (original) assert.equal(original.state, 'unknown');
        if (phase === 'after-reply') {
          assert.ok(reply?.id && reply.session === observed.sessions[0].sessionId);
          assert.equal(original, undefined, 'old service replied with no committed request');
        }
        await Promise.all(Array.from({ length: 8 }, () => assert.rejects(run('once', code), expectRefusal)));
        await assert.rejects(run('new', 'print(v + 1)'), expectRefusal);
        assert.deepEqual(await fs.readFile(path.join(project, '.rho/db/original/plugins/kernel/state.json')), savedIndex);
        assert.equal(await fs.readFile(path.join(project, 'counter.txt'), 'utf8'), 'x');
        exitResults[phase] = { blocked: true, recorded: !!original, clientReply: !!reply };
        continue;
      }
      assert.ok(original, phase);
      if (phase === 'after-reply') assert.deepEqual(reply, { id: original.cellId, session: original.sessionId });
      const results = await Promise.all(Array.from({ length: 8 }, () => run('once', code)));
      for (const { cell } of results) {
        assert.equal(cell.cellId, original.cellId, phase);
        assert.equal(cell.state, expected, phase);
        if (expected === 'done') assert.equal(cell.outputs.map((o) => o.text).join(''), 'kept\n');
      }
      const { cell, session } = await run('new', 'print(v + 1)');
      assert.equal(cell.sessionId, original.sessionId);
      assert.equal(session.pid, cold.sessions.find((s) => s.sessionId === original.sessionId).pid);
      assert.equal(cell.state, 'done');
      assert.equal(cell.outputs[0].text, '2\n');
      const count = await fs.readFile(path.join(project, 'counter.txt'), 'utf8').catch((e) => {
        if (e.code === 'ENOENT') return '';
        throw e;
      });
      assert.equal(count, expected === 'done' ? 'x' : '');
      exitResults[phase] = results[0].cell.state;
    } finally {
      await service.close({ stopSessions: true });
      if (legacyProjection) {
        // Only the disposable original owner can stop this test interpreter.
        // Preserve its index before shutdown, even if any assertion failed.
        await fs.copyFile(path.join(project, '.rho/db/original/plugins/kernel/state.json'), path.join(crash, 'before-cleanup.json'));
        const originalOwner = new old.kernel.KernelHost(project, { keepSessions: true });
        try {
          await originalOwner.reattach();
        } finally {
          await originalOwner.close({ detach: false });
        }
      }
    }
  }
  done = true;
  console.log(
    JSON.stringify({
      from: old.version,
      guardedReader: guard.version,
      to: next.version,
      exitResults,
      verifiedCSV: true,
      firstBindingStale: true,
      draftAndUndo: true,
      checkpoint: true,
      guardedReaderRefusedSQLite: true,
      unchangedRollback: true,
      inlineRollback: true,
      originalAndNewCellsOnce: true,
    }),
  );
} finally {
  if (done) await fs.rm(base, { recursive: true, force: true, maxRetries: 5 });
  else console.error('Preserved isolated failure at ' + base);
}
