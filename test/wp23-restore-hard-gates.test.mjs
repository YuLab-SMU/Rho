import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { RhoService } from '../dist/server.js';
import { Workspace } from '../dist/workspace.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';

test('WP23-1: Phase 0 corrupt archive rejects BEFORE touching or killing a live Notebook kernel', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp23-phase0-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', example: false }).start();
  t.after(async () => {
    if (service.server.listening) await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const proj = await admin.call('project.create', { name: 'phase0-guard' });
  await fs.writeFile(path.join(proj.root, 'script.py'), 'x = 1\n', 'utf8');
  await admin.call('document.open', { projectId: proj.id, path: 'script.py' });
  await admin.call('workspace.export', { projectId: proj.id, destination: 'exports/v1', format: 3 });

  // Corrupt the exported workspace.json so Phase 0 SHA-256 verification fails.
  await fs.appendFile(path.join(proj.root, 'exports/v1/workspace.json'), ' ', 'utf8');

  let seeded;
  try {
    seeded = await admin.call('kernel.run', {
      projectId: proj.id,
      language: 'python',
      code: 'survivor_val = 42\nprint(survivor_val)',
      changeId: 'wp23-p0-seed',
      waitMs: 15000,
    });
    if (seeded.cell?.state !== 'done') throw new Error('python kernel unavailable');
  } catch {
    t.skip('Python kernel unavailable in this test environment');
    return;
  }
  const pidBefore = seeded.session.pid;

  // Even with stopLiveRuntimes: true, Phase 0 MUST reject on corrupt digest WITHOUT stopping the live kernel!
  await assert.rejects(
    () => admin.call('workspace.restore', { projectId: proj.id, source: 'exports/v1', stopLiveRuntimes: true }),
    e => (e.error?.kind ?? e.kind) === 'condition',
  );

  const check = await admin.call('kernel.run', {
    projectId: proj.id,
    language: 'python',
    code: 'print(survivor_val)',
    changeId: 'wp23-p0-check',
    waitMs: 15000,
  });
  assert.equal(check.session.pid, pidBefore, 'corrupt archive must not kill live kernel before Phase 0 passes');
  assert.match(check.cell.outputs[0]?.text ?? '', /42/);
});

test('WP23-2: Gate G1 hard-blocks restore on surviving orphan Agent PID or pending Core operation (non-overridable)', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp23-g1-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', example: false }).start();
  const orphan = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  t.after(async () => {
    try { orphan.kill('SIGKILL'); } catch {}
    if (service.server.listening) await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const src = await admin.call('project.create', { name: 'g1-src' });
  await fs.writeFile(path.join(src.root, 'notes.md'), '# G1\n', 'utf8');
  await admin.call('document.open', { projectId: src.id, path: 'notes.md' });
  await admin.call('workspace.export', { projectId: src.id, destination: 'exports/v1', format: 3 });

  const dst = await admin.call('project.create', { name: 'g1-dst' });
  await fs.cp(path.join(src.root, 'exports/v1'), path.join(dst.root, 'exports/v1'), { recursive: true });

  // Inject a surviving orphan Agent process record on dst.
  const convDir = path.join(dst.root, '.rho/rho/conversations');
  await fs.mkdir(convDir, { recursive: true });
  const nowIso = new Date().toISOString();
  const convId = 'c-1122334455667788';
  await fs.writeFile(path.join(convDir, `${convId}.json`), JSON.stringify({
    format: 1, id: convId, version: 1, client: 'claude-code', backend: 'claude-acp', title: 'Orphan',
    createdAt: nowIso, updatedAt: nowIso,
    turns: [{ id: 't1', changeId: 'ch1', requestDigest: '0'.repeat(64), by: 'browser:local', text: 'Run', sentAt: nowIso, startedAt: nowIso, endedAt: null, state: 'unknown', pid: orphan.pid, steps: [] }],
  }));
  await fs.writeFile(path.join(convDir, 'index.json'), JSON.stringify({
    format: 1,
    conversations: [{ conversationId: convId, client: 'claude-code', backend: 'claude-acp', title: 'Orphan', createdAt: nowIso, updatedAt: nowIso, state: 'unknown', turns: 1 }],
  }));

  // G1 MUST refuse even when ALL override flags are set.
  await assert.rejects(
    () => admin.call('workspace.restore', {
      projectId: dst.id,
      source: 'exports/v1',
      stopLiveRuntimes: true,
      interruptExecutingRuntimes: true,
      allowRecentDiskWrites: true,
      dirtyDocumentsPolicy: 'stash-and-reset',
    }),
    e => {
      const err = e.error ?? e;
      assert.equal(err.kind, 'conflict');
      assert.equal(err.details?.reason, 'external_session_active');
      assert.equal(err.details?.overridable, false);
      assert.equal(err.details?.blockers?.orphanAgents?.[0]?.pid, orphan.pid);
      return true;
    },
  );

  // Kill the orphan, then inject an unsettled Core managed operation on disk.
  orphan.kill('SIGKILL');
  await new Promise(resolve => orphan.once('exit', resolve));
  const opsDir = path.join(dst.root, '.rho/rho/operations');
  await fs.mkdir(opsDir, { recursive: true });
  await fs.writeFile(path.join(opsDir, `${'a'.repeat(64)}.json`), JSON.stringify({
    operationId: 'op-pending-1',
    projectId: dst.id,
    action: 'r.execute',
    delivery: 'sending',
    execution: 'active',
    acceptedAt: nowIso,
    native: { terminal: false },
  }));

  await assert.rejects(
    () => admin.call('workspace.restore', { projectId: dst.id, source: 'exports/v1', stopLiveRuntimes: true }),
    e => (e.error?.details?.reason === 'external_session_active' && e.error?.details?.blockers?.managedOperations?.[0]?.operationId === 'op-pending-1'),
  );
});

test('WP23-3: Gate G2 blocks on recent external Agent write & Gate G3 stashes dirty buffers non-destructively (including direct Workspace.restore)', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp23-g2g3-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', example: false }).start();
  t.after(async () => {
    if (service.server.listening) await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const src = await admin.call('project.create', { name: 'g3-src' });
  await fs.writeFile(path.join(src.root, 'analysis.R'), 'baseline <- 1\n', 'utf8');
  await admin.call('document.open', { projectId: src.id, path: 'analysis.R' });
  await admin.call('workspace.export', { projectId: src.id, destination: 'exports/v1', format: 3 });

  const dst = await admin.call('project.create', { name: 'g3-dst' });
  await fs.cp(path.join(src.root, 'exports/v1'), path.join(dst.root, 'exports/v1'), { recursive: true });
  await fs.writeFile(path.join(dst.root, 'analysis.R'), 'baseline <- 1\n', 'utf8');

  // External Agent edits analysis.R via MCP grant -> triggers BOTH G2 (recent external write) and G3 (dirty buffer).
  const grant = await admin.call('session.grant', { projectId: dst.id, externalSessionId: 'ext-writer' });
  const conn = JSON.parse(await fs.readFile(grant.connectionFile, 'utf8'));
  const extAgent = new RhoClient({ url: conn.url, token: conn.token });
  const doc = await extAgent.call('document.open', { projectId: dst.id, path: 'analysis.R' });
  await extAgent.call('document.edit', {
    projectId: dst.id,
    documentId: doc.id,
    expectedVersion: doc.version,
    undoGroup: 'agent-wip',
    edits: [{ from: doc.content.length, to: doc.content.length, insert: '# unsaved work in progress\n' }],
  });

  // 1. G2 fires first while external Agent wrote within quiescent window.
  await assert.rejects(
    () => admin.call('workspace.restore', { projectId: dst.id, source: 'exports/v1' }),
    e => e.error?.kind === 'conflict' && e.error?.details?.reason === 'recent_external_write',
  );

  // 2. Even with allowRecentDiskWrites: true (or quiescentWindowMs: 0), G3 blocks on the unsaved dirty buffer!
  await assert.rejects(
    () => admin.call('workspace.restore', { projectId: dst.id, source: 'exports/v1', allowRecentDiskWrites: true }),
    e => e.error?.kind === 'conflict' && e.error?.details?.reason === 'dirty_documents_present' && e.error?.details?.dirtyDocuments?.[0]?.path === 'analysis.R',
  );

  // 3. Direct programmatic Workspace.restore() ALSO enforces the dirty-buffer hard gate!
  const directWs = new Workspace(dst, service.plugins.project(dst.root, dst.id));
  await assert.rejects(
    () => directWs.restore('exports/v1', 'operator'),
    e => (e.error?.details?.reason ?? e.details?.reason) === 'dirty_documents_present',
  );

  // 4. Passing dirtyDocumentsPolicy: 'stash-and-reset' preserves the unsaved draft under .rho/rho/pre-restore/ and cleanly restores!
  const runtime = () => service.runtimes.get(service.state.projects.find(p => p.id === dst.id));
  const beforeRestore = runtime();
  const restored = await admin.call('workspace.restore', {
    projectId: dst.id,
    source: 'exports/v1',
    allowRecentDiskWrites: true,
    dirtyDocumentsPolicy: 'stash-and-reset',
  });
  assert.equal(restored.phaseOrder, 'two-phase-aligned');
  assert.notEqual(runtime(), beforeRestore);
  assert.equal(restored.stashedDocuments, 1);
  assert.ok(restored.preRestoreBackup?.startsWith('.rho/rho/pre-restore/'));
  assert.equal(restored.documents[0].state, 'available');

  // Verify stashed draft content is preserved intact on disk.
  const stashedDoc = JSON.parse(await fs.readFile(path.join(dst.root, restored.preRestoreBackup, 'documents', `${doc.id}.json`), 'utf8'));
  assert.match(stashedDoc.content, /# unsaved work in progress/);

  // Verify active buffer matches restored archive baseline.
  const currentDoc = await admin.call('document.read', { projectId: dst.id, documentId: doc.id });
  assert.equal(currentDoc.content, 'baseline <- 1\n');
});

test('WP23-4: Gate G4 distinguishes executing Notebook kernel from idle kernel & quarantines pre-restore autoRestore checkpoints', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp23-g4g5-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', example: false }).start();
  t.after(async () => {
    if (service.server.listening) await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const proj = await admin.call('project.create', { name: 'g4-kernel' });
  await fs.writeFile(path.join(proj.root, 'project-notes.md'), '# Notes\nV1\n', 'utf8');
  await admin.call('document.open', { projectId: proj.id, path: 'project-notes.md' });
  await admin.call('workspace.export', { projectId: proj.id, destination: 'exports/v1', format: 3 });

  // Seed an idle variable and save a pre-restore checkpoint, then launch a long-running executing cell.
  try {
    const seed = await admin.call('kernel.run', {
      projectId: proj.id,
      language: 'python',
      code: 'stale_pre_restore_var = 777\nprint(stale_pre_restore_var)',
      changeId: 'wp23-g4-seed',
      waitMs: 15000,
    });
    if (seed.cell?.state !== 'done') throw new Error('python kernel unavailable');
  } catch {
    t.skip('Python kernel unavailable in this test environment');
    return;
  }

  await admin.call('kernel.checkpoint', {
    projectId: proj.id,
    language: 'python',
    purpose: 'Pre-restore stage checkpoint',
    changeId: 'wp23-g4-cp',
  });

  // Launch an actively executing cell (returns while still running because waitMs is short).
  const running = await admin.call('kernel.run', {
    projectId: proj.id,
    language: 'python',
    code: 'import time\ntime.sleep(20)\nprint("finished")',
    changeId: 'wp23-g4-sleep',
    waitMs: 250,
  });
  assert.equal(running.cell.state, 'running', 'cell must be actively executing');

  // 1. stopLiveRuntimes: true ALONE MUST FAIL CLOSED while a cell is actively executing (G4)!
  await assert.rejects(
    () => admin.call('workspace.restore', {
      projectId: proj.id,
      source: 'exports/v1',
      stopLiveRuntimes: true,
    }),
    e => {
      const err = e.error ?? e;
      assert.equal(err.kind, 'conflict');
      assert.equal(err.details?.reason, 'executing_runtime_active');
      assert.equal(err.details?.action, 'interruptExecutingRuntimes');
      return true;
    },
  );

  // 2. Retrying with BOTH stopLiveRuntimes: true and interruptExecutingRuntimes: true interrupts, stops,
  // quarantines pre-restore checkpoints, and completes restore with ZERO stale autoRestore checkpoints!
  const restored = await admin.call('workspace.restore', {
    projectId: proj.id,
    source: 'exports/v1',
    stopLiveRuntimes: true,
    interruptExecutingRuntimes: true,
  });
  assert.equal(restored.phaseOrder, 'two-phase-aligned');
  assert.ok((restored.clearedCheckpoints ?? 0) >= 1, 'stale pre-restore checkpoint slot must be quarantined and cleared');
  assert.ok(restored.preRestoreBackup?.startsWith('.rho/rho/pre-restore/'));

  const kAfter = await admin.call('kernel.read', { projectId: proj.id, limit: 10 });
  assert.equal((kAfter.sessions ?? []).filter(s => s.state !== 'ended').length, 0, 'zero live kernels remain after restore');
  assert.equal((kAfter.checkpoints ?? []).filter(c => c.autoRestore).length, 0, 'zero pre-restore autoRestore checkpoints remain to cause split-brain');
});
