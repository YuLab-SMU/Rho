import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { suggestEpistemicStance } from '@rho-workspace/plugin-annotations';
import { auditFigureIntegrity, injectAgentFiducialOverlay } from '@rho-workspace/plugin-figures';
import { buildPerspectiveSummary, detectPartialPropagationRisks, formatPerspectiveDigestLines } from '../dist/perspective.js';
import { normalizeVisualNote, VisualLensService } from '../dist/visual/service.js';

// Minimal 1x1 red PNG buffer for offline raster contact-sheet tests
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('Phase 1: suggestEpistemicStance classifies audit/defer, revise, protect, and compare deterministically', () => {
  assert.equal(suggestEpistemicStance('Check if hospital_center_batch exists; if missing, defer without editing.').stance, 'audit');
  assert.equal(suggestEpistemicStance('Switch ADT normalization to dsb and recompute WNN downstream.').stance, 'revise');
  assert.equal(suggestEpistemicStance('Keep outputs/k_single_omics/ intact; do not touch this baseline.').stance, 'protect');
  assert.equal(suggestEpistemicStance('Compare S0 vs S1 cluster purity side-by-side and explain why they differ.').stance, 'compare');
  assert.equal(suggestEpistemicStance('这个异常簇是否缺少协变量，若缺少则暂缓修改？').stance, 'audit');
  assert.equal(suggestEpistemicStance('请将口径改为纯度 >= 30% 并重算下游聚类与主图。').stance, 'revise');
  assert.equal(suggestEpistemicStance('纯单组学对照分支，严禁修改，保持原样。').stance, 'protect');
});

test('Phase 1: AST partial-propagation detector catches upstream-newer-than-downstream silent partial overwrite', () => {
  const ast = new Map([
    ['scripts/normalize_adt.py', { staticReads: ['data/raw.tsv'], staticWrites: ['outputs/adt_norm.npz'] }],
    ['scripts/build_wnn.py', { staticReads: ['outputs/adt_norm.npz'], staticWrites: ['outputs/wnn_clusters.tsv'] }],
    ['scripts/plot_panel.py', { staticReads: ['outputs/wnn_clusters.tsv'], staticWrites: ['outputs/panel.png'] }],
  ]);
  // Simulate partial overwrite: normalize_adt updated adt_norm.npz at t=100_000 while wnn_clusters.tsv stayed at t=10_000
  const mtimes = new Map([
    ['data/raw.tsv', 5_000],
    ['outputs/adt_norm.npz', 100_000],
    ['outputs/wnn_clusters.tsv', 10_000],
    ['outputs/panel.png', 10_500],
  ]);
  const risks = detectPartialPropagationRisks(ast, mtimes, { settleMs: 2000 });
  assert.equal(risks.length, 1);
  assert.equal(risks[0].scriptPath, 'scripts/build_wnn.py');
  assert.equal(risks[0].upstreamPath, 'outputs/adt_norm.npz');
  assert.equal(risks[0].downstreamPath, 'outputs/wnn_clusters.tsv');

  // Once downstream is recomputed (t=105_000), risk clears cleanly to 0
  mtimes.set('outputs/wnn_clusters.tsv', 105_000);
  mtimes.set('outputs/panel.png', 106_000);
  assert.equal(detectPartialPropagationRisks(ast, mtimes, { settleMs: 2000 }).length, 0);
});

test('Phase 1: formatPerspectiveDigestLines emits compact stance/person/drift/partial lines only when active', () => {
  const lines = formatPerspectiveDigestLines(
    {
      person: {
        connected: true,
        page: 'studio',
        workspace: 'workspace',
        activeViewId: 'v1',
        updatedAt: '2026-12-14T22:00:00Z',
        visiblePanes: [{ id: 'v1', component: 'rho.media', path: 'outputs/panel.png', active: true }],
        unseenOutputs: ['outputs/panel_v2.png'],
      },
      legibility: {
        flipped: ['outputs/panel_v2.png'],
        intactK: ['outputs/k_branch/rna_qc.tsv'],
        openOrDeferred: [],
        viewDrift: [{ paneId: 'v1', paneTitle: 'panel.png', displayedPath: 'outputs/panel.png', newerSiblingPath: 'outputs/panel_v2.png', reason: 'drift' }],
        partialPropagationRisks: [{ scriptPath: 's.py', upstreamPath: 'a.npz', downstreamPath: 'b.tsv', upstreamAt: 20000, downstreamAt: 1000, reason: 'stale' }],
      },
    },
    [{ annotationId: 'n1', anchorSummary: 'tbl', preview: 'check', unread: true, handedOff: true, stance: 'audit' }],
  );
  assert.ok(lines.some(l => l.startsWith('STANCE=audit:')));
  assert.ok(lines.some(l => l.startsWith('PERSON_VIEW: studio')));
  assert.ok(lines.some(l => l.startsWith('VIEW_DRIFT:')));
  assert.ok(lines.some(l => l.startsWith('PARTIAL_PROPAGATION:')));
});

test('Phase 1: buildPerspectiveSummary summarizes claim grounding counts without adding digest noise', () => {
  const layers = {
    root: 'ws',
    nodes: new Map([
      ['ws', { id: 'ws', level: 'workspace', parent: null, children: [], title: 'ws', start: 0, end: 0, running: false, steps: 0, failed: 0 }],
    ]),
    touches: [],
    artifacts: new Map(),
    claims: [
      { id: 'c1', line: 'l1', kind: 'finding', text: 'made claim', statement: { kind: 'finding', text: 'made claim', line: 1 }, paths: ['a.csv'], written: 's1', ground: 'made' },
      { id: 'c2', line: 'l1', kind: 'finding', text: 'named claim', statement: { kind: 'finding', text: 'named claim', line: 2 }, paths: ['b.csv'], written: null, ground: 'named' },
      { id: 'c3', line: 'l1', kind: 'choice', text: 'unlinked prose', statement: { kind: 'choice', text: 'unlinked prose', line: 3 }, paths: [], written: null, ground: 'none' },
      { id: 'c4', line: 'l1', kind: 'finding', text: 'second unlinked', statement: { kind: 'finding', text: 'second unlinked', line: 4 }, paths: [], written: null, ground: 'none' },
    ],
  };
  const summary = buildPerspectiveSummary({
    layers,
    openNotes: [],
    scriptAst: new Map(),
    diskModifiedMs: new Map(),
    unconsumedInputs: [],
    pendingOperationsCount: 0,
  });
  assert.deepEqual(summary.legibility.claimGrounding, { made: 1, named: 1, ungrounded: 2, total: 4 });
  assert.deepEqual(formatPerspectiveDigestLines(summary, []), []);
});

test('Phase 2: auditFigureIntegrity detects 29/30 label permutation mismatch, axis clip, and non-finite drops with zero false positives on clean figures', () => {
  const genes = Array.from({ length: 30 }, (_, i) => `G${i + 1}`);
  const shifted = [...genes.slice(1), genes[0]]; // 30/30 shifted (or swap 29/30)
  const record = {
    schema: 'rho.figure/1',
    describer: 'test',
    size: { width: 640, height: 480, units: 'px' },
    versions: {},
    seconds: 0.1,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><rect width="640" height="480" fill="#fff"/></svg>',
    problems: [],
    units: [],
    figure: {
      kind: 'heatmap',
      plots: [{
        plot: 0,
        labels: {},
        panels: [{ panel: 0, facets: {} }],
        facet: 'none',
        coord: 'cartesian',
        scales: [{ aesthetic: 'y', title: 'Gene', breaks: shifted, values: shifted }],
        positions: {
          y: { discrete: true, levels: genes },
          x: { discrete: false, range: [0, 10] },
        },
      }],
      layers: [{
        plot: 0,
        layer: 0,
        geom: 'point',
        stat: 'identity',
        position: 'identity',
        mapping: { x: 'score' },
        constants: {},
        source: 's0',
        marks: 3,
        units: 1,
        bound: 'mark',
      }],
    },
    marks: [{ panel: [0, 0, 0], group: [0, 0, 0], row: [0, 1, 2], columns: [{ name: 'x', type: 'number', values: [2, 5, 14.5] }] }],
    sources: [{
      id: 's0',
      rows: 4,
      columnsTotal: 2,
      key: 'sample_id',
      index: [0, 1, 2, 3],
      columns: [
        { name: 'sample_id', type: 'text', values: ['S1', 'S2', 'S3_OUTLIER', 'S4_NAN'] },
        { name: 'score', type: 'number', values: [2, 5, 14.5, null] },
      ],
    }],
  };

  const report = auditFigureIntegrity(record);
  assert.equal(report.ok, false);
  const kinds = new Set(report.issues.map(i => i.kind));
  assert.ok(kinds.has('label-key-permutation-mismatch'));
  assert.ok(kinds.has('coord-clip-omission'));
  assert.ok(kinds.has('silent-nonfinite-drop'));

  const overlaid = injectAgentFiducialOverlay(record.svg, report.issues, { pinnedKeys: ['S3_OUTLIER'] });
  assert.ok(overlaid.includes('data-rho-agent-overlay="1"'));
  assert.ok(overlaid.includes('!LABEL_MISMATCH'));
  assert.ok(overlaid.includes('★ PINNED: S3_OUTLIER'));

  // Clean control figure (visual-noop) must produce 0 issues
  const cleanRecord = structuredClone(record);
  cleanRecord.figure.plots[0].scales[0].breaks = [...genes];
  cleanRecord.figure.plots[0].positions.x.range = [0, 20];
  cleanRecord.figure.layers[0].marks = 4;
  cleanRecord.sources[0].columns[1].values = [2, 5, 14.5, 8];
  const cleanReport = auditFigureIntegrity(cleanRecord);
  assert.equal(cleanReport.ok, true);
  assert.equal(cleanReport.issues.length, 0);
});

test('Phase 2: VisualLensService mode="scan" generates dual-track high-density Agent Contact Sheet (node/PIL & table strips)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-scan-test-'));
  const lens = new VisualLensService();
  try {
    await fs.mkdir(path.join(dir, 'outputs'), { recursive: true });
    await fs.writeFile(path.join(dir, 'outputs', 'wnn_panel.png'), TINY_PNG);
    await fs.writeFile(
      path.join(dir, 'outputs', 'cluster_audit.csv'),
      'cluster_label,n_cells,purity\nB_NK_Chimera_CD15pos,1797,0.575\nT_cell,3200,0.98\n',
    );
    const project = { id: 'p-scan', root: dir, name: 'scan-test' };
    // Force Track 2 zero-Chromium fast path (works identically in headless Docker containers)
    const res = await lens.read('http://127.0.0.1:0', project, {
      projectId: 'p-scan',
      mode: 'scan',
      preset: 'integrity',
      target: 'node',
      format: 'webp',
      note: 'Verify S0 stale chimera panel was replaced by S1 dsb split',
    }, {
      openNotes: [{
        annotationId: 'n-chimera',
        anchorSummary: 'outputs/cluster_audit.csv rows:B_NK_Chimera_CD15pos',
        preview: 'Split chimera cluster',
        unread: true,
        handedOff: true,
        path: 'outputs/cluster_audit.csv',
        locus: 'rows:B_NK_Chimera_CD15pos',
        stance: 'revise',
      }],
    });
    assert.equal(res.mode, 'scan');
    assert.equal(res.source, 'agent-scan-node');
    assert.equal(res.address.note, 'Verify-S0-stale-chimera-panel-was-replaced-by-S1-dsb-split');
    assert.ok(res.scan);
    assert.equal(res.scan.tiles.length, 1);
    assert.equal(res.scan.tiles[0].path, 'outputs/wnn_panel.png');
    assert.equal(res.scan.tableStrips.length, 1);
    assert.equal(res.scan.tableStrips[0].pinnedRows.length, 1);
    assert.equal(res.scan.tableStrips[0].pinnedRows[0].cluster_label, 'B_NK_Chimera_CD15pos');
    if (res.image) {
      assert.equal(res.pixelSource, 'agent-scan-pil');
      assert.ok(res.image.bytes > 0 && res.image.bytes < 350_000);
    }
  } finally {
    await lens.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Phase 2: normalizeVisualNote preserves annotation IDs verbatim and normalizes free-form labels safely', () => {
  assert.equal(normalizeVisualNote('handoff-decision-note-1'), 'handoff-decision-note-1');
  assert.equal(normalizeVisualNote('note:v2@anchor_3.1'), 'note:v2@anchor_3.1');
  assert.equal(
    normalizeVisualNote('Verify S0 stale chimera panel was replaced by S1 dsb split'),
    'Verify-S0-stale-chimera-panel-was-replaced-by-S1-dsb-split',
  );
  assert.equal(normalizeVisualNote('检查 S0->S1 聚类分化\n换行'), '检查-S0-S1-聚类分化-换行');
  assert.equal(normalizeVisualNote('   \n\t  '), undefined);
  assert.equal(normalizeVisualNote('!!!///'), 'note');
  assert.ok((normalizeVisualNote('a '.repeat(120)) ?? '').length <= 128);
});

test('Phase 3: CLI-parameterized R/Python/Bash/JS workspace roots fold cleanly and trigger PARTIAL_PROPAGATION', async () => {
  const { parseScriptAstLineage } = await import('../dist/graph/ast-lineage.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-cli-ast-'));
  try {
    const scope = { root: dir };
    const rStep1 = await parseScriptAstLineage([
      'args <- commandArgs(trailingOnly = TRUE)',
      'ws <- if (length(args) >= 1) args[1] else "."',
      'cfg <- fromJSON(file.path(ws, "configs/active_analysis_config.json"))',
      'raw <- read.delim(file.path(ws, "data/omics/drugs_raw.tsv"))',
      'write.table(raw, file.path(ws, "outputs/c1_models/drug_dss_matrix.tsv"))',
    ].join('\n'), 'r', scope);
    assert.deepEqual(rStep1.staticReads, ['configs/active_analysis_config.json', 'data/omics/drugs_raw.tsv']);
    assert.deepEqual(rStep1.staticWrites, ['outputs/c1_models/drug_dss_matrix.tsv']);

    const rStep2 = await parseScriptAstLineage([
      'args <- commandArgs(trailingOnly = TRUE)',
      'ws <- ifelse(length(args) >= 1, args[1], ".")',
      'dss <- read.delim(file.path(ws, "outputs/c1_models/drug_dss_matrix.tsv"))',
      'writeLines("<svg/>", file.path(ws, "deliverables/volcano.svg"))',
    ].join('\n'), 'r', scope);
    assert.deepEqual(rStep2.staticReads, ['outputs/c1_models/drug_dss_matrix.tsv']);
    assert.deepEqual(rStep2.staticWrites, ['deliverables/volcano.svg']);

    const pySysArgv = await parseScriptAstLineage([
      'import sys, json, numpy as np, pandas as pd',
      'from pathlib import Path',
      'ws = (Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")).resolve()',
      'cfg = json.loads((ws / "configs/active_analysis_config.json").read_text())',
      'adt = np.load(ws / "outputs/c1_norm/adt_normalized.npz")',
      'pd.DataFrame().to_csv(ws / "outputs/c1_wnn/wnn_clusters.tsv", sep="\\t")',
    ].join('\n'), 'python', scope);
    assert.deepEqual(pySysArgv.staticReads, ['configs/active_analysis_config.json', 'outputs/c1_norm/adt_normalized.npz']);
    assert.deepEqual(pySysArgv.staticWrites, ['outputs/c1_wnn/wnn_clusters.tsv']);

    const pyArgparse = await parseScriptAstLineage([
      'import argparse, pandas as pd',
      'from pathlib import Path',
      'ap = argparse.ArgumentParser()',
      'ap.add_argument("--workspace", default=".")',
      'opts = ap.parse_args()',
      'root = Path(opts.workspace)',
      'df = pd.read_csv(root / "outputs/c1_wnn/wnn_clusters.tsv")',
      'df.to_csv(root / "deliverables/summary.csv")',
    ].join('\n'), 'python', scope);
    assert.deepEqual(pyArgparse.staticReads, ['outputs/c1_wnn/wnn_clusters.tsv']);
    assert.deepEqual(pyArgparse.staticWrites, ['deliverables/summary.csv']);

    const shScript = await parseScriptAstLineage([
      'WS="${1:-.}"',
      'cat "$WS/outputs/c1_wnn/wnn_clusters.tsv" > "$WS/deliverables/copied.tsv"',
    ].join('\n'), 'bash', scope);
    assert.deepEqual(shScript.staticReads, ['outputs/c1_wnn/wnn_clusters.tsv']);
    assert.deepEqual(shScript.staticWrites, ['deliverables/copied.tsv']);

    // Verify dynamic conditional file choice (non-root fallback) does NOT false-fold
    const nonRootCond = await parseScriptAstLineage(
      'p <- if (length(args) >= 1) args[1] else "data/fallback.csv"\nread.csv(p)',
      'r',
      scope,
    );
    assert.deepEqual(nonRootCond.staticReads, []);

    // Verify PARTIAL_PROPAGATION fires on the CLI-parameterized R DAG when step 1 output is newer than step 2 output
    const astMap = new Map([
      ['scripts/02_dss.R', rStep1],
      ['scripts/04_volcano.R', rStep2],
    ]);
    const mtimes = new Map([
      ['outputs/c1_models/drug_dss_matrix.tsv', 50_000],
      ['deliverables/volcano.svg', 10_000],
    ]);
    const risks = detectPartialPropagationRisks(astMap, mtimes, { settleMs: 2000 });
    assert.equal(risks.length, 1);
    assert.equal(risks[0].scriptPath, 'scripts/04_volcano.R');
    assert.equal(risks[0].upstreamPath, 'outputs/c1_models/drug_dss_matrix.tsv');
    assert.equal(risks[0].downstreamPath, 'deliverables/volcano.svg');
    assert.equal(risks[0].kind, 'mtime_skew');

    // Verify Track-2 digest_skew catches stale downstream when mtimes are completely equalized (e.g. git checkout/tar)
    const equalMtimes = new Map([
      ['outputs/c1_models/drug_dss_matrix.tsv', 10_000],
      ['deliverables/volcano.svg', 10_000],
    ]);
    assert.equal(detectPartialPropagationRisks(astMap, equalMtimes).length, 0);
    const hUpS0 = 'a'.repeat(64);
    const hUpS1 = 'b'.repeat(64);
    const hDownS0 = 'c'.repeat(64);
    const hDownS1 = 'd'.repeat(64);
    const s0Baseline = { files: new Map([['outputs/c1_models/drug_dss_matrix.tsv', hUpS0], ['deliverables/volcano.svg', hDownS0]]), at: 1000 };
    const digestRisks = detectPartialPropagationRisks(astMap, equalMtimes, {
      artifactDigests: new Map([['outputs/c1_models/drug_dss_matrix.tsv', hUpS1], ['deliverables/volcano.svg', hDownS0]]),
      recordedBaselines: [s0Baseline],
    });
    assert.equal(digestRisks.length, 1);
    assert.equal(digestRisks[0].kind, 'digest_skew');
    assert.equal(digestRisks[0].downstreamPath, 'deliverables/volcano.svg');

    // Consistent converged pair (or rollback to S0) must produce 0 false positives
    const s1Baseline = { files: new Map([['outputs/c1_models/drug_dss_matrix.tsv', hUpS1], ['deliverables/volcano.svg', hDownS1]]), at: 2000 };
    assert.equal(detectPartialPropagationRisks(astMap, equalMtimes, {
      artifactDigests: new Map([['outputs/c1_models/drug_dss_matrix.tsv', hUpS0], ['deliverables/volcano.svg', hDownS0]]),
      recordedBaselines: [s0Baseline, s1Baseline],
    }).length, 0);
    assert.equal(detectPartialPropagationRisks(astMap, equalMtimes, {
      artifactDigests: new Map([['outputs/c1_models/drug_dss_matrix.tsv', hUpS1], ['deliverables/volcano.svg', hDownS1]]),
      recordedBaselines: [s0Baseline, s1Baseline],
    }).length, 0);

    // Script digest_skew: equalized mtime and tiny unpack jitter without sibling change still fire,
    // while genuine reruns (same-command rerun with changed sibling digest, or cross-turn past settleMs) do not.
    const multiOutAst = new Map([
      ['scripts/panel.py', {
        staticReads: ['data/in.csv'],
        staticWrites: ['results/rank.csv', 'reports/panel.png'],
      }],
    ]);
    const hScr0 = '1'.repeat(64);
    const hScr1 = '2'.repeat(64);
    const hCsv0 = '3'.repeat(64);
    const hPng0 = '4'.repeat(64);
    const hPng1 = '5'.repeat(64);
    const scrBaseline = [{ files: new Map([['scripts/panel.py', hScr0], ['results/rank.csv', hCsv0], ['reports/panel.png', hPng0]]), at: 1000 }];
    // Equalized mtime -> still fires for both outputs (here CSV when PNG already updated at same mtime also fires!).
    assert.equal(detectPartialPropagationRisks(multiOutAst, new Map([
      ['scripts/panel.py', 10_000], ['results/rank.csv', 10_000], ['reports/panel.png', 10_000],
    ]), {
      artifactDigests: new Map([['scripts/panel.py', hScr1], ['results/rank.csv', hCsv0], ['reports/panel.png', hPng0]]),
      recordedBaselines: scrBaseline,
      settleMs: 2000,
    }).length, 2);
    // Tiny 50ms unpack jitter with unchanged sibling -> still fires.
    assert.equal(detectPartialPropagationRisks(multiOutAst, new Map([
      ['scripts/panel.py', 10_000], ['results/rank.csv', 10_050], ['reports/panel.png', 10_050],
    ]), {
      artifactDigests: new Map([['scripts/panel.py', hScr1], ['results/rank.csv', hCsv0], ['reports/panel.png', hPng0]]),
      recordedBaselines: scrBaseline,
      settleMs: 2000,
    }).length, 2);
    // Same-command rerun (+390ms): sibling PNG changed digest while deterministic CSV kept baseline bytes -> suppressed.
    assert.equal(detectPartialPropagationRisks(multiOutAst, new Map([
      ['scripts/panel.py', 10_000], ['results/rank.csv', 10_390], ['reports/panel.png', 10_400],
    ]), {
      artifactDigests: new Map([['scripts/panel.py', hScr1], ['results/rank.csv', hCsv0], ['reports/panel.png', hPng1]]),
      recordedBaselines: scrBaseline,
      settleMs: 2000,
    }).length, 0);
    // Cross-turn rerun (+3000ms > settleMs): even single-output deterministic CSV rewrite -> suppressed.
    const singleOutAst = new Map([['scripts/calc.py', { staticReads: [], staticWrites: ['results/rank.csv'] }]]);
    assert.equal(detectPartialPropagationRisks(singleOutAst, new Map([
      ['scripts/calc.py', 10_000], ['results/rank.csv', 13_000],
    ]), {
      artifactDigests: new Map([['scripts/calc.py', hScr1], ['results/rank.csv', hCsv0]]),
      recordedBaselines: [{ files: new Map([['scripts/calc.py', hScr0], ['results/rank.csv', hCsv0]]), at: 1000 }],
      settleMs: 2000,
    }).length, 0);

    // Verify staticNotesInstructions is byte-identical across calls, <= 2600 B, and carries zero session/path entropy
    const { staticNotesInstructions } = await import('../dist/project-notes.js');
    const sA = staticNotesInstructions({ notebook: true, workGraph: true });
    const sB = staticNotesInstructions({ notebook: true, workGraph: true });
    assert.equal(sA, sB);
    assert.ok(Buffer.byteLength(sA, 'utf8') <= 2600, `staticNotesInstructions too large: ${Buffer.byteLength(sA)}B`);
    assert.doesNotMatch(sA, /Rho session c-|Project working folder \(cwd\):/);
    assert.match(sA, /ONLY inside `\.rho\/scratch\/`/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
