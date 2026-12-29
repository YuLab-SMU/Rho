import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const rootDir = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

async function loadTrialModule() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp15-trial-'));
  const outfile = path.join(dir, 'graph-inspector-trial.mjs');
  const reactUrl = pathToFileURL(require.resolve('react')).href;
  const jsxUrl = pathToFileURL(require.resolve('react/jsx-runtime')).href;
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'web/graph-inspector-trial.tsx')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    plugins: [{
      name: 'resolve-repo-react',
      setup(build) {
        build.onResolve({ filter: /^react$/ }, () => ({ path: reactUrl, external: true }));
        build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: jsxUrl, external: true }));
      },
    }],
    outfile,
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { mod, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

function makeClaim(overrides) {
  const line = overrides.line ?? 'l:ozone';
  const kind = overrides.kind ?? 'finding';
  const text = overrides.text ?? 'Finding text';
  const source = overrides.source ?? `- ${text}`;
  const paths = overrides.paths ?? [];
  return {
    id: overrides.id ?? 'c:test:1',
    line,
    kind,
    text,
    statement: {
      kind,
      text,
      source,
      line: overrides.stmtLine ?? 4,
      endLine: overrides.stmtEndLine ?? (overrides.stmtLine ?? 4),
      links: paths,
      citedPaths: paths,
      ...(overrides.alternatives ? { alternatives: overrides.alternatives } : {}),
    },
    paths,
    citedPaths: overrides.citedPaths ?? paths,
    written: overrides.written ?? null,
    ground: overrides.ground ?? 'made',
    ...(overrides.trace ? { trace: overrides.trace } : {}),
    ...(overrides.consistency ? { consistency: overrides.consistency } : {}),
    ...(overrides.selector ? { selector: overrides.selector } : {}),
    ...(overrides.quote ? { quote: overrides.quote } : {}),
    ...(overrides.ambiguous ? { ambiguous: overrides.ambiguous } : {}),
    ...(overrides.alternatives ? { alternatives: overrides.alternatives } : {}),
    ...(overrides.choiceStatus ? { choiceStatus: overrides.choiceStatus } : {}),
    ...(overrides.supersededBy ? { supersededBy: overrides.supersededBy } : {}),
    ...(overrides.supersededChoiceId ? { supersededChoiceId: overrides.supersededChoiceId } : {}),
    ...(overrides.supersededByChoiceId ? { supersededByChoiceId: overrides.supersededByChoiceId } : {}),
    ...(overrides.tableTransitions ? { tableTransitions: overrides.tableTransitions } : {}),
  };
}

function makeCheck(overrides) {
  const fields = overrides.fields ?? [];
  const declarations = overrides.declarations ?? [];
  const exact = fields.filter(f => f.matchKind === 'exact').length;
  const rounded = fields.filter(f => f.matchKind === 'rounded').length;
  const conflict = fields.filter(f => f.matchKind === 'conflict').length;
  const incomplete = fields.filter(f => f.matchKind === 'unknown').length;
  return {
    status: overrides.status ?? (conflict > 0 ? 'conflict' : incomplete > 0 ? 'unknown' : 'match'),
    verdict: overrides.verdict ?? (conflict > 0 ? 'conflict' : incomplete > 0 ? 'incomplete' : 'checked-scoped'),
    notesSha256: overrides.notesSha256 ?? 'notes-sha-v1',
    table: overrides.table ?? 'results/ozone_monthly.csv',
    key: overrides.key ?? 'month_key',
    keyValue: overrides.keyValue,
    inputs: overrides.inputs ?? [],
    fields,
    declarations,
    checkedFieldsCount: exact + rounded + conflict,
    applicableFieldsCount: fields.length,
    exactFieldsCount: exact,
    roundedFieldsCount: rounded,
    conflictFieldsCount: conflict,
    incompleteFieldsCount: incomplete,
    incompleteReasons: overrides.incompleteReasons ?? [],
    coverage: overrides.coverage ?? 'full',
    coveredClauses: overrides.coveredClauses ?? [],
    uncoveredClauses: overrides.uncoveredClauses ?? [],
    ...(overrides.figureChecks ? { figureChecks: overrides.figureChecks } : {}),
    problems: overrides.problems ?? [],
  };
}

function makeOzoneGroupClaims() {
  const tableSha = 'sha-ozone-v2';
  const trace = { written: null, files: [{ path: 'results/ozone_monthly.csv', kept: null, later: false, boundSha256: tableSha, currentSha256: tableSha }] };
  // May: 3/4 conflicts (n conflict, mean_ozone conflict, sd exact, filter conflict)
  const may = makeClaim({
    id: 'c:ozone:may',
    text: 'May ozone summary [check month_key=month-05, n=24, mean_ozone=24.125, sd=22.2, filter=complete]',
    paths: ['results/ozone_monthly.csv'],
    trace,
    consistency: makeCheck({
      keyValue: 'month-05',
      fields: [
        { field: 'n', scope: 'row', status: 'conflict', matchKind: 'conflict', reported: '24', actual: '26' },
        { field: 'mean_ozone', scope: 'row', status: 'conflict', matchKind: 'conflict', reported: '24.125', actual: '23.615' },
        { field: 'sd', scope: 'row', status: 'match', matchKind: 'exact', reported: '22.2', actual: '22.2' },
        { field: 'filter', scope: 'row', status: 'conflict', matchKind: 'conflict', reported: 'complete', actual: 'observed' },
      ],
    }),
  });
  // June: 2/4 field conflicts (mean_ozone conflict, filter conflict) + 2 declaration checks depending on `filter`
  // Notice neither declaration reason contains English word "filter" — proving strict `dependedFields` linkage!
  const june = makeClaim({
    id: 'c:ozone:june',
    text: 'June ozone summary [check month_key=month-06, n=9, mean_ozone=29.444, sd=18.2, filter=complete]',
    paths: ['results/ozone_monthly.csv', 'method.md', 'scripts/ozone.R'],
    trace,
    consistency: makeCheck({
      keyValue: 'month-06',
      fields: [
        { field: 'n', scope: 'row', status: 'match', matchKind: 'exact', reported: '9', actual: '9' },
        { field: 'mean_ozone', scope: 'row', status: 'conflict', matchKind: 'conflict', reported: '29.444', actual: '28.100' },
        { field: 'sd', scope: 'row', status: 'match', matchKind: 'exact', reported: '18.2', actual: '18.2' },
        { field: 'filter', scope: 'row', status: 'conflict', matchKind: 'conflict', reported: 'complete', actual: 'observed' },
      ],
      declarations: [
        { path: 'method.md', dependedFields: ['filter'], param: 'filter', report: 'match', table: 'conflict', actual: 'complete', extractionStatus: 'literal' },
        { path: 'scripts/ozone.R', dependedFields: ['filter'], param: 'filter', report: 'conflict', table: 'match', actual: 'observed', extractionStatus: 'literal' },
      ],
    }),
  });
  // August: 2/4 conflicts (median/sd conflict -> sd conflict, filter conflict)
  const august = makeClaim({
    id: 'c:ozone:august',
    text: 'August ozone summary [check month_key=month-08, n=26, mean_ozone=59.96, sd=39.7, filter=complete]',
    paths: ['results/ozone_monthly.csv'],
    trace,
    consistency: makeCheck({
      keyValue: 'month-08',
      fields: [
        { field: 'n', scope: 'row', status: 'match', matchKind: 'exact', reported: '26', actual: '26' },
        { field: 'mean_ozone', scope: 'row', status: 'match', matchKind: 'exact', reported: '59.96', actual: '59.96' },
        { field: 'sd', scope: 'row', status: 'conflict', matchKind: 'conflict', reported: '39.7', actual: '41.2' },
        { field: 'filter', scope: 'row', status: 'conflict', matchKind: 'conflict', reported: 'complete', actual: 'observed' },
      ],
    }),
  });
  return { may, june, august, tableSha };
}

test('1. Ozone June column trial: excluding filter shifts 7/12 -> 4/9, mechanically marks dependedFields declarations not applicable, keeps May & August numeric conflicts, locks primary key', async t => {
  const { mod, cleanup } = await loadTrialModule();
  t.after(cleanup);

  const { may, june, august, tableSha } = makeOzoneGroupClaims();
  // Sibling claims that MUST NOT join the trial group due to mismatched group key tuples:
  const diffTable = makeClaim({ id: 'c:ozone:other-table', consistency: makeCheck({ table: 'results/other.csv', keyValue: 'month-09', fields: may.consistency.fields }) });
  const diffVer = makeClaim({
    id: 'c:ozone:other-ver',
    trace: { written: null, files: [{ path: 'results/ozone_monthly.csv', kept: null, later: false, currentSha256: 'sha-ozone-v99' }] },
    consistency: makeCheck({ keyValue: 'month-09', fields: may.consistency.fields }),
  });
  const diffKey = makeClaim({
    id: 'c:ozone:other-key',
    trace: may.trace,
    consistency: makeCheck({ key: 'station_id', keyValue: 'S1', fields: may.consistency.fields }),
  });
  const diffFields = makeClaim({
    id: 'c:ozone:other-fields',
    trace: may.trace,
    consistency: makeCheck({ keyValue: 'month-07', fields: may.consistency.fields.slice(0, 2) }),
  });

  const group = mod.buildColumnTrialGroup({
    projectId: 'proj-ozone',
    claim: june,
    allClaims: [may, june, august, diffTable, diffVer, diffKey, diffFields],
  });
  assert.equal(group.eligible, true);
  assert.equal(group.keyColumn, 'month_key');
  assert.deepEqual(group.comparableColumns, ['filter', 'mean_ozone', 'n', 'sd']);
  assert.deepEqual(group.members.map(m => m.claimId), ['c:ozone:may', 'c:ozone:june', 'c:ozone:august']);
  assert.equal(group.groupKey.tableVersion, tableSha);
  assert.deepEqual(
    group.excludedSiblingClaims.map(s => [s.claimId, s.reason]),
    [
      ['c:ozone:other-table', 'different-table'],
      ['c:ozone:other-ver', 'different-table-version'],
      ['c:ozone:other-key', 'different-key-column'],
      ['c:ozone:other-fields', 'different-comparable-fields'],
    ],
  );

  // Exclude `filter` AND attempt to exclude locked primary key `month_key`.
  const evaluated = mod.evaluateColumnTrial(group, ['filter', 'month_key']);
  assert.equal(evaluated.blockedKeyExclusion, true, 'attempt to exclude primary key must be blocked');
  assert.deepEqual(evaluated.excludedColumns, ['filter'], 'primary key must never enter excludedColumns');

  // Exact Ozone math: 7/12 -> 4/9 field conflicts!
  assert.equal(evaluated.baseline.fieldConflicts, 7);
  assert.equal(evaluated.baseline.fieldApplicable, 12);
  assert.equal(evaluated.current.fieldConflicts, 4);
  assert.equal(evaluated.current.fieldApplicable, 9);
  assert.equal(evaluated.status, 'conflict');

  // June declarations mechanically become `not-applicable-in-trial` via `dependedFields: ['filter']`.
  const juneRes = evaluated.members.find(m => m.claimId === 'c:ozone:june');
  assert.equal(juneRes.declarations.length, 2);
  for (const decl of juneRes.declarations) {
    assert.equal(decl.trialState, 'not-applicable-in-trial');
    assert.deepEqual(decl.excludedByFields, ['filter']);
    assert.match(decl.reason, /Not applicable in trial.*filter/);
  }
  assert.equal(evaluated.current.notApplicableDeclarations, 2);
  assert.equal(evaluated.current.declConflicts, 0);

  // Independent numeric conflicts on May (2/3) and August (1/3) remain completely untouched!
  const mayRes = evaluated.members.find(m => m.claimId === 'c:ozone:may');
  const augRes = evaluated.members.find(m => m.claimId === 'c:ozone:august');
  assert.equal(mayRes.current.fieldConflicts, 2);
  assert.equal(mayRes.current.fieldApplicable, 3);
  assert.equal(mayRes.fields.find(f => f.column === 'n').trialState, 'conflict');
  assert.equal(mayRes.fields.find(f => f.column === 'mean_ozone').trialState, 'conflict');
  assert.equal(augRes.current.fieldConflicts, 1);
  assert.equal(augRes.current.fieldApplicable, 3);
  assert.equal(augRes.fields.find(f => f.column === 'sd').trialState, 'conflict');

  // Independent declaration with `dependedFields: ['alpha']` MUST stay active when only `filter` is excluded!
  const juneWithAlpha = makeClaim({
    ...june,
    consistency: {
      ...june.consistency,
      declarations: [
        ...june.consistency.declarations,
        { path: 'scripts/model.py', dependedFields: ['alpha'], param: 'alpha', report: 'conflict', table: 'match', actual: '0.1', extractionStatus: 'literal' },
      ],
    },
  });
  const alphaGroup = mod.buildColumnTrialGroup({ projectId: 'proj-ozone', claim: juneWithAlpha, allClaims: [juneWithAlpha] });
  const alphaEval = mod.evaluateColumnTrial(alphaGroup, ['filter']);
  const alphaDecl = alphaEval.members[0].declarations.find(d => d.declaration.path === 'scripts/model.py');
  assert.equal(alphaDecl.trialState, 'conflict', 'declaration on non-excluded dependedField must remain active');

  // React SSR verification of ColumnTrialPanel & ClaimCognitiveInspector in active trial mode
  const html = renderToStaticMarkup(React.createElement(mod.ClaimCognitiveInspector, {
    claim: june,
    allClaims: [may, june, august],
    notesText: '',
    conversationId: 'conv-ozone',
    trialGroup: group,
    trialEvaluation: evaluated,
    trialActive: true,
    excludedColumns: ['filter'],
    writeGate: mod.resolveInspectorWriteGate({ trialActive: true, replayActive: false }),
    onToggleTrial: () => {},
    onToggleTrialColumn: () => {},
    onClearTrial: () => {},
    onPath: () => {},
    onSelectClaim: () => {},
    onOpenOriginalAnswer: () => {},
    onOpenNotes: () => {},
    resolvedLine: 6,
  }));
  assert.match(html, /7\/12 → 4\/9/);
  assert.match(html, /Not applicable in trial/);
  assert.match(html, /Primary key/);
  assert.match(html, /<input type="checkbox" disabled=""/);
  assert.match(html, /Read-only trial/);
});

test('2. Honest 4-state trial verdict matrix (never false green!) & auto-reset safety on table/version/grant/group/close', async t => {
  const { mod, cleanup } = await loadTrialModule();
  t.after(cleanup);

  // 2a. Pure status priority rules
  assert.equal(mod.resolveTrialStatus({ conflicts: 1, unknown: 2, applicable: 4 }), 'conflict');
  assert.equal(mod.resolveTrialStatus({ conflicts: 0, unknown: 1, applicable: 3 }), 'unknown');
  assert.equal(mod.resolveTrialStatus({ conflicts: 0, unknown: 0, applicable: 0 }), 'empty');
  assert.equal(mod.resolveTrialStatus({ conflicts: 0, unknown: 0, applicable: 3, hasCoverageLimit: true }), 'unknown');
  assert.equal(mod.resolveTrialStatus({ conflicts: 0, unknown: 0, applicable: 3, hasTruncationOrProblems: true }), 'unknown');
  assert.equal(mod.resolveTrialStatus({ conflicts: 0, unknown: 0, applicable: 3 }), 'aligned-in-trial');

  // 2b. Claim with conflict + unknown: conflict wins AND unknown count remains visible!
  const mixedClaim = makeClaim({
    id: 'c:mixed',
    consistency: makeCheck({
      keyValue: 'row-1',
      fields: [
        { field: 'a', scope: 'row', status: 'conflict', matchKind: 'conflict', reported: '1', actual: '2' },
        { field: 'b', scope: 'row', status: 'unknown', matchKind: 'unknown', reported: '3', reason: 'Missing cell' },
        { field: 'c', scope: 'row', status: 'match', matchKind: 'exact', reported: '4', actual: '4' },
      ],
    }),
  });
  const mixedGroup = mod.buildColumnTrialGroup({ projectId: 'p1', claim: mixedClaim, allClaims: [mixedClaim] });

  const conflictAndUnknown = mod.evaluateColumnTrial(mixedGroup, []);
  assert.equal(conflictAndUnknown.status, 'conflict');
  assert.equal(conflictAndUnknown.current.unknown, 1);

  // Excluding `a` leaves 0 conflicts + 1 unknown -> MUST be `'unknown'`, NEVER green!
  const zeroConflictOneUnknown = mod.evaluateColumnTrial(mixedGroup, ['a']);
  assert.equal(zeroConflictOneUnknown.status, 'unknown');
  assert.equal(zeroConflictOneUnknown.current.conflicts, 0);
  assert.equal(zeroConflictOneUnknown.current.unknown, 1);

  // Excluding `a` and `b` leaves 0 conflicts + 0 unknown + 1 matched (full coverage, 0 problems) -> `'aligned-in-trial'`
  const alignedInTrial = mod.evaluateColumnTrial(mixedGroup, ['a', 'b']);
  assert.equal(alignedInTrial.status, 'aligned-in-trial');
  assert.equal(alignedInTrial.current.applicable, 1);

  // Excluding ALL columns (`a`, `b`, `c`) leaves 0 applicable -> `'empty'`, NEVER green!
  const allExcluded = mod.evaluateColumnTrial(mixedGroup, ['a', 'b', 'c']);
  assert.equal(allExcluded.status, 'empty');
  assert.equal(allExcluded.current.applicable, 0);

  // SSR check: conflict + unknown renders BOTH conflict status AND unknown count; empty never gets aligned-in-trial
  const htmlMixed = renderToStaticMarkup(React.createElement(mod.ColumnTrialPanel, {
    group: mixedGroup,
    evaluation: conflictAndUnknown,
    active: true,
    excludedColumns: [],
    onToggleActive: () => {},
    onToggleColumn: () => {},
    onClear: () => {},
  }));
  assert.match(htmlMixed, /data-trial-verdict="conflict"/);
  assert.match(htmlMixed, /data-trial-unknown="1"/);

  const htmlUnknown = renderToStaticMarkup(React.createElement(mod.ColumnTrialPanel, {
    group: mixedGroup,
    evaluation: zeroConflictOneUnknown,
    active: true,
    excludedColumns: ['a'],
    onToggleActive: () => {},
    onToggleColumn: () => {},
    onClear: () => {},
  }));
  assert.match(htmlUnknown, /data-trial-verdict="unknown"/);
  assert.match(htmlUnknown, /Unknown — unresolved items remain/);

  const htmlEmpty = renderToStaticMarkup(React.createElement(mod.ColumnTrialPanel, {
    group: mixedGroup,
    evaluation: allExcluded,
    active: true,
    excludedColumns: ['a', 'b', 'c'],
    onToggleActive: () => {},
    onToggleColumn: () => {},
    onClear: () => {},
  }));
  assert.match(htmlEmpty, /data-trial-verdict="empty"/);
  assert.match(htmlEmpty, /No remaining items in trial/);

  // 2c. Auto-reset matrix across inspector close, project, grant, table, version, and group switch
  const baseCtx = {
    projectId: 'proj-1',
    grantKey: 'grant-A',
    tablePath: 'results/ozone.csv',
    tableVersion: 'sha-v1',
    groupSignature: 'sig-1',
    inspectorOpen: true,
  };
  assert.equal(mod.shouldResetColumnTrial(baseCtx, baseCtx).reset, false);
  assert.deepEqual(mod.shouldResetColumnTrial(baseCtx, { ...baseCtx, inspectorOpen: false }), { reset: true, reason: 'inspector-closed' });
  assert.deepEqual(mod.shouldResetColumnTrial(baseCtx, { ...baseCtx, projectId: 'proj-2' }), { reset: true, reason: 'project-changed' });
  assert.deepEqual(mod.shouldResetColumnTrial(baseCtx, { ...baseCtx, grantKey: 'grant-B' }), { reset: true, reason: 'grant-changed' });
  assert.deepEqual(mod.shouldResetColumnTrial(baseCtx, { ...baseCtx, tablePath: 'results/other.csv' }), { reset: true, reason: 'table-changed' });
  assert.deepEqual(mod.shouldResetColumnTrial(baseCtx, { ...baseCtx, tableVersion: 'sha-v2' }), { reset: true, reason: 'table-version-changed' });
  assert.deepEqual(mod.shouldResetColumnTrial(baseCtx, { ...baseCtx, groupSignature: 'sig-2' }), { reset: true, reason: 'group-changed' });
  assert.deepEqual(mod.shouldResetColumnTrial(baseCtx, { ...baseCtx, groupSignature: null }), { reset: true, reason: 'group-changed' });
});

test('3. Bike partial-coverage display, rounded raw actual disclosure, figure bound/matchBasis, WP-10 transitions, and Choice per-option independent links + Not stated rationale', async t => {
  const { mod, cleanup } = await loadTrialModule();
  t.after(cleanup);

  // 3a. Bike partial coverage (24 total rides covered vs 11 members uncovered) + figureChecks + rounded actual
  const bikeClaim = makeClaim({
    id: 'c:bike:union',
    text: 'Union Station recorded 24 total rides, of which 11 are members (ratio 0.058).',
    paths: ['station_totals.csv', 'plots/total.png', 'plots/dist.png'],
    consistency: makeCheck({
      status: 'unknown',
      verdict: 'incomplete',
      table: 'station_totals.csv',
      key: 'station',
      keyValue: 'Union_Station',
      coverage: 'partial',
      coveredClauses: ['24 total rides'],
      uncoveredClauses: ['11 members'],
      fields: [
        { field: 'total_rides', scope: 'row', status: 'match', matchKind: 'exact', reported: '24', actual: '24' },
        { field: 'share', scope: 'row', status: 'match', matchKind: 'rounded', reported: '0.058', actual: '0.0581428', reportedScale: 3 },
        { field: '@rows', scope: 'rows', target: '@rows', operator: '=', status: 'match', matchKind: 'exact', reported: '12', actual: '12' },
        { field: '@col(total_rides).min', scope: 'col', target: 'total_rides.min', operator: '>=', status: 'match', matchKind: 'exact', reported: '1', actual: '2' },
      ],
      figureChecks: [
        { path: 'plots/total.png', revision: 'fr-' + 'a'.repeat(32), matchBasis: 'exact-revision', layer: 0, geom: 'bar', bound: 'mark', status: 'unknown', verdict: 'incomplete', checkedMarkCount: 2, matchedClauses: ['24 total rides'], unmatchedClauses: ['11 members'], reason: 'Covers 1 of 2 clauses.' },
        { path: 'plots/dist.png', matchBasis: 'candidate', bound: 'raster', status: 'unknown', verdict: 'incomplete', checkedMarkCount: 0, matchedClauses: [], unmatchedClauses: ['24 total rides', '11 members'], reason: 'Static raster candidate.' },
      ],
    }),
  });

  const bikeAnalysis = mod.resolveClaimCognitiveVerdict(bikeClaim, [bikeClaim]);
  assert.equal(bikeAnalysis.verdict, 'incomplete');
  assert.equal(bikeAnalysis.coverage, 'partial');
  assert.deepEqual(bikeAnalysis.coveredClauses, ['24 total rides']);
  assert.deepEqual(bikeAnalysis.uncoveredClauses, ['11 members']);
  assert.deepEqual(bikeAnalysis.roundedFields, [{ field: 'share', reported: '0.058', actual: '0.0581428', reportedScale: 3 }]);

  // Bike in Column Trial MUST stay `'unknown'` (partial coverage prevents false green!)
  const bikeGroup = mod.buildColumnTrialGroup({ projectId: 'proj-bike', claim: bikeClaim, allClaims: [bikeClaim] });
  const bikeTrial = mod.evaluateColumnTrial(bikeGroup, []);
  assert.equal(bikeTrial.status, 'unknown', 'partial coverage must never turn green in column trial');

  const bikeHtml = renderToStaticMarkup(React.createElement(mod.ClaimCognitiveInspector, {
    claim: bikeClaim,
    allClaims: [bikeClaim],
    notesText: '',
    conversationId: 'conv-bike',
    trialGroup: bikeGroup,
    trialEvaluation: bikeTrial,
    trialActive: false,
    excludedColumns: [],
    writeGate: mod.resolveInspectorWriteGate({ trialActive: false, replayActive: false }),
    onToggleTrial: () => {},
    onToggleTrialColumn: () => {},
    onClearTrial: () => {},
    onPath: () => {},
    onSelectClaim: () => {},
    onOpenOriginalAnswer: () => {},
    onOpenNotes: () => {},
    resolvedLine: 9,
  }));
  assert.match(bikeHtml, /data-verdict="incomplete"/);
  assert.match(bikeHtml, /Partial evidence coverage · 1 \/ 2 clauses covered/);
  assert.match(bikeHtml, /24 total rides/);
  assert.match(bikeHtml, /11 members/);
  assert.match(bikeHtml, /0\.058.*reported.*0\.0581428.*actual/);
  assert.match(bikeHtml, /@rows/);
  assert.match(bikeHtml, /@col/);
  assert.match(bikeHtml, /data-figure-bound="mark" data-figure-match-basis="exact-revision"/);
  assert.match(bikeHtml, /data-figure-bound="raster" data-figure-match-basis="candidate"/);
  assert.match(bikeHtml, /data-open-original-answer="conv-bike"/);
  assert.match(bikeHtml, /Open original answer/);

  // 3b. WP-10 stale transition summary -> Affected verdict + objective old -> new line (zero causal overclaim!)
  const staleClaim = makeClaim({
    id: 'c:pdac:stale',
    text: 'PDAC exocrine score baseline.',
    paths: ['results/pdac.csv'],
    trace: { written: null, files: [{ path: 'results/pdac.csv', kept: null, later: 'written', boundSha256: '1111aaaa', currentSha256: '2222bbbb' }] },
    tableTransitions: [{
      path: 'results/pdac.csv',
      status: 'computed',
      exact: true,
      rowsOld: 140,
      rowsNew: 48,
      changedRows: 48,
      addedColumns: [],
      removedColumns: [],
      columnChanges: [],
      targetedRowChanges: [{ rowKey: 'PDAC_120', column: 'exocrine', oldValue: '0.42', newValue: '0', changeKind: 'nonzero-to-zero' }],
      summaryLine: '140 → 48 rows; exocrine non-zero collapsed to 0',
    }],
  });
  const staleAnalysis = mod.resolveClaimCognitiveVerdict(staleClaim, [staleClaim]);
  assert.equal(staleAnalysis.verdict, 'affected');
  assert.equal(staleAnalysis.transitionGist, 'results/pdac.csv: PDAC_120.exocrine 0.42 → 0');
  assert.doesNotMatch(staleAnalysis.transitionGist, /caused by|washed out|hardcoded|proves/i);

  // 3c. Choice per-option independent links + "Not stated" missing rationale + supersession jump link
  const newChoice = makeClaim({
    id: 'c:choice:paired',
    kind: 'choice',
    text: 'Model: paired within-subject model (results_paired.csv).',
    paths: ['results_paired.csv'],
    citedPaths: ['results_paired.csv'],
    choiceStatus: 'active',
    alternatives: [
      { text: 'pooled cross-sectional model (results_all.csv)', source: '- Alternative: pooled cross-sectional model ([results_all.csv](results_all.csv))', links: ['results_all.csv'], citedPaths: ['results_all.csv'] },
      { text: 'trimmed model in results_trimmed.csv (drops extreme 5% outliers)', source: '- Alternative: trimmed model in [results_trimmed.csv](results_trimmed.csv) (drops extreme 5% outliers)', links: ['results_trimmed.csv'], citedPaths: ['results_trimmed.csv'] },
    ],
  });
  const oldChoice = makeClaim({
    id: 'c:choice:pooled',
    kind: 'choice',
    text: 'Model: pooled cross-sectional model (results_all.csv).',
    paths: ['results_all.csv'],
    citedPaths: ['results_all.csv'],
    choiceStatus: 'superseded',
    supersededBy: newChoice.id,
    alternatives: [
      { text: 'paired model (results_paired.csv)', source: '- Alternative: paired model ([results_paired.csv](results_paired.csv))', links: ['results_paired.csv'], citedPaths: ['results_paired.csv'] },
    ],
  });

  const optView = mod.extractChoiceOptionsView(newChoice, [oldChoice, newChoice]);
  assert.deepEqual(optView.primaryLinks, ['results_paired.csv']);
  assert.equal(optView.alternatives.length, 2);
  assert.deepEqual(optView.alternatives[0].links, ['results_all.csv'], 'alternative 0 must keep ONLY its own links');
  assert.equal(optView.alternatives[0].rationale, null, 'missing rationale must stay null');
  assert.deepEqual(optView.alternatives[1].links, ['results_trimmed.csv'], 'alternative 1 must keep ONLY its own links');
  assert.equal(optView.alternatives[1].rationale, 'drops extreme 5% outliers');

  const choiceHtml = renderToStaticMarkup(React.createElement(mod.ChoiceAlternativesSection, {
    claim: newChoice,
    allClaims: [oldChoice, newChoice],
    conversationId: 'conv-model',
    writeGate: mod.resolveInspectorWriteGate({ trialActive: false, replayActive: false }),
    onPath: () => {},
    onSelectClaim: () => {},
  }));
  // Extract each alternative card slice to confirm zero cross-leakage of links across cards!
  const alt0Start = choiceHtml.indexOf('data-choice-alternative="0"');
  const alt1Start = choiceHtml.indexOf('data-choice-alternative="1"');
  assert.ok(alt0Start > 0 && alt1Start > alt0Start);
  const alt0Slice = choiceHtml.slice(alt0Start, alt1Start);
  const alt1Slice = choiceHtml.slice(alt1Start);
  assert.match(alt0Slice, /results_all\.csv/);
  assert.doesNotMatch(alt0Slice, /results_paired\.csv|results_trimmed\.csv/);
  assert.match(alt0Slice, /data-rationale-stated="false"[^>]*>.*Not stated/);
  assert.match(alt1Slice, /results_trimmed\.csv/);
  assert.doesNotMatch(alt1Slice, /results_paired\.csv|results_all\.csv/);
  assert.match(alt1Slice, /data-rationale-stated="true"[^>]*>.*drops extreme 5% outliers/);

  // Superseded choice shows link to superseding Choice!
  const supersededHtml = renderToStaticMarkup(React.createElement(mod.ChoiceAlternativesSection, {
    claim: oldChoice,
    allClaims: [oldChoice, newChoice],
    conversationId: 'conv-model',
    writeGate: mod.resolveInspectorWriteGate({ trialActive: false, replayActive: false }),
    onPath: () => {},
    onSelectClaim: () => {},
  }));
  assert.match(supersededHtml, /data-superseding-choice="c:choice:paired"/);
  assert.match(supersededHtml, /Superseded by newer choice/);

  // Downstream Finding with `choiceStatus: 'choice-superseded'` gets Affected verdict + jump link to superseding Choice!
  const supersededFinding = makeClaim({
    id: 'c:finding:pooled-beta',
    kind: 'finding',
    text: 'Cross-sectional treatment effect beta=0.842 (results_all.csv).',
    paths: ['results_all.csv'],
    choiceStatus: 'choice-superseded',
    supersededChoiceId: oldChoice.id,
    supersededByChoiceId: newChoice.id,
  });
  const supFindingAnalysis = mod.resolveClaimCognitiveVerdict(supersededFinding, [oldChoice, newChoice, supersededFinding]);
  assert.equal(supFindingAnalysis.verdict, 'affected');
  assert.equal(supFindingAnalysis.isSuperseded, true);
  assert.equal(supFindingAnalysis.supersedingChoice.id, newChoice.id);
  const supFindingGroup = mod.buildColumnTrialGroup({ projectId: 'proj-model', claim: supersededFinding, allClaims: [supersededFinding] });
  const supFindingHtml = renderToStaticMarkup(React.createElement(mod.ClaimCognitiveInspector, {
    claim: supersededFinding,
    allClaims: [oldChoice, newChoice, supersededFinding],
    notesText: '',
    conversationId: 'conv-model',
    trialGroup: supFindingGroup,
    trialEvaluation: mod.evaluateColumnTrial(supFindingGroup, []),
    trialActive: false,
    excludedColumns: [],
    writeGate: mod.resolveInspectorWriteGate({ trialActive: false, replayActive: false }),
    onToggleTrial: () => {},
    onToggleTrialColumn: () => {},
    onClearTrial: () => {},
    onPath: () => {},
    onSelectClaim: () => {},
    onOpenOriginalAnswer: () => {},
    onOpenNotes: () => {},
    resolvedLine: 14,
  }));
  assert.match(supFindingHtml, /data-verdict="affected"/);
  assert.match(supFindingHtml, /Depends on a superseded choice:/);
  assert.match(supFindingHtml, /data-superseding-choice="c:choice:paired"/);
});

test('4. Tiered challenge: shared-premise suspends opposing recommendations without erasing literal differences or other months conflicts; revision-only pauses only revision suggestion', async t => {
  const { mod, cleanup } = await loadTrialModule();
  t.after(cleanup);

  const { may, june, august } = makeOzoneGroupClaims();
  const baseState = mod.buildDefaultChallengeState(june, [may, june, august]);
  // Add an independent recommendation that does NOT depend on the shared filter premise.
  baseState.recommendations.push({
    id: 'c:ozone:may:recheck-n',
    kind: 'other',
    label: 'Recheck May sample size count',
    dependsOnSharedPremise: false,
    claimId: may.id,
    status: 'active',
  });

  // 4a. Shared applicability premise challenge (`audit` / `compare`)
  const premiseClass = mod.classifyChallengeScope('shared-premise');
  assert.equal(premiseClass.defaultStance, 'audit');
  assert.deepEqual(premiseClass.allowedStances, ['audit', 'compare']);
  assert.equal(mod.classifyChallengeScope('shared-premise', 'compare').defaultStance, 'compare');

  const premiseEffect = mod.applyTieredChallengeEffect(baseState, { scope: 'shared-premise', stance: 'audit' });
  assert.equal(premiseEffect.premiseStatus, 'challenged-pending-review');
  assert.equal(premiseEffect.stance, 'audit');
  // Both mutually opposing June recommendations depending on shared premise become `pending-review`:
  assert.equal(premiseEffect.recommendations.find(r => r.kind === 'revise-notes').status, 'pending-review');
  assert.equal(premiseEffect.recommendations.find(r => r.kind === 'update-script').status, 'pending-review');
  // Independent May recommendation stays active:
  assert.equal(premiseEffect.recommendations.find(r => r.id === 'c:ozone:may:recheck-n').status, 'active');
  // Raw literal discrepancies (June + May + August) are 100% preserved, NEVER erased!
  assert.equal(premiseEffect.literalDiscrepancies.length, baseState.literalDiscrepancies.length);
  assert.equal(premiseEffect.literalDiscrepancies.filter(d => d.claimId === june.id && d.status === 'conflict').length, 2);
  assert.equal(premiseEffect.independentConflictsPreserved, 5, 'May (3) + August (2) conflicts must remain untouched');

  // 4b. Revision-only challenge (`protect` / `revise`)
  const revClass = mod.classifyChallengeScope('revision-only');
  assert.equal(revClass.defaultStance, 'protect');
  assert.deepEqual(revClass.allowedStances, ['protect', 'revise']);
  assert.equal(mod.classifyChallengeScope('revision-only', 'revise').defaultStance, 'revise');

  const revEffect = mod.applyTieredChallengeEffect(baseState, { scope: 'revision-only', stance: 'protect' });
  assert.equal(revEffect.premiseStatus, 'intact');
  assert.equal(revEffect.stance, 'protect');
  // ONLY the revision suggestion pauses; opposing update-script & May recommendation stay active!
  assert.equal(revEffect.recommendations.find(r => r.kind === 'revise-notes').status, 'paused');
  assert.equal(revEffect.recommendations.find(r => r.kind === 'update-script').status, 'active');
  assert.equal(revEffect.recommendations.find(r => r.id === 'c:ozone:may:recheck-n').status, 'active');
  assert.equal(revEffect.literalDiscrepancies.length, baseState.literalDiscrepancies.length);

  // 4c. Sticky-note payload routes cleanly through existing annotation.create schema
  const payloadAudit = mod.buildChallengeAnnotationPayload({
    projectId: 'proj-ozone',
    claim: june,
    scope: 'shared-premise',
    stance: 'audit',
    noteText: 'Are complete and observed filters equivalent for June?',
    anchor: { kind: 'document', documentId: 'doc-notes', version: 1, from: 10, to: 50, path: 'project-notes.md' },
    annotationId: 'note-premise-1',
  });
  assert.equal(payloadAudit.stance, 'audit');
  assert.equal(payloadAudit.expectedVersion, 0);
  assert.match(payloadAudit.intent, /Challenge shared applicability premise/);
  assert.match(payloadAudit.text, /\[Challenge: shared applicability premise\]/);

  const payloadProtect = mod.buildChallengeAnnotationPayload({
    projectId: 'proj-ozone',
    claim: june,
    scope: 'revision-only',
    stance: 'protect',
    noteText: 'Hold off rewriting June prose until script is confirmed.',
    anchor: { kind: 'document', documentId: 'doc-notes', version: 1, from: 10, to: 50, path: 'project-notes.md' },
    annotationId: 'note-revise-1',
  });
  assert.equal(payloadProtect.stance, 'protect');
  assert.match(payloadProtect.intent, /Challenge revision suggestion only/);
});

test('5. Read-only isolation (trial & replay disable writes, 0 synthesis, 0 conversation.decide), two-stage Esc, return-state restore, safe ClaimSelector re-anchor, and 0 B initial-bundle boundary', async t => {
  const { mod, cleanup } = await loadTrialModule();
  t.after(cleanup);

  const { may, june, august } = makeOzoneGroupClaims();
  const group = mod.buildColumnTrialGroup({ projectId: 'proj-ozone', claim: june, allClaims: [may, june, august] });
  const eval0 = mod.evaluateColumnTrial(group, ['filter']);
  const writableSnap = {
    project: { id: 'proj-ozone' },
    catalog: { operations: [{ method: 'annotation.create', authorized: true, state: 'available' }, { method: 'document.open', authorized: true, state: 'available' }] },
    resources: [],
  };

  // 5a. Write gate disables all write buttons in BOTH Column Trial AND Replay/History mode
  const trialGate = mod.resolveInspectorWriteGate({ trialActive: true, replayActive: false });
  const replayGate = mod.resolveInspectorWriteGate({ trialActive: false, replayActive: true });
  const normalGate = mod.resolveInspectorWriteGate({ trialActive: false, replayActive: false });
  assert.deepEqual(trialGate, { readOnly: true, reason: 'column-trial', disableWrites: true, allowSynthesis: false });
  assert.deepEqual(replayGate, { readOnly: true, reason: 'replay-history', disableWrites: true, allowSynthesis: false });
  assert.deepEqual(normalGate, { readOnly: false, reason: 'none', disableWrites: false, allowSynthesis: true });

  for (const gate of [trialGate, replayGate]) {
    const html = renderToStaticMarkup(React.createElement(mod.TieredChallengePanel, {
      claim: june,
      allClaims: [may, june, august],
      notesText: '',
      snapshot: writableSnap,
      writeGate: gate,
    }));
    assert.match(html, /data-disabled="true"/);
    assert.match(html, /disabled=""[^>]*data-challenge-btn="shared-premise"/);
    assert.match(html, /disabled=""[^>]*data-challenge-btn="revision-only"/);

    const choiceWriteHtml = renderToStaticMarkup(React.createElement(mod.ChoiceAlternativesSection, {
      claim: makeClaim({
        id: 'c:ch',
        kind: 'choice',
        text: 'Method A (a.csv)',
        paths: ['a.csv'],
        alternatives: [{ text: 'Method B (b.csv)', source: '- Alternative: Method B ([b.csv](b.csv))', links: ['b.csv'], citedPaths: ['b.csv'] }],
      }),
      allClaims: [],
      conversationId: 'conv-1',
      writeGate: gate,
      onPath: () => {},
      onSelectClaim: () => {},
    }));
    assert.match(choiceWriteHtml, /gi-alt-switch-btn" disabled=""/);
  }

  // 5b. Two-stage Esc: exits trial FIRST, closes inspector SECOND
  assert.equal(mod.resolveInspectorEscapeAction({ trialActive: true, inspectorOpen: true }), 'exit-trial');
  assert.equal(mod.resolveInspectorEscapeAction({ trialActive: false, inspectorOpen: true }), 'close-inspector');
  assert.equal(mod.resolveInspectorEscapeAction({ trialActive: false, inspectorOpen: false }), 'noop');

  // 5c. Return-state memory & safe ClaimSelector re-anchor (NEVER jumps to first similar sentence!)
  const mem = new Map();
  const fakeStorage = {
    getItem: k => mem.get(k) ?? null,
    setItem: (k, v) => { mem.set(k, v); },
    removeItem: k => { mem.delete(k); },
  };
  const notesOriginal = [
    '# Project notes',
    '',
    '## Ozone',
    '### Key results',
    '- Finding: May ozone mean is 24.125 ppb ([result.csv](result.csv)).',
    '- Finding: June ozone mean is 29.444 ppb ([result.csv](result.csv)).',
  ].join('\n');
  const maySelector = {
    projectId: 'proj-ozone',
    lineKey: 'l:ozone',
    kind: 'finding',
    exactQuote: '- Finding: May ozone mean is 24.125 ppb ([result.csv](result.csv)).',
    prefixQuote: '### Key results\n',
    suffixQuote: '\n- Finding: June ozone mean',
    occurrenceIndex: 0,
  };
  const liveMay = makeClaim({
    id: 'c:ozone:may',
    line: 'l:ozone',
    text: 'Finding: May ozone mean is 24.125 ppb',
    source: maySelector.exactQuote,
    stmtLine: 4,
    selector: maySelector,
    quote: { type: 'TextQuoteSelector', exact: maySelector.exactQuote, prefix: maySelector.prefixQuote, suffix: maySelector.suffixQuote },
  });
  const liveJune = makeClaim({
    id: 'c:ozone:june',
    line: 'l:ozone',
    text: 'Finding: June ozone mean is 29.444 ppb',
    source: '- Finding: June ozone mean is 29.444 ppb ([result.csv](result.csv)).',
    stmtLine: 5,
  });
  const layers = {
    root: 'w',
    nodes: new Map([['w', { id: 'w', level: 'workspace', parent: null, children: ['l:ozone'] }], ['l:ozone', { id: 'l:ozone', level: 'line', parent: 'w', children: [] }]]),
    touches: [],
    artifacts: new Map(),
    claims: [liveMay, liveJune],
    changes: new Map(),
  };

  const savedView = { x: -140, y: 92, k: 0.88 };
  mod.saveGraphViewMemory(fakeStorage, 'proj-ozone', 'grant-1', {
    version: 1,
    selectedId: 'c:ozone:may',
    selectedKind: 'claim',
    selectedClaimSelector: maySelector,
    selectedClaimText: liveMay.text,
    selectedLineId: 'l:ozone',
    view: savedView,
    inspectorScrollTop: 260,
    updatedAt: 1000,
  });
  const loaded = mod.loadGraphViewMemory(fakeStorage, 'proj-ozone', 'grant-1');
  const exactRestore = mod.resolveGraphReturnTarget(loaded, layers, notesOriginal);
  assert.equal(exactRestore.selectedId, 'c:ozone:may');
  assert.deepEqual(exactRestore.view, savedView);
  assert.equal(exactRestore.inspectorScrollTop, 260);
  assert.equal(exactRestore.reanchorNotice, null);

  // Edited claim ("May" -> "Mayy"): stays at historical view, refuses to jump to June or Mayy, shows calm notice!
  const notesEdited = notesOriginal.replace('Finding: May ', 'Finding: Mayy ');
  const editedMayLayers = {
    ...layers,
    claims: [
      makeClaim({ id: 'c:ozone:mayy', line: 'l:ozone', text: 'Finding: Mayy ozone mean is 24.125 ppb', stmtLine: 4 }),
      liveJune,
    ],
  };
  const unanchored = mod.resolveGraphReturnTarget(loaded, editedMayLayers, notesEdited);
  assert.equal(unanchored.selectedId, null, 'must NEVER silently jump to a similar claim');
  assert.deepEqual(unanchored.view, savedView, 'must stay at historical canvas zoom/pan');
  assert.equal(unanchored.reanchorNotice.kind, 'unanchored');
  assert.equal(unanchored.reanchorNotice.reason, 'quote-not-found');
  assert.equal(unanchored.reanchorNotice.message, 'This item changed and cannot be uniquely relocated.');

  // Deleted claim & duplicate ambiguous claim BOTH stay at historical position and NEVER jump!
  const notesDeleted = notesOriginal.replace(maySelector.exactQuote + '\n', '');
  const deletedRes = mod.resolveGraphReturnTarget(loaded, { ...layers, claims: [liveJune] }, notesDeleted);
  assert.equal(deletedRes.selectedId, null);
  assert.deepEqual(deletedRes.view, savedView);
  assert.equal(deletedRes.reanchorNotice.reason, 'quote-not-found');

  const dupSelector = {
    ...maySelector,
    exactQuote: '- Rate increased by 10% ([result.csv](result.csv)).',
    prefixQuote: '',
    suffixQuote: '',
  };
  const dupNotes = '# Notes\n## Ozone\n### Key results\n- Rate increased by 10% ([result.csv](result.csv)).\n- Rate increased by 10% ([result.csv](result.csv)).\n';
  const dupSaved = { ...loaded, selectedId: 'c:dup:0', selectedClaimSelector: dupSelector };
  const dupRes = mod.resolveGraphReturnTarget(dupSaved, { ...layers, claims: [] }, dupNotes);
  assert.equal(dupRes.selectedId, null);
  assert.deepEqual(dupRes.view, savedView);
  assert.equal(dupRes.reanchorNotice.reason, 'ambiguous-duplicate');

  const bannerHtml = renderToStaticMarkup(React.createElement(mod.GraphReanchorBanner, {
    notice: unanchored.reanchorNotice,
    onBrowseLine: () => {},
    onDismiss: () => {},
  }));
  assert.match(bannerHtml, /data-reanchor-notice="true"/);
  assert.match(bannerHtml, /This item changed and cannot be uniquely relocated\./);
  assert.match(bannerHtml, /Browse line/);

  // 5d. Static boundary guards: 0 conversation.decide, 0 project.graph.synthesize in trial/inspector, and 0 initial-chunk imports!
  const [trialSrc, inspectorSrc, shellViewsSrc, mainSrc] = await Promise.all([
    fs.readFile(path.join(rootDir, 'web/graph-inspector-trial.tsx'), 'utf8'),
    fs.readFile(path.join(rootDir, 'web/graph-inspector.tsx'), 'utf8'),
    fs.readFile(path.join(rootDir, 'web/shell-views.tsx'), 'utf8'),
    fs.readFile(path.join(rootDir, 'web/main.tsx'), 'utf8'),
  ]);
  for (const src of [trialSrc, inspectorSrc]) {
    assert.doesNotMatch(src, /conversation\.decide/, 'GraphInspector must NEVER add a second conversation.decide write surface');
    assert.doesNotMatch(src, /project\.graph\.synthesize/, 'Column trial / inspector must NEVER trigger project.graph.synthesize');
  }
  assert.doesNotMatch(shellViewsSrc, /graph-inspector/, 'initial-chunk shell-views must NEVER import graph-inspector');
  assert.doesNotMatch(mainSrc, /graph-inspector|from '\.\/graph/, 'initial-chunk main must NEVER import graph or graph-inspector');
  assert.match(shellViewsSrc, /lazy\(\(\)\s*=>\s*import\('\.\/graph\.js'\)/, 'WorkGraph must stay strictly lazy-loaded');
  assert.ok(eval0.eligible);
});
