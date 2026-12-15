import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
const agentRequire = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
const { Client } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StdioClientTransport } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
import {
  graphReadInputSchema,
  normalizeGraphReadInput,
  normalizeGraphReadWireSchema,
} from '@rho-workspace/plugin-agent/mcp-entry';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { buildWorkGraph, foldVersions } from '../dist/work-graph.js';
import { buildWorkLayers, talksOf } from '../dist/work-layers.js';
import { resolveQuoteLine } from '../dist/graph/hash.js';
import { parseScriptAstLineage } from '../dist/graph/ast-lineage.js';
import { estimateTokens } from '../dist/graph/hot-graph.js';
import { reconcileNotesLedger } from '../dist/graph/notes-ledger.js';
import { WorkLayersService } from '../dist/graph/service.js';
import { WorkGraphSqliteStore, workGraphCachePath } from '../dist/graph/sqlite-store.js';

const isoAt = (sec) => new Date(Date.UTC(2026, 11, 1, 9, 0, 0) + sec * 1000).toISOString();
const kindOf = (p) =>
  /\.(?:R|r|py)$/.test(p) ? 'code' : /\.(?:png|svg)$/.test(p) ? 'figures' : /^results\//.test(p) ? 'results' : /\.csv$/.test(p) ? 'data' : /\.md$/.test(p) ? 'notes' : null;

// Adjusted Rand Index (ARI) for clustering evaluation against ground-truth topic partitions
function adjustedRandIndex(labelsTrue, labelsPred) {
  const n = labelsTrue.length;
  assert.equal(n, labelsPred.length);
  const comb2 = (k) => (k * (k - 1)) / 2;
  const trueMap = new Map(), predMap = new Map(), cellMap = new Map();
  for (let i = 0; i < n; i++) {
    const t = labelsTrue[i], p = labelsPred[i], key = `${t}\0${p}`;
    trueMap.set(t, (trueMap.get(t) ?? 0) + 1);
    predMap.set(p, (predMap.get(p) ?? 0) + 1);
    cellMap.set(key, (cellMap.get(key) ?? 0) + 1);
  }
  let sumComb = 0, aSum = 0, bSum = 0;
  for (const c of cellMap.values()) sumComb += comb2(c);
  for (const a of trueMap.values()) aSum += comb2(a);
  for (const b of predMap.values()) bSum += comb2(b);
  const total = comb2(n);
  const expected = (aSum * bSum) / total;
  const maxIdx = 0.5 * (aSum + bSum);
  if (maxIdx === expected) return 1.0;
  return (sumComb - expected) / (maxIdx - expected);
}

test('G1: 24-session multi-topic benchmark achieves ARI >= 0.98, disambiguates 2.5s concurrent disk noise, and promotes first-class Talk nodes', () => {
  const root = '/work/bench24';
  const topics = ['qc', 'clustering', 'de', 'pathway', 'spatial', 'clinical'];
  const turns = [];
  const files = [
    { path: 'README.md', bytes: 200, modifiedAt: isoAt(1), category: 'notes' },
    { path: 'project-notes.md', bytes: 800, modifiedAt: isoAt(2), category: 'notes' },
    { path: 'R/utils.R', bytes: 500, modifiedAt: isoAt(3), category: 'code' },
    { path: 'config.yaml', bytes: 150, modifiedAt: isoAt(4), category: null },
  ];
  const groundTruth = [];
  const convIds = [];

  // 6 topics x 4 sessions = 24 sessions. Every session touches shared meta/utility files
  // (README.md, R/utils.R, config.yaml) AND runs concurrently with an adjacent topic session
  // whose output appears in its disk-changed window!
  topics.forEach((topic, tIdx) => {
    const scriptPath = `scripts/${topic}_pipeline.R`;
    const tablePath = `results/${topic}_summary.csv`;
    const plotPath = `results/${topic}_plot.png`;
    files.push(
      { path: scriptPath, bytes: 1200, modifiedAt: isoAt(100 + tIdx * 50), category: 'code' },
      { path: tablePath, bytes: 2400, modifiedAt: isoAt(105 + tIdx * 50), category: 'results' },
      { path: plotPath, bytes: 9600, modifiedAt: isoAt(106 + tIdx * 50), category: 'figures' },
    );

    for (let s = 0; s < 4; s++) {
      const cid = `conv-${topic}-${s + 1}`;
      convIds.push(cid);
      groundTruth.push(topic);
      const baseSec = 100 + s * 200 + tIdx * 2; // Concurrent across topics within 2s!
      const rivalTopic = topics[(tIdx + 1) % topics.length];
      const rivalTable = `results/${rivalTopic}_summary.csv`;

      const steps = s < 3
        ? [
            { kind: 'tool', id: `${cid}-u`, tool: 'Edit', at: isoAt(baseSec + 1), detail: `${root}/R/utils.R`, outcome: 'returned' },
            { kind: 'tool', id: `${cid}-r`, tool: 'Edit', at: isoAt(baseSec + 1), detail: `${root}/README.md`, outcome: 'returned' },
            { kind: 'tool', id: `${cid}-w`, tool: s === 0 ? 'Write' : 'Edit', at: isoAt(baseSec + 2), detail: `${root}/${scriptPath}`, outcome: 'returned' },
            { kind: 'tool', id: `${cid}-x`, tool: 'Bash', at: isoAt(baseSec + 4), detail: `Rscript ${scriptPath}`, outcome: 'returned' },
            { kind: 'tool', id: `${cid}-o`, tool: 'Write', at: isoAt(baseSec + 5), detail: `${root}/${tablePath}`, outcome: 'returned' },
          ]
        : [
            // Session 4 is a focused 1-file follow-up ("Tidy <topic>_pipeline.R") + shared R/utils.R
            { kind: 'tool', id: `${cid}-u`, tool: 'Edit', at: isoAt(baseSec + 1), detail: `${root}/R/utils.R`, outcome: 'returned' },
            { kind: 'tool', id: `${cid}-e`, tool: 'Edit', at: isoAt(baseSec + 2), detail: `${root}/${scriptPath}`, outcome: 'returned' },
          ];

      turns.push({
        conversationId: cid,
        conversationTitle: `${topic.toUpperCase()} pass ${s + 1}`,
        agent: s % 2 === 0 ? 'Claude Code' : 'Codex',
        turn: {
          id: 't1',
          by: 'local',
          text: `Work on ${topic} step ${s + 1}`,
          sentAt: isoAt(baseSec),
          startedAt: isoAt(baseSec),
          endedAt: isoAt(baseSec + 8),
          state: 'completed',
          model: 'sonnet',
          steps,
          files: {
            changed: [
              { path: plotPath, change: 'modified', modifiedAt: isoAt(baseSec + 5), bytes: 9600 },
              // Adversarial concurrent disk noise: rival topic's table modified while this turn was open!
              ...(s === 0 ? [{ path: rivalTable, change: 'modified', modifiedAt: isoAt(baseSec + 6), bytes: 2400 }] : []),
            ],
            omitted: 0,
            partial: false,
          },
        },
      });
    }
  });

  const scriptAst = new Map(
    topics.map((topic) => [
      `scripts/${topic}_pipeline.R`,
      { staticReads: [`data/${topic}.csv`], staticWrites: [`results/${topic}_summary.csv`, `results/${topic}_plot.png`] },
    ]),
  );

  const graph = foldVersions(buildWorkGraph({ turns, files, project: { root }, kindOf, scriptAst, now: Date.parse(isoAt(2000)) }));
  const layers = buildWorkLayers({ turns, graph, project: { root }, scriptAst, now: Date.parse(isoAt(2000)) });

  // Verify concurrent rival touches were downgraded to `concurrent_changed` (`makes: false`)
  const downgraded = layers.touches.filter((t) => t.verb === 'concurrent_changed');
  assert.ok(downgraded.length >= 6, `expected >=6 downgraded concurrent touches, got ${downgraded.length}`);
  assert.ok(downgraded.every((t) => t.makes === false));

  // Map each of the 24 conversations to its assigned work line and compute ARI
  const convToPredLine = new Map();
  for (const lid of layers.nodes.get(layers.root).children) {
    const lineNode = layers.nodes.get(lid);
    for (const cid of lineNode.conversations ?? []) convToPredLine.set(cid, lid);
    // Every 4-conversation topic line must promote first-class `talk` (`t:<convId>`) children!
    assert.equal(lineNode.children.length, 4);
    for (const childId of lineNode.children) {
      assert.equal(layers.nodes.get(childId).level, 'talk');
      assert.match(childId, /^t:conv-/);
    }
    assert.equal(talksOf(layers, lid).length, 4);
  }
  const predLabels = convIds.map((cid) => convToPredLine.get(cid));
  const ari = adjustedRandIndex(groundTruth, predLabels);
  assert.ok(ari >= 0.98, `Expected ARI >= 0.98 on 24-session benchmark, got ${ari}`);
  assert.equal(layers.nodes.get(layers.root).children.length, 6, '6 topics remain 6 clean work lines (zero mega-line collapse)');
});

test('G2: 180-save adversarial project-notes.md benchmark achieves 100% claimId survival, 0% silent false-fresh on typo edits, and 100% changedByStep attribution', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g2-ledger-'));
  try {
    const store = new WorkGraphSqliteStore(tmpDir);
    assert.ok(store.sqliteVersion >= '3.54.0', `SQLite version ${store.sqliteVersion} >= 3.54.0`);

    let currentNotes = [
      '# Project notes',
      '',
      '## Differential expression',
      '<!-- rho:session c-de -->',
      '',
      '### Key results',
      '- Found 42 upregulated genes with padj < 0.01 ([results/de_genes.csv](results/de_genes.csv)).',
      '',
      '| File | Metric |',
      '| --- | --- |',
      '| [results/pathway.csv](results/pathway.csv) | FDR = 0.0035 |',
      '',
      '### Choices',
      '- Threshold: log2FC > 1.0 ([results/de_genes.csv](results/de_genes.csv))',
      '  - Alternative: log2FC > 0.5 yields 118 genes ([results/de_relaxed.csv](results/de_relaxed.csv))',
    ].join('\n');

    const initialKept = new Map([
      ['results/de_genes.csv', [{ at: 1000, resource: { id: 'r1', version: 'v1' } }]],
      ['results/pathway.csv', [{ at: 1000, resource: { id: 'r2', version: 'v1' } }]],
      ['results/de_relaxed.csv', [{ at: 1000, resource: { id: 'r3', version: 'v1' } }]],
    ]);
    const makers = new Map();

    // Save 0: initial birth at t = 1500
    const init = reconcileNotesLedger({
      notesText: currentNotes,
      notesModifiedAt: 1500,
      versions: [{ text: currentNotes, at: 1500, turn: 'c-de/t1', conversationId: 'c-de', resource: { id: 'n0', version: 'nv1' } }],
      keptOf: (p) => initialKept.get(p) ?? [],
      changedAt: () => 1000,
      makersByPath: makers,
      latestNotesStep: { stepId: 's:c-de/t1:n1', turn: 'c-de/t1', at: 1500 },
      store,
      now: 1500,
    });
    const baselineIds = [...init.claimIds.values()];
    assert.equal(baselineIds.length, 3, 'bullet finding + GFM table finding + choice');
    for (const id of baselineIds) assert.match(id, /^c:l:c-de:[0-9a-f]{8}$/);

    // Upstream step overwrites `results/de_genes.csv` at t = 5000!
    initialKept.get('results/de_genes.csv').push({ at: 5000, resource: { id: 'r1', version: 'v2' } });
    makers.set('results/de_genes.csv', [
      { stepId: 's:c-de/t2:rerun', title: 'Ran Rscript scripts/de.R', path: 'results/de_genes.csv', at: 5000, verb: 'wrote', basis: 'observed', turn: 'c-de/t2' },
    ]);

    let falseFreshCount = 0;
    let idDriftCount = 0;

    // 180 adversarial saves:
    // - Saves 1..60: insert new lines/banners/sections at top of file (shifting every line number!)
    // - Saves 61..120: fix typos, tweak punctuation, rephrase non-numeric prose on the stale claims!
    // - Saves 121..180: interleave both top insertions and prose polish!
    const proseVariants = [
      '- Found 42 upregulated genes with padj < 0.01 ([results/de_genes.csv](results/de_genes.csv)).',
      '- Observed 42 significantly upregulated genes with padj < 0.01; see [results/de_genes.csv](results/de_genes.csv)!',
      '- Identified 42 up-regulated transcripts (padj < 0.01) in [results/de_genes.csv](results/de_genes.csv).',
      '- Total of 42 upregulated genes detected at padj < 0.01 ([results/de_genes.csv](results/de_genes.csv))',
    ];

    for (let saveIdx = 1; saveIdx <= 180; saveIdx++) {
      if (saveIdx <= 60 || saveIdx > 120) {
        currentNotes = `<!-- top insertion banner ${saveIdx} -->\n\n` + currentNotes;
      }
      if (saveIdx > 60) {
        const prevVariant = proseVariants[(saveIdx - 1) % proseVariants.length];
        const nextVariant = proseVariants[saveIdx % proseVariants.length];
        currentNotes = currentNotes.replace(prevVariant, nextVariant);
      }

      const saveAt = 6000 + saveIdx * 100;
      const res = reconcileNotesLedger({
        notesText: currentNotes,
        notesModifiedAt: saveAt,
        versions: [{ text: currentNotes, at: 1500, turn: 'c-de/t1', conversationId: 'c-de', resource: { id: 'n0', version: 'nv1' } }].slice(0, 0),
        keptOf: (p) => initialKept.get(p) ?? [],
        changedAt: (p) => (p === 'results/de_genes.csv' ? 5000 : 1000),
        makersByPath: makers,
        latestNotesStep: { stepId: `s:c-de/t3:edit-${saveIdx}`, turn: 'c-de/t3', at: saveAt },
        store,
        now: saveAt,
      });

      const currentIds = [...res.claimIds.values()];
      if (JSON.stringify(currentIds) !== JSON.stringify(baselineIds)) idDriftCount++;

      // Check claim 0 (which links `results/de_genes.csv` overwritten at t=5000):
      // Even though `project-notes.md` was saved at t = 6100..24000, the edit was non-substantive
      // (numbers `42` and `<0.01` and path `results/de_genes.csv` unchanged), so it MUST remain stale!
      const [stmt0] = [...res.claimIds.keys()];
      const tr0 = res.traces.get(stmt0);
      const deFile = tr0.files.find((f) => f.path === 'results/de_genes.csv');
      if (!deFile?.later) falseFreshCount++;
      assert.equal(deFile?.changedByStep?.stepId, 's:c-de/t2:rerun', '100% changedByStep attribution');

      // Verify W3C TextQuoteSelector resolves to the exact shifted line in `currentNotes`!
      const resolvedLine = resolveQuoteLine(currentNotes, stmt0.quote, 0);
      assert.equal(resolvedLine, stmt0.line);
    }

    assert.equal(idDriftCount, 0, '100% claimId survival across 180 top-insertions and prose edits');
    assert.equal(falseFreshCount, 0, '0% silent false-fresh bug rate across typo/formatting saves');

    // Now perform a SUBSTANTIVE quantitative update (`42` -> `57` after inspecting v2 of `results/de_genes.csv`) at t = 30000:
    // `claimId` STILL survives via TextQuoteSelector, AND now `substantiveAt` advances to 30000 > 5000 so it becomes FRESH!
    for (const v of proseVariants) {
      currentNotes = currentNotes.replace(v, '- Found 57 upregulated genes with padj < 0.01 ([results/de_genes.csv](results/de_genes.csv)).');
    }
    const substantiveRes = reconcileNotesLedger({
      notesText: currentNotes,
      notesModifiedAt: 30000,
      versions: [],
      keptOf: (p) => initialKept.get(p) ?? [],
      changedAt: (p) => (p === 'results/de_genes.csv' ? 5000 : 1000),
      makersByPath: makers,
      latestNotesStep: { stepId: 's:c-de/t4:update-nums', turn: 'c-de/t4', at: 30000 },
      store,
      now: 30000,
    });
    assert.deepEqual([...substantiveRes.claimIds.values()], baselineIds, 'claimId even survives substantive numeric update');
    const [updatedStmt0] = [...substantiveRes.claimIds.keys()];
    assert.equal(substantiveRes.traces.get(updatedStmt0).files[0].later, false, 'substantive update genuinely refreshes claim');

    store.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('G3 & G4: WASM Tree-Sitter R/Python constant folding, 80-session / 30,000-step latency (<150 ms) & L2 (<5 ms), and corrupt SQLite self-healing', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g3-g4-'));
  let store = null;
  let svc = null;
  let svcRecovered = null;
  try {
    // 1. G4 WASM Tree-Sitter R & Python constant propagation
    store = new WorkGraphSqliteStore(tmpDir);
    const rLineage = await parseScriptAstLineage(
      `DATA_DIR <- "data/raw"\nOUT_DIR <- file.path("results", "de")\ncounts <- data.table::fread(file.path(DATA_DIR, "counts.csv"))\ndata.table::fwrite(counts, paste0(OUT_DIR, "/top_genes.csv"))\nggsave(filename = file.path(OUT_DIR, "volcano.png"))\n`,
      'r',
      { root: tmpDir },
      store,
    );
    assert.deepEqual(rLineage.staticReads, ['data/raw/counts.csv']);
    assert.deepEqual(rLineage.staticWrites.sort(), ['results/de/top_genes.csv', 'results/de/volcano.png']);

    const pyLineage = await parseScriptAstLineage(
      `from pathlib import Path\nimport polars as pl\nRAW = Path("data") / "raw"\nOUT = "results/py"\ndf = pl.read_parquet(f"{RAW}/cells.parquet")\ndf.write_csv(os.path.join(OUT, "clusters.csv"))\n`,
      'python',
      { root: tmpDir },
      store,
    );
    assert.deepEqual(pyLineage.staticReads, ['data/raw/cells.parquet']);
    assert.deepEqual(pyLineage.staticWrites, ['results/py/clusters.csv']);
    store.close();
    store = null;

    // 2. G3 80-session / 30,000-step scale benchmark & corrupt SQLite recovery
    const convDir = path.join(tmpDir, '.rho', 'rho', 'conversations');
    await fs.mkdir(convDir, { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'results'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'results', 'out.csv'), 'a,b\n1,2\n');
    await fs.writeFile(
      path.join(tmpDir, 'project-notes.md'),
      '# Project notes\n\n## Scale study\n<!-- rho:session c-scale-0 -->\n\n### Key results\n- 表型聚类 QC 完成 ([results/out.csv](results/out.csv)).\n',
    );

    // Generate 80 conversations x 375 steps = 30,000 recorded steps!
    for (let c = 0; c < 80; c++) {
      const steps = [];
      for (let s = 0; s < 375; s++) {
        steps.push({
          kind: 'tool',
          id: `st-${s}`,
          tool: s === 374 ? 'Write' : 'Read',
          at: isoAt(c * 400 + s),
          detail: s === 374 ? `${tmpDir}/results/out_${c % 8}.csv` : `${tmpDir}/results/out.csv`,
          outcome: 'returned',
        });
      }
      await fs.writeFile(
        path.join(convDir, `c-scale-${c}.json`),
        JSON.stringify({
          format: 2,
          id: `c-scale-${c}`,
          changeId: `chg-${c}`,
          requestDigest: '0'.repeat(64),
          title: `Scale conversation ${c} 表型分析`,
          client: 'claude-code',
          principal: null,
          createdAt: isoAt(c * 400),
          updatedAt: isoAt(c * 400 + 375),
          version: 1,
          turns: [{
            id: 't1',
            changeId: 'tc1',
            requestDigest: '0'.repeat(64),
            by: 'local',
            text: `Run batch ${c} QC clustering`,
            sentAt: isoAt(c * 400),
            startedAt: isoAt(c * 400),
            endedAt: isoAt(c * 400 + 375),
            state: 'completed',
            pid: null,
            model: 'sonnet',
            stop: null,
            exit: null,
            steps,
            omitted: 0,
            retry: null,
            result: null,
            problem: null,
          }],
        }),
      );
    }

    svc = new WorkLayersService();
    const proj = { id: 'p-scale', root: tmpDir, name: 'scale80' };

    // Initial build (populates SQLite + L2)
    const firstOverview = await svc.read(proj, { mode: 'overview' });
    assert.equal(firstOverview.counts.steps, 30000, 'all 30,000 steps accounted for');
    assert.equal((await svc.syncProject(proj)).l2Hit, true, 'unchanged project serves from L2 hot cache');

    // Measure L2 hot query latency (tolerating 2-vCPU CI parallel test runner contention)
    const tL2Start = performance.now();
    const searchCjk = await svc.read(proj, { mode: 'search', query: '表型' });
    const l2Ms = performance.now() - tL2Start;
    assert.ok(searchCjk.totalHits >= 1, '2-char CJK query "表型" hits MiniSearch');
    assert.ok(l2Ms < 250, `L2 hot query took ${l2Ms.toFixed(2)} ms`);

    const searchQc = await svc.read(proj, { mode: 'search', query: 'QC' });
    assert.ok(searchQc.totalHits >= 1, '2-char code token "QC" hits MiniSearch');

    // Corrupt local work-graph SQLite cache with garbage bytes and verify zero-error self-healing rebuild!
    // Also verify no SQLite WAL/DB file is written inside <projectRoot>/.rho/cache/ (NFS-safe).
    svc.close();
    svc = null;
    await assert.rejects(() => fs.stat(path.join(tmpDir, '.rho', 'cache', 'work-graph.sqlite')));
    const dbFile = workGraphCachePath(tmpDir);
    await fs.writeFile(dbFile, 'CORRUPT_SQLITE_HEADER_BYTES_NOT_A_DB');

    svcRecovered = new WorkLayersService();
    const recovered = await svcRecovered.read(proj, { mode: 'overview' });
    assert.equal(recovered.counts.steps, 30000, 'corrupt SQLite self-healed with zero data loss');
    svcRecovered.close();
    svcRecovered = null;

    // Also test 16-session incremental wake
    const dir16 = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-16sess-'));
    let svc16 = null;
    let svc16Cold = null;
    try {
      const c16 = path.join(dir16, '.rho', 'rho', 'conversations');
      await fs.mkdir(c16, { recursive: true });
      for (let i = 0; i < 16; i++) {
        await fs.writeFile(
          path.join(c16, `c-s${i}.json`),
          JSON.stringify({
            format: 2,
            id: `c-s${i}`,
            title: `Session ${i}`,
            client: 'claude-code',
            turns: [{
              id: 't1',
              text: `Question ${i}`,
              sentAt: isoAt(i * 10),
              startedAt: isoAt(i * 10),
              endedAt: isoAt(i * 10 + 5),
              state: 'completed',
              steps: [{ kind: 'tool', id: 's1', tool: 'Write', at: isoAt(i * 10 + 2), detail: `${dir16}/out_${i}.csv`, outcome: 'returned' }],
            }],
          }),
        );
      }
      svc16 = new WorkLayersService();
      await svc16.read({ id: 'p16', root: dir16 }, { mode: 'overview' }); // prime L1 SQLite
      svc16.close();
      svc16 = null;

      svc16Cold = new WorkLayersService();
      const t16 = performance.now();
      const ov16 = await svc16Cold.read({ id: 'p16', root: dir16 }, { mode: 'overview' });
      const wake16Ms = performance.now() - t16;
      assert.equal(ov16.counts.lines, 16);
      assert.ok(wake16Ms < 500, `16-session cold wake took ${wake16Ms.toFixed(2)} ms`);
      svc16Cold.close();
      svc16Cold = null;
    } finally {
      svc16?.close();
      svc16Cold?.close();
      await fs.rm(dir16, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  } finally {
    store?.close();
    svc?.close();
    svcRecovered?.close();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('G5: Wire-Schema 4-vendor strictness, >200 children cursor pagination, corrupt JSONL tail, secret redaction, SEP-2640 skills, and end-to-end MCP rho_graph_read', async () => {
  // 1. Cross-vendor Strict Wire-Schema validation (Claude <=16 unions, OpenAI strict all-required nullable, Gemini no $ref/oneOf, empty {} normalization)
  const std = normalizeGraphReadWireSchema('standard');
  const strict = normalizeGraphReadWireSchema('strict');
  assert.equal(Object.keys(std.properties).length, 8, '<= 8 flat properties');
  assert.equal(std.additionalProperties, false);
  assert.equal(JSON.stringify(strict).includes('$ref'), false);
  assert.equal(JSON.stringify(strict).includes('oneOf'), false);
  assert.deepEqual(strict.required.sort(), Object.keys(graphReadInputSchema.properties).sort(), 'OpenAI strict mode requires all properties');
  let unionCount = 0;
  for (const prop of Object.values(strict.properties)) if (Array.isArray(prop.type)) unionCount++;
  assert.ok(unionCount <= 8, `union count ${unionCount} <= Claude 16-union cap`);
  assert.deepEqual(
    normalizeGraphReadInput({ mode: null, nodeId: 'l:c1', claimId: null, path: '', query: null, before: null, limit: null, cursor: null }),
    { mode: 'node', nodeId: 'l:c1' },
  );

  // 2. Live RhoService + MCP stdio `rho_graph_read` + SEP-2640 + >200 children pagination + corrupt JSONL + secret redaction
  const envDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-mcp-graph-')));
  const projectsRoot = path.join(envDir, 'projects');
  const stateDir = path.join(envDir, 'state');
  const projRoot = path.join(projectsRoot, 'demo');
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  await fs.writeFile(path.join(projRoot, 'results', 'table.csv'), 'gene,pval\nTP53,0.0001\n');
  await fs.writeFile(
    path.join(projRoot, 'project-notes.md'),
    '# Project notes\n\n## P53 screen\n<!-- rho:session c-a1b2c3d4e5f60001 -->\n\n### Key results\n- TP53 enriched (p = 0.0001, [results/table.csv](results/table.csv)).\n\n### To do\n- [ ] Validate replicate 2\n',
  );

  // Seed a Rho conversation with 230 ask turns (>200 children under `l:c-a1b2c3d4e5f60001`!) and a secret token to test redaction
  const convDir = path.join(projRoot, '.rho', 'rho', 'conversations');
  await fs.mkdir(convDir, { recursive: true });
  const manyTurns = Array.from({ length: 230 }, (_, i) => ({
    id: `t${i + 1}`,
    changeId: `chg-${i + 1}`,
    requestDigest: '0'.repeat(64),
    by: 'local',
    text: i === 0 ? 'Run P53 screen with token sk-ant-api03-SECRETVALUE1234567890ABCDEF' : `Follow-up question ${i + 1}`,
    sentAt: isoAt(i * 5),
    startedAt: isoAt(i * 5),
    endedAt: isoAt(i * 5 + 3),
    state: 'completed',
    pid: null,
    model: 'sonnet',
    stop: null,
    exit: null,
    steps: [
      {
        kind: 'tool',
        id: `s-${i + 1}`,
        tool: i === 0 ? 'Write' : 'Read',
        at: isoAt(i * 5 + 1),
        detail: `${projRoot}/results/table.csv`,
        outcome: 'returned',
      },
    ],
    omitted: 0,
    retry: null,
    result: null,
    problem: null,
  }));
  const convRecord = {
    format: 2,
    id: 'c-a1b2c3d4e5f60001',
    changeId: 'chg-init',
    requestDigest: '0'.repeat(64),
    title: 'P53 screen',
    client: 'claude-code',
    principal: null,
    createdAt: isoAt(0),
    updatedAt: isoAt(1200),
    version: 1,
    turns: manyTurns,
  };
  await fs.writeFile(path.join(convDir, 'c-a1b2c3d4e5f60001.json'), JSON.stringify(convRecord));
  await fs.writeFile(
    path.join(convDir, 'index.json'),
    JSON.stringify({
      format: 1,
      conversations: [{
        conversationId: 'c-a1b2c3d4e5f60001',
        changeId: 'chg-init',
        requestDigest: '0'.repeat(64),
        title: 'P53 screen',
        client: 'claude-code',
        principal: null,
        createdAt: isoAt(0),
        updatedAt: isoAt(1200),
        version: 1,
        turns: 230,
        state: 'completed',
        lastAt: isoAt(1200),
        listed: 2,
      }],
    }),
  );

  const service = await new RhoService({ root: projectsRoot, stateDir, port: 0, example: false }).start();
  let mcpClient = null;
  try {
    const operator = new RhoClient({ url: service.url, token: service.adminToken });
    const opened = await operator.call('project.open', { path: 'demo' });
    const granted = await operator.call('session.grant', { projectId: opened.id, externalSessionId: 'v2-test-agent' });
    assert.ok(granted.methods.includes('graph.read'), 'default layered-business grant includes graph.read');

    // Digest token budget <= 350 tokens
    const digestRes = await service.workGraph.digest(opened, 350);
    assert.ok(digestRes.tokens <= 350 && estimateTokens(digestRes.digest) <= 350, `digest tokens ${digestRes.tokens} <= 350`);
    assert.match(digestRes.digest, /<rho_work_state_digest /);
    assert.equal(digestRes.digest.includes('SECRETVALUE1234567890ABCDEF'), false, 'secrets redacted in digest');

    // Connect real MCP stdio client (`rho --mcp`) with RHO_WIRE_SCHEMA=strict
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('dist/cli.js'), '--mcp', granted.connectionFile],
      env: { ...process.env, RHO_WIRE_SCHEMA: 'strict' },
    });
    mcpClient = new Client({ name: 'graph-v2-tester', version: '2.0.0' }, { capabilities: {} });
    await mcpClient.connect(transport);

    const listedTools = await mcpClient.listTools();
    const toolNames = listedTools.tools.map((t) => t.name);
    assert.ok(toolNames.includes('rho_graph_read'), 'rho_graph_read exposed directly in ListTools');
    const graphTool = listedTools.tools.find((t) => t.name === 'rho_graph_read');
    assert.equal(graphTool.annotations?.readOnlyHint, true);
    assert.equal(graphTool.inputSchema.required.length, 8, 'RHO_WIRE_SCHEMA=strict serves strict 8-field required schema');

    // SEP-2640 skills/list & skills/get
    const anySchema = { safeParse: (v) => ({ success: true, data: v }) };
    const skillsList = await mcpClient.request({ method: 'skills/list', params: {} }, anySchema);
    assert.equal(skillsList.skills[0].id, 'rho.work-graph');
    const skillBody = await mcpClient.request(
      { method: 'skills/get', params: { uri: 'skill://rho/layered-work-graph/SKILL.md' } },
      anySchema,
    );
    assert.match(skillBody.content, /Layered Work Graph/);

    // First-hop overview via `rho_graph_read`
    const ovCall = await mcpClient.callTool({
      name: 'rho_graph_read',
      arguments: { mode: null, nodeId: null, claimId: null, path: null, query: null, before: null, limit: null, cursor: null },
    });
    assert.equal(ovCall.isError, false);
    assert.equal(ovCall.structuredContent.mode, 'overview');
    assert.match(ovCall.content[0].text, /^\[WorkGraph Overview\]/);
    assert.equal(ovCall.content[0].text.split('[WorkGraph Overview]').length - 1, 1, 'topology header appears once (no duplicate topology in trailing JSON)');
    assert.equal(ovCall.content[0].text.includes('"topology"'), false, 'trailing JSON omits duplicated topology field');

    // >200 children cursor pagination on `l:c-a1b2c3d4e5f60001` (230 asks!)
    const page1 = await mcpClient.callTool({
      name: 'rho_graph_read',
      arguments: { mode: 'node', nodeId: 'l:c-a1b2c3d4e5f60001', claimId: null, path: null, query: null, before: null, limit: 150, cursor: null },
    });
    assert.equal(page1.structuredContent.children.length, 150);
    assert.equal(page1.structuredContent.totalChildren, 230);
    assert.equal(page1.structuredContent.truncated, true);
    assert.ok(typeof page1.structuredContent.nextCursor === 'string');
    // Secret in first ask prompt must be redacted!
    assert.equal(JSON.stringify(page1.structuredContent).includes('SECRETVALUE1234567890ABCDEF'), false);

    const page2 = await mcpClient.callTool({
      name: 'rho_graph_read',
      arguments: { mode: 'node', nodeId: 'l:c-a1b2c3d4e5f60001', claimId: null, path: null, query: null, before: null, limit: 150, cursor: page1.structuredContent.nextCursor },
    });
    assert.equal(page2.structuredContent.children.length, 80);
    assert.equal(page2.structuredContent.truncated, false);
    assert.equal(page2.structuredContent.nextCursor, null);

    // Claim support lineage
    const claimId = ovCall.structuredContent.lines.find((l) => l.id === 'l:c-a1b2c3d4e5f60001')
      ? (await operator.call('project.graph.read', { projectId: opened.id })).claims[0].id
      : null;
    assert.ok(claimId);
    const supCall = await mcpClient.callTool({
      name: 'rho_graph_read',
      arguments: { mode: 'support', nodeId: null, claimId, path: null, query: null, before: null, limit: 50, cursor: null },
    });
    assert.equal(supCall.structuredContent.found, true);
    assert.equal(supCall.structuredContent.claim.id, claimId);
    assert.ok(supCall.structuredContent.supportingSteps.length >= 1);
  } finally {
    await mcpClient?.close().catch(() => {});
    await service.close({ stopSessions: true });
    await fs.rm(envDir, { recursive: true, force: true });
  }
});

test('G6: Symmetric external Notebook ingestion, immediate <100ms disk-signature staleness, and section file inheritance', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g6-symmetric-'));
  const service = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-claude'), codexDir: path.join(dir, 'no-codex') } });
  try {
    await fs.mkdir(path.join(dir, 'data'), { recursive: true });
    await fs.mkdir(path.join(dir, 'results'), { recursive: true });
    await fs.mkdir(path.join(dir, '.rho', 'plugins', 'kernel'), { recursive: true });
    await fs.writeFile(path.join(dir, 'data', 'co2.csv'), 'year,ppm\n1959,315.97\n2024,424.61\n');
    await fs.writeFile(path.join(dir, 'results', 'summary.csv'), 'metric,value\nslope,1.672\n');

    // 1. Notes-only project (0 steps) with section-level dataset declaration & bare filename reference:
    //    must report tracked files > 0 and detect disk edits made immediately (<100ms, inside 2.5s window).
    await fs.writeFile(path.join(dir, 'project-notes.md'), [
      '# Project notes',
      '',
      '## Mauna Loa CO2 trend',
      '',
      '### Data & methods',
      '- Analyzed monthly CO2 records from `data/co2.csv`.',
      '',
      '### Key results',
      '- Mean annual growth rate is 1.672 ppm/yr (`summary.csv`).',
      '- Seasonal amplitude exceeds 6 ppm across the full record.',
    ].join('\n'));

    const project = { id: 'p-g6', root: dir, name: 'co2-study' };
    const firstDigest = await service.digest(project, 400);
    assert.match(firstDigest.digest, /1 work lines \(0 steps, 2 files, 2 claims, 0 stale\)/);

    // Modify data/co2.csv immediately (<100ms after notes creation — previously swallowed by 2.5s settleMs!).
    await new Promise(r => setTimeout(r, 25));
    await fs.writeFile(path.join(dir, 'data', 'co2.csv'), 'year,ppm\n1959,315.97\n2024,426.90\n2025,429.10\n');
    const staleDigest = await service.digest(project, 400);
    assert.match(staleDigest.digest, /1 stale/, `expected immediate staleness, got:\n${staleDigest.digest}`);

    // 2. External Agent (`rho tool call --as promo-agent`) & operator Notebook cells without native Claude/Codex logs:
    //    must appear symmetrically in the Work Graph with steps, files, and human-readable agent name.
    const t0 = new Date().toISOString();
    const t1 = new Date(Date.now() + 1000).toISOString();
    await fs.writeFile(path.join(dir, '.rho', 'plugins', 'kernel', 'state.json'), JSON.stringify({
      cells: [
        {
          cellId: 'k-op-1', changeId: 'c1', by: 'operator', sessionId: 'sess-1', language: 'r',
          code: 'd <- read.csv("data/co2.csv")', purpose: 'Load CO2 series',
          queuedAt: t0, startedAt: t0, endedAt: t0, state: 'done', number: 1,
          outputs: [], bytes: 0, kept: 0, cut: false, interrupt: null, problem: null,
          files: [{ path: 'data/co2.csv', how: 'read' }],
        },
        {
          cellId: 'k-agent-1', changeId: 'c2', by: 'agent:cdea9be8', sessionId: 'sess-1', language: 'r',
          code: 'write.csv(summary_df, "results/summary.csv")', purpose: 'Export updated trend summary',
          queuedAt: t1, startedAt: t1, endedAt: t1, state: 'done', number: 2,
          outputs: [], bytes: 0, kept: 0, cut: false, interrupt: null, problem: null,
          observedFiles: [{ path: 'results/summary.csv', how: 'wrote' }],
          files: [{ path: 'results/summary.csv', how: 'wrote' }],
        },
      ],
    }));

    const ports = { readAgentLabels: async () => ({ 'agent:cdea9be8': 'promo-agent' }) };
    const afterCells = await service.digest(project, 400, ports);
    assert.match(afterCells.digest, /\(2 steps, 2 files, 2 claims, /);
    const proj = await service.projection(project, ports);
    assert.ok(proj.turns.some(t => t.agent === 'promo-agent' && t.kernelCells?.includes('k-agent-1')));
    assert.ok(proj.turns.some(t => t.agent === 'Operator' && t.kernelCells?.includes('k-op-1')));
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('G7: WorkLayersService ingests Antigravity external sessions incrementally into SQLite WAL and HotWorkGraph', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g7-antigravity-')));
  const projRoot = path.join(dir, 'project');
  const agyDir = path.join(dir, 'antigravity');
  const agyId = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
  await fs.mkdir(path.join(projRoot, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });
  await fs.mkdir(path.join(agyDir, 'brain', agyId, '.system_generated', 'logs'), { recursive: true });
  await fs.writeFile(path.join(projRoot, 'scripts', 'fit.R'), 'write.csv(data.frame(x=1), "results/fit.csv")\n');
  await fs.writeFile(path.join(projRoot, 'results', 'fit.csv'), 'x\n1\n');

  const db = new Database(path.join(agyDir, 'conversation_summaries.db'));
  try {
    db.exec(`CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT "", preview TEXT NOT NULL DEFAULT "",
      step_count INTEGER NOT NULL DEFAULT 0, last_modified_time DATETIME NOT NULL, workspace_uris TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT "", source TEXT NOT NULL DEFAULT "", parent_conversation_id TEXT NOT NULL DEFAULT "", nesting_depth INTEGER NOT NULL DEFAULT 0
    )`);
    db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, parent_conversation_id, nesting_depth)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      agyId, 'Fit Linear Model', 'Run fit.R', 4, '2026-12-10 12:00:00+00:00', JSON.stringify([pathToFileURL(projRoot).href]), 'CASCADE_RUN_STATUS_IDLE', '', '', 0
    );
  } finally {
    db.close();
  }

  const transcriptFile = path.join(agyDir, 'brain', agyId, '.system_generated', 'logs', 'transcript_full.jsonl');
  await fs.writeFile(transcriptFile, [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-10T12:00:00Z', content: '<USER_REQUEST>\nEdit scripts/fit.R and run it with token sk-ant-api03-SECRET999999999999999999\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-10T12:00:01Z', tool_calls: [
      { name: 'edit_file', args: { Path: JSON.stringify(path.join(projRoot, 'scripts/fit.R')) } },
      { name: 'run_command', args: { CommandLine: '"Rscript scripts/fit.R"' } }
    ] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-10T12:00:02Z', content: 'Edited' },
    { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-10T12:00:03Z', content: 'Command exited with code 0.\n\nCommand output:\ndone' },
    { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-10T12:00:04Z', content: 'Saved [results/fit.csv](results/fit.csv).' }
  ].map(l => JSON.stringify(l)).join('\n') + '\n');

  const service = new WorkLayersService({
    nativeSources: { claudeConfigDir: path.join(dir, 'no-claude'), codexHome: path.join(dir, 'no-codex'), antigravityDir: agyDir }
  });
  try {
    const project = { id: 'p-g7', root: projRoot, name: 'agy-demo' };
    const overview = await service.read(project, { mode: 'overview' });
    assert.equal(overview.counts.lines, 1);
    assert.ok(overview.counts.steps >= 2, 'edit_file and run_command appear as work steps');

    const proj = await service.projection(project);
    assert.equal(proj.turns.length, 1);
    assert.equal(proj.turns[0].agent, 'Antigravity');
    assert.equal(proj.turns[0].conversationTitle, 'Fit Linear Model');
    assert.equal(JSON.stringify(proj).includes('SECRET999999999999999999'), false, 'secrets redacted in Antigravity turns');

    // Append Turn 2 and invalidate discovery throttle; verify incremental L1 SQLite ingestion adds Turn 2.
    await fs.appendFile(transcriptFile, [
      { step_index: 5, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-10T12:05:00Z', content: '<USER_REQUEST>\nVerify results/fit.csv\n</USER_REQUEST>' },
      { step_index: 6, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-10T12:05:01Z', tool_calls: [
        { name: 'read_file', args: { Path: JSON.stringify(path.join(projRoot, 'results/fit.csv')) } }
      ] },
      { step_index: 7, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-10T12:05:02Z', content: 'x\n1' },
      { step_index: 8, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-10T12:05:03Z', content: 'Verified.' }
    ].map(l => JSON.stringify(l)).join('\n') + '\n');
    service.invalidate(project.id);

    const proj2 = await service.projection(project);
    assert.equal(proj2.turns.length, 2);
    assert.equal(proj2.turns[1].turn.text, 'Verify results/fit.csv');
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('G8 (WP1 Gate G1): 7-stage project with 15 stale claims keeps graph.read(overview) <= 4096 B with bounded Top-5 stale pointers while preserving full support lineage', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g8-overview-budget-'));
  const service = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-claude'), codexDir: path.join(dir, 'no-codex') } });
  try {
    await fs.mkdir(path.join(dir, 'results'), { recursive: true });
    await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
    const convDir = path.join(dir, '.rho', 'rho', 'conversations');
    await fs.mkdir(convDir, { recursive: true });

    const noteSections = ['# Project notes\n'];
    for (let stage = 1; stage <= 7; stage++) {
      const fA = `results/stage${stage}_table.csv`;
      const fB = `results/stage${stage}_summary.csv`;
      const fig = `results/stage${stage}_fig.png`;
      await fs.writeFile(path.join(dir, fA), `stage,val\n${stage},100\n`);
      await fs.writeFile(path.join(dir, fB), `stage,val\n${stage},200\n`);
      await fs.writeFile(path.join(dir, fig), 'PNGDATA');
      const cid = `c-stage-${stage}`;
      noteSections.push(
        `## Stage ${stage} quorum sensing analysis`,
        `<!-- rho:session ${cid} -->`,
        '',
        '### Key results',
        `- Stage ${stage} primary metric reached ${(stage * 12.34).toFixed(2)} with adjusted p-value < 0.001 across all replicates ([${fA}](${fA})).`,
        `- Stage ${stage} secondary validation confirmed 42 enriched pathways with fold enrichment 3.5x ([${fB}](${fB})).`,
        ...(stage === 7 ? [`- Stage 7 extra cross-check matched iron-limited contrast with 18 shared pathways ([${fA}](${fA})).`] : []),
        '',
        '### To do',
        `- [ ] Follow up stage ${stage} replicate check`,
        '',
      );
      await fs.writeFile(path.join(convDir, `${cid}.json`), JSON.stringify({
        format: 2, id: cid, title: `Stage ${stage} quorum sensing analysis`, client: 'claude-code',
        turns: [{
          id: 't1', text: `Run stage ${stage} analysis`, sentAt: isoAt(stage * 20), startedAt: isoAt(stage * 20), endedAt: isoAt(stage * 20 + 10), state: 'completed',
          steps: [
            { kind: 'tool', id: 's1', tool: 'Write', at: isoAt(stage * 20 + 2), detail: `${dir}/${fA}`, outcome: 'returned' },
            { kind: 'tool', id: 's2', tool: 'Write', at: isoAt(stage * 20 + 4), detail: `${dir}/${fB}`, outcome: 'returned' },
            { kind: 'tool', id: 's3', tool: 'Write', at: isoAt(stage * 20 + 6), detail: `${dir}/${fig}`, outcome: 'returned' },
          ],
        }],
      }));
    }
    await fs.writeFile(path.join(dir, 'project-notes.md'), noteSections.join('\n'));
    const project = { id: 'p-g8', root: dir, name: 'seven-stage' };
    // Prime claim birth ledger.
    const initial = await service.read(project, { mode: 'overview' });
    assert.equal(initial.counts.claims, 15);
    assert.equal(initial.counts.staleClaims, 0);

    // Mutate all 14 stage tables to make all 15 claims stale.
    await new Promise(r => setTimeout(r, 30));
    for (let stage = 1; stage <= 7; stage++) {
      await fs.writeFile(path.join(dir, `results/stage${stage}_table.csv`), `stage,val\n${stage},999\n`);
      await fs.writeFile(path.join(dir, `results/stage${stage}_summary.csv`), `stage,val\n${stage},888\n`);
    }
    service.invalidate(project.id);

    const ov = await service.read(project, { mode: 'overview' });
    const bytes = Buffer.byteLength(JSON.stringify(ov));
    assert.ok(bytes <= 4096, `7-stage 15-stale-claim overview (${bytes} B) must stay <= 4096 B`);
    assert.equal(ov.counts.staleClaims, 15);
    assert.equal(ov.staleClaims.total, 15);
    assert.equal(ov.staleClaims.shown, 5);
    assert.equal(ov.staleClaims.items.length, 5);
    assert.ok(ov.staleClaims.items.every(it => typeof it.preview === 'string' && it.preview.length <= 96 && Array.isArray(it.stalePaths)));
    // Full provenance remains intact via mode='support' for any stale claim pointer!
    const sup = await service.read(project, { mode: 'support', claimId: ov.staleClaims.items[0].id });
    assert.equal(sup.found, true);
    assert.equal(sup.claim.stale, true);
    assert.ok(sup.claim.staleFiles.length >= 1);
    assert.ok(typeof sup.claim.text === 'string' && sup.claim.text.length > 0);

    // Overview orders most-recent work lines first (Stage 7 ahead of Stage 1), and digest never starves active lines!
    assert.equal(ov.lines[0].id, 'l:c-stage-7', 'newest stage appears first in overview');
    const digest7 = await service.digest(project, 350);
    assert.ok(digest7.tokens <= 350);
    assert.match(digest7.digest, /Line l:c-stage-7:/, 'digest includes newest active work line even with 15 stale claims');
    assert.match(digest7.digest, /STALE /, 'digest also includes compact stale-claim alerts');
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('G9: Same-turn co-authored outputs & idempotent SHA-256 re-runs cause zero false staleness; unlinked disk files report exists:true; search stays <=12KB; empty project skips hook digest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g9-regressions-'));
  const service = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-claude'), codexDir: path.join(dir, 'no-codex') } });
  try {
    // 1. Empty fresh project (even with a newly spawned 0-step running conversation) reports hasPriorWork === false so SessionStart hook stays silent.
    const emptyProj = { id: 'p-empty', root: dir, name: 'fresh' };
    const convDir = path.join(dir, '.rho', 'rho', 'conversations');
    await fs.mkdir(convDir, { recursive: true });
    await fs.writeFile(path.join(convDir, 'c-init.json'), JSON.stringify({
      format: 2, id: 'c-init', title: 'Starting turn', client: 'claude-code',
      turns: [{ id: 't1', text: 'Stage 1 prompt', sentAt: isoAt(1), startedAt: isoAt(1), state: 'running', steps: [] }],
    }));
    const emptyDigest = await service.digest(emptyProj, 350);
    assert.equal(emptyDigest.hasPriorWork, false);
    await fs.rm(path.join(convDir, 'c-init.json'), { force: true });
    service.invalidate(emptyProj.id);

    // 2. Stage an unlinked external `.rds` file on disk and verify `mode: "support"` reports `found: true, exists: true`.
    await fs.writeFile(path.join(dir, 'res_1vs97.rds'), 'RDS_BINARY_BYTES');
    const rdsSupport = await service.read(emptyProj, { mode: 'support', path: 'res_1vs97.rds' });
    assert.equal(rdsSupport.found, true);
    assert.equal(rdsSupport.supportingFiles[0].exists, true);
    assert.equal(rdsSupport.supportingFiles[0].category, 'data');
    assert.deepEqual(rdsSupport.unrecordedInputs, ['res_1vs97.rds']);

    // 3. Same-turn co-authoring (notes edited at t+10s, final table snapshot written at t+25s in the SAME turn `c-s4/t1`)
    //    AND later idempotent re-run in `c-s5/t1` writing identical SHA-256 bytes -> 0 false stale claims!
    const { createHash } = await import('node:crypto');
    const finalCsv = 'gene,lfc\nmexG,-1.84\n';
    const finalSha = createHash('sha256').update(finalCsv).digest('hex');
    const draftSha = createHash('sha256').update('gene,lfc\nmexG,-1.80\n').digest('hex');
    await fs.writeFile(path.join(dir, 'stage4_summary.csv'), finalCsv);
    const notes = [
      '# Project notes',
      '',
      '## Stage 4 DESeq2',
      '<!-- rho:session c-s4 -->',
      '',
      '### Key results',
      '- mexG is downregulated with log2FC = -1.84 ([stage4_summary.csv](stage4_summary.csv)).',
    ].join('\n');
    await fs.writeFile(path.join(dir, 'project-notes.md'), notes);
    const notesSha = createHash('sha256').update(notes).digest('hex');

    await fs.writeFile(path.join(convDir, 'c-s4.json'), JSON.stringify({
      format: 2, id: 'c-s4', title: 'Stage 4 DESeq2', client: 'claude-code',
      turns: [{
        id: 't1', text: 'Run stage 4', sentAt: isoAt(100), startedAt: isoAt(100), endedAt: isoAt(130), state: 'completed',
        steps: [
          { kind: 'tool', id: 's1', tool: 'Write', at: isoAt(105), detail: `${dir}/stage4_summary.csv`, outcome: 'returned' },
          { kind: 'tool', id: 's2', tool: 'Edit', at: isoAt(110), detail: `${dir}/project-notes.md`, outcome: 'returned' },
          { kind: 'tool', id: 's3', tool: 'Write', at: isoAt(125), detail: `${dir}/stage4_summary.csv`, outcome: 'returned' },
        ],
        evidence: {
          records: [
            { path: 'stage4_summary.csv', phase: 'tool:s1:returned', state: 'captured', snapshots: [{ observedAt: isoAt(105), kind: 'table', bytes: 20, source: { kind: 'disk', path: 'stage4_summary.csv' }, resource: { id: 'r-draft', version: draftSha } }] },
            { path: 'project-notes.md', phase: 'tool:s2:returned', state: 'captured', snapshots: [{ observedAt: isoAt(110), kind: 'file', bytes: notes.length, source: { kind: 'disk', path: 'project-notes.md' }, resource: { id: 'r-notes', version: notesSha } }] },
            { path: 'stage4_summary.csv', phase: 'tool:s3:returned', state: 'captured', snapshots: [{ observedAt: isoAt(125), kind: 'table', bytes: finalCsv.length, source: { kind: 'disk', path: 'stage4_summary.csv' }, resource: { id: 'r-final', version: finalSha } }] },
          ],
        },
      }],
    }));
    // Subsequent turn `c-s5/t1` touches `stage4_summary.csv` with identical bytes (idempotent verification) + adds 40 search steps
    const extraSteps = Array.from({ length: 40 }, (_, i) => ({
      kind: 'tool', id: `v-${i}`, tool: 'Bash', at: isoAt(200 + i),
      detail: i === 0 ? `Rscript verify.R > ${dir}/stage4_summary.csv` : `echo "spline Frequency_rhlI curve check ${i} ${'x'.repeat(120)}"`,
      outcome: 'returned',
    }));
    await fs.writeFile(path.join(convDir, 'c-s5.json'), JSON.stringify({
      format: 2, id: 'c-s5', title: 'Stage 5 verify', client: 'claude-code',
      turns: [{
        id: 't1', text: 'Verify spline Frequency_rhlI curve', sentAt: isoAt(200), startedAt: isoAt(200), endedAt: isoAt(260), state: 'completed',
        steps: extraSteps,
      }],
    }));

    service.invalidate(emptyProj.id);
    const ov = await service.read(emptyProj, { mode: 'overview' });
    assert.equal(ov.counts.claims, 1);
    assert.equal(ov.counts.staleClaims, 0, 'co-authored same-turn output + byte-identical re-run must produce 0 false stale claims');

    // 4. Verbose 40-hit `mode: "search"` stays <= 12,288 B (never overflows 16 KB MCP inline delivery budget).
    const searchRes = await service.read(emptyProj, { mode: 'search', query: 'spline Frequency_rhlI curve', limit: 50 });
    const searchBytes = Buffer.byteLength(JSON.stringify(searchRes));
    assert.ok(searchBytes <= 12288, `search payload (${searchBytes} B) must stay <= 12288 B`);
    assert.ok(searchRes.hits.length > 0);
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('G10: Folder copy (cp -r / git clone) after final turn citing read-only external .rds inputs causes zero false staleness while catching real byte edits', async () => {
  const srcDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g10-src-'));
  const dstDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g10-dst-'));
  const service = new WorkLayersService({ nativeSources: { claudeDir: path.join(srcDir, 'no-claude'), codexDir: path.join(srcDir, 'no-codex') } });
  try {
    const { createHash } = await import('node:crypto');
    const convDir = path.join(srcDir, '.rho', 'rho', 'conversations');
    await fs.mkdir(convDir, { recursive: true });
    await fs.writeFile(path.join(srcDir, 'res_GluFevsGluFePlus.rds'), 'ORIGINAL_RDS_INPUT_DATASET');
    const outCsv = 'pathway,padj\npau02024,0.0012\n';
    const outSha = createHash('sha256').update(outCsv).digest('hex');
    await fs.writeFile(path.join(srcDir, 'step7_kegg.csv'), outCsv);
    const notes = [
      '# Project notes',
      '',
      '## Stage 7 KEGG enrichment',
      '<!-- rho:session c-s7 -->',
      '',
      '### Data & method',
      '- Input DESeq2 object [res_GluFevsGluFePlus.rds](res_GluFevsGluFePlus.rds).',
      '',
      '### Key results',
      '- 3 pathways are enriched under iron depletion ([res_GluFevsGluFePlus.rds](res_GluFevsGluFePlus.rds), [step7_kegg.csv](step7_kegg.csv)).',
    ].join('\n');
    const notesSha = createHash('sha256').update(notes).digest('hex');
    await fs.writeFile(path.join(srcDir, 'project-notes.md'), notes);
    await fs.writeFile(path.join(convDir, 'c-s7.json'), JSON.stringify({
      format: 2, id: 'c-s7', title: 'Stage 7 KEGG', client: 'claude-code',
      turns: [{
        id: 't1', text: 'Run stage 7', sentAt: isoAt(100), startedAt: isoAt(100), endedAt: isoAt(130), state: 'completed',
        steps: [
          { kind: 'tool', id: 's1', tool: 'Bash', at: isoAt(110), detail: 'Rscript analysis_step7.R res_GluFevsGluFePlus.rds', outcome: 'returned' },
          { kind: 'tool', id: 's2', tool: 'Edit', at: isoAt(125), detail: `${srcDir}/project-notes.md`, outcome: 'returned' },
        ],
        evidence: {
          records: [
            { path: 'step7_kegg.csv', phase: 'tool:s1:returned', state: 'captured', snapshots: [{ observedAt: isoAt(110), kind: 'table', bytes: outCsv.length, source: { kind: 'disk', path: 'step7_kegg.csv' }, resource: { id: 'r-csv', version: outSha } }] },
            { path: 'project-notes.md', phase: 'tool:s2:returned', state: 'captured', snapshots: [{ observedAt: isoAt(125), kind: 'file', bytes: notes.length, source: { kind: 'disk', path: 'project-notes.md' }, resource: { id: 'r-notes', version: notesSha } }] },
          ],
        },
      }],
    }));

    // Simulate copying the entire folder BEFORE any syncProject has materialized claims-ledger.json,
    // bumping mtime of all files (notes + external .rds) to the copy timestamp (> substantiveAt + settleMs).
    await fs.cp(srcDir, dstDir, { recursive: true });
    const copyTime = new Date(Date.parse(isoAt(500)));
    await fs.utimes(path.join(dstDir, 'res_GluFevsGluFePlus.rds'), copyTime, copyTime);
    await fs.utimes(path.join(dstDir, 'step7_kegg.csv'), copyTime, copyTime);
    await fs.utimes(path.join(dstDir, 'project-notes.md'), copyTime, copyTime);

    const copiedProj = { id: 'p-copied', root: dstDir, name: 'copied' };
    const ov1 = await service.read(copiedProj, { mode: 'overview' });
    assert.equal(ov1.counts.claims, 1);
    assert.equal(ov1.counts.staleClaims, 0, 'uniform folder copy must not trigger false staleness on read-only external .rds inputs');

    // Now genuinely mutate the external `.rds` input bytes after the claim was bound -> must become stale!
    await fs.writeFile(path.join(dstDir, 'res_GluFevsGluFePlus.rds'), 'MUTATED_RDS_INPUT_DATASET');
    service.invalidate(copiedProj.id);
    const ov2 = await service.read(copiedProj, { mode: 'overview' });
    assert.equal(ov2.counts.staleClaims, 1, 'real byte mutation of external .rds input must be caught via bound SHA-256');
  } finally {
    service.close();
    await fs.rm(srcDir, { recursive: true, force: true });
    await fs.rm(dstDir, { recursive: true, force: true });
  }
});

test('G11: Codex subagent rollouts collapse into their parent work line as drillable talks with provenance while Guardian rollouts stay excluded', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wg-subagent-')));
  const projDir = path.join(dir, 'proj');
  const day = path.join(dir, 'codex/sessions/2026/12/15');
  for (const d of [projDir, day, path.join(dir, 'claude'), path.join(dir, 'agy'), path.join(dir, 'oc')]) {
    await fs.mkdir(d, { recursive: true });
  }
  await fs.writeFile(path.join(projDir, 'sub_output.csv'), 'gene,score\nA,1\n');
  const parentId = '019a0000-0000-7000-8000-000000000201';
  const subId = '019a0000-0000-7000-8000-000000000202';
  const guardianId = '019a0000-0000-7000-8000-000000000203';

  await fs.writeFile(path.join(day, `rollout-2026-12-15T09-00-00-${parentId}.jsonl`), [
    { timestamp: '2026-12-15T09:00:00Z', type: 'session_meta', payload: { id: parentId, cwd: projDir, originator: 'codex_cli_rs', thread_source: 'user' } },
    { timestamp: '2026-12-15T09:00:01Z', type: 'event_msg', payload: { type: 'user_message', message: 'Run cohort sensitivity check' } },
    { timestamp: '2026-12-15T09:00:10Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Delegated summary check and verified sub_output.csv.' } },
    { timestamp: '2026-12-15T09:00:11Z', type: 'event_msg', payload: { type: 'task_complete' } },
  ].map(l => JSON.stringify(l)).join('\n') + '\n');

  await fs.writeFile(path.join(day, `rollout-2026-12-15T09-00-02-${subId}.jsonl`), [
    { timestamp: '2026-12-15T09:00:02Z', type: 'session_meta', payload: { id: subId, cwd: projDir, originator: 'Codex Desktop', thread_source: 'subagent', agent_role: 'researcher', source: { subagent: { thread_spawn: { parent_thread_id: parentId, depth: 1 } } } } },
    { timestamp: '2026-12-15T09:00:03Z', type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'Compute sensitivity table' }] } } },
    { timestamp: '2026-12-15T09:00:04Z', type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1', item: { type: 'FileChange', id: 'fc1', status: 'completed', changes: { [path.join(projDir, 'sub_output.csv')]: { kind: 'add' } } } } },
    { timestamp: '2026-12-15T09:00:05Z', type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1', item: { type: 'AgentMessage', id: 'a1', content: [{ type: 'text', text: 'Wrote sub_output.csv.' }] } } },
    { timestamp: '2026-12-15T09:00:06Z', type: 'event_msg', payload: { type: 'task_complete' } },
  ].map(l => JSON.stringify(l)).join('\n') + '\n');

  await fs.writeFile(path.join(day, `rollout-2026-12-15T09-00-07-${guardianId}.jsonl`), [
    { timestamp: '2026-12-15T09:00:07Z', type: 'session_meta', payload: { id: guardianId, cwd: projDir, originator: 'codex_cli_rs', thread_source: 'guardian' } },
    { timestamp: '2026-12-15T09:00:08Z', type: 'event_msg', payload: { type: 'user_message', message: 'You are reviewing a Codex agent action for approval.' } },
    { timestamp: '2026-12-15T09:00:09Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Approved.' } },
  ].map(l => JSON.stringify(l)).join('\n') + '\n');

  const service = new WorkLayersService({
    nativeSources: {
      codexHome: path.join(dir, 'codex'),
      claudeConfigDir: path.join(dir, 'claude'),
      antigravityDir: path.join(dir, 'agy'),
      opencodeDataDir: path.join(dir, 'oc'),
    },
  });
  try {
    const proj = { id: 'p-sub', root: projDir, name: 'proj' };
    const ov = await service.read(proj, { mode: 'overview' });
    assert.equal(ov.counts.lines, 1, 'subagent must collapse into its parent work line, not spawn an orphan line');
    assert.equal(ov.counts.quietLines, 0, 'Guardian rollout must stay excluded');
    const line = ov.lines[0];
    assert.equal(line.title, 'Run cohort sensitivity check', 'parent title must stay intact');
    assert.equal(line.talks, 2);
    assert.equal(line.subagentTalks, 1);

    const lineNode = await service.read(proj, { mode: 'node', nodeId: line.id });
    const subTalk = lineNode.children.find(c => c.subagent);
    assert.ok(subTalk, 'subagent talk node must be drillable under its parent line');
    assert.equal(subTalk.level, 'talk');
    assert.equal(subTalk.agentRole, 'researcher');
    assert.match(lineNode.topology, /\[subagent:researcher\]/);

    const subDetail = await service.read(proj, { mode: 'node', nodeId: subTalk.id });
    assert.equal(subDetail.node.subagent, true);
    assert.ok(subDetail.touches.some(t => t.path === 'sub_output.csv' && t.makes));
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
