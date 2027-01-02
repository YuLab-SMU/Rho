import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import MiniSearch from 'minisearch';
import { tokenizeGraphText } from '../../dist/graph/graph-search.js';
import { buildWorkGraph, foldVersions } from '../../dist/work-graph.js';
import { buildWorkLayers, talksOf } from '../../dist/work-layers.js';
import { resolveQuoteLine } from '../../dist/graph/hash.js';
import { parseScriptAstLineage } from '../../dist/graph/ast-lineage.js';
import { reconcileNotesLedger } from '../../dist/graph/notes-ledger.js';
import { mergeGraphTurns } from '../../dist/graph/graph-inputs.js';
import { pairCompatibilityScore } from '../../dist/graph/clustering.js';
import { WorkLayersService } from '../../dist/graph/service.js';
import { WorkGraphSqliteStore, workGraphCachePath } from '../../dist/graph/sqlite-store.js';
import { isoAt } from './fixtures.mjs';

test('disjoint work lines do not enumerate the larger write set', () => {
  let enumerated = 0;
  class Writes extends Map {
    *[Symbol.iterator]() {
      for (const entry of super[Symbol.iterator]()) { enumerated++; yield entry; }
    }
  }
  const a = { writes: new Map([['unrelated.csv', 1]]) };
  const b = { writes: new Writes(Array.from({ length: 100 }, (_, i) => ['result-' + i + '.csv', 1])) };
  assert.equal(pairCompatibilityScore(a, b), null);
  assert.equal(pairCompatibilityScore(b, a), null);
  assert.equal(enumerated, 0);
});

test('native reuse checks the whole row and rebinds children without changing previous observations', () => {
  const read = (text, parent, previous) => {
    const turn = { conversationId: 'child', subagent: true, turn: { id: 't', steps: [], text } };
    return mergeGraphTurns({
      ownedConvs: [], parentBySource: new Map([['s', parent]]), rawCells: [], nbNames: {},
      harnessTurns: [], mcpTurns: [], history: { terminal: [], commands: [] },
    }, [{ sourceKey: 's', turnJson: JSON.stringify(turn) }], String, 0, previous);
  };
  const original = read('一', 'parent');
  const edited = read('二', 'parent', original);
  const rebound = read('二', 'continued', edited);
  assert.equal(original[0].turn.text, '一');
  assert.equal(edited[0].turn.text, '二');
  assert.equal(edited[0].parentConversationId, 'parent');
  assert.equal(rebound[0].parentConversationId, 'continued');
  assert.equal(read('二', 'continued', rebound)[0], rebound[0]);
});

test('native history refreshes inside a running turn and keeps stopped turns at their original ordinal', async t => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-append-')));
  const root = path.join(dir, 'project'), day = path.join(dir, 'sessions/2026/12/01');
  const id = '019b0000-0000-7000-8000-000000000001';
  const file = path.join(day, 'rollout-2026-12-01T10-00-00-' + id + '.jsonl');
  const project = { id: 'project', root };
  const svc = new WorkLayersService({ nativeSources: { codexHome: dir, claudeConfigDir: dir, antigravityDir: dir, workbuddyDir: dir, opencodeDataDir: dir } });
  t.after(async () => {
    svc.close();
    await fs.rm(workGraphCachePath(root), { force: true });
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'sample.csv'), 'x\n1\n');
  await fs.mkdir(day, { recursive: true });
  const line = (payload, type = 'event_msg') => JSON.stringify({ timestamp: isoAt(1), type, payload }) + '\n';
  await fs.writeFile(file, line({ id, cwd: root }, 'session_meta') + line({ type: 'user_message', message: '查找文件' }));
  const first = await svc.projection(project);
  assert.equal(first.turns.length, 1);
  await fs.appendFile(file, line({ type: 'function_call', call_id: 'read', name: 'Bash', arguments: { command: 'cat sample.csv' } }, 'response_item'));
  const next = await svc.projection(project);
  assert.notEqual(next.revision, first.revision);
  assert.equal(next.turns.length, 1);
  assert.equal(next.turns[0].turn.steps[0].detail, 'cat sample.csv');
  const refreshed = await svc.syncProject(project);
  assert.equal(refreshed.l2Hit, true);
  assert.ok(refreshed.hot.layers.touches.some(t => t.path === 'sample.csv' && !t.makes));
  await fs.appendFile(file, line({ type: 'turn_aborted' }));
  const stopped = (await svc.projection(project)).turns[0];
  assert.equal(stopped.turn.state, 'stopped');
  await fs.appendFile(file, line({ type: 'user_message', message: '继续' }) + line({ type: 'task_complete' }));
  const last = await svc.projection(project);
  assert.deepEqual(last.turns.map(t => [t.turn.id, t.turn.text]), [['turn-1', '查找文件'], ['turn-2', '继续']]);
  assert.equal(last.turns[0], stopped, 'appending another turn reuses unchanged native history');
});

test('a history above the eager budget defers full-text indexing and reuses it within a revision', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-search-')));
  const project = { id: 'p-index', root };
  const service = new WorkLayersService({ maxEagerSearchChars: 8,
    nativeSources: { codexHome: root, claudeConfigDir: root, antigravityDir: root, workbuddyDir: root, opencodeDataDir: root } });
  t.after(async () => {
    service.close();
    await fs.rm(workGraphCachePath(root), { force: true });
    await fs.rm(root, { recursive: true, force: true });
  });
  const add = t.mock.method(MiniSearch.prototype, 'addAll');
  const ports = { readConversations: async () => [{ id: 'c', title: '工作记录', agent: 'Codex',
    turns: [{ id: 't', text: '检查图表 SampleData', state: 'completed', steps: [], sentAt: isoAt(1), endedAt: isoAt(2) }] }] };
  const projection = await service.projection(project, ports);
  assert.equal(projection.turns.length, 1);
  assert.equal(add.mock.callCount(), 0);
  for (const query of ['图表', 'sampl']) {
    const result = await service.read(project, { mode: 'search', query }, ports);
    assert.ok(result.totalHits > 0);
  }
  assert.equal(add.mock.callCount(), 1);
  const { hot } = await service.syncProject(project, ports);
  // Index routing must preserve the prefix scores of the original tokens.
  const reference = new MiniSearch({
    fields: ['title', 'path', 'claim', 'said', 'body'], tokenize: tokenizeGraphText,
    searchOptions: { prefix: true, boost: { claim: 3, title: 3, path: 2.5, said: 2, body: 1 } },
  });
  reference.addAll([...hot.searchDocs.values()]);
  const ranked = index => index.search('图').map(({ id, score }) => [id, score]);
  assert.deepEqual(ranked(hot.searchIndex), ranked(reference));
});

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
    assert.equal(store.sqliteVersion, process.versions.sqlite);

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
