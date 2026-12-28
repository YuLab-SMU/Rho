import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { BrowserClient } from '../dist/browser.js';
import { buildStickyIntentPrompts, parseStickyIntentOutput } from '../dist/conversation/sticky-intent.js';

test('sticky intent parser filters generic 4-word enums, unknown ids, and quotes', () => {
  const valid = new Set(['n1', 'n2', 'n3']);
  const raw = '```json\n' + JSON.stringify({
    items: [
      { annotationId: 'n1', intent: '「核实每组最小样本过滤阈值。」' },
      { annotationId: 'n2', intent: '核查' },
      { annotationId: 'n3', intent: 'Keep MHC-II genes read-only.' },
      { annotationId: 'invented', intent: 'Should be ignored' },
    ],
  }) + '\n```';
  const parsed = parseStickyIntentOutput(raw, valid);
  assert.deepEqual(parsed, [
    { annotationId: 'n1', intent: '核实每组最小样本过滤阈值' },
    { annotationId: 'n3', intent: 'Keep MHC-II genes read-only' },
  ]);

  assert.throws(
    () => parseStickyIntentOutput(JSON.stringify({ items: [{ annotationId: 'n1', intent: 'revise' }] }), valid),
    err => err?.kind === 'unavailable',
  );

  const prompts = buildStickyIntentPrompts({
    locale: 'zh-CN',
    notes: [{ annotationId: 'n1', anchorSummary: 'run.R · L44', text: '不要改这里', isReadOnly: true }],
  });
  assert.match(prompts.system, /Simplified Chinese/);
  assert.match(prompts.user, /READ-ONLY \/ DO NOT EDIT FILE/);
});

test('/api/browser/notes/intent enforces local boundary and work-graph digest surfaces intent + handoff target', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-sticky-intent-')));
  const projDir = path.join(root, 'demo');
  const stateDir = path.join(root, '.state');
  await fs.mkdir(path.join(projDir, 'scripts'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'scripts', 'fit.R'), 'keep <- rowSums(counts >= 10) >= 3\n');

  const service = await new RhoService({
    root,
    stateDir,
    port: 0,
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
    stickyIntent: async (_project, req) => ({
      items: req.notes.map(n => ({ annotationId: n.annotationId, intent: '确认单组最小重复过滤条件' })),
      backend: 'claude-acp',
      backendName: 'Claude Code',
      model: 'claude-test',
      durationMs: 9,
    }),
  }).start();

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.open', { path: 'demo' });
    const doc = await admin.call('document.open', { projectId: project.id, path: 'scripts/fit.R' });
    const note = await admin.call('annotation.create', {
      projectId: project.id,
      annotationId: 'note-fit-1',
      expectedVersion: 0,
      changeId: 'c1',
      kind: 'question',
      pinned: true,
      text: '要不要按每组至少 3 个样本过滤？',
      anchor: { kind: 'document', documentId: doc.id, version: doc.version, from: 0, to: 34, path: 'scripts/fit.R', lines: [1, 1] },
    });

    // Local browser client can invoke /api/browser/notes/intent
    const localBrowser = new BrowserClient({ url: service.url });
    const res = await localBrowser.synthesizeStickyIntents({
      projectId: project.id,
      locale: 'zh-CN',
      notes: [{ annotationId: note.annotationId, anchorSummary: 'fit.R · L1', text: note.messages[0].draft.text }],
    });
    assert.equal(res.backendName, 'Claude Code');
    assert.deepEqual(res.items, [{ annotationId: 'note-fit-1', intent: '确认单组最小重复过滤条件' }]);

    // External Agent token MUST be rejected by /api/browser/notes/intent scope boundary
    const grant = await admin.call('session.grant', { projectId: project.id, externalSessionId: 'ext-1' });
    const extConn = JSON.parse(await fs.readFile(grant.connectionFile, 'utf8'));
    const extBrowser = new BrowserClient({ url: extConn.url, token: extConn.token });
    await assert.rejects(
      () => extBrowser.synthesizeStickyIntents({
        projectId: project.id,
        notes: [{ annotationId: note.annotationId, anchorSummary: 'fit.R · L1', text: 'probe' }],
      }),
      err => err?.error?.kind === 'scope' || err?.error?.kind === 'unauthorized',
    );

    // Persisting intent + external-agent handoff target flows into <rho_work_state_digest>
    await admin.call('annotation.update', {
      projectId: project.id,
      annotationId: note.annotationId,
      expectedVersion: note.version,
      changeId: 'u-intent-handoff',
      intent: res.items[0].intent,
      handoff: {
        targetConversationId: null,
        targetChannel: 'external-agent',
        targetLabel: 'Claude Code (External)',
        targetPrincipal: 'agent:ext-claude',
      },
    });
    const { digest } = await service.workGraph.digest({ id: project.id, name: 'demo', root: projDir }, 400);
    assert.match(digest, /INTENT="确认单组最小重复过滤条件"/);
    assert.match(digest, /to=Claude Code \(External\)/);
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
