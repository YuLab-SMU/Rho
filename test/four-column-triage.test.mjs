import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const distBase = process.env.RHO_TEST_DIST_DIR
  ? pathToFileURL(path.resolve(process.env.RHO_TEST_DIST_DIR) + path.sep)
  : new URL('../dist/', import.meta.url);

const { WorkLayersService } = await import(new URL('graph/service.js', distBase));
const { buildImpactTriage, compactImpactTriage, describeClaimBadge } = await import(new URL('graph/triage.js', distBase));
const { buildPerspectiveImpactTriage } = await import(new URL('perspective.js', distBase));
const { overviewImpactTriage, boardTriageForTurn } = await import(new URL('answer-board.js', distBase));
const { proposeNoteUpdate } = await import(new URL('note-update.js', distBase));

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const isoAt = (sec) => new Date(Date.UTC(2026, 11, 20, 10, 0, sec)).toISOString();

function isolatedNativeSources(dir) {
  return {
    claudeDir: path.join(dir, 'no-claude'),
    claudeConfigDir: path.join(dir, 'no-claude-cfg'),
    codexDir: path.join(dir, 'no-codex'),
    codexHome: path.join(dir, 'no-codex-home'),
    antigravityDir: path.join(dir, 'no-agy'),
    opencodeDataDir: path.join(dir, 'no-oc'),
  };
}

function buildPdacV1Csv() {
  const lines = ['sample_id,subtype,exocrine_score,zero_baseline,neg_zero_col,age'];
  for (let i = 1; i <= 140; i++) {
    const id = `PDAC-${String(i).padStart(3, '0')}`;
    const subtype = i <= 48 ? 'classical' : 'basal';
    const exocrine = (1.25 + i * 0.05).toFixed(2);
    const negZero = i <= 18 ? '-0.0' : '0';
    const age = 40 + (i % 45);
    lines.push(`${id},${subtype},${exocrine},0,${negZero},${age}`);
  }
  return lines.join('\n') + '\n';
}

function buildPdacV2Csv() {
  const lines = ['sample_id,subtype,exocrine_score,zero_baseline,neg_zero_col,age'];
  for (let i = 1; i <= 48; i++) {
    const id = `PDAC-${String(i).padStart(3, '0')}`;
    const negZero = i <= 18 ? '-0.0' : '0';
    const age = 40 + (i % 45);
    lines.push(`${id},classical,0,0,${negZero},${age}`);
  }
  return lines.join('\n') + '\n';
}

test('Type A (PDAC 140 -> 48 + exocrine collapse + 18 -0.0): 0 -0.0 false conflicts, 100% Overview/graph_read symmetry, and full support transitions', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp14-type-a-')));
  const projRoot = path.join(dir, 'project');
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });
  await fs.mkdir(path.join(projRoot, '.rho/plugins/snapshots'), { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const v1Text = buildPdacV1Csv();
  const v2Text = buildPdacV2Csv();
  const v1Sha = sha256(v1Text);
  const stableQcCsv = 'batch,pass_rate\nB1,0.99\n';

  await fs.writeFile(path.join(projRoot, 'results/pdac_scores.csv'), v1Text, 'utf8');
  await fs.writeFile(path.join(projRoot, 'results/stable_qc.csv'), stableQcCsv, 'utf8');
  await fs.writeFile(path.join(projRoot, '.rho/plugins/snapshots', v1Sha), v1Text, 'utf8');
  await fs.writeFile(path.join(projRoot, 'project-notes.md'), [
    '# Project notes',
    '',
    '## PDAC cohort',
    '<!-- rho:session s-pdac -->',
    '',
    '### Key results',
    '- Finding: PDAC-003 keeps positive exocrine signal and zero controls [check sample_id=PDAC-003, exocrine_score=1.4, zero_baseline=0, neg_zero_col=0] [results/pdac_scores.csv](results/pdac_scores.csv).',
    '- Finding: Across all 140 PDAC samples, exocrine scores remained strongly positive ([results/pdac_scores.csv](results/pdac_scores.csv)).',
    '',
    '## Sequencing QC',
    '<!-- rho:session s-qc -->',
    '',
    '### Key results',
    '- Finding: Batch B1 sequencing QC passed [check batch=B1, pass_rate=0.99] [results/stable_qc.csv](results/stable_qc.csv).',
    '',
  ].join('\n'), 'utf8');

  const service = new WorkLayersService({ nativeSources: isolatedNativeSources(dir) });
  t.after(() => service.close());
  const project = { id: 'proj-pdac-a', root: projRoot, name: 'pdac-a' };

  // Round 1: prime baseline ledger against v1 (140 rows, 18 -0.0 values).
  const initialOv = await service.read(project, { mode: 'overview' });
  assert.deepEqual(initialOv.impactTriage.counts, { conflicts: 0, affected: 0, incomplete: 0, intact: 3 });

  // Round 2: overwrite results/pdac_scores.csv with v2 (48 rows, exocrine_score collapsed to 0, 18 -0.0 retained).
  await new Promise((r) => setTimeout(r, 25));
  await fs.writeFile(path.join(projRoot, 'results/pdac_scores.csv'), v2Text, 'utf8');
  service.invalidate(project.id);

  const { hot, projection } = await service.syncProject(project);
  const ov = await service.read(project, { mode: 'overview' });
  const ovBytes = Buffer.byteLength(JSON.stringify(ov), 'utf8');
  assert.ok(ovBytes <= 4096, `overview (${ovBytes} B) must stay <= 4096 B`);

  const perspTriage = hot.perspective.impactTriage;
  const overviewUiTriage = overviewImpactTriage({
    claims: projection.claims,
    openNotes: [],
    partialPropagationRisks: projection.perspective.legibility.partialPropagationRisks,
  });
  const directPerspectiveTriage = buildPerspectiveImpactTriage({
    claims: projection.claims,
    openNotes: [],
    partialPropagationRisks: projection.perspective.legibility.partialPropagationRisks,
  });

  // 100% symmetry across Overview UI, perspective, and rho_graph_read(mode: 'overview').
  assert.deepEqual(ov.impactTriage.counts, { conflicts: 1, affected: 1, incomplete: 0, intact: 1 });
  assert.deepEqual(perspTriage.counts, ov.impactTriage.counts);
  assert.deepEqual(hot.perspective.legibility.impactTriageCounts, ov.impactTriage.counts);
  assert.deepEqual(overviewUiTriage.counts, ov.impactTriage.counts);
  assert.deepEqual(directPerspectiveTriage.counts, ov.impactTriage.counts);

  // Checked PDAC-003 claim: ONLY exocrine_score conflicts (0 false conflicts on -0.0 / zero_baseline!).
  const conflictItem = perspTriage.conflicts[0];
  assert.deepEqual(conflictItem.conflictingFields.map((f) => f.field), ['exocrine_score']);
  assert.equal(conflictItem.conflictingFields.some((f) => f.field === 'neg_zero_col' || f.field === 'zero_baseline'), false);
  assert.match(conflictItem.transitionSummary ?? '', /140 -> 48 rows/);
  assert.match(conflictItem.transitionSummary ?? '', /exocrine_score: 48\/48 paired values non-zero -> 0/);

  // Unchecked PDAC prose claim: lands in `affected` with 140 -> 48 + exocrine collapse summary.
  const affectedItem = perspTriage.affected[0];
  assert.match(affectedItem.transitionSummary ?? '', /140 -> 48 rows/);
  assert.match(affectedItem.transitionSummary ?? '', /exocrine_score: 48\/48 paired values non-zero -> 0/);
  assert.equal(ov.impactTriage.affected[0].id, affectedItem.id);
  assert.match(ov.impactTriage.affected[0].transition ?? '', /140 -> 48 rows/);

  // Untouched QC claim remains in `intact` and marked reusable.
  assert.equal(perspTriage.intact[0].reusable, true);
  assert.equal(ov.impactTriage.intact[0].reusable, true);

  // `mode: 'support'` retains full `tableTransitions` including targeted PDAC-003 `1.4 -> 0`.
  const sup = await service.read(project, { mode: 'support', claimId: conflictItem.id });
  assert.equal(sup.found, true);
  const supTr = sup.claim.tableTransitions?.[0];
  assert.ok(supTr);
  assert.equal(supTr.rowsOld, 140);
  assert.equal(supTr.rowsNew, 48);
  assert.deepEqual(supTr.targetedRowChanges, [
    { rowKey: 'PDAC-003', column: 'exocrine_score', oldValue: '1.4', newValue: '0', changeKind: 'non-zero-to-zero' },
  ]);
});

test('Type B (E2 save-as-new-table + Bike partial coverage + untouched QC + partial propagation + unlinked input + open handoff): 100% symmetry and QC 100% Intact', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp14-type-b-')));
  const projRoot = path.join(dir, 'project');
  await fs.mkdir(path.join(projRoot, 'data'), { recursive: true });
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });
  await fs.mkdir(path.join(projRoot, 'scripts'), { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  await fs.writeFile(path.join(projRoot, 'results_all.csv'), 'contrast,beta,p_val\ntreat_vs_ctrl,0.842,0.0031\n', 'utf8');
  await fs.writeFile(path.join(projRoot, 'results_paired.csv'), 'contrast,beta,p_val\ntreat_vs_ctrl,0.214,0.287\n', 'utf8');
  await fs.writeFile(path.join(projRoot, 'qc_summary.csv'), 'metric,median,passed\nmapping_rate,96.4,60\n', 'utf8');
  await fs.writeFile(path.join(projRoot, 'station_totals.csv'), 'station,total_rides\nUnion_Station,24\nDowntown,2\n', 'utf8');
  // New unlinked input table dropped on disk, never cited or read by any script/step.
  await fs.writeFile(path.join(projRoot, 'data/new_unlinked_cohort.csv'), 'id,val\nX1,10\n', 'utf8');
  // Partial propagation risk: upstream script writes `results_paired.csv`, downstream script renders `results/downstream_fig.png` (stale older mtime).
  await fs.writeFile(
    path.join(projRoot, 'scripts/run_paired.R'),
    'write.csv(data.frame(contrast="treat_vs_ctrl", beta=0.214, p_val=0.287), "results_paired.csv")\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(projRoot, 'scripts/plot_paired.R'),
    'df <- read.csv("results_paired.csv")\nggsave("results/downstream_fig.png")\n',
    'utf8',
  );
  await fs.writeFile(path.join(projRoot, 'results/downstream_fig.png'), 'PNG_OLD', 'utf8');
  const oldTime = new Date(Date.now() - 30_000);
  const newTime = new Date(Date.now() - 2_000);
  await fs.utimes(path.join(projRoot, 'results/downstream_fig.png'), oldTime, oldTime);
  await fs.utimes(path.join(projRoot, 'results_paired.csv'), newTime, newTime);

  await fs.writeFile(path.join(projRoot, 'project-notes.md'), [
    '# Project notes',
    '',
    '## Cross-sectional analysis',
    '<!-- rho:session s-cross -->',
    '',
    '### Analysis choices',
    '- Chose cross-sectional pooled model across all 60 subjects ([results_all.csv](results_all.csv)).',
    '  - Alternative: paired within-subject model ([results_paired.csv](results_paired.csv)).',
    '',
    '### Key results',
    '- Finding: Cross-sectional treatment effect is positive [check contrast=treat_vs_ctrl, beta=0.842, p_val=0.0031] [results_all.csv](results_all.csv).',
    '',
    '## Quality control',
    '<!-- rho:session s-qc -->',
    '',
    '### Key results',
    '- Finding: Sample alignment QC passed for 60/60 samples [check metric=mapping_rate, median=96.4, passed=60] [qc_summary.csv](qc_summary.csv).',
    '',
    '## Paired reanalysis pivot',
    '<!-- rho:session s-paired -->',
    '',
    '### Analysis choices',
    '- Switched cohort design to paired within-subject model saved in [results_paired.csv](results_paired.csv), superseding the cross-sectional pooled choice in [results_all.csv](results_all.csv).',
    '  - Alternative: cross-sectional pooled model in [results_all.csv](results_all.csv).',
    '- [deferred] Sensitivity check with random-slope mixed model ([results_mixed.csv](results_mixed.csv)).',
    '',
    '### Key results',
    '- Finding: Paired within-subject treatment effect drops [check contrast=treat_vs_ctrl, beta=0.214, p_val=0.287] [results_paired.csv](results_paired.csv).',
    '',
    '## Bike station audit',
    '<!-- rho:session s-bike -->',
    '',
    '### Key results',
    '- Finding: Union Station recorded 24 total rides, of which 11 are members [check station=Union_Station, total_rides=24] [station_totals.csv](station_totals.csv).',
    '',
  ].join('\n'), 'utf8');

  const openNotes = [{
    annotationId: 'n-handoff-e2',
    anchorSummary: 'results_paired.csv',
    preview: 'Verify subject pairing covariates before signoff.',
    unread: true,
    handedOff: true,
    stance: 'audit',
    path: 'results_paired.csv',
  }];

  const service = new WorkLayersService({ nativeSources: isolatedNativeSources(dir) });
  t.after(() => service.close());
  const project = { id: 'proj-e2-b', root: projRoot, name: 'e2-b' };

  const ports = { readOpenNotes: async () => openNotes };
  const { hot, projection } = await service.syncProject(project, ports);
  const ov = await service.read(project, { mode: 'overview' }, ports);
  assert.ok(Buffer.byteLength(JSON.stringify(ov), 'utf8') <= 4096);

  const perspTriage = hot.perspective.impactTriage;
  const overviewUiTriage = overviewImpactTriage({
    layers: hot.layers,
    claims: projection.claims,
    openNotes,
    partialPropagationRisks: projection.perspective.legibility.partialPropagationRisks,
    unconsumedInputs: ['data/new_unlinked_cohort.csv'],
    scriptAst: hot.scriptAst,
  });

  // 100% symmetry across Overview UI, perspective, and rho_graph_read(mode: 'overview').
  assert.deepEqual(perspTriage.counts, ov.impactTriage.counts);
  assert.deepEqual(hot.perspective.legibility.impactTriageCounts, ov.impactTriage.counts);
  assert.deepEqual(overviewUiTriage.counts, ov.impactTriage.counts);

  // Expected exact classification:
  // - conflicts: 0
  // - affected: old cross-sectional Choice (`superseded`) + old results_all.csv Finding (`choice-superseded`, stale=false!)
  //             + partial-propagation risk (`results_paired.csv -> results/downstream_fig.png`)
  //             + unlinked new input table (`data/new_unlinked_cohort.csv`) => 4 items!
  // - incomplete: Bike partial-coverage Finding + [deferred] Choice + open handoff sticky note => 3 items!
  // - intact: untouched qc_summary.csv Finding + new active paired Choice + new paired Finding => 3 items!
  assert.deepEqual(ov.impactTriage.counts, { conflicts: 0, affected: 4, incomplete: 3, intact: 3 });

  // E2 save-as-new-table penetration: old results_all.csv finding is in `affected` with `choice-superseded` even though stale === false!
  const oldFinding = perspTriage.affected.find((it) => it.entryKind === 'claim' && it.claimKind === 'finding' && it.paths.includes('results_all.csv'));
  assert.ok(oldFinding, 'old results_all.csv finding must land in affected via choice-superseded');
  assert.equal(oldFinding.badge.stale, false, 'results_all.csv bytes were never edited');
  assert.equal(oldFinding.badge.choiceSuperseded, true);
  assert.ok(oldFinding.choiceRef?.supersededByChoiceId);
  assert.ok(ov.impactTriage.affected.some((p) => p.id === oldFinding.id && p.reasons.includes('choice-superseded') && Boolean(p.supersededBy)));

  // Partial propagation risk and unlinked new input table both surface in `affected`.
  assert.ok(perspTriage.affected.some((it) => it.entryKind === 'risk' && it.partialPropagation?.downstreamPath === 'results/downstream_fig.png'));
  assert.ok(perspTriage.affected.some((it) => it.entryKind === 'unlinked-input' && it.paths.includes('data/new_unlinked_cohort.csv')));
  // Cited tables must NOT be falsely flagged as unlinked inputs!
  assert.equal(perspTriage.affected.some((it) => it.entryKind === 'unlinked-input' && it.paths.includes('qc_summary.csv')), false);

  // Bike partial coverage lands in `incomplete` with uncovered member clause preserved.
  const bikeItem = perspTriage.incomplete.find((it) => it.entryKind === 'claim' && it.paths.includes('station_totals.csv'));
  assert.ok(bikeItem, 'Bike partial-coverage finding must land in incomplete');
  assert.equal(bikeItem.coverage, 'partial');
  assert.ok(bikeItem.uncoveredClauses.some((u) => /11.*member/i.test(u)));
  assert.equal(bikeItem.badge.tone, 'incomplete');
  const bikeSup = await service.read(project, { mode: 'support', claimId: bikeItem.id }, ports);
  assert.equal(bikeSup.claim.consistency.coverage, 'partial');
  assert.ok(bikeSup.claim.consistency.uncoveredClauses.some((u) => /11.*member/i.test(u)));
  assert.ok(bikeSup.claim.consistency.incompleteReasons.length >= 1);

  // Untouched qc_summary.csv branch lands 100% in `intact` (NEVER affected or incomplete).
  const qcItem = perspTriage.intact.find((it) => it.paths.includes('qc_summary.csv'));
  assert.ok(qcItem, 'untouched qc_summary.csv branch must land 100% in intact');
  assert.equal(qcItem.reusable, true);
  assert.equal(qcItem.badge.tone, 'checked-scoped');
  assert.equal(perspTriage.conflicts.some((it) => it.paths.includes('qc_summary.csv')), false);
  assert.equal(perspTriage.affected.some((it) => it.paths.includes('qc_summary.csv')), false);
  assert.equal(perspTriage.incomplete.some((it) => it.paths.includes('qc_summary.csv')), false);
});

test('Type C (Clean noop with rounded 0.058 vs 0.0581428, -0.0, and legitimate all-zero baseline): 0 conflicts, 0 false alerts, rounded actual preserved', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp14-type-c-')));
  const projRoot = path.join(dir, 'project');
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  await fs.writeFile(
    path.join(projRoot, 'results/clean_metrics.csv'),
    'gene,score,zero_baseline,neg_zero\nKRAS,0.0581428,0,-0.0\nTP53,0.42,0,0\n',
    'utf8',
  );
  await fs.writeFile(path.join(projRoot, 'project-notes.md'), [
    '# Project notes',
    '',
    '## Clean control',
    '<!-- rho:session s-clean -->',
    '',
    '### Key results',
    '- Finding: KRAS baseline score is stable [check gene=KRAS, score=0.058, zero_baseline=0, neg_zero=0] [results/clean_metrics.csv](results/clean_metrics.csv).',
    '',
  ].join('\n'), 'utf8');

  const service = new WorkLayersService({ nativeSources: isolatedNativeSources(dir) });
  t.after(() => service.close());
  const project = { id: 'proj-clean-c', root: projRoot, name: 'clean-c' };

  const { hot, projection } = await service.syncProject(project);
  const ov = await service.read(project, { mode: 'overview' });
  const perspTriage = hot.perspective.impactTriage;

  assert.deepEqual(ov.impactTriage.counts, { conflicts: 0, affected: 0, incomplete: 0, intact: 1 });
  assert.deepEqual(perspTriage.counts, ov.impactTriage.counts);
  assert.deepEqual(hot.perspective.legibility.impactTriageCounts, ov.impactTriage.counts);

  const item = perspTriage.intact[0];
  assert.equal(item.reusable, true);
  assert.equal(item.badge.tone, 'checked-scoped');
  assert.equal(item.badge.roundedFieldsCount, 1);
  assert.equal(item.badge.exactFieldsCount, 2);
  assert.deepEqual(item.roundedFields, [
    { field: 'score', reported: '0.058', actual: '0.0581428', reportedScale: 3, roundingMode: 'half-away-from-zero' },
  ]);

  // Verify `proposeNoteUpdate` also produces 0 edits while preserving rounded actual `0.0581428` and `-0.0` exact match!
  const makePage = (rows) => ({
    rows,
    columns: Object.keys(rows[0]).map((name) => ({ name })),
    total: rows.length,
    offset: 0,
    more: false,
    entityKey: 'gene',
  });
  const left = makePage([{ gene: 'KRAS', score: '0.0581428', neg_zero: '0' }]);
  const right = makePage([{ gene: 'KRAS', score: '0.0581428', neg_zero: '-0.0' }]);
  const quote = 'KRAS score is 0.058 and residual is 0.';
  const prop = proposeNoteUpdate(quote, quote, left, right);
  assert.deepEqual(prop.changes, []);
  assert.deepEqual(prop.matches.map((m) => [m.column, m.status, m.actual]), [
    ['score', 'rounded', '0.0581428'],
    ['neg_zero', 'exact', '-0.0'],
  ]);
  // Ensure `projection` keeps exact rounded value while `overview` never leaks raw cell literal `0.0581428`.
  assert.equal(projection.claims[0].consistency.fields.find((f) => f.field === 'score').actual, '0.0581428');
  assert.equal(JSON.stringify(ov).includes('0.0581428'), false);
});

test('7-stage stress project with 18+ claims across all 4 buckets stays strictly <= 4096 UTF-8 bytes with 100% count symmetry', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp14-stress7-')));
  const projRoot = path.join(dir, 'project');
  const convDir = path.join(projRoot, '.rho/rho/conversations');
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });
  await fs.mkdir(path.join(projRoot, 'data'), { recursive: true });
  await fs.mkdir(convDir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  await fs.writeFile(path.join(projRoot, 'data/unlinked_extra_batch.csv'), 'id,val\nU1,7\n', 'utf8');
  const noteSections = ['# Project notes\n'];
  for (let stage = 1; stage <= 7; stage++) {
    const fConflict = `results/stage${stage}_conflict.csv`;
    const fAffected = `results/stage${stage}_affected.csv`;
    const fIntact = `results/stage${stage}_intact.csv`;
    await fs.writeFile(path.join(projRoot, fConflict), `id,metric\nS1,${stage * 100}\n`, 'utf8');
    await fs.writeFile(path.join(projRoot, fAffected), `id,metric\nS1,${stage * 10}\n`, 'utf8');
    await fs.writeFile(path.join(projRoot, fIntact), `id,metric\nS1,${stage}\n`, 'utf8');

    const cid = `c-stress-${stage}`;
    noteSections.push(
      `## Stage ${stage} multi-cohort stress analysis`,
      `<!-- rho:session ${cid} -->`,
      '',
      '### Key results',
      `- Finding: Stage ${stage} conflict check [check id=S1, metric=${stage * 999}] [${fConflict}](${fConflict}).`,
      `- Finding: Stage ${stage} stale metric reached ${stage * 10} across cohort ([${fAffected}](${fAffected})).`,
      ...(stage <= 3
        ? [`- Finding: Phase ${stage} station recorded ${stage} total rides, of which ${stage + 5} are members [check id=S1, metric=${stage}] [${fIntact}](${fIntact}).`]
        : [`- Finding: Phase ${stage} intact control metric=${stage} [check id=S1, metric=${stage}] [${fIntact}](${fIntact}).`]),
      '',
      '### To do',
      `- [ ] Follow up stage ${stage} validation`,
      '',
    );
    await fs.writeFile(path.join(convDir, `${cid}.json`), JSON.stringify({
      format: 2, id: cid, title: `Stage ${stage} stress analysis`, client: 'claude-code',
      turns: [{
        id: 't1', text: `Run stage ${stage}`, sentAt: isoAt(stage * 20), startedAt: isoAt(stage * 20), endedAt: isoAt(stage * 20 + 5), state: 'completed',
        steps: [
          { kind: 'tool', id: 's1', tool: 'Write', at: isoAt(stage * 20 + 1), detail: `${projRoot}/${fConflict}`, outcome: 'returned' },
          { kind: 'tool', id: 's2', tool: 'Write', at: isoAt(stage * 20 + 2), detail: `${projRoot}/${fAffected}`, outcome: 'returned' },
          { kind: 'tool', id: 's3', tool: 'Write', at: isoAt(stage * 20 + 3), detail: `${projRoot}/${fIntact}`, outcome: 'returned' },
        ],
      }],
    }));
  }
  await fs.writeFile(path.join(projRoot, 'project-notes.md'), noteSections.join('\n'), 'utf8');

  const openNotes = [
    { annotationId: 'n-stress-1', anchorSummary: 'results/stage7_affected.csv', preview: 'Check replicate variance', unread: true, handedOff: true, stance: 'audit' },
    { annotationId: 'n-stress-2', anchorSummary: 'results/stage6_affected.csv', preview: 'Confirm covariate adjustment', unread: false, handedOff: true, stance: 'compare' },
  ];
  const service = new WorkLayersService({ nativeSources: isolatedNativeSources(dir) });
  t.after(() => service.close());
  const project = { id: 'proj-stress7', root: projRoot, name: 'stress7' };
  const ports = { readOpenNotes: async () => openNotes };

  // Prime claim ledger.
  await service.read(project, { mode: 'overview' }, ports);

  // Mutate all 7 affected tables so all 7 affected claims become stale simultaneously!
  await new Promise((r) => setTimeout(r, 30));
  for (let stage = 1; stage <= 7; stage++) {
    await fs.writeFile(path.join(projRoot, `results/stage${stage}_affected.csv`), `id,metric\nS1,${stage * 777}\n`, 'utf8');
  }
  service.invalidate(project.id);

  const { hot } = await service.syncProject(project, ports);
  const ov = await service.read(project, { mode: 'overview' }, ports);
  const bytes = Buffer.byteLength(JSON.stringify(ov), 'utf8');
  assert.ok(bytes <= 4096, `7-stage 21-claim 4-bucket stress overview (${bytes} B) must stay <= 4096 B`);

  // Exact 100% count symmetry even when Top-K pointers are adaptively trimmed for the 4096 B cap!
  assert.deepEqual(ov.impactTriage.counts, hot.perspective.impactTriage.counts);
  assert.deepEqual(ov.impactTriage.counts, { conflicts: 7, affected: 8, incomplete: 5, intact: 4 });
  assert.match(ov.topology, /Triage: conflicts=7 affected=8 incomplete=5 intact=4/);

  // Verify `boardTriageForTurn` filters cleanly to a single stage line.
  const stage7Only = boardTriageForTurn(hot.perspective.impactTriage, { lineId: 'l:c-stress-7' });
  assert.deepEqual(stage7Only.counts, { conflicts: 1, affected: 1, incomplete: 0, intact: 1 });

  // Verify `compactImpactTriage` respects custom bounds while retaining exact counts.
  const tight = compactImpactTriage(hot.perspective.impactTriage, { maxPerBucket: 1 });
  assert.deepEqual(tight.counts, hot.perspective.impactTriage.counts);
  assert.equal(tight.conflicts.length, 1);
  assert.equal(tight.truncated, true);
});

test('React SSR of web/graph-findings.tsx, web/note-update.tsx, and web/project-notes.tsx renders honest 4-state badges and inline old -> new / rounded capsules', async (t) => {
  const tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp14-ssr-')));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const cssStubPlugin = {
    name: 'stub-css-and-virtual',
    setup(build) {
      build.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'css-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({ contents: '', loader: 'js' }));
      build.onResolve({ filter: /^virtual:rho-ui-registry$/ }, (args) => ({ path: args.path, namespace: 'virtual-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'virtual-stub' }, () => ({ contents: 'export const registry = {};', loader: 'js' }));
    },
  };

  const entryPath = path.join(tmpDir, 'ssr-entry.ts');
  const outPath = path.join(tmpDir, 'ssr-bundle.mjs');
  const rhoRoot = path.resolve(new URL('..', import.meta.url).pathname);
  await fs.writeFile(entryPath, [
    `export { ClaimStatusBadge, InlineEvidenceCapsule, ImpactTriageView } from ${JSON.stringify(path.join(rhoRoot, 'web/graph-findings.tsx'))};`,
    `export { NoteUpdateProposalView } from ${JSON.stringify(path.join(rhoRoot, 'web/note-update.tsx'))};`,
    `export { NotesClaimCapsules } from ${JSON.stringify(path.join(rhoRoot, 'web/project-notes.tsx'))};`,
  ].join('\n'), 'utf8');

  await fs.symlink(path.join(rhoRoot, 'node_modules'), path.join(tmpDir, 'node_modules'));
  await esbuild.build({
    entryPoints: [entryPath],
    outfile: outPath,
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime', '@rho-workspace/*'],
    plugins: [cssStubPlugin],
  });

  const prevLocation = globalThis.location;
  const prevBroadcastChannel = globalThis.BroadcastChannel;
  if (!globalThis.location) {
    Object.defineProperty(globalThis, 'location', { value: { href: 'http://127.0.0.1/', origin: 'http://127.0.0.1', pathname: '/', search: '', hash: '' }, configurable: true });
    t.after(() => {
      if (prevLocation === undefined) delete globalThis.location;
      else Object.defineProperty(globalThis, 'location', { value: prevLocation, configurable: true });
    });
  }
  // Avoid opening a ref'd Node BroadcastChannel inside `table-compare-link.ts` during SSR import.
  Object.defineProperty(globalThis, 'BroadcastChannel', { value: undefined, configurable: true });
  let ui;
  try {
    ui = await import(pathToFileURL(outPath).href);
  } finally {
    Object.defineProperty(globalThis, 'BroadcastChannel', { value: prevBroadcastChannel, configurable: true });
  }

  // Build synthetic triage covering all 4 columns + rounded + old->new + choice-superseded + Bike partial coverage + unchecked.
  const sampleClaims = [
    {
      id: 'c-conflict',
      lineId: 'l1',
      kind: 'finding',
      text: 'PDAC-003 exocrine score remained 1.4 in results/pdac_scores.csv.',
      paths: ['results/pdac_scores.csv'],
      stale: true,
      staleFiles: [{ path: 'results/pdac_scores.csv', reason: 'written' }],
      consistency: {
        status: 'conflict', verdict: 'conflict', notesSha256: 'a', table: 'results/pdac_scores.csv', inputs: [],
        fields: [{ field: 'exocrine_score', status: 'conflict', matchKind: 'conflict', reported: '1.4', actual: '0' }],
        declarations: [], checkedFieldsCount: 1, applicableFieldsCount: 1, exactFieldsCount: 0,
        roundedFieldsCount: 0, conflictFieldsCount: 1, incompleteFieldsCount: 0, incompleteReasons: [],
        coverage: 'full', coveredClauses: [], uncoveredClauses: [], problems: [],
      },
      tableTransitions: [{
        path: 'results/pdac_scores.csv', status: 'computed', exact: true, rowsOld: 140, rowsNew: 48,
        addedColumns: [], removedColumns: [],
        columnChanges: [{ column: 'exocrine_score', summary: 'exocrine_score: 48/48 paired values non-zero -> 0', allNonZeroCollapsedToZero: true, allZeroExpandedToNonZero: false, pairedCount: 48, unchangedCount: 0, changedCount: 48, nonZeroToZero: 48, zeroToNonZero: 0, validToMissing: 0, missingToValid: 0, strictSignFlip: 0, validToNonFinite: 0, missingDelta: 0, nonFiniteDelta: 0, signDistributionShift: 'positive-to-zero', minOld: '1.3', minNew: '0', maxOld: '3.65', maxNew: '0', medianOld: '2.45', medianNew: '0' }],
        targetedRowChanges: [{ rowKey: 'PDAC-003', column: 'exocrine_score', oldValue: '1.4', newValue: '0', changeKind: 'non-zero-to-zero' }],
        summaryLine: 'results/pdac_scores.csv: 140 -> 48 rows; exocrine_score: 48/48 paired values non-zero -> 0',
      }],
    },
    {
      id: 'c-superseded',
      lineId: 'l2',
      kind: 'finding',
      text: 'Cross-sectional treatment beta=0.842 in results_all.csv.',
      paths: ['results_all.csv'],
      stale: false,
      staleFiles: [],
      choiceStatus: 'choice-superseded',
      supersededChoiceId: 'choice-old',
      supersededByChoiceId: 'choice-paired-new',
    },
    {
      id: 'c-bike-partial',
      lineId: 'l3',
      kind: 'finding',
      text: 'Union Station recorded 24 total rides, of which 11 are members.',
      paths: ['station_totals.csv'],
      stale: false,
      staleFiles: [],
      consistency: {
        status: 'unknown', verdict: 'incomplete', notesSha256: 'b', table: 'station_totals.csv', inputs: [],
        fields: [{ field: 'total_rides', status: 'match', matchKind: 'exact', reported: '24', actual: '24' }],
        declarations: [], checkedFieldsCount: 1, applicableFieldsCount: 1, exactFieldsCount: 1,
        roundedFieldsCount: 0, conflictFieldsCount: 0, incompleteFieldsCount: 0,
        incompleteReasons: ['Evidence covers 1 of 2 quantitative clauses; uncovered: 11 members.'],
        coverage: 'partial', coveredClauses: ['24 total rides'], uncoveredClauses: ['11 members'], problems: [],
      },
    },
    {
      id: 'c-intact-rounded',
      lineId: 'l4',
      kind: 'finding',
      text: 'KRAS score is 0.058 with zero controls intact.',
      paths: ['results/clean_metrics.csv'],
      stale: false,
      staleFiles: [],
      consistency: {
        status: 'match', verdict: 'checked-scoped', notesSha256: 'c', table: 'results/clean_metrics.csv', inputs: [],
        fields: [
          { field: 'score', status: 'match', matchKind: 'rounded', reported: '0.058', actual: '0.0581428', reportedScale: 3 },
          { field: 'zero_baseline', status: 'match', matchKind: 'exact', reported: '0', actual: '0' },
          { field: 'neg_zero', status: 'match', matchKind: 'exact', reported: '0', actual: '-0.0' },
        ],
        declarations: [], checkedFieldsCount: 3, applicableFieldsCount: 3, exactFieldsCount: 2,
        roundedFieldsCount: 1, conflictFieldsCount: 0, incompleteFieldsCount: 0, incompleteReasons: [],
        coverage: 'full', coveredClauses: [], uncoveredClauses: [], problems: [],
      },
    },
    {
      id: 'c-intact-unchecked',
      lineId: 'l5',
      kind: 'finding',
      text: 'QC summary branch remained unchanged in qc_summary.csv.',
      paths: ['qc_summary.csv'],
      stale: false,
      staleFiles: [],
    },
  ];

  const triage = buildImpactTriage({ claims: sampleClaims });
  assert.deepEqual(triage.counts, { conflicts: 1, affected: 1, incomplete: 1, intact: 2 });

  // 1. SSR ImpactTriageView (web/graph-findings.tsx)
  const triageHtml = renderToStaticMarkup(React.createElement(ui.ImpactTriageView, { triage }));
  assert.match(triageHtml, /data-triage-bucket="conflicts"/);
  assert.match(triageHtml, /data-triage-bucket="affected"/);
  assert.match(triageHtml, /data-triage-bucket="incomplete"/);
  assert.match(triageHtml, /data-triage-bucket="intact"/);
  assert.match(triageHtml, /Conflict/);
  assert.match(triageHtml, /Choice superseded/);
  assert.match(triageHtml, /choice-paired-new/);
  assert.match(triageHtml, /140 -&gt; 48 rows/);
  assert.match(triageHtml, /PDAC-003 · exocrine_score: 1\.4 → 0/);
  assert.match(triageHtml, /Partial coverage/);
  assert.match(triageHtml, /11 members/);
  assert.match(triageHtml, /Checked \(scoped\) · 3\/3 fields match/);
  assert.match(triageHtml, /rounded \(actual: 0\.0581428\)/);
  assert.match(triageHtml, /Unchecked/);
  assert.match(triageHtml, /Intact — reusable as-is/);
  // Must NEVER emit misleading green `data-status="match"` or "Checked fields agree"!
  assert.equal(triageHtml.includes('data-status="match"'), false);
  assert.equal(triageHtml.includes('Checked fields agree'), false);

  // 2. SSR NoteUpdateProposalView (web/note-update.tsx) — clean rounded + -0.0 match vs mixed changed + rounded
  const cleanProposalHtml = renderToStaticMarkup(React.createElement(ui.NoteUpdateProposalView, {
    proposal: {
      key: 'gene',
      changes: [],
      preview: 'KRAS score is 0.058 and residual is 0.',
      matches: [
        { from: 14, to: 19, row: 'KRAS', column: 'score', original: '0.058', actual: '0.0581428', status: 'rounded' },
        { from: 36, to: 37, row: 'KRAS', column: 'neg_zero', original: '0', actual: '-0.0', status: 'exact' },
      ],
    },
    onApply: () => {},
    onCancel: () => {},
  }));
  assert.match(cleanProposalHtml, /Checked \(scoped\)/);
  assert.match(cleanProposalHtml, /rounded \(actual: 0\.0581428\)/);
  assert.match(cleanProposalHtml, /Exact match \(-0\.0\)/);
  assert.match(cleanProposalHtml, /No numeric edits needed/);
  assert.equal(cleanProposalHtml.includes('Apply to notes'), false, 'zero-change proposal must not render Apply button');

  const mixedProposalHtml = renderToStaticMarkup(React.createElement(ui.NoteUpdateProposalView, {
    proposal: {
      key: 'sample_id',
      changes: [{ from: 10, to: 13, insert: '0', original: '1.4', row: 'PDAC-003', column: 'exocrine_score' }],
      preview: 'PDAC-003 exocrine 0 and score 0.058.',
      matches: [
        { from: 10, to: 13, row: 'PDAC-003', column: 'exocrine_score', original: '1.4', actual: '0', status: 'changed' },
        { from: 25, to: 30, row: 'PDAC-003', column: 'score', original: '0.058', actual: '0.0581428', status: 'rounded' },
      ],
    },
    onApply: () => {},
    onCancel: () => {},
  }));
  assert.match(mixedProposalHtml, /Affected/);
  assert.match(mixedProposalHtml, /<del>1\.4<\/del> → <b>0<\/b>/);
  assert.match(mixedProposalHtml, /rounded \(actual: 0\.0581428\)/);
  assert.match(mixedProposalHtml, /Apply to notes/);

  // 3. SSR NotesClaimCapsules (web/project-notes.tsx)
  const notesCapsulesHtml = renderToStaticMarkup(React.createElement(ui.NotesClaimCapsules, {
    triage,
    claimsById: new Map(sampleClaims.map((c) => [c.id, c])),
  }));
  assert.match(notesCapsulesHtml, /Conflicts · 1/);
  assert.match(notesCapsulesHtml, /Affected · 1/);
  assert.match(notesCapsulesHtml, /Incomplete · 1/);
  assert.match(notesCapsulesHtml, /Intact · 2/);
  assert.match(notesCapsulesHtml, /140 -&gt; 48 rows/);
  assert.match(notesCapsulesHtml, /rounded \(actual: 0\.0581428\)/);
  assert.match(notesCapsulesHtml, /Choice superseded/);
  assert.match(notesCapsulesHtml, /Partial coverage/);
  assert.match(notesCapsulesHtml, /11 members/);
  assert.equal(notesCapsulesHtml.includes('data-status="match"'), false);

  // Verify describeClaimBadge standalone for unchecked claim never reports green/checked.
  const uncheckedBadge = describeClaimBadge(sampleClaims[4]);
  assert.equal(uncheckedBadge.tone, 'unchecked');
  assert.equal(uncheckedBadge.bucket, 'intact');
});
