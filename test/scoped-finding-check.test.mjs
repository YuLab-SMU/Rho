import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  checkSummary,
  compareFindingValue,
  evaluateFindingOffline,
  evaluatePartialCoverage,
  evaluateTableScopedAssertion,
  inspectFigureMarksForFinding,
  parseFindingCheckSpec,
  redactFindingCheckValues,
  summarizeFindingCheckForGrant,
  uncheckedFindingCheck,
} from '../dist/graph/finding-check.js';
import { extractStaticLiteralParams } from '../dist/graph/ast-lineage.js';
import {
  classifyFigureClaimMatch,
  containsExactIdentifier,
  resolveFigureRevisionTarget,
} from '../dist/graph/graph-support.js';
import { WorkLayersService } from '../dist/graph/service.js';
import { profileTableColumns } from '@rho-workspace/plugin-tables';

const FORBIDDEN_OVERCLAIM_RE = /hardcoded in code|washed out signal|preprocessing washed out|conclusion is (?:true|false|correct)/i;

function assertNoOverclaim(check) {
  const texts = [
    ...(check.problems ?? []),
    ...(check.incompleteReasons ?? []),
    ...(check.fields ?? []).map(f => f.reason ?? ''),
    ...(check.declarations ?? []).map(d => d.reason ?? ''),
    ...(check.figureChecks ?? []).map(fc => fc.reason ?? ''),
  ];
  for (const t of texts) {
    assert.doesNotMatch(t, FORBIDDEN_OVERCLAIM_RE, `overclaiming message forbidden: ${t}`);
  }
}

function makeBarFigureRecord({ title, yLabel = 'count', mappingY = 'count', sourceId = 'trips', sourceKey = 'trip_id', bars, bound = 'mark' }) {
  const levels = bars.map(b => b.label);
  return {
    schema: 'rho.figure/1',
    describer: 'test',
    size: { width: 5, height: 3, units: 'in' },
    versions: {},
    seconds: 0.01,
    svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    problems: [],
    units: [{ layer: 0, panel: 1, marks: bars.map((_, i) => [i]) }],
    figure: {
      kind: 'ggplot',
      title,
      plots: [{
        plot: 0,
        title,
        labels: { x: 'station', y: yLabel },
        panels: [{ panel: 1, facets: {} }],
        facet: 'null',
        coord: 'cartesian',
        scales: [],
        positions: { x: { discrete: true, levels }, y: { discrete: false, range: [0, 30] } },
      }],
      layers: [{
        plot: 0,
        layer: 0,
        geom: 'bar',
        stat: 'count',
        position: 'stack',
        mapping: { x: 'station', y: mappingY },
        constants: {},
        source: sourceId,
        marks: bars.length,
        units: bars.length,
        bound,
      }],
    },
    marks: [{
      panel: bars.map(() => 1),
      group: bars.map((_, i) => i + 1),
      row: null,
      members: bars.map(b => Array.from({ length: b.value }, (_, k) => k + 1)),
      columns: [
        { name: 'x', type: 'integer', values: bars.map((_, i) => i + 1) },
        { name: 'y', type: 'number', values: bars.map(b => b.value) },
      ],
    }],
    sources: [{
      id: sourceId,
      rows: bars.reduce((s, b) => s + b.value, 0),
      columnsTotal: 2,
      key: sourceKey,
      index: [],
      columns: [],
    }],
  };
}

test('Three-tier numeric matching: -0.0 === 0, scientific exact, rounded preserves actual, sign flip / zero collapse / non-finite conflict', async () => {
  assert.equal(compareFindingValue('0', '-0.0').matchKind, 'exact');
  assert.equal(compareFindingValue('-0.0', '0').matchKind, 'exact');
  assert.equal(compareFindingValue('1.23e-8', '1.23e-08').matchKind, 'exact');
  assert.equal(compareFindingValue('0.0000000123', '1.23e-08').matchKind, 'exact');

  const rounded = compareFindingValue('0.058', '0.0581428');
  assert.equal(rounded.matchKind, 'rounded');
  assert.equal(rounded.status, 'match');
  assert.equal(rounded.reportedScale, 3);

  assert.equal(compareFindingValue('0.058', '-0.058').matchKind, 'conflict');
  assert.equal(compareFindingValue('0', '0.0001').matchKind, 'conflict');
  assert.equal(compareFindingValue('0.00', '0.0001').matchKind, 'conflict');
  assert.equal(compareFindingValue('48', '48.2').matchKind, 'conflict');
  assert.equal(compareFindingValue('0.058', 'NaN').matchKind, 'conflict');
  assert.equal(compareFindingValue('0.058', 'Inf').matchKind, 'conflict');
  assert.equal(compareFindingValue('0.058', '-Inf').matchKind, 'conflict');

  const csv = [
    'gene,delta,pval,score,bad_val',
    'KRAS,-0.0,1.23e-08,0.0581428,NaN',
    'TP53,-0.058,0.0001,0.5,Inf',
  ].join('\n') + '\n';

  const krasOk = await evaluateFindingOffline({
    source: '- Finding: KRAS [check gene=KRAS, delta=0, pval=0.0000000123, score=0.058] [t](deg.csv).',
    tablePath: 'deg.csv',
    tableBytes: csv,
  });
  assert.equal(krasOk.verdict, 'checked-scoped');
  assert.equal(krasOk.status, 'match');
  assert.equal(krasOk.exactFieldsCount, 2);
  assert.equal(krasOk.roundedFieldsCount, 1);
  assert.equal(krasOk.conflictFieldsCount, 0);
  assert.equal(krasOk.checkedFieldsCount, 3);
  assert.equal(krasOk.applicableFieldsCount, 3);
  const scoreField = krasOk.fields.find(f => f.field === 'score');
  assert.equal(scoreField.matchKind, 'rounded');
  assert.equal(scoreField.reported, '0.058');
  assert.equal(scoreField.actual, '0.0581428');
  assertNoOverclaim(krasOk);

  const tp53Conflict = await evaluateFindingOffline({
    source: '- Finding: TP53 [check gene=TP53, delta=0.058, pval=0, bad_val=1.0] [t](deg.csv).',
    tablePath: 'deg.csv',
    tableBytes: csv,
  });
  assert.equal(tp53Conflict.verdict, 'conflict');
  assert.equal(tp53Conflict.status, 'conflict');
  assert.deepEqual(tp53Conflict.fields.map(f => [f.field, f.matchKind]), [
    ['delta', 'conflict'],
    ['pval', 'conflict'],
    ['bad_val', 'conflict'],
  ]);
  assert.equal(tp53Conflict.conflictFieldsCount, 3);
  assertNoOverclaim(tp53Conflict);

  const krasNanConflict = await evaluateFindingOffline({
    source: '- Finding: KRAS [check gene=KRAS, bad_val=0.1] [t](deg.csv).',
    tablePath: 'deg.csv',
    tableBytes: csv,
  });
  assert.equal(krasNanConflict.verdict, 'conflict');
  assert.equal(krasNanConflict.fields[0].matchKind, 'conflict');
});

test('Real column named N keeps row-column semantics and never collides with @rows', async () => {
  const csv = 'id,N,score\n1,48,0.5\n2,12,0.8\n3,9,0.2\n';

  const rowColOnly = await evaluateFindingOffline({
    source: '- Finding: Row 1 [check id=1, N=48] [t](counts.csv).',
    tablePath: 'counts.csv',
    tableBytes: csv,
  });
  assert.equal(rowColOnly.verdict, 'checked-scoped');
  assert.equal(rowColOnly.status, 'match');
  assert.equal(rowColOnly.fields[0].field, 'N');
  assert.equal(rowColOnly.fields[0].scope, 'row');
  assert.equal(rowColOnly.fields[0].actual, '48');

  const bothMatch = await evaluateFindingOffline({
    source: '- Finding: Row 1 [check id=1, N=48, @rows=3] [t](counts.csv).',
    tablePath: 'counts.csv',
    tableBytes: csv,
  });
  assert.equal(bothMatch.verdict, 'checked-scoped');
  assert.deepEqual(bothMatch.fields.map(f => [f.field, f.scope, f.matchKind]), [
    ['N', 'row', 'exact'],
    ['@rows', 'rows', 'exact'],
  ]);

  const rowsMismatch = await evaluateFindingOffline({
    source: '- Finding: Row 1 [check id=1, N=48, @rows=48] [t](counts.csv).',
    tablePath: 'counts.csv',
    tableBytes: csv,
  });
  assert.equal(rowsMismatch.verdict, 'conflict');
  assert.deepEqual(rowsMismatch.fields.map(f => [f.field, f.matchKind]), [
    ['N', 'exact'],
    ['@rows', 'conflict'],
  ]);

  // Inequalities on plain row fields remain rejected (only @rows/@col/@param accept inequalities).
  assert.equal(parseFindingCheckSpec('- Finding: [check id=1, N>=40] [t](counts.csv).'), null);
});

test('Explicit @rows and @col(x).metric assertions check full profile and return incomplete when truncated', async () => {
  const zeroRows = ['sample_id,exocrine,ductal'];
  for (let i = 1; i <= 48; i++) zeroRows.push(`S${i},${i % 2 === 0 ? '-0.0' : '0'},${(i / 48).toFixed(4)}`);
  const pdacZeroCsv = zeroRows.join('\n') + '\n';

  const zeroCollapsed = await evaluateFindingOffline({
    source: '- Finding: PDAC [check @rows=48, @rows>=40, @rows<100, @col(exocrine).nonzero>0, @col(exocrine).zeros=48, @col(exocrine).missing=0, @col(exocrine).min>=0, @col(exocrine).constant=0] [t](pdac.csv).',
    tablePath: 'pdac.csv',
    tableBytes: pdacZeroCsv,
  });
  assert.equal(zeroCollapsed.verdict, 'conflict');
  assert.equal(zeroCollapsed.fields.find(f => f.field === '@rows' && f.operator === '=').matchKind, 'exact');
  assert.equal(zeroCollapsed.fields.find(f => f.field === '@col(exocrine).nonzero').matchKind, 'conflict');
  assert.equal(zeroCollapsed.fields.find(f => f.field === '@col(exocrine).zeros').matchKind, 'exact');
  assert.equal(zeroCollapsed.fields.find(f => f.field === '@col(exocrine).missing').matchKind, 'exact');
  assert.equal(zeroCollapsed.fields.find(f => f.field === '@col(exocrine).min').matchKind, 'exact');
  assert.equal(zeroCollapsed.fields.find(f => f.field === '@col(exocrine).constant').matchKind, 'exact');
  assertNoOverclaim(zeroCollapsed);

  const signalCsv = 'sample_id,exocrine\nS1,0.1\nS2,0.4\nS3,0.9\n';
  const signalCheck = await evaluateFindingOffline({
    source: '- Finding: Signal [check @rows=3, @col(exocrine).nonzero>0, @col(exocrine).zeros=0, @col(exocrine).min>=0, @col(exocrine).max<=1] [t](sig.csv).',
    tablePath: 'sig.csv',
    tableBytes: signalCsv,
  });
  assert.equal(signalCheck.verdict, 'checked-scoped');
  assert.equal(signalCheck.exactFieldsCount, 5);

  const nonConstantConflict = await evaluateFindingOffline({
    source: '- Finding: Const [check @col(exocrine).constant=0] [t](sig.csv).',
    tablePath: 'sig.csv',
    tableBytes: signalCsv,
  });
  assert.equal(nonConstantConflict.verdict, 'conflict');

  // Truncated table profile MUST return incomplete (never pass or falsely conflict on prefix).
  const truncatedProfile = profileTableColumns(pdacZeroCsv, { limits: { maxRows: 10 } });
  assert.equal(truncatedProfile.exact, false);
  const truncRowsField = evaluateTableScopedAssertion(
    { scope: 'rows', field: '@rows', target: '@rows', operator: '=', expected: '48' },
    truncatedProfile,
  );
  assert.equal(truncRowsField.matchKind, 'unknown');
  assert.match(truncRowsField.reason, /truncated/i);

  const truncOffline = await evaluateFindingOffline({
    source: '- Finding: PDAC [check @rows=48, @col(exocrine).nonzero>0] [t](pdac.csv).',
    tablePath: 'pdac.csv',
    tableBytes: pdacZeroCsv,
    profileLimits: { maxRows: 10 },
  });
  assert.equal(truncOffline.verdict, 'incomplete');
  assert.equal(truncOffline.status, 'unknown');
  assert.ok(truncOffline.incompleteReasons.some(r => /truncated/i.test(r)));
  assertNoOverclaim(truncOffline);
});

test('Bounded R and Python static single-constant param extraction & @param checks with dependedFields', async () => {
  const rCode = [
    'filter <- "observed"',
    'alpha = 0.05',
    'min_count <- 10L',
    'paired <- TRUE',
    'dyn_opt <- getOption("filter")',
    'dyn_fn <- compute_threshold(df)',
    'reassigned_x <- 1',
    'reassigned_x <- 2',
    'if (TRUE) branch_only <- "yes"',
    'for (i in 1:3) loop_var <- i',
    'assign("assigned_dyn", "val")',
  ].join('\n');
  const rParams = await extractStaticLiteralParams(rCode, 'r');
  assert.equal(rParams.parseError, false);
  assert.equal(rParams.params.filter.status, 'literal');
  assert.equal(rParams.params.filter.value, 'observed');
  assert.equal(rParams.params.alpha.status, 'literal');
  assert.equal(rParams.params.alpha.value, '0.05');
  assert.equal(rParams.params.min_count.status, 'literal');
  assert.equal(rParams.params.min_count.value, '10');
  assert.equal(rParams.params.paired.status, 'literal');
  assert.equal(rParams.params.paired.value, 'true');
  assert.equal(rParams.params.dyn_opt.status, 'dynamic');
  assert.equal(rParams.params.dyn_fn.status, 'dynamic');
  assert.equal(rParams.params.reassigned_x.status, 'reassigned');
  assert.equal(rParams.params.branch_only.status, 'dynamic');
  assert.equal(rParams.params.loop_var.status, 'dynamic');
  assert.equal(rParams.params.assigned_dyn.status, 'dynamic');

  const pyCode = [
    'filter = "observed"',
    'alpha: float = 0.05',
    'min_count = 1_000',
    'paired = True',
    'env_val = os.environ.get("FILTER")',
    'fmt_val = f"obs_{alpha}"',
    'mut_val = 5',
    'mut_val += 1',
    'reassigned_py = "a"',
    'reassigned_py = "b"',
    'if True:',
    '    branch_py = "x"',
  ].join('\n');
  const pyParams = await extractStaticLiteralParams(pyCode, 'python');
  assert.equal(pyParams.parseError, false);
  assert.equal(pyParams.params.filter.status, 'literal');
  assert.equal(pyParams.params.filter.value, 'observed');
  assert.equal(pyParams.params.alpha.status, 'literal');
  assert.equal(pyParams.params.alpha.value, '0.05');
  assert.equal(pyParams.params.min_count.status, 'literal');
  assert.equal(pyParams.params.min_count.value, '1000');
  assert.equal(pyParams.params.paired.status, 'literal');
  assert.equal(pyParams.params.paired.value, 'true');
  assert.equal(pyParams.params.env_val.status, 'dynamic');
  assert.equal(pyParams.params.fmt_val.status, 'dynamic');
  assert.equal(pyParams.params.mut_val.status, 'reassigned');
  assert.equal(pyParams.params.reassigned_py.status, 'reassigned');
  assert.equal(pyParams.params.branch_py.status, 'dynamic');

  const pySyntaxErr = await extractStaticLiteralParams('def broken(:\n  filter = "observed"\n', 'python');
  assert.equal(pySyntaxErr.parseError, true);

  const paramMatch = await evaluateFindingOffline({
    source: '- Finding: Params [check @param(filter)=observed, @param(alpha)=0.05, @param(paired)=TRUE] [code](run.py).',
    declarations: { 'run.py': { text: pyCode, language: 'python' } },
  });
  assert.equal(paramMatch.verdict, 'checked-scoped');
  assert.equal(paramMatch.status, 'match');
  assert.deepEqual(paramMatch.declarations.map(d => d.dependedFields), [['filter'], ['alpha'], ['paired']]);

  const paramConflict = await evaluateFindingOffline({
    source: '- Finding: Params [check @param(filter)=complete] [code](run.py).',
    declarations: { 'run.py': { text: pyCode, language: 'python' } },
  });
  assert.equal(paramConflict.verdict, 'conflict');
  assert.deepEqual(paramConflict.declarations[0].dependedFields, ['filter']);

  const paramDynamic = await evaluateFindingOffline({
    source: '- Finding: Params [check @param(env_val)=observed, @param(reassigned_py)=b] [code](run.py).',
    declarations: { 'run.py': { text: pyCode, language: 'python' } },
  });
  assert.equal(paramDynamic.verdict, 'incomplete');
  assert.equal(paramDynamic.status, 'unknown');
  assert.deepEqual(paramDynamic.declarations.map(d => [d.dependedFields, d.extractionStatus]), [
    [['env_val'], 'dynamic'],
    [['reassigned_py'], 'reassigned'],
  ]);
  assert.ok(paramDynamic.incompleteReasons.length >= 2);
  assertNoOverclaim(paramDynamic);
});

test('Bike partial coverage detection: table-only, figure bound=mark, full coverage, and conflict priority', async () => {
  const totalsCsv = 'station,total_rides\nUnion_Station,24\nDowntown,2\n';

  const bikePartialTable = await evaluateFindingOffline({
    source: '- Finding: Union Station recorded 24 total rides, of which 11 are members [check station=Union_Station, total_rides=24] [table](station_totals.csv).',
    tablePath: 'station_totals.csv',
    tableBytes: totalsCsv,
  });
  assert.equal(bikePartialTable.coverage, 'partial');
  assert.equal(bikePartialTable.verdict, 'incomplete');
  assert.equal(bikePartialTable.status, 'unknown');
  assert.ok(bikePartialTable.coveredClauses.some(c => c.includes('24')));
  assert.ok(bikePartialTable.uncoveredClauses.some(c => /11.*member/i.test(c)));
  assertNoOverclaim(bikePartialTable);

  const bikeKvPartial = await evaluateFindingOffline({
    source: '- Finding: Union Station: total=24, member=11 [check station=Union_Station, total_rides=24] [table](station_totals.csv).',
    tablePath: 'station_totals.csv',
    tableBytes: totalsCsv,
  });
  assert.equal(bikeKvPartial.coverage, 'partial');
  assert.equal(bikeKvPartial.verdict, 'incomplete');
  assert.ok(bikeKvPartial.coveredClauses.includes('total=24'));
  assert.ok(bikeKvPartial.uncoveredClauses.includes('member=11'));

  // Conflict takes priority over partial coverage while preserving coverage='partial' and uncoveredClauses.
  const totalsConflictCsv = 'station,total_rides\nUnion_Station,30\nDowntown,2\n';
  const bikeConflictAndPartial = await evaluateFindingOffline({
    source: '- Finding: Union Station recorded 24 total rides, of which 11 are members [check station=Union_Station, total_rides=24] [table](station_totals.csv).',
    tablePath: 'station_totals.csv',
    tableBytes: totalsConflictCsv,
  });
  assert.equal(bikeConflictAndPartial.verdict, 'conflict');
  assert.equal(bikeConflictAndPartial.status, 'conflict');
  assert.equal(bikeConflictAndPartial.coverage, 'partial');
  assert.ok(bikeConflictAndPartial.uncoveredClauses.some(c => /11.*member/i.test(c)));

  // Full coverage when both total_rides and member_rides are checked.
  const fullCsv = 'station,total_rides,member_rides\nUnion_Station,24,11\nDowntown,2,1\n';
  const bikeFullTable = await evaluateFindingOffline({
    source: '- Finding: Union Station recorded 24 total rides, of which 11 are members [check station=Union_Station, total_rides=24, member_rides=11] [table](station_summary.csv).',
    tablePath: 'station_summary.csv',
    tableBytes: fullCsv,
  });
  assert.equal(bikeFullTable.coverage, 'full');
  assert.deepEqual(bikeFullTable.uncoveredClauses, []);
  assert.equal(bikeFullTable.verdict, 'checked-scoped');
  assert.equal(bikeFullTable.status, 'match');

  // Prose scientific notation and decimals outside [check ...] must not be mangled by filename stripping.
  const sciCsv = 'gene,log2fc,p_value\nG1,0.0581428,1.23e-8\n';
  const sciProseCheck = await evaluateFindingOffline({
    source: '- Finding: Effect log2fc=0.058 with p_value=1.23e-08 in results/metrics.csv [check gene=G1, log2fc=0.058, p_value=1.23e-08].',
    tablePath: 'results/metrics.csv',
    tableBytes: sciCsv,
  });
  assert.equal(sciProseCheck.verdict, 'checked-scoped');
  assert.equal(sciProseCheck.coverage, 'full');
  assert.deepEqual(sciProseCheck.uncoveredClauses, []);

  // Natural single-clause prose referencing row key & explicitly checked value stays full coverage,
  // while equal-value subgroup contrast ("24 total rides, of which 24 are members") stays partial!
  const naturalEffect = await evaluateFindingOffline({
    source: '- Finding: Paired primary effect drops to 0.21 [check group=primary, beta=0.21] [cohort_paired.csv](cohort_paired.csv).',
    tablePath: 'cohort_paired.csv',
    tableBytes: 'group,beta\nprimary,0.21\n',
  });
  assert.equal(naturalEffect.verdict, 'checked-scoped');
  assert.equal(naturalEffect.coverage, 'full');

  const equalNumberSubgroup = await evaluateFindingOffline({
    source: '- Finding: Union Station recorded 24 total rides, of which 24 are members [check station=Union_Station, total_rides=24] [table](station_totals.csv).',
    tablePath: 'station_totals.csv',
    tableBytes: totalsCsv,
  });
  assert.equal(equalNumberSubgroup.coverage, 'partial');
  assert.equal(equalNumberSubgroup.verdict, 'incomplete');

  // Figure-only Bike case: total.png (bound='mark', 24 rides) covers 24 total rides but NOT 11 members.
  const revTotal1 = 'fr-' + 'a'.repeat(32);
  const revMember1 = 'fr-' + 'b'.repeat(32);
  const totalFig = makeBarFigureRecord({
    title: 'Total rides by station',
    yLabel: 'total rides',
    mappingY: 'total_rides',
    bars: [{ label: 'Union Station', value: 24 }, { label: 'Downtown', value: 2 }],
    bound: 'mark',
  });
  const memberFig = makeBarFigureRecord({
    title: 'Member rides by station',
    yLabel: 'member rides',
    mappingY: 'member_rides',
    bars: [{ label: 'Union Station', value: 11 }, { label: 'Downtown', value: 1 }],
    bound: 'mark',
  });

  const bikeFigurePartial = await evaluateFindingOffline({
    source: `- Finding: Union Station recorded 24 total rides, of which 11 are members in [total.png](total.png) (revision ${revTotal1}).`,
    figures: [{ path: 'total.png', revision: revTotal1, matchBasis: 'exact-revision', record: totalFig }],
  });
  assert.equal(bikeFigurePartial.coverage, 'partial');
  assert.equal(bikeFigurePartial.verdict, 'incomplete');
  assert.ok(bikeFigurePartial.coveredClauses.some(c => c.includes('24')));
  assert.ok(bikeFigurePartial.uncoveredClauses.some(c => /11.*member/i.test(c)));
  assert.equal(bikeFigurePartial.figureChecks[0].bound, 'mark');
  assert.equal(bikeFigurePartial.figureChecks[0].verdict, 'incomplete');
  assertNoOverclaim(bikeFigurePartial);

  // When BOTH total.png and member.png are bound='mark', full coverage is reached.
  const bikeBothFigures = await evaluateFindingOffline({
    source: `- Finding: Union Station recorded 24 total rides, of which 11 are members in [total.png](total.png) (${revTotal1}) and [member.png](member.png) (${revMember1}).`,
    figures: [
      { path: 'total.png', revision: revTotal1, matchBasis: 'exact-revision', record: totalFig },
      { path: 'member.png', revision: revMember1, matchBasis: 'exact-revision', record: memberFig },
    ],
  });
  assert.equal(bikeBothFigures.coverage, 'full');
  assert.deepEqual(bikeBothFigures.uncoveredClauses, []);
  // Each individual figure only covers 1 of 2 clauses so figureChecks stay honest, while coverage across both is full.
  assert.equal(bikeBothFigures.coveredClauses.length, 2);
});

test('graph-support.ts exact full figureRevision vs prefix collision rejection vs path-mention vs candidate, plus bound=group/raster incomplete', async () => {
  const revA = 'fr-0123456789abcdef0123456789abcdef';
  const revB = 'fr-0123456789abcdef0123456789abcde0';
  const figEntryA = {
    revision: revA,
    occurrenceId: 'fo-111122223333444455556666',
    kind: 'cell-saved',
    retained: true,
    path: 'plots/total.png',
    page: 1,
    mediaSha256: null,
    sceneDigest: null,
    bindingDigest: null,
    createdAt: '2026-12-29T00:00:00.000Z',
    observedInputs: [{ path: 'trips.csv', how: 'read', basis: 'observed' }],
  };
  const figEntryB = { ...figEntryA, revision: revB, occurrenceId: 'fo-999988887777666655554444' };

  // Strict whole-token identifier matching rejects prefixes and extended IDs.
  assert.equal(containsExactIdentifier(`See (${revA}).`, revA), true);
  assert.equal(containsExactIdentifier(`See (${revA.slice(0, 11)}).`, revA), false);
  assert.equal(containsExactIdentifier(`See (${revA}99).`, revA), false);

  // resolveFigureRevisionTarget strictly forbids prefix equality.
  assert.equal(resolveFigureRevisionTarget([figEntryA, figEntryB], revA).matchBasis, 'exact-revision');
  assert.equal(resolveFigureRevisionTarget([figEntryA, figEntryB], revA).figure?.revision, revA);
  const prefixLookup = resolveFigureRevisionTarget([figEntryA, figEntryB], 'fr-01234567');
  assert.equal(prefixLookup.figure, null);
  assert.equal(prefixLookup.matchBasis, 'candidate');
  assert.match(prefixLookup.reason, /Prefix-only/i);

  // classifyFigureClaimMatch separates exact-revision, path-mention, and candidate.
  const exactClaim = { id: 'c1', text: `Union Station 24 trips (${revA})`, paths: ['plots/total.png'], citedPaths: ['plots/total.png'] };
  const prefixClaim = { id: 'c2', text: 'Union Station 24 trips (fr-01234567)', paths: ['plots/total.png'], citedPaths: ['plots/total.png'] };
  const diffRevClaim = { id: 'c3', text: `Union Station 24 trips (${revB})`, paths: ['plots/total.png'], citedPaths: ['plots/total.png'] };
  const pathOnlyClaim = { id: 'c4', text: 'Union Station 24 trips in plots/total.png', paths: ['plots/total.png'], citedPaths: ['plots/total.png'] };
  const occOnlyClaim = { id: 'c5', text: `Occurrence ${figEntryA.occurrenceId}`, paths: [], citedPaths: [] };
  const sectionCtxClaim = { id: 'c6', text: 'General summary', paths: [], citedPaths: [], sectionContextPaths: ['plots/total.png'] };
  const unrelatedClaim = { id: 'c7', text: 'Unrelated metric', paths: ['other.csv'], citedPaths: ['other.csv'] };

  assert.equal(classifyFigureClaimMatch(exactClaim, figEntryA)?.matchBasis, 'exact-revision');
  assert.equal(classifyFigureClaimMatch(prefixClaim, figEntryA)?.matchBasis, 'candidate');
  assert.equal(classifyFigureClaimMatch(diffRevClaim, figEntryA)?.matchBasis, 'candidate');
  assert.equal(classifyFigureClaimMatch(pathOnlyClaim, figEntryA)?.matchBasis, 'path-mention');
  assert.equal(classifyFigureClaimMatch(occOnlyClaim, figEntryA)?.matchBasis, 'candidate');
  assert.equal(classifyFigureClaimMatch(sectionCtxClaim, figEntryA)?.matchBasis, 'candidate');
  assert.equal(classifyFigureClaimMatch(unrelatedClaim, figEntryA), null);

  // Aggregate (bound='group'), unbound (bound='none'), static raster, and candidate targets MUST return incomplete.
  const groupFig = makeBarFigureRecord({
    title: 'Distribution',
    bars: [{ label: 'Union Station', value: 24 }],
    bound: 'group',
  });
  const noneFig = makeBarFigureRecord({
    title: 'Unmapped',
    bars: [{ label: 'Union Station', value: 24 }],
    bound: 'none',
  });
  const clauses = evaluatePartialCoverage({ source: 'Union Station recorded 24 total rides', fields: [] }).clauses;

  const groupRes = inspectFigureMarksForFinding(clauses, [{ path: 'box.png', revision: revA, matchBasis: 'exact-revision', record: groupFig }]);
  assert.equal(groupRes.figureChecks[0].bound, 'group');
  assert.equal(groupRes.figureChecks[0].verdict, 'incomplete');
  assert.equal(groupRes.coveredByFigures.size, 0);

  const noneRes = inspectFigureMarksForFinding(clauses, [{ path: 'line.png', revision: revA, matchBasis: 'exact-revision', record: noneFig }]);
  assert.equal(noneRes.figureChecks[0].bound, 'none');
  assert.equal(noneRes.figureChecks[0].verdict, 'incomplete');

  const rasterRes = inspectFigureMarksForFinding(clauses, [{ path: 'static.png', matchBasis: 'path-mention', record: null }]);
  assert.equal(rasterRes.figureChecks[0].bound, 'raster');
  assert.equal(rasterRes.figureChecks[0].verdict, 'incomplete');

  const candRes = inspectFigureMarksForFinding(clauses, [{
    path: 'plots/total.png',
    matchBasis: 'candidate',
    record: makeBarFigureRecord({ title: 'Total', bars: [{ label: 'Union Station', value: 24 }], bound: 'mark' }),
  }]);
  assert.equal(candRes.figureChecks[0].verdict, 'incomplete');
  assert.equal(candRes.coveredByFigures.size, 0);

  // Unchecked helper honestly reports verdict='unchecked'.
  const unchecked = uncheckedFindingCheck('abc123', 'Union Station had 24 rides');
  assert.equal(unchecked.verdict, 'unchecked');
  assert.equal(unchecked.coverage, 'none');
  assert.ok(unchecked.uncoveredClauses.some(c => c.includes('24')));
});

test('Permission-safe checkSummary / redactFindingCheckValues / summarizeFindingCheckForGrant leak zero raw cell or param values', async () => {
  const secretCsv = 'sample_id,secret_score,filter\nSECRET_ROW_777,0.0581428,SECRET_FILTER_VAL\n';
  const pyCode = 'filter = "SECRET_FILTER_VAL"\n';

  const full = await evaluateFindingOffline({
    source: '- Finding: Cohort [check sample_id=SECRET_ROW_777, secret_score=0.058, filter=SECRET_FILTER_VAL] [t](restricted.csv) [code](run.py).',
    tablePath: 'restricted.csv',
    tableBytes: secretCsv,
    declarations: { 'run.py': { text: pyCode, language: 'python' } },
  });
  assert.equal(full.verdict, 'checked-scoped');
  assert.equal(full.fields[0].actual, '0.0581428');
  assert.equal(full.fields[0].matchKind, 'rounded');
  assert.deepEqual(full.declarations[0].dependedFields, ['filter']);

  for (const redacted of [
    checkSummary(full),
    redactFindingCheckValues(full),
    summarizeFindingCheckForGrant(full, { allowTableLiterals: false }),
  ]) {
    const serialized = JSON.stringify(redacted);
    assert.equal(redacted.redacted, true);
    assert.equal(redacted.verdict, 'checked-scoped');
    assert.equal(redacted.roundedFieldsCount, 1);
    assert.equal(redacted.applicableFieldsCount, 2);
    assert.equal(redacted.fields[0].matchKind, 'rounded');
    assert.deepEqual(redacted.declarations[0].dependedFields, ['filter']);
    assert.ok(!serialized.includes('0.0581428'), 'raw actual table value must never leak');
    assert.ok(!serialized.includes('0.058'), 'reported literal must never leak in restricted summary');
    assert.ok(!serialized.includes('SECRET_ROW_777'), 'row key value must never leak');
    assert.ok(!serialized.includes('SECRET_FILTER_VAL'), 'parameter literal must never leak');
  }

  const noNotes = summarizeFindingCheckForGrant({
    ...full,
    coveredClauses: ['24 secret rides'],
    uncoveredClauses: ['11 secret members'],
  }, { allowTableLiterals: false, allowNotesClauses: false });
  assert.deepEqual(noNotes.coveredClauses, []);
  assert.deepEqual(noNotes.uncoveredClauses, []);
  assert.ok(!JSON.stringify(noNotes).includes('secret rides'));
});

test('WorkLayersService end-to-end: scoped checks, dependedFields, -0.0, rounded, and redacted support output', async t => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp09-e2e-')));
  const project = { id: 'wp09-e2e', root: path.join(dir, 'project') };
  await fs.mkdir(project.root);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const put = (file, text) => fs.writeFile(path.join(project.root, file), text);

  await put('deg.csv', [
    'gene,N,delta,score,exocrine,filter',
    'KRAS,48,-0.0,0.0581428,0,observed',
    'TP53,12,0.2,0.5,0.4,observed',
  ].join('\n') + '\n');
  await put('analyze.py', [
    'import pandas as pd',
    'filter = "observed"',
    'df = pd.read_csv("raw.csv")',
    'df.to_csv("deg.csv")',
    '',
  ].join('\n'));
  await put('raw.csv', 'gene\nKRAS\n');
  await put('method.md', 'filter = "observed"\n');
  await put('project-notes.md', [
    '# Project notes',
    '',
    '## PDAC check',
    '',
    '### Key results',
    '- Finding: KRAS [check gene=KRAS, N=48, delta=0, score=0.058, filter=observed] [table](deg.csv) [method](method.md) [code](analyze.py).',
    '- Finding: Cohort scope [check @rows=2, @col(exocrine).nonzero>0, @param(filter)=observed] [table](deg.csv) [code](analyze.py).',
    '',
  ].join('\n'));

  const nativeSources = Object.fromEntries(['codexHome', 'claudeConfigDir', 'antigravityDir', 'opencodeDataDir']
    .map(key => [key, path.join(dir, key)]));
  const service = new WorkLayersService({ nativeSources });
  t.after(() => service.close());

  const { hot, projection } = await service.syncProject(project, {});
  assert.equal(projection.claims.length, 2);

  const c0 = projection.claims[0].consistency;
  assert.equal(c0.verdict, 'checked-scoped');
  assert.equal(c0.status, 'match');
  assert.equal(c0.roundedFieldsCount, 1);
  assert.equal(c0.fields.find(f => f.field === 'N').actual, '48');
  assert.equal(c0.fields.find(f => f.field === 'delta').matchKind, 'exact');
  assert.equal(c0.fields.find(f => f.field === 'score').actual, '0.0581428');
  assert.equal(c0.fields.find(f => f.field === 'score').matchKind, 'rounded');
  assert.deepEqual(c0.declarations.map(d => [d.path, d.dependedFields]), [
    ['method.md', ['filter']],
    ['analyze.py', ['filter']],
  ]);

  const c1 = projection.claims[1].consistency;
  assert.equal(c1.verdict, 'checked-scoped');
  assert.equal(c1.status, 'match');
  assert.deepEqual(c1.fields.map(f => [f.field, f.scope, f.matchKind]), [
    ['@rows', 'rows', 'exact'],
    ['@col(exocrine).nonzero', 'col', 'exact'],
    ['@param(filter)', 'param', 'exact'],
  ]);
  assert.deepEqual(c1.declarations[0].dependedFields, ['filter']);

  // Support output goes through checkSummary -> ZERO raw cell value '0.0581428' leaked!
  const sup = hot.read({ mode: 'support', path: 'deg.csv' });
  assert.ok(!JSON.stringify(sup).includes('0.0581428'));
  assert.equal(sup.relatedClaims[0].consistency.verdict, 'checked-scoped');
  assert.equal(sup.relatedClaims[0].consistency.roundedFieldsCount, 1);
  assert.deepEqual(sup.relatedClaims[0].consistency.declarations[0].dependedFields, ['filter']);
});
