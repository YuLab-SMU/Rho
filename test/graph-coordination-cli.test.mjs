import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { graphCli } from '../dist/graph/cli.js';
import {
  appendCoordinationEvent,
  computeSceneSignals,
  conditionalWriteProjectFile,
  sha256Bytes,
} from '../dist/graph/coordination-store.js';
import { WorkLayersService } from '../dist/graph/service.js';

async function captureGraphCli(args) {
  let stdout = '';
  let stderr = '';
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = (chunk, encoding, cb) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };
  process.stderr.write = (chunk, encoding, cb) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };
  try {
    const code = await graphCli(args);
    return { code, stdout, stderr };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

test('rho graph coordination --json cold-reads receipts, live disk SHA-256 digests, conflicts and blocked handoffs', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-coord-cli-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  // Verify cold read on a clean project never creates `.rho/coordination`.
  const emptyRes = await captureGraphCli(['coordination', root, '--json']);
  assert.equal(emptyRes.code, 0, emptyRes.stderr);
  const emptyJson = JSON.parse(emptyRes.stdout);
  assert.equal(emptyJson.recommendedLens, 'lineage');
  assert.equal(emptyJson.writeConflicts, 0);
  assert.equal(emptyJson.blockedHandoffs, 0);
  assert.equal(
    await fs.stat(path.join(root, '.rho', 'coordination')).then(() => true, () => false),
    false,
    'cold coordination read must never create .rho/coordination',
  );

  // 1. Accepted CAS write by Claude.
  const accepted = await conditionalWriteProjectFile(root, {
    path: 'analysis/shared.md',
    content: '# Shared findings\n- initial result\n',
    expectedDigest: 'none',
    changeId: 'chg-init-1',
    principalId: 'agent:claude-1',
    sessionId: 'sess-claude',
    agent: 'claude',
  });
  assert.equal(accepted.ok, true);

  // 2. Stale-digest conflict by Codex on the same file.
  const conflict = await conditionalWriteProjectFile(root, {
    path: 'analysis/shared.md',
    content: '# Shared findings\n- conflicting edit\n',
    expectedDigest: '0'.repeat(64),
    changeId: 'chg-codex-1',
    principalId: 'agent:codex-1',
    sessionId: 'sess-codex',
    agent: 'codex',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'stale_digest');

  // 3. Direct disk edit after CAS receipt so we prove `latestDigest` reflects LIVE disk SHA-256.
  const liveDiskText = '# Shared findings\n- initial result\n- direct follow-up\n';
  await fs.writeFile(path.join(root, 'analysis', 'shared.md'), liveDiskText, 'utf8');
  const liveDiskDigest = sha256Bytes(liveDiskText);
  assert.notEqual(liveDiskDigest, accepted.digest);

  // 4. Blocked handoff receipt (`busy_held`).
  await appendCoordinationEvent(root, {
    kind: 'handoff',
    id: 'ho_busy001',
    at: '2026-12-29T19:00:00.000Z',
    callerId: 'browser:local',
    sourceKind: 'sticky-note',
    sourceRef: 'note:ann-42',
    path: 'analysis/shared.md',
    targetAgent: 'codex',
    targetSessionId: 'sess-codex',
    status: 'busy_held',
    heldBy: 'agent:claude-1',
    reason: 'Target agent busy with active turn',
  });

  const jsonRes = await captureGraphCli(['coordination', root, '--json']);
  assert.equal(jsonRes.code, 0, jsonRes.stderr);
  const report = JSON.parse(jsonRes.stdout);

  assert.equal(report.recommendedLens, 'swimlane');
  assert.equal(report.writeConflicts, 1);
  assert.equal(report.acceptedCasWrites, 1);
  assert.equal(report.blockedHandoffs, 1);
  assert.equal(report.contestedFiles.length, 1);
  assert.equal(report.contestedFiles[0].path, 'analysis/shared.md');
  assert.equal(report.contestedFiles[0].writes, 1);
  assert.equal(report.contestedFiles[0].conflicts, 1);
  assert.equal(report.contestedFiles[0].latestDigest, liveDiskDigest);
  assert.equal(report.contestedFiles[0].diskExists, true);
  assert.equal(report.signals.contestedFiles[0].latestDigest, liveDiskDigest);
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.conflicts[0].reason, 'stale_digest');
  assert.equal(report.conflicts[0].path, 'analysis/shared.md');
  assert.equal(report.handoffs.length, 1);
  assert.equal(report.handoffs[0].status, 'busy_held');
  assert.equal(report.handoffs[0].targetAgent, 'codex');
  assert.equal(report.handoffs[0].heldBy, 'agent:claude-1');
  assert.equal(report.handoffs[0].sourceRef, 'note:ann-42');
  assert.equal(report.handoffs[0].unresolved, true);

  // Verify human-readable text output also includes lens, live digest, conflict and handoff.
  const textRes = await captureGraphCli(['coordination', root]);
  assert.equal(textRes.code, 0, textRes.stderr);
  assert.match(textRes.stdout, /Recommended lens: swimlane/);
  assert.ok(textRes.stdout.includes(liveDiskDigest), 'text output prints exact live disk SHA-256');
  assert.ok(textRes.stdout.includes('stale_digest'));
  assert.ok(textRes.stdout.includes('busy_held'));
});

test('computeSceneSignals recommends lineage on quiet single-session project with claims and zero conflicts', () => {
  const signals = computeSceneSignals({
    sessions: [{ id: 'sess-1', startMs: 1_000_000, endMs: 1_060_000 }],
    touchedFiles: [
      { path: 'scripts/fit.R', sessions: new Set(['sess-1']), writes: 1 },
      { path: 'results/model.csv', sessions: new Set(['sess-1']), writes: 1 },
    ],
    events: [],
    claimCount: 3,
    staleClaimCount: 0,
    workspaceCount: 1,
  });

  assert.equal(signals.recommendedLens, 'lineage');
  assert.equal(signals.writeConflicts, 0);
  assert.equal(signals.blockedHandoffs, 0);
  assert.equal(signals.concurrentOverlapMs, 0);
  assert.equal(signals.contestedFiles.length, 0);
});

test('computeSceneSignals recommends hotspot on multi-workspace project with >= 14 files, zero overlap/conflicts and zero claims', () => {
  const touchedFiles = Array.from({ length: 14 }, (_, idx) => ({
    path: `data/file_${idx + 1}.csv`,
    sessions: new Set([idx < 7 ? 'sess-a' : 'sess-b']),
    writes: 1,
  }));
  const signals = computeSceneSignals({
    sessions: [
      { id: 'sess-a', startMs: 1_000_000, endMs: 1_030_000 },
      { id: 'sess-b', startMs: 1_040_000, endMs: 1_070_000 },
    ],
    touchedFiles,
    events: [],
    claimCount: 0,
    staleClaimCount: 0,
    workspaceCount: 2,
  });

  assert.equal(signals.recommendedLens, 'hotspot');
  assert.equal(signals.touchedFiles, 14);
  assert.equal(signals.concurrentOverlapMs, 0);
  assert.equal(signals.writeConflicts, 0);
  assert.equal(signals.claimCount, 0);
});

test('WorkLayersService busts revision cache on new coordination events and surfaces compact overview coordination within 4096 B', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-coord-svc-')));
  const service = new WorkLayersService();
  t.after(async () => {
    service.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  await fs.writeFile(path.join(root, 'report.md'), 'initial\n', 'utf8');
  const project = { id: 'p-coord-test', root, name: 'coord-test' };

  const beforeProj = await service.projection(project);
  assert.equal(beforeProj.sceneSignals?.recommendedLens, 'lineage');
  assert.deepEqual(beforeProj.coordinationEvents, []);
  assert.equal(
    await fs.stat(path.join(root, '.rho', 'coordination')).then(() => true, () => false),
    false,
    'WorkLayersService cold read must never create .rho/coordination',
  );
  const beforeOverview = await service.read(project, { mode: 'overview' });
  assert.equal(beforeOverview.coordination, undefined);
  assert.equal(String(beforeOverview.topology).includes('Coordination ['), false);

  // Append a write-conflict and blocked handoff without touching any tracked project file.
  await appendCoordinationEvent(root, {
    kind: 'write-conflict',
    id: 'wc_cachebust1',
    at: '2026-12-29T19:10:00.000Z',
    path: 'report.md',
    principalId: 'agent:codex',
    sessionId: 'sess-2',
    agent: 'codex',
    expectedDigest: 'a'.repeat(64),
    actualDigest: sha256Bytes('initial\n'),
    lastWriter: 'claude (agent:claude)',
    reason: 'stale_digest',
  });
  await appendCoordinationEvent(root, {
    kind: 'handoff',
    id: 'ho_cachebust1',
    at: '2026-12-29T19:11:00.000Z',
    callerId: 'browser:local',
    sourceKind: 'sticky-note',
    sourceRef: 'note:n1',
    targetAgent: 'codex',
    status: 'busy_held',
    heldBy: 'agent:claude',
  });

  const afterProj = await service.projection(project);
  assert.notEqual(afterProj.revision, beforeProj.revision, 'new coordination events must bust graph revision');
  assert.equal(afterProj.coordinationEvents?.length, 2);
  assert.equal(afterProj.sceneSignals?.recommendedLens, 'swimlane');
  assert.equal(afterProj.sceneSignals?.writeConflicts, 1);
  assert.equal(afterProj.sceneSignals?.blockedHandoffs, 1);

  const afterOverview = await service.read(project, { mode: 'overview' });
  assert.ok(Buffer.byteLength(JSON.stringify(afterOverview), 'utf8') <= 4096);
  assert.equal(afterOverview.coordination?.recommendedLens, 'swimlane');
  assert.equal(afterOverview.coordination?.writeConflicts, 1);
  assert.equal(afterOverview.coordination?.blockedHandoffs, 1);
  assert.equal(afterOverview.coordination?.contestedFiles?.[0]?.path, 'report.md');
  assert.ok(String(afterOverview.topology).includes('Coordination [swimlane]:'));
});
