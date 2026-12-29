import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { RhoClient } from '../dist/client.js';
import {
  autoNoteConversation,
  changeMapNote,
  mapNotesPath,
  noteScope,
  projectWorkFingerprint,
  readInquiryWeb,
  readMapNotes,
  writeSynthesizedGraphNotes,
} from '../dist/graph/map-notes.js';
import { parseAndGroundSynthesis } from '../dist/graph/synthesizer.js';
import { bindInquiryToLayers } from '../dist/graph/inquiry-binding.js';
import { causalNeighborhood, layoutInquiryWeb } from '../dist/graph/web-layout.js';
import { layoutLayers } from '../dist/layers-layout.js';
import { RhoService } from '../dist/server.js';
import { buildWorkGraph, foldVersions } from '../dist/work-graph.js';
import { buildWorkLayers } from '../dist/work-layers.js';

const at = '2026-12-26T12:00:00Z';

function sampleLayers() {
  const project = { root: '/MouseKO' };
  const turns = [
    {
      agent: 'Claude Code',
      conversationId: 'dge-run',
      conversationTitle: 'Mouse KO DGE analysis',
      turn: {
        id: 't1',
        state: 'completed',
        sentAt: at,
        startedAt: at,
        endedAt: at,
        text: 'Run DESeq2 and check batch effects on raw_counts_mouseKO.csv',
        steps: [
          { kind: 'tool', at, id: 'step-qc', tool: 'bash', title: 'Run PCA QC check', input: 'Rscript scripts/01_pca_qc.R', state: 'completed' },
          { kind: 'tool', at, id: 'step-dge', tool: 'bash', title: 'Run DESeq2 ~ condition vs ~ pair + condition', input: 'Rscript scripts/02_deseq2.R', state: 'completed' },
          { kind: 'text', at, text: 'PCA splits reps 1-2 vs 3-4 on PC2; paired sensitivity retains 98.7% DEGs.' },
        ],
        model: 'test-model',
        omitted: 0,
      },
    },
  ];
  const files = [
    { path: 'data/raw_counts_mouseKO.csv', bytes: 1200, modifiedAt: at },
    { path: 'figures/pca_qc.png', bytes: 4200, modifiedAt: at },
    { path: 'figures/volcano_ko_vs_wt.png', bytes: 5100, modifiedAt: at },
    { path: 'results/sig_genes_ko_vs_wt.csv', bytes: 2400, modifiedAt: at },
  ];
  const graph = foldVersions(buildWorkGraph({ turns, files, project, kindOf: () => null, now: Date.parse(at) }));
  const layers = buildWorkLayers({ graph, turns, project, meanings: [], projectFiles: files, now: Date.parse(at) });
  return { layers, files };
}

test('parseAndGroundSynthesis grounds exact relative paths and work sources, rejects bare basenames/hallucinations, and preserves manual notes', () => {
  const { layers, files } = sampleLayers();
  const fp = projectWorkFingerprint(layers);
  assert.match(fp, /^[a-f0-9]{64}$/);
  const stepIds = [...layers.nodes.keys()].filter(id => id.startsWith('s:'));
  assert.ok(stepIds.length >= 2);

  const rawReply = '```json\n' + JSON.stringify({
    headline: 'KO drives immune depletion; paired model sensitivity confirms primary design',
    nodes: [
      {
        id: 'q1',
        kind: 'question',
        title: 'How does KO reshape gene expression?',
        summary: 'Quantify KO vs WT transcriptional shifts and check replicate structure.',
        files: ['data/raw_counts_mouseKO.csv', 'raw_counts_mouseKO.csv', 'nonexistent_hallucination.csv'],
        sources: [stepIds[0], 's:hallucinated-node'],
      },
      {
        id: 'a1',
        kind: 'anomaly',
        title: 'PC2 separates replicates 1-2 from 3-4 (27.9%)',
        summary: 'PCA shows strong KO vs WT split on PC1 (60.8%) plus a secondary replicate axis on PC2.',
        metrics: ['PC1 60.8%', 'PC2 27.9%'],
        files: ['figures/pca_qc.png', 'pca_qc.png', 'graph-notes.json', 'project-notes.md'],
        sources: [stepIds[0]],
      },
      {
        id: 'd1',
        kind: 'decision',
        title: 'Keep ~ condition primary after ~ pair + condition check',
        summary: 'Paired model retains 98.7% of primary DEGs without metadata evidence of true biological pairing.',
        alternative: 'Tested ~ pair + condition (retains 1,339 / 1,356 DEGs); avoided overfitting unverified pairing.',
        metrics: ['98.7% DEG overlap'],
        files: ['results/sig_genes_ko_vs_wt.csv'],
        sources: [stepIds[1]],
      },
      {
        id: 'f1',
        kind: 'finding',
        title: '766 immune genes down, 590 mitotic genes up',
        summary: 'KO depletes MHC-II/leukocyte immunity and elevates chromosome segregation.',
        metrics: ['766 down', '590 up'],
        files: ['figures/volcano_ko_vs_wt.png', 'results/sig_genes_ko_vs_wt.csv'],
        sources: [stepIds[1]],
      },
      {
        id: 'o1',
        kind: 'open',
        title: 'Confirm batch origin of replicates 1-2 vs 3-4',
        summary: 'Check wet-lab library preparation dates before pooling additional cohorts.',
        files: ['figures/pca_qc.png'],
        sources: [stepIds[0]],
      },
      {
        id: 'o2',
        kind: 'open',
        title: 'Ungrounded note without cited files or steps',
        summary: 'Must abstain cleanly rather than hijacking lines[0].',
        files: [],
        sources: [],
      },
    ],
    edges: [
      { from: 'q1', to: 'a1', relation: 'led-to', label: 'PCA QC inspection' },
      { from: 'a1', to: 'd1', relation: 'triggered', label: 'PC2 split -> paired check' },
      { from: 'd1', to: 'f1', relation: 'validated', label: '98.7% overlap confirmed' },
      { from: 'a1', to: 'o1', relation: 'raises', label: 'unexplained batch axis' },
      { from: 'o1', to: 'q1', relation: 'led-to', label: 'accidental cycle edge' },
    ],
  }) + '\n```';

  const { web, autoNotes } = parseAndGroundSynthesis(
    rawReply,
    { version: fp, agent: 'DeepSeek', model: '["deepseek-account","deepseek-flash"]', at },
    layers,
    files,
  );

  assert.equal(web.version, fp);
  assert.equal(web.model, 'deepseek-flash');
  assert.equal(web.nodes.length, 6);
  // Exact project relative paths grounded; bare basenames, hallucinated & metadata files dropped:
  assert.deepEqual(web.nodes[0].files, ['data/raw_counts_mouseKO.csv']);
  assert.deepEqual(web.nodes[1].files, ['figures/pca_qc.png']);
  assert.deepEqual(web.nodes[2].files, ['results/sig_genes_ko_vs_wt.csv']);
  assert.deepEqual(web.nodes[0].sources, [stepIds[0]]);
  assert.equal(autoNotes.length, 1);
  assert.equal(autoNotes[0].conversation, autoNoteConversation);

  // Layout breaks the o1 -> q1 cycle, orders ranks left-to-right, and avoids card overlap:
  const scene = layoutInquiryWeb(web);
  assert.equal(scene.items.length, 6);
  const byId = new Map(scene.items.map(i => [i.id, i]));
  assert.ok(byId.get('q1').rank < byId.get('a1').rank);
  assert.ok(byId.get('a1').rank < byId.get('d1').rank);
  assert.ok(byId.get('d1').rank < byId.get('f1').rank);
  for (let i = 0; i < scene.items.length; i++) {
    for (let j = i + 1; j < scene.items.length; j++) {
      const a = scene.items[i], b = scene.items[j];
      const overlapX = a.x < b.x + b.width && b.x < a.x + a.width;
      const overlapY = a.y < b.y + b.height && b.y < a.y + a.height;
      assert.equal(overlapX && overlapY, false, `Cards ${a.id} and ${b.id} must not overlap`);
    }
  }

  // Causal neighborhood traces upstream and downstream cleanly:
  const hood = causalNeighborhood(web, 'd1');
  assert.ok(hood.upstream.has('a1'));
  assert.ok(hood.upstream.has('q1'));
  assert.ok(hood.downstream.has('f1'));

  // Saving synthesized web preserves manual user MapNotes while replacing stale autoNotes:
  const lineNode = layers.nodes.get('l:dge-run');
  const scope = noteScope(layers, lineNode);
  const manualNote = {
    node: stepIds[0],
    version: noteScope(layers, layers.nodes.get(stepIds[0])).version,
    title: 'Manual QC note',
    meaning: 'Hand-pinned by researcher.',
    open: '',
    sources: [stepIds[0]],
    agent: 'Researcher',
    model: null,
    conversation: 'manual-conv',
    turn: 't-manual',
    at,
  };
  const withManual = changeMapNote(null, stepIds[0], manualNote);
  const combined = writeSynthesizedGraphNotes(withManual, web, autoNotes);
  assert.deepEqual(readInquiryWeb(combined), web);
  const savedNotes = readMapNotes(combined);
  assert.equal(savedNotes.length, 2);
  assert.ok(savedNotes.some(n => n.conversation === 'manual-conv' && n.title === 'Manual QC note'));
  assert.ok(savedNotes.some(n => n.conversation === autoNoteConversation && n.version === scope.version));

  // Manual changeMapNote afterwards also preserves data.web!
  const afterManualRemove = changeMapNote(combined, stepIds[0], null);
  assert.deepEqual(readInquiryWeb(afterManualRemove), web);
  assert.equal(readMapNotes(afterManualRemove).length, 1);

  // Unified Activity Map binding & smart folding: stretches milestones/heroes and stacks secondary files:
  const extraFiles = [
    ...files,
    { path: 'results/deseq2_all.csv', bytes: 3100, modifiedAt: at },
    { path: 'results/sample_qc.csv', bytes: 800, modifiedAt: at },
    { path: 'figures/heatmap_top30.png', bytes: 3900, modifiedAt: at },
    { path: 'scripts/run_dge.R', bytes: 1900, modifiedAt: at },
  ];
  const richTurns = [
    {
      agent: 'Claude Code',
      conversationId: 'dge-run',
      conversationTitle: 'Mouse KO DGE analysis',
      turn: {
        id: 't1',
        state: 'completed',
        sentAt: at,
        startedAt: at,
        endedAt: at,
        text: 'Run full DGE workflow',
        steps: [
          { kind: 'tool', at, id: 'step-qc', tool: 'bash', title: 'Write QC & tables', input: 'Rscript scripts/run_dge.R', state: 'completed',
            files: ['figures/pca_qc.png', 'figures/volcano_ko_vs_wt.png', 'figures/heatmap_top30.png', 'results/sig_genes_ko_vs_wt.csv', 'results/deseq2_all.csv', 'results/sample_qc.csv'] },
          { kind: 'text', at, text: 'Completed workflow.' },
        ],
        model: 'test-model',
        omitted: 0,
      },
    },
  ];
  const richGraph = foldVersions(buildWorkGraph({ turns: richTurns, files: extraFiles, project: { root: '/MouseKO' }, kindOf: () => null, now: Date.parse(at) }));
  const richLayers = buildWorkLayers({ graph: richGraph, turns: richTurns, project: { root: '/MouseKO' }, meanings: [], projectFiles: extraFiles, now: Date.parse(at) });
  const binding = bindInquiryToLayers(richLayers, web);
  assert.ok(binding.pivots.length >= 2);
  const openIds = new Set(['l:dge-run', 'a:dge-run/t1']);
  const smartScene = layoutLayers(richLayers, openIds, { smartFold: true, inquiry: binding, figure: p => p.endsWith('.png') });
  const rawScene = layoutLayers(richLayers, openIds, { smartFold: false, figure: p => p.endsWith('.png') });
  assert.ok(smartScene.items.some(i => i.kind === 'bundle' && i.id.includes('|smart|')), 'Secondary outputs should smart-stack into expandable decks');
  assert.ok(smartScene.items.some(i => i.kind === 'claim' && i.ref === 'open:o1'), 'Grounded synthesized open question should appear on the unified map');
  assert.ok(binding.abstained.some(a => a.inquiry.id === 'o2' && a.reason === 'missing-line-target'), 'Ungrounded open node must abstain instead of hijacking lines[0]');
  assert.ok(smartScene.height <= rawScene.height, 'Smart-folded frame should be at least as compact vertically as raw unfolded frame');
});

test('project.graph.synthesize runs background sub-agent without polluting foreground conversations or clobbering dirty drafts', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-inquiry-web-')));
  const projDir = path.join(root, 'study');
  await fs.mkdir(path.join(projDir, 'results'), { recursive: true });
  await fs.writeFile(path.join(projDir, 'results', 'summary.csv'), 'gene,log2FC\nCd74,-9.79\n');

  let runnerCalls = 0;
  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.state'),
    port: 0,
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
    graphSynthesis: {
      runner: async ({ prompt }) => {
        runnerCalls++;
        assert.match(prompt, /summary\.csv/);
        return {
          agent: 'SubAgent',
          model: 'synth-v1',
          text: JSON.stringify({
            headline: 'Cd74 strongly depleted in KO summary table',
            nodes: [
              { id: 'q1', kind: 'question', title: 'Check Cd74 shift', summary: 'Inspect summary.csv for MHC-II depletion.', files: ['results/summary.csv'], sources: [] },
              { id: 'd1', kind: 'decision', title: 'Apply |log2FC| >= 1 cutoff', summary: 'Retain high-magnitude expression changes.', alternative: 'Unfiltered padj-only threshold included noisy small shifts.', files: ['results/summary.csv'], sources: [] },
              { id: 'f1', kind: 'finding', title: 'Cd74 drops by log2FC -9.79', summary: 'Strongest MHC-II reduction observed.', metrics: ['Cd74 -9.79'], files: ['results/summary.csv'], sources: [] },
            ],
            edges: [
              { from: 'q1', to: 'd1', relation: 'led-to', label: 'set effect threshold' },
              { from: 'd1', to: 'f1', relation: 'validated', label: 'confirmed depletion' },
            ],
          }),
        };
      },
    },
  }).start();
  t.after(async () => {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const client = new RhoClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await client.call('project.open', { path: 'study' });

  // Append structured notes so the project has recorded claims & file lineage.
  await client.call('notes.append', {
    projectId,
    changeId: 'notes-1',
    title: 'KO MHC-II check',
    body: '### Key results\n- Cd74 drops to -9.79 in `results/summary.csv`.\n',
  });

  const status = await client.call('project.graph.synthesize', { projectId, wait: true, force: true });
  assert.equal(status.state, 'ready');
  assert.equal(status.agent, 'SubAgent');
  assert.ok(runnerCalls >= 1);

  // Verify graph-notes.json was written cleanly and zero foreground conversations were created!
  const snap = await client.call('observation.snapshot', { projectId });
  assert.equal(snap.conversations.length, 0, 'Background synthesis must never pollute foreground conversations');

  const rawDoc = await fs.readFile(path.join(projDir, mapNotesPath), 'utf8');
  const web = readInquiryWeb(rawDoc);
  assert.ok(web);
  assert.equal(web.headline, 'Cd74 strongly depleted in KO summary table');
  assert.equal(web.nodes.length, 3);
  assert.deepEqual(web.nodes[2].files, ['results/summary.csv']);

  // Dirty shared draft protection: open graph-notes.json and leave an unsaved edit, then force synthesis.
  const opened = await client.call('document.open', { projectId, path: mapNotesPath });
  await client.call('document.edit', {
    projectId,
    documentId: opened.id,
    expectedRevision: opened.revision,
    expectedVersion: opened.version,
    changeId: 'dirty-draft-1',
    undoGroup: 'dirty-draft-1',
    edits: [{ from: 0, to: 0, insert: ' ' }],
  });
  const dirtyAttempt = await client.call('project.graph.synthesize', { projectId, wait: true, force: true });
  assert.equal(dirtyAttempt.state, 'failed');
  assert.match(dirtyAttempt.error ?? '', /draft/i);
});
