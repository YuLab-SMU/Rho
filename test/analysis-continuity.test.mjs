import { inspect } from './support/records.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readKernelSnapshotCold } from '@rho-workspace/plugin-kernel';
import { CheckedClient } from './checked-client.mjs';
import { RhoService } from '../dist/server.js';
import { WorkLayersService } from '../dist/graph/service.js';
import { parseScriptAstLineage } from '../dist/graph/ast-lineage.js';
import { profileTabularFile } from '../dist/graph/table-profile.js';

async function project(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-analysis-')));
  const graph = new WorkLayersService({ nativeSources: { claudeDir: path.join(root, 'no-c'), codexDir: path.join(root, 'no-x') } });
  t.after(async () => {
    graph.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { graph, p: { id: 'analysis', root, name: 'Analysis' } };
}

test('a remote-only busy kernel survives restart, blocks restore and keeps remote file observations separate', {
  skip: process.platform === 'win32' && 'uses a POSIX test transport',
}, async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-busy-')));
  const root = path.join(base, 'projects'), ssh = path.join(base, 'ssh');
  await fs.mkdir(root);
  await fs.mkdir(path.join(base, 'remote/work'), { recursive: true });
  await fs.writeFile(ssh, [
    '#!/bin/sh',
    'while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done',
    '[ "$#" -ge 3 ] || exit 2',
    'shift 2',
    'export HOME="$(dirname "$0")/remote"',
    'echo x >> "$HOME/calls"',
    'exec /bin/sh -c "$*"',
  ].join('\n') + '\n', { mode: 0o755 });
  const calls = () => fs.readFile(path.join(base, 'remote/calls'), 'utf8');
  const start = (keepSessions = true) => new RhoService({ root, ssh, stateDir: path.join(base, 'state'), keepSessions,
    coreBinary: '/missing', example: false, kernel: { idleDetachMs: 45000 } }).start();
  let service = await start();
  const connect = () => new CheckedClient({ url: service.url, token: service.adminToken });
  let client = connect();
  try {
    const p = await client.call('project.create', { name: 'Remote' });
    const call = (name, input = {}) => client.call(name, { projectId: p.id, ...input });
    const run = (changeId, code, waitMs = 20000) => call('kernel.run', { changeId, language: 'python', code, waitMs });
    await fs.writeFile(path.join(p.root, 'report.csv'), 'id,n\nL,1\n');
    await call('document.open', { path: 'report.csv' });
    await call('workspace.export', { destination: 'exports/start', format: 3 });
    await call('kernel.place.set', { place: { placeId: 'hpc', label: 'Test', destination: 'test', folder: '~/work' }, use: { python: 'hpc' } });
    const first = await run('first', 'x=42\nwith open("report.csv","w") as f: f.write("id,n\\nR,3\\n")');
    assert.equal(first.cell.placeId, 'hpc');
    assert.equal((await run('busy', 'import time; time.sleep(4); x=75', 50)).cell.state, 'running');
    await service.close();
    const count = await calls();
    const snapshot = await inspect(p.root, layout => readKernelSnapshotCold(p.root, undefined, undefined, layout.notebookRecords));
    assert.match(snapshot.sessions[0].problem, /unverified/);
    assert.equal(await calls(), count);
    service = await start();
    client = connect();
    const reconnected = await calls();
    assert.equal((await call('kernel.read')).sessions[0].sessionId, first.session.sessionId);
    assert.equal(await calls(), reconnected);
    await assert.rejects(call('workspace.restore', { source: 'exports/start' }),
      e => e.error?.details?.reason === 'executing_runtime_active');
    const next = await run('next', 'print(x+1)');
    assert.equal(next.session.pid, first.session.pid);
    assert.equal(next.session.sessionId, first.session.sessionId);
    assert.equal(next.cell.outputs.map(o => o.text).join('').trim(), '76');
    const support = await call('graph.read', { mode: 'support', path: 'report.csv' });
    assert.deepEqual(support.supportingFiles[0].makers, []);
    assert.deepEqual(support.supportingFiles[0].readers, []);
    await service.close();
    service = await start(false);
    client = connect();
    try {
      await assert.rejects(call('workspace.restore', { source: 'exports/start', stopLiveRuntimes: true, interruptExecutingRuntimes: true }),
        e => e.error?.details?.reason === 'remote_runtime_unverified');
      assert.equal(await calls(), reconnected, 'restore did not start the remote transport');
    } finally {
      await service.close();
      service = await start();
    }
    assert.equal(await fs.readFile(path.join(p.root, 'report.csv'), 'utf8'), 'id,n\nL,1\n');
  } finally {
    await service.close({ stopSessions: true });
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('a warm graph notices replacement, missing evidence and a newly exceeded directory limit', async t => {
  const { graph, p } = await project(t);
  const sync = () => graph.projection(p);
  const csv = path.join(p.root, 'result.csv');
  const time = new Date('2026-01-01T00:00:00Z');
  await fs.writeFile(csv, 'id,n\nA,10\n');
  await fs.utimes(csv, time, time);
  await fs.writeFile(path.join(p.root, 'project-notes.md'), '# Notes\n\n## Result\n<!-- rho:session c-s1 -->\n\n### Key results\n- Finding: Score is 10 in [result.csv](result.csv).\n');
  assert.equal((await sync()).claims[0].stale, false);
  await fs.writeFile(csv + '.next', 'id,n\nA,90\n');
  await fs.utimes(csv + '.next', time, time);
  await fs.rename(csv + '.next', csv);
  assert.equal((await sync()).claims[0].stale, true);
  await fs.unlink(csv);
  assert.equal((await sync()).claims[0].staleFiles[0].reason, 'unverified');
  const wide = path.join(p.root, 'wide');
  const { default: fsp } = await import('node:fs/promises');
  const lstat = fsp.lstat, beforeCreate = await lstat(p.root);
  await fs.mkdir(wide);
  await Promise.all(Array.from({ length: 250 }, (_, i) => fs.writeFile(path.join(wide, i + '.txt'), '')));
  // Directory entries can change within one filesystem timestamp tick.
  // Freeze the root before mkdir and the new folder at the file limit.
  // Keep real file stats and directory identities throughout.
  const clocks = new Map([[p.root, beforeCreate], [wide, await lstat(wide)]]);
  t.mock.method(fsp, 'lstat', (file, ...args) =>
    !args.length && clocks.has(file) ? Promise.resolve(clocks.get(file)) : lstat(file, ...args));
  const full = await sync();
  assert.equal(full.files.filter(f => f.path.startsWith('wide/')).length, 250);
  assert.ok(!full.filesTruncated);
  await fs.writeFile(path.join(wide, 'z.txt'), '');
  const partial = await sync();
  assert.equal(partial.filesTruncated, true);
  assert.deepEqual(partial.truncatedDirs, ['wide']);
  assert.deepEqual(partial.truncationDetails, [{ path: 'wide', reason: 'directory', limit: 250 }]);
  await fs.writeFile(path.join(wide, 'z.py'), 'print(1)');
  assert.ok((await sync()).files.some(f => f.path === 'wide/z.py'));
  await fs.unlink(path.join(wide, 'z.txt'));
  await fs.unlink(path.join(wide, 'z.py'));
  assert.ok(!(await sync()).filesTruncated);
});

test('static paths respect function scope, Unicode, read-write mode and serializer argument order', async t => {
  const { p } = await project(t);
  const py = await parseScriptAstLineage('p="样本 raw.csv"\ndef f():\n    p="other.csv"\nd=pd.read_csv(p)\nnp.save("out.npy",d)\ntorch.save(d,"result.pt")\nwith open("input.tsv","r+") as h:\n    h.write("payload.txt")', 'python', p);
  assert.deepEqual(py.staticReads, ['样本 raw.csv', 'input.tsv']);
  assert.deepEqual(py.staticWrites, ['out.npy', 'result.pt', 'input.tsv']);
  const r = await parseScriptAstLineage('p <- "真实.csv"\nf <- function(){p <- "other.csv"}\nread.csv(p) |> write.csv("out.csv")', 'r', p);
  assert.deepEqual(r.staticReads, ['真实.csv']);
  assert.deepEqual(r.staticWrites, ['out.csv']);
});

test('quoted newlines count once and unrelated IDs do not establish a subset', async t => {
  const { graph, p } = await project(t);
  const file = path.join(p.root, 'records.csv');
  await fs.writeFile(file, 'id,note\nA,"line one\nline two"\nB,end\n');
  const profile = await profileTabularFile(file, 'records.csv');
  assert.deepEqual([profile.rowCount, profile.distinctKeys, profile.exact], [2, 2, true]);
  await fs.writeFile(path.join(p.root, 'raw.csv'), 'id,n\n' + Array.from({ length: 20 }, (_, i) => 'S' + i + ',' + i + '\n').join(''));
  await fs.writeFile(path.join(p.root, 'write.py'), 'd=pd.read_csv("raw.csv")\nd.to_csv("records.csv")');
  const support = await graph.read(p, { mode: 'support', path: 'records.csv' });
  assert.deepEqual(support.subsetWarnings ?? [], []);
});

test('streaming text changes without a new step and the default digest matches the projection', async t => {
  const { graph, p } = await project(t);
  const at = new Date().toISOString();
  for (const text of ['Preliminary', 'Final count is 42']) {
    const { projection } = await graph.syncProject(p, { readConversations: async () => [{
      id: 'c-test', title: 'Test', agent: 'mock', principal: 'agent:test', sessionId: null, trashed: false,
      turns: [{ id: 't1', text: 'Count', state: 'running', startedAt: at, sentAt: at, endedAt: null,
        steps: [{ kind: 'text', id: 's1', text, at }] }],
    }] });
    assert.equal(projection.turns[0].turn.steps[0].text, text);
  }
  const ports = { readOpenNotes: async () => Array.from({ length: 8 }, (_, i) => ({
    annotationId: 'note-' + i, anchorSummary: 'sample.csv row', version: 1, preview: 'Check the sample count. '.repeat(14),
    unread: true, handedOff: true, anchorKind: 'table', path: 'sample.csv',
  })) };
  const view = await graph.projection(p, ports);
  const digest = await graph.digest(p, 350, ports);
  assert.equal(view.revision, digest.revision);
  assert.equal(view.agentDigest, digest.digest);
});
