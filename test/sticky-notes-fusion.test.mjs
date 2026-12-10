import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { buildConnectSummary } from '../dist/connection-activity.js';
import { collectLiveSubLoci } from '../dist/studio-agents.js';
import { projectDocumentNote, projectTableNote, projectMediaNote, rowSignature } from '@rho-workspace/plugin-annotations/ui';

async function makeAgentClient(admin, projectId, externalSessionId) {
  const granted = await admin.call('session.grant', { projectId, externalSessionId });
  const conn = JSON.parse(await fs.readFile(granted.connectionFile, 'utf8'));
  const principal = 'agent:' + createHash('sha256').update(`${projectId}:${externalSessionId}`).digest('hex').slice(0, 32);
  return { client: new RhoClient({ url: conn.url, token: conn.token }), principal };
}

test('deep plugin fusion: draftless sticky notes, update/handoff, Agent read receipts, openAnnotations piggyback, OPEN NOTES digest, intent previews & live sub-loci', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-fusion-')));
  const projDir = path.join(root, 'responder-de');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(path.join(projDir, 'data'), { recursive: true });
  await fs.mkdir(path.join(projDir, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(projDir, 'results'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const csvV1 = [
    'GENE,LOG2FC,P_ADJ,BASEMEAN,DIRECTION,PATHWAY',
    'TP53,2.12,1.4e-09,4182,up,p53 signaling',
    'CD8A,1.87,3.2e-07,2904,up,TCR signaling',
    'FOXP3,0.71,0.087,1122,up,Treg',
    'MKI67,-0.94,1.1e-03,2117,down,Cell proliferation',
    'HLA-DRA,-1.28,4.4e-04,1830,down,Antigen presentation',
  ].join('\n') + '\n';
  await fs.writeFile(path.join(projDir, 'data', 'de_genes.csv'), csvV1);
  await fs.writeFile(
    path.join(projDir, 'scripts', 'analyze.R'),
    'df <- read.csv("data/de_genes.csv")\nfiltered <- subset(df, P_ADJ < 0.05)\nshrunk <- lfcShrink(filtered)\n',
  );
  // Minimal valid 1x1 PNG for media anchor testing.
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  await fs.writeFile(path.join(projDir, 'results', 'qc_heatmap.png'), pngBytes);

  const service = await new RhoService({
    root,
    stateDir,
    port: 0,
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.open', { path: 'responder-de' });
    const doc = await admin.call('document.open', { projectId: project.id, path: 'scripts/analyze.R' });
    const sha = (buf) => createHash('sha256').update(buf).digest('hex');
    const tableRes = await admin.call('resource.register', {
      projectId: project.id,
      expectedDigest: sha(csvV1),
      declaration: {
        path: 'data/de_genes.csv',
        kind: 'table',
        format: {
          encoding: 'csv',
          columns: [
            { name: 'GENE', type: 'string', nullValues: [] },
            { name: 'LOG2FC', type: 'number', nullValues: [] },
            { name: 'P_ADJ', type: 'number', nullValues: [] },
            { name: 'BASEMEAN', type: 'number', nullValues: [] },
            { name: 'DIRECTION', type: 'string', nullValues: [] },
            { name: 'PATHWAY', type: 'string', nullValues: [] },
          ],
          key: null,
        },
      },
    });
    const mediaRes = await admin.call('resource.register', {
      projectId: project.id,
      expectedDigest: sha(pngBytes),
      declaration: { path: 'results/qc_heatmap.png', kind: 'media', format: { mimeType: 'image/png' } },
    });

    // 1. Human creates draftless sticky notes on document lines, table column, keyless table rows, and 2D media region.
    const docNote = await admin.call('annotation.create', {
      projectId: project.id,
      annotationId: 'note-doc-1',
      expectedVersion: 0,
      changeId: 'c-doc-1',
      kind: 'question',
      pinned: true,
      text: 'Should we keep P_ADJ threshold at 0.05 or tighten to 0.01?',
      anchor: {
        kind: 'document',
        documentId: doc.id,
        version: doc.version,
        from: 36,
        to: 72,
        path: 'scripts/analyze.R',
        lines: [2, 2],
      },
    });
    assert.equal(docNote.status, 'open');
    assert.equal(docNote.messages[0].draft.source.kind, 'inline');
    assert.deepEqual(docNote.anchor.lines, [2, 2]);
    assert.ok(docNote.anchor.quote?.exact?.includes('P_ADJ < 0.05'));

    const rowMki = { GENE: 'MKI67', LOG2FC: -0.94, P_ADJ: 0.0011, BASEMEAN: 2117, DIRECTION: 'down', PATHWAY: 'Cell proliferation' };
    const rowHla = { GENE: 'HLA-DRA', LOG2FC: -1.28, P_ADJ: 0.00044, BASEMEAN: 1830, DIRECTION: 'down', PATHWAY: 'Antigen presentation' };
    const tableRowNote = await admin.call('annotation.create', {
      projectId: project.id,
      annotationId: 'note-rows-1',
      expectedVersion: 0,
      changeId: 'c-rows-1',
      kind: 'question',
      pinned: true,
      text: 'Could MKI67 and HLA-DRA downregulation be a batch effect?',
      anchor: {
        kind: 'table',
        resource: { id: tableRes.id, version: tableRes.version },
        path: 'data/de_genes.csv',
        target: 'rows',
        rowSnapshots: [
          { index: 3, signature: rowSignature(rowMki), label: 'MKI67', values: rowMki },
          { index: 4, signature: rowSignature(rowHla), label: 'HLA-DRA', values: rowHla },
        ],
      },
    });
    assert.equal(tableRowNote.anchor.kind, 'table');
    assert.equal(tableRowNote.anchor.target, 'rows');

    const mediaNote = await admin.call('annotation.create', {
      projectId: project.id,
      annotationId: 'note-media-1',
      expectedVersion: 0,
      changeId: 'c-media-1',
      kind: 'note',
      pinned: true,
      text: 'Check outlier cluster in upper-right quadrant',
      anchor: {
        kind: 'media',
        resource: { id: mediaRes.id, version: mediaRes.version },
        path: 'results/qc_heatmap.png',
        region: { x: 0.62, y: 0.14, width: 0.24, height: 0.22 },
        label: 'qc_heatmap.png · upper-right',
      },
    });
    assert.equal(mediaNote.anchor.kind, 'media');
    const mediaProj = projectMediaNote(mediaNote, { resource: { id: mediaRes.id, version: mediaRes.version }, path: 'results/qc_heatmap.png' });
    assert.equal(mediaProj?.state, 'exact');

    // 2. Human updates note: handoff + own-message edit + resolve/reopen.
    const handed = await admin.call('annotation.update', {
      projectId: project.id,
      annotationId: 'note-rows-1',
      expectedVersion: tableRowNote.version,
      changeId: 'u-handoff-1',
      handoff: { targetConversationId: null },
      editMessage: {
        messageId: tableRowNote.messages[0].id,
        text: 'Could MKI67 and HLA-DRA downregulation be a batch effect across cohorts?',
      },
    });
    assert.ok(handed.handoff?.requestedAt);
    assert.ok(handed.messages[0].draft.text.includes('across cohorts'));
    assert.ok(handed.messages[0].editedAt);

    // 3. External Agent (Claude Code) reads the document & filters the table -> receives openAnnotations piggyback & records live locus!
    const { client: claude, principal: claudePrincipal } = await makeAgentClient(admin, project.id, 'claude-code');
    const docReadByAgent = await claude.call('document.read', { projectId: project.id, documentId: doc.id });
    assert.ok(Array.isArray(docReadByAgent.openAnnotations), 'document.read should include openAnnotations hint for Agent');
    assert.equal(docReadByAgent.openAnnotations.length, 1);
    assert.equal(docReadByAgent.openAnnotations[0].annotationId, 'note-doc-1');

    const pageByAgent = await claude.call('data.page', {
      projectId: project.id,
      resource: { id: tableRes.id, version: tableRes.version },
      offset: 0,
      limit: 20,
      filter: { column: 'P_ADJ', op: 'lt', value: 0.05 },
    });
    assert.ok(Array.isArray(pageByAgent.openAnnotations), 'data.page should include openAnnotations hint for Agent');
    assert.equal(pageByAgent.openAnnotations[0].annotationId, 'note-rows-1');

    // 4. External Agent reads the sticky note -> automatic read receipt persisted!
    const readNote = await claude.call('annotation.read', { projectId: project.id, annotationId: 'note-rows-1' });
    assert.ok(Array.isArray(readNote.reads) && readNote.reads.some(r => r.principal === claudePrincipal));

    // External Agent replies directly with draftless text AND posts an Agent explanation note anchored on P_ADJ column.
    const replied = await claude.call('annotation.reply', {
      projectId: project.id,
      annotationId: 'note-rows-1',
      expectedVersion: readNote.version,
      changeId: 'r-agent-1',
      replyTo: readNote.messages[0].id,
      text: 'Checked batch PCA — MKI67 tracks proliferation score rather than sequencing batch.',
    });
    assert.equal(replied.messages.length, 2);
    assert.equal(replied.messages[1].author, claudePrincipal);

    await claude.call('annotation.create', {
      projectId: project.id,
      annotationId: 'note-col-padj',
      expectedVersion: 0,
      changeId: 'c-col-padj',
      kind: 'note',
      pinned: true,
      text: 'Filter out P_ADJ >= 0.05 first, then apply apeglm LFC shrinkage.',
      anchor: {
        kind: 'table',
        resource: { id: tableRes.id, version: tableRes.version },
        path: 'data/de_genes.csv',
        target: 'columns',
        columns: ['P_ADJ'],
      },
    });

    // 5. External Agent declares explicit intent previews (upcoming ghost tab + planned column + row exclusions).
    const pTab = await claude.call('workspace.preview.set', {
      projectId: project.id,
      previewId: 'prev-volcano',
      kind: 'upcoming-view',
      title: 'Volcano Plot',
      statusText: 'Opening next',
      expectedPath: 'results/volcano.png',
      icon: 'chart',
      ttlMs: 120_000,
    });
    assert.equal(pTab.kind, 'upcoming-view');

    await claude.call('workspace.preview.set', {
      projectId: project.id,
      previewId: 'prev-col-lfc',
      kind: 'table-column',
      resource: { id: tableRes.id, version: tableRes.version },
      path: 'data/de_genes.csv',
      afterColumn: 'LOG2FC',
      columnName: 'LOG2FC_SHRUNK',
      headerLabel: 'LOG2FC shrunk · next',
      ttlMs: 120_000,
    });

    await claude.call('workspace.preview.set', {
      projectId: project.id,
      previewId: 'prev-rows-excl',
      kind: 'table-rows',
      resource: { id: tableRes.id, version: tableRes.version },
      path: 'data/de_genes.csv',
      mode: 'exclude',
      badgeLabel: 'Will remove',
      filter: { column: 'P_ADJ', op: 'gte', value: 0.05 },
      summary: 'Agent scanned 5 rows · 1 marked for removal',
      ttlMs: 120_000,
    });

    // 6. Inspect observation.snapshot -> previews, annotations w/ reads, activity w/ table locus!
    const snap = await admin.call('observation.snapshot', { projectId: project.id });
    assert.equal(snap.previews?.length, 3);
    const snapRowsNote = snap.annotations.find(a => a.annotationId === 'note-rows-1');
    assert.ok(snapRowsNote.reads?.some(r => r.principal === claudePrincipal));

    const connect = buildConnectSummary({
      agents: snap.agents ?? [],
      activity: snap.activity?.entries ?? [],
      documents: snap.documents ?? [],
      resources: snap.resources ?? [],
      nowMs: Date.now(),
    });
    const loci = collectLiveSubLoci(connect, []);
    const tableLocus = loci.find(l => l.locus.kind === 'table');
    assert.ok(tableLocus, 'Expected live table locus from Agent data.page filter');
    assert.equal(tableLocus.locus.filter?.column, 'P_ADJ');
    assert.equal(tableLocus.locus.filter?.op, 'lt');
    assert.equal(tableLocus.locus.filter?.value, 0.05);

    // 7. Clear one preview and confirm it disappears from observation.snapshot.
    const cleared = await claude.call('workspace.preview.clear', { projectId: project.id, previewId: 'prev-volcano' });
    assert.equal(cleared.cleared, 1);
    assert.equal(cleared.remaining, 2);
    const snapAfterClear = await admin.call('observation.snapshot', { projectId: project.id });
    assert.equal(snapAfterClear.previews?.length, 2);

    // 8. Work-state digest includes Priority 0 OPEN NOTES block with handoff notes.
    const digestRes = await service.workGraph.digest({ id: project.id, name: 'responder-de', root: projDir }, 350);
    assert.ok(typeof digestRes.digest === 'string' && digestRes.digest.includes('OPEN NOTES'), `Digest should include OPEN NOTES block:\n${digestRes.digest}`);
    assert.ok(digestRes.digest.includes('[HANDED-OFF]'), `Digest should flag handed-off note:\n${digestRes.digest}`);
    const graphRes = await claude.call('graph.read', { projectId: project.id, mode: 'overview' });
    assert.ok(graphRes, 'graph.read overview should succeed');

    // 9. Cross-version projection checks: document line relocation + table keyless value diff!
    const shiftedDoc = '# New header comment\n# Another line\ndf <- read.csv("data/de_genes.csv")\nfiltered <- subset(df, P_ADJ < 0.05)\nshrunk <- lfcShrink(filtered)\n';
    const docProj = projectDocumentNote(docNote, shiftedDoc, doc.version + 1);
    assert.equal(docProj?.state, 'relocated');
    assert.deepEqual(docProj?.lines, [4, 4]);

    const newRows = [
      { GENE: 'TP53', LOG2FC: 2.12, P_ADJ: 1.4e-9, BASEMEAN: 4182, DIRECTION: 'up', PATHWAY: 'p53 signaling' },
      { GENE: 'MKI67', LOG2FC: -0.91, P_ADJ: 0.0012, BASEMEAN: 2117, DIRECTION: 'down', PATHWAY: 'Cell proliferation' },
      { GENE: 'HLA-DRA', LOG2FC: -1.28, P_ADJ: 0.00044, BASEMEAN: 1830, DIRECTION: 'down', PATHWAY: 'Antigen presentation' },
    ];
    const tableProj = projectTableNote(tableRowNote, {
      resource: { id: tableRes.id, version: 'v2-new-sha' },
      path: 'data/de_genes.csv',
      columns: ['GENE', 'LOG2FC', 'P_ADJ', 'BASEMEAN', 'DIRECTION', 'PATHWAY'],
      rows: newRows,
      entityKey: null,
    });
    assert.equal(tableProj.applies, true);
    assert.equal(tableProj.state, 'projected');
    assert.deepEqual(tableProj.matchedRowIndices, [1, 2]);
    assert.ok(tableProj.valueDiffs.some(d => d.rowLabel === 'MKI67' && d.column === 'LOG2FC' && d.before === -0.94 && d.after === -0.91));

    // 10. Regression guard (Red-Team Forging Audit): resolving a sticky note removes it from open counts & OPEN NOTES digest.
    const resolvedDoc = await admin.call('annotation.update', {
      projectId: project.id,
      annotationId: 'note-doc-1',
      expectedVersion: docNote.version,
      changeId: 'u-resolve-doc-1',
      status: 'resolved',
      pinned: false,
    });
    assert.equal(resolvedDoc.status, 'resolved');
    assert.equal(resolvedDoc.pinned, false);
    const snapAfterResolve = await admin.call('observation.snapshot', { projectId: project.id });
    const openOnly = snapAfterResolve.annotations.filter(a => a.status !== 'resolved');
    assert.ok(!openOnly.some(a => a.annotationId === 'note-doc-1'), 'Resolved note must drop out of open review count');
    const digestAfterResolve = await service.workGraph.digest({ id: project.id, name: 'responder-de', root: projDir }, 350);
    assert.ok(!digestAfterResolve.digest.includes('note-doc-1'), 'Resolved note must drop out of OPEN NOTES digest');

    // 11. Tear-off deletion (annotation.delete): Agents cannot delete human notes, can delete their own un-replied notes, and person/operator can tear off any note idempotently.
    await assert.rejects(
      () => claude.call('annotation.delete', {
        projectId: project.id,
        annotationId: 'note-rows-1',
        changeId: 'del-unauthorized-1',
      }),
      err => err?.error?.kind === 'unauthorized' || /unauthorized|sole author/i.test(String(err?.error?.message ?? err?.message)),
    );
    const agentOwnDelete = await claude.call('annotation.delete', {
      projectId: project.id,
      annotationId: 'note-col-padj',
      changeId: 'del-agent-own-1',
    });
    assert.deepEqual(agentOwnDelete, { annotationId: 'note-col-padj', deleted: true });
    const personDelete = await admin.call('annotation.delete', {
      projectId: project.id,
      annotationId: 'note-doc-1',
      changeId: 'del-person-1',
    });
    assert.deepEqual(personDelete, { annotationId: 'note-doc-1', deleted: true });
    const repeatDelete = await admin.call('annotation.delete', {
      projectId: project.id,
      annotationId: 'note-doc-1',
      changeId: 'del-person-1-retry',
    });
    assert.deepEqual(repeatDelete, { annotationId: 'note-doc-1', deleted: false });
    const remainingList = await admin.call('annotation.list', { projectId: project.id });
    assert.ok(!remainingList.some(a => a.annotationId === 'note-col-padj' || a.annotationId === 'note-doc-1'));
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
