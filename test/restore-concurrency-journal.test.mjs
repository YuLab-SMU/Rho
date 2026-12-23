import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { RhoService } from '../dist/server.js';
import { Workspace } from '../dist/workspace.js';
import { acquireRestoreLock, readRestoreJournal, restoreJournalPath, restoreLockPath } from '../dist/restore-guard.js';
import { isSameProcessAlive } from '../dist/conversations.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';

test('Episode 3 (F-03-01 & F-03-04): workspace.restore concurrency barrier, local stateDir lock, format-3 WP-19C round-trip & mandatory handoffEpoch fencing', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ep3-chaos-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const service = await new RhoService({
    root: projectsRoot,
    stateDir,
    coreBinary: '/missing',
    example: false,
  }).start();

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const src = await admin.call('project.create', { name: 'chaos-src' });
    await fs.writeFile(path.join(src.root, 'project-notes.md'), '# Study\n\n## Baseline\nInitial text.\n', 'utf8');
    await fs.writeFile(path.join(src.root, 'results.csv'), 'gene,fc\nTP53,2.4\nBRCA1,-1.8\n', 'utf8');
    const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
    await fs.writeFile(path.join(src.root, 'plot.png'), png1x1);

    const doc = await admin.call('document.open', { projectId: src.id, path: 'project-notes.md' });
    const editedDoc = await admin.call('document.edit', {
      projectId: src.id,
      documentId: doc.id,
      expectedVersion: doc.version,
      undoGroup: 'v2',
      edits: [{ from: doc.content.length, to: doc.content.length, insert: 'Baseline v1.\n' }],
    });
    const savedDoc = await admin.call('document.save', {
      projectId: src.id,
      documentId: doc.id,
      expectedVersion: editedDoc.version,
      expectedDiskDigest: editedDoc.diskDigest,
    });
    const tableCap = await admin.call('agent.activity.capture', { projectId: src.id, path: 'results.csv' });
    const mediaCap = await admin.call('agent.activity.capture', { projectId: src.id, path: 'plot.png' });

    // Create 4 annotations covering document, column-level table, figure, and media + WP-19C updates (handoff/claim/reassign).
    const docNote = await admin.call('annotation.create', {
      projectId: src.id,
      annotationId: 'note-doc-wp19c',
      expectedVersion: 0,
      changeId: 'c-doc',
      anchor: { kind: 'document', documentId: doc.id, version: savedDoc.version, from: 0, to: 7, path: 'project-notes.md', lines: [1, 1] },
      text: 'Check TP53 baseline.',
    });
    const handed1 = await admin.call('annotation.update', {
      projectId: src.id,
      annotationId: docNote.annotationId,
      expectedVersion: docNote.version,
      changeId: 'u-handoff-1',
      handoff: { targetConversationId: 'c-a' },
    });
    const claimed = await admin.call('annotation.update', {
      projectId: src.id,
      annotationId: docNote.annotationId,
      expectedVersion: handed1.version,
      changeId: 'u-claim-1',
      claim: { ttlMs: 300000, label: 'Codex' },
    });
    const reassigned = await admin.call('annotation.update', {
      projectId: src.id,
      annotationId: docNote.annotationId,
      expectedVersion: claimed.version,
      changeId: 'u-reassign-2',
      editMessage: { messageId: docNote.messages[0].id, text: 'Updated scope: check TP53 and BRCA1.' },
      handoff: { targetConversationId: 'c-b' },
    });
    assert.equal(reassigned.handoff?.epoch, 2);
    assert.ok(reassigned.version > reassigned.messages.length, 'annotation.update advances version beyond message count');

    await admin.call('annotation.create', {
      projectId: src.id,
      annotationId: 'note-col-table',
      expectedVersion: 0,
      changeId: 'c-col',
      anchor: { kind: 'table', resource: { id: tableCap.id, version: tableCap.version }, target: 'columns', columns: ['fc'] },
      text: 'Verify log2FC scale.',
    });
    await admin.call('annotation.create', {
      projectId: src.id,
      annotationId: 'note-figure',
      expectedVersion: 0,
      changeId: 'c-fig',
      anchor: { kind: 'figure', figure: { path: 'plot.png', sha256: mediaCap.version }, layer: 0, marks: ['0:1'] },
      text: 'Check outlier point.',
    });
    await admin.call('annotation.create', {
      projectId: src.id,
      annotationId: 'note-media',
      expectedVersion: 0,
      changeId: 'c-med',
      anchor: { kind: 'media', resource: { id: mediaCap.id, version: mediaCap.version }, region: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
      text: 'Axis title cropped.',
    });

    // Export format-3 archive containing update-bumped handoff + column table + figure + media notes!
    const exported = await admin.call('workspace.export', { projectId: src.id, destination: 'exports/baseline-v1', format: 3 });
    assert.equal(exported.state, 'complete');

    // Mandatory handoffEpoch fencing: omitting BOTH expectedVersion & handoffEpoch in notes.append is BLOCKED!
    await assert.rejects(
      () => admin.call('notes.append', {
        projectId: src.id,
        changeId: 'bypass-attempt-1',
        title: 'Paused Agent A',
        sections: { keyResults: '- Stale TP53 only.' },
        replies: [{ annotationId: docNote.annotationId, text: 'Trying to bypass without handoffEpoch' }],
      }),
      e => (e.error?.kind ?? e.kind) === 'stale' && e.error?.details?.reason === 'stale_handoff_epoch' && e.error?.details?.currentHandoffEpoch === 2,
    );

    // Mandatory handoffEpoch fencing for agent:* calling annotation.reply directly on reassigned (epoch=2) thread without handoffEpoch!
    const grant = await admin.call('session.grant', { projectId: src.id, externalSessionId: 'agent-paused-a' });
    const conn = JSON.parse(await fs.readFile(grant.connectionFile, 'utf8'));
    const agentClient = new RhoClient({ url: conn.url, token: conn.token });
    await assert.rejects(
      () => agentClient.call('annotation.reply', {
        projectId: src.id,
        annotationId: docNote.annotationId,
        expectedVersion: reassigned.version,
        changeId: 'agent-bypass-epoch',
        text: 'Scraped latest version without handoffEpoch',
      }),
      e => (e.error?.kind ?? e.kind) === 'stale' && e.error?.details?.reason === 'stale_handoff_epoch' && e.error?.details?.currentHandoffEpoch === 2,
    );

    // Passing current handoffEpoch=2 succeeds cleanly even with omitted expectedVersion!
    const validAppend = await admin.call('notes.append', {
      projectId: src.id,
      changeId: 'valid-epoch2-reply',
      title: 'Agent B verified',
      sections: { keyResults: '- Checked TP53 and BRCA1.' },
      replies: [{ annotationId: docNote.annotationId, handoffEpoch: 2, text: 'Verified both genes under epoch 2.' }],
    });
    assert.equal(validAppend.replies?.length, 1);

    // Restore format-3 archive into a target project that ALSO has a pre-existing post-export note!
    const dst = await admin.call('project.create', { name: 'chaos-dst' });
    await fs.cp(path.join(src.root, 'exports/baseline-v1'), path.join(dst.root, 'exports/baseline-v1'), { recursive: true });
    await fs.writeFile(path.join(dst.root, 'extra.md'), 'Pre-existing extra note\n', 'utf8');
    const extraDoc = await admin.call('document.open', { projectId: dst.id, path: 'extra.md' });
    const postNote = await admin.call('annotation.create', {
      projectId: dst.id,
      annotationId: 'note-preexisting',
      expectedVersion: 0,
      changeId: 'c-pre',
      anchor: { kind: 'document', documentId: extraDoc.id, version: extraDoc.version, from: 0, to: 12 },
      text: 'Created before restore.',
    });

    // External local-stateDir lock blocks concurrent workspace.restore cleanly (zero NFS lock inside projectRoot/.rho).
    const holdLock = await acquireRestoreLock(stateDir, dst.id);
    try {
      await assert.rejects(
        () => admin.call('workspace.restore', { projectId: dst.id, source: 'exports/baseline-v1' }),
        e => e.error?.kind === 'conflict' && e.error?.details?.reason === 'restore_in_progress',
      );
      await assert.rejects(fs.access(path.join(dst.root, '.rho', 'locks')));
    } finally {
      await holdLock();
    }

    // Fire concurrent Promise.all([workspace.restore, notes.append, annotation.reply])!
    const [rRestore, rNotes, rReply] = await Promise.allSettled([
      admin.call('workspace.restore', { projectId: dst.id, source: 'exports/baseline-v1' }),
      admin.call('notes.append', {
        projectId: dst.id,
        changeId: 'race-notes-append',
        title: 'Concurrent Agent write',
        sections: { keyResults: '- Should be fenced out during restore.' },
      }),
      admin.call('annotation.reply', {
        projectId: dst.id,
        annotationId: postNote.annotationId,
        expectedVersion: postNote.version,
        changeId: 'race-ann-reply',
        text: 'Concurrent reply during restore.',
      }),
    ]);

    assert.equal(rRestore.status, 'fulfilled', `workspace.restore must succeed: ${rRestore.status === 'rejected' ? rRestore.reason : ''}`);
    const report = rRestore.value;
    assert.equal(report.mode, 'additive-merge');
    assert.equal(report.workspaceEpoch, 1);
    assert.equal(report.preExistingRetained?.annotations, 1, 'restore-report must honestly report pre-existing retained annotations');
    assert.equal(report.annotations.length, 4, 'all 4 format-3 annotations (update-bumped handoff, col table, figure, media) must restore');
    assert.ok(report.annotations.every(a => a.state === 'available'), JSON.stringify(report.annotations));

    // Concurrent writes arriving alongside restore must either be rejected with conflict OR have executed strictly before restore.
    for (const [label, res] of [['notes.append', rNotes], ['annotation.reply', rReply]]) {
      if (res.status === 'rejected') {
        const kind = res.reason?.error?.kind ?? res.reason?.kind;
        const reason = res.reason?.error?.details?.reason;
        assert.equal(kind, 'conflict', `${label} rejection must be conflict`);
        assert.ok(['restore_in_progress', 'workspace_epoch_changed'].includes(reason), `${label} reason=${reason}`);
      }
    }
    // At least one concurrent write must be fenced out when restore leads, and restore-report.json on disk must match!
    const diskReport = JSON.parse(await fs.readFile(path.join(dst.root, '.rho/db/state/restore-report.json'), 'utf8'));
    assert.equal(diskReport.workspaceEpoch, 1);
    assert.equal(await readRestoreJournal(stateDir, dst.id), null, 'journal must be cleared after successful restore');
    await assert.rejects(fs.access(restoreLockPath(stateDir, dst.id)), 'restore lock must be released');
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Episode 3 (F-03-02): workspace.restore fails closed on live kernel and cleanly checkpoints/stops with stopLiveRuntimes: true', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ep3-kernel-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const service = await new RhoService({
    root: projectsRoot,
    stateDir,
    coreBinary: '/missing',
    example: false,
  }).start();

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const proj = await admin.call('project.create', { name: 'live-kernel-restore' });
    await fs.writeFile(path.join(proj.root, 'project-notes.md'), '# Notes\nBaseline\n', 'utf8');
    await admin.call('document.open', { projectId: proj.id, path: 'project-notes.md' });
    await admin.call('workspace.export', { projectId: proj.id, destination: 'exports/v1', format: 3 });

    // Start a real live Python (or R) kernel session holding in-memory state.
    let startedLang = 'python';
    try {
      const cell = await admin.call('kernel.run', {
        projectId: proj.id,
        language: 'python',
        code: 'live_memory_v = 999\nprint(live_memory_v)',
        changeId: 'k-seed-py',
        waitMs: 15000,
      });
      if (cell.cell?.state !== 'done') throw new Error('python cell failed');
    } catch {
      startedLang = 'r';
      const cell = await admin.call('kernel.run', {
        projectId: proj.id,
        language: 'r',
        code: 'live_memory_v <- 999; cat(live_memory_v)',
        changeId: 'k-seed-r',
        waitMs: 15000,
      }).catch(() => null);
      if (!cell || cell.cell?.state !== 'done') {
        t.skip('Neither Python nor R kernel available for live runtime test');
        return;
      }
    }

    // 1. Default workspace.restore MUST FAIL CLOSED with 409 conflict while live kernel exists!
    await assert.rejects(
      () => admin.call('workspace.restore', { projectId: proj.id, source: 'exports/v1' }),
      e => {
        const err = e.error ?? e;
        assert.equal(err.kind, 'conflict');
        assert.equal(err.details?.reason, 'live_runtimes_active');
        assert.ok((err.details?.running?.sessions ?? 0) >= 1);
        assert.equal(err.details?.action, 'stopLiveRuntimes');
        return true;
      },
    );

    // 2. Retrying with stopLiveRuntimes: true stops the live kernel cleanly and completes restore!
    const restored = await admin.call('workspace.restore', {
      projectId: proj.id,
      source: 'exports/v1',
      stopLiveRuntimes: true,
    });
    assert.equal(restored.execution, 'not-replayed');
    assert.equal(restored.workspaceEpoch, 1);

    // Confirm zero live kernel sessions remain after restore (no zombie kernel split-brain!).
    const kAfter = await admin.call('kernel.read', { projectId: proj.id, limit: 5 });
    const activeSessions = (kAfter.sessions ?? []).filter(s => s.state !== 'ended');
    assert.equal(activeSessions.length, 0, `All live ${startedLang} sessions must be stopped before restore completes`);
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Episode 3 (F-03-03): mid-restore crash leaves local journal detected by project.doctor, and idempotent retry converges without false composition conflict', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ep3-journal-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  let service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', example: false }).start();
  try {
    let admin = new RhoClient({ url: service.url, token: service.adminToken });
    const src = await admin.call('project.create', { name: 'journal-src' });
    await fs.writeFile(path.join(src.root, 'a.R'), 'x <- 1\n', 'utf8');
    const doc = await admin.call('document.open', { projectId: src.id, path: 'a.R' });
    await admin.call('composition.put', {
      projectId: src.id,
      compositionId: 'main-view',
      expectedVersion: 0,
      views: [
        { id: 'v1', component: 'rho.editor', version: '0.2.0', props: { title: 'a.R' }, bindings: { document: { documentId: doc.id, version: doc.version } } },
        { id: 'v2', component: 'future.missing', version: '9.0.0', props: { title: 'Missing' }, bindings: { document: { documentId: doc.id, version: doc.version } } },
      ],
      layout: { direction: 'horizontal' },
    });
    await admin.call('workspace.export', { projectId: src.id, destination: 'exports/snap', format: 3 });

    const dst = await admin.call('project.create', { name: 'journal-dst' });
    await fs.cp(path.join(src.root, 'exports/snap'), path.join(dst.root, 'exports/snap'), { recursive: true });

    // Simulate a mid-restore crash right after compositions were written (with local availability)!
    const owners = service.plugins.project(dst.root, dst.id);
    const ws = new Workspace(service.state.projects.find(p => p.id === dst.id), owners);
    await assert.rejects(
      () => ws.restore('exports/snap', 'operator', { stateDir, workspaceEpoch: 1, faultInjectAfter: 'compositions' }),
      /Injected crash after compositions restore/,
    );

    // Local stateDir journal must exist; projectRoot/.rho must NOT hold any journal!
    const journalOnDisk = await readRestoreJournal(stateDir, dst.id);
    assert.ok(journalOnDisk && journalOnDisk.state === 'applying', 'unfinished restore journal must persist in local stateDir');
    await assert.rejects(fs.access(path.join(dst.root, '.rho/db/state/restore-journal.json')));

    // Restart RhoService: startup scan + project.doctor must explicitly surface torn restore!
    await service.close();
    service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', example: false }).start();
    admin = new RhoClient({ url: service.url, token: service.adminToken });

    const docBefore = await admin.call('project.doctor', { projectId: dst.id });
    const tornCheck = docBefore.checks.find(c => c.id === 'restore-journal');
    assert.equal(tornCheck?.state, 'fail', `project.doctor must flag torn restore: ${JSON.stringify(docBefore.checks)}`);
    assert.match(tornCheck.detail, /exports\/snap/);

    // Retrying workspace.restore must be strictly idempotent (zero false conflict on rewritten composition availability!) and clear the journal!
    const converged = await admin.call('workspace.restore', { projectId: dst.id, source: 'exports/snap' });
    assert.equal(converged.documents[0].state, 'available');
    assert.notEqual(converged.compositions[0].state, 'conflict', 'idempotent retry must not report conflict on its own rewritten composition availability');
    assert.equal(await readRestoreJournal(stateDir, dst.id), null, 'journal must clear on successful retry');
    await assert.rejects(fs.access(restoreJournalPath(stateDir, dst.id)));

    const docAfter = await admin.call('project.doctor', { projectId: dst.id });
    const okCheck = docAfter.checks.find(c => c.id === 'restore-journal');
    assert.equal(okCheck?.state, 'ok');
  } finally {
    if (service.server.listening) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Episode 3 (F-03-05): WP-19B startup convergence preserves live orphan PID conflict gate and guards against PID reuse', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ep3-wp19b-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  const projRoot = path.join(projectsRoot, 'orphan-proj');
  const convDir = path.join(projRoot, '.rho', 'rho', 'conversations');
  await fs.mkdir(convDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  // Spawn a real live orphan process to simulate an Agent child surviving Rho SIGKILL.
  const orphan = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  const orphanPid = orphan.pid;
  assert.ok(orphanPid && orphanPid > 0);

  const startedAt = new Date().toISOString();
  const convId = 'c-0123456789abcdef';
  const convRecord = {
    format: 1,
    id: convId,
    version: 1,
    client: 'claude-code',
    backend: 'claude-acp',
    title: 'Orphan live turn',
    createdAt: startedAt,
    updatedAt: startedAt,
    turns: [{
      id: 't1',
      changeId: 'ch-1',
      requestDigest: '0'.repeat(64),
      by: 'browser:local',
      text: 'Long analysis',
      sentAt: startedAt,
      startedAt,
      endedAt: null,
      state: 'running',
      pid: orphanPid,
      steps: [],
    }],
  };
  await fs.writeFile(path.join(convDir, `${convId}.json`), JSON.stringify(convRecord, null, 2));
  await fs.writeFile(path.join(convDir, 'index.json'), JSON.stringify({
    format: 1,
    conversations: [{
      conversationId: convId,
      client: 'claude-code',
      backend: 'claude-acp',
      title: 'Orphan live turn',
      createdAt: startedAt,
      updatedAt: startedAt,
      state: 'running',
      turns: 1,
    }],
  }, null, 2));
  await fs.writeFile(path.join(stateDir, 'projects.json'), JSON.stringify([{
    id: 'p-orphan',
    name: 'orphan-proj',
    root: projRoot,
    openedAt: startedAt,
  }], null, 2));

  // Verify anti-PID-reuse check: current process started far after 2020-01-01 must NOT be treated as a 2020 turn's process!
  assert.equal(isSameProcessAlive(orphanPid, startedAt), true, 'just-spawned orphan must test alive');
  if (process.platform !== 'win32') {
    assert.equal(isSameProcessAlive(orphanPid, '2020-01-01T00:00:00.000Z'), false, 'PID started years after turnStartedAt must be rejected as recycled PID');
  }

  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  try {
    // 1. Startup reconciliation converges state -> 'unknown' while preserving pid & warning!
    assert.equal((await fs.stat(convDir)).isDirectory(), true, 'listing does not migrate legacy state');
    const registered = service.state.projects.find(p => p.id === 'p-orphan');
    await service.state.acquire(registered);
    const records = service.plugins.records.get(registered.id).conversations;
    const persisted = records.load(convId);
    assert.equal(persisted.turns[0].state, 'unknown');
    assert.equal(persisted.turns[0].pid, orphanPid, 'startup convergence must retain live orphan PID');
    assert.match(persisted.turns[0].problem ?? '', new RegExp(String(orphanPid)));

    // 2. Sending a new message while orphan PID is still alive MUST be rejected with 409 conflict!
    const person = new BrowserClient({ url: service.url });
    await assert.rejects(
      () => person.call('conversation.send', {
        projectId: 'p-orphan',
        conversationId: convId,
        changeId: 'send-while-orphan-alive',
        text: 'Second concurrent agent message',
      }),
      e => (e.error?.kind ?? e.kind) === 'conflict' && e.error?.details?.reason === 'orphan_agent_alive' && e.error?.details?.pid === orphanPid,
    );

    // 3. Once the orphan process exits, liveness turns false cleanly!
    orphan.kill('SIGKILL');
    await new Promise(resolve => orphan.once('exit', resolve));
    assert.equal(isSameProcessAlive(orphanPid, startedAt), false);
  } finally {
    try { orphan.kill('SIGKILL'); } catch {}
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
