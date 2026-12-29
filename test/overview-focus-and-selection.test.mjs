import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import {
  PANEL_SELECTION_LIMITS,
  captureUiContext,
  inspectPanelSelectionDenominator,
  preserveSelectionOnFilterChange,
  resolvePanelSourceDigests,
  uiContextPrompt,
  validatePanelSelectionBudget,
} from '../src/ui-context.ts';
import { zhCN } from '../web/i18n/workbench-zh-CN.ts';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

async function loadPreviewsModule() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp13-previews-'));
  const outfile = path.join(dir, 'previews.mjs');
  await esbuild.build({
    entryPoints: [path.resolve('web/previews.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile,
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { mod, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

test('Overview table preview honors shared focusColumns & sort on a 14-column table and isolates cache across (version, focusColumns, sort)', async t => {
  const { mod: previews, cleanup } = await loadPreviewsModule();
  t.after(cleanup);

  // 14-column wide employment-training table: 8 ID/diagnostic columns first, 6 core result columns at indices 8..13.
  const colsV1 = [
    'row_id', 'site_id', 'batch_id', 'pre_weight', 'propensity', 'diag_balance', 'diag_overlap', 'diag_ess',
    'program', 'emp_rate', 'wage_gain', 'ci_low', 'ci_high', 'p_value',
  ];
  const rowsV1 = [
    { row_id: 'r1', site_id: 'S01', batch_id: 'B1', pre_weight: 1.0, propensity: 0.42, diag_balance: 0.03, diag_overlap: 0.91, diag_ess: 412, program: 'Apprenticeship', emp_rate: 0.78, wage_gain: 3200, ci_low: 2100, ci_high: 4300, p_value: 0.002 },
    { row_id: 'r2', site_id: 'S02', batch_id: 'B1', pre_weight: 1.1, propensity: 0.51, diag_balance: 0.04, diag_overlap: 0.89, diag_ess: 380, program: 'Coding Bootcamp', emp_rate: 0.84, wage_gain: 4800, ci_low: 3400, ci_high: 6200, p_value: 0.001 },
    { row_id: 'r3', site_id: 'S03', batch_id: 'B2', pre_weight: 0.9, propensity: 0.47, diag_balance: 0.02, diag_overlap: 0.94, diag_ess: 455, program: 'Resume Clinic', emp_rate: 0.61, wage_gain: 900, ci_low: 100, ci_high: 1700, p_value: 0.041 },
  ];
  // Version 2 renames `wage_gain` -> `income_delta`; version 3 drops all previously focused & sorted columns.
  const colsV2 = colsV1.map(c => (c === 'wage_gain' ? 'income_delta' : c));
  const rowsV2 = rowsV1.map(({ wage_gain, ...rest }) => ({ ...rest, income_delta: wage_gain + 100 }));
  const colsV3 = ['row_id', 'site_id', 'batch_id', 'status_code', 'notes'];
  const rowsV3 = [{ row_id: 'r1', site_id: 'S01', batch_id: 'B1', status_code: 'ok', notes: 'archived' }];

  const versions = {
    'v1': { columns: colsV1, rows: rowsV1 },
    'v2': { columns: colsV2, rows: rowsV2 },
    'v3': { columns: colsV3, rows: rowsV3 },
  };
  const calls = [];
  const client = {
    async call(method, input) {
      calls.push({ method, input });
      assert.equal(method, 'data.page');
      const table = versions[input.resource.version];
      assert.ok(table, `unexpected version ${input.resource.version}`);
      let rows = [...table.rows];
      if (input.sort) {
        if (!table.columns.includes(input.sort.column)) {
          throw new Error(`Unknown sort column: ${input.sort.column}`);
        }
        const dir = input.sort.direction === 'desc' ? -1 : 1;
        rows.sort((a, b) => (Number(a[input.sort.column]) - Number(b[input.sort.column])) * dir);
      }
      return {
        columns: table.columns.map(name => ({ name })),
        rows: rows.slice(input.offset ?? 0, (input.offset ?? 0) + (input.limit ?? 12)),
        total: rows.length,
      };
    },
  };

  const projectId = 'proj-wp13-table';
  const resourceId = 'res-employment-table';
  const tablePath = 'results/employment_training.csv';
  const baseSnapshot = {
    project: { id: projectId },
    catalog: { operations: [], components: [] },
    resources: [{ id: resourceId, version: 'v1', kind: 'table', path: tablePath, provenance: { originalPath: tablePath } }],
    compositions: [],
  };
  const fileV1 = { path: tablePath, resource: { id: resourceId, version: 'v1', kind: 'table' } };

  // 1. Default without focusColumns shows first 8 ID/diagnostic columns.
  const defaultPage = await previews.readTable(client, baseSnapshot, fileV1);
  assert.deepEqual(defaultPage.columns, colsV1.slice(0, 8));
  assert.equal(defaultPage.width, 14);
  assert.equal(calls.length, 1);

  // 2. Setting focusColumns + sort in Studio immediately projects focused core result columns on Overview.
  const coreFocus = ['program', 'emp_rate', 'wage_gain', 'ci_low', 'ci_high'];
  previews.setTableFocusView(projectId, { resourceId, path: tablePath }, {
    focusColumns: coreFocus,
    sort: { column: 'emp_rate', direction: 'desc' },
  });

  const focusedPage = await previews.readTable(client, baseSnapshot, fileV1);
  assert.deepEqual(focusedPage.columns, coreFocus);
  assert.equal(focusedPage.focusActive, true);
  assert.equal(focusedPage.width, 14);
  assert.deepEqual(focusedPage.sort, { column: 'emp_rate', direction: 'desc' });
  assert.deepEqual(focusedPage.rows.map(r => r.program), ['Coding Bootcamp', 'Apprenticeship', 'Resume Clinic']);
  assert.equal(calls.length, 2, 'focusColumns + sort change must bypass default cache entry');

  // Card readPreview also projects the first 4 focused result columns (not row_id..pre_weight).
  const cardPreview = await previews.readPreview(client, baseSnapshot, fileV1);
  assert.equal(cardPreview.kind, 'table');
  assert.deepEqual(cardPreview.columns, coreFocus.slice(0, 4));
  assert.equal(cardPreview.focusActive, true);
  assert.equal(calls.length, 3);

  // 3. Repeating the exact same (version, focusColumns, sort) hits cache with 0 extra calls.
  const cachedPage = await previews.readTable(client, baseSnapshot, fileV1);
  assert.strictEqual(cachedPage, focusedPage);
  assert.equal(calls.length, 3);

  // 4. Reordering focusColumns isolates cache key and updates column order.
  const reordered = ['wage_gain', 'program', 'emp_rate', 'ci_low', 'ci_high'];
  previews.setTableFocusView(projectId, { resourceId, path: tablePath }, {
    focusColumns: reordered,
    sort: { column: 'emp_rate', direction: 'desc' },
  });
  const reorderedPage = await previews.readTable(client, baseSnapshot, fileV1);
  assert.deepEqual(reorderedPage.columns, reordered);
  assert.equal(calls.length, 4);

  // 5. Flipping sort direction isolates cache key and re-sorts ascending.
  previews.setTableFocusView(projectId, { resourceId, path: tablePath }, {
    focusColumns: coreFocus,
    sort: { column: 'emp_rate', direction: 'asc' },
  });
  const ascPage = await previews.readTable(client, baseSnapshot, fileV1);
  assert.deepEqual(ascPage.rows.map(r => r.program), ['Resume Clinic', 'Apprenticeship', 'Coding Bootcamp']);
  assert.deepEqual(ascPage.sort, { column: 'emp_rate', direction: 'asc' });
  assert.equal(calls.length, 5);

  // 6. Advancing resource version (v1 -> v2) isolates cache key and notes missing column cleanly.
  const fileV2 = { path: tablePath, resource: { id: resourceId, version: 'v2', kind: 'table' } };
  const v2Page = await previews.readTable(client, baseSnapshot, fileV2);
  assert.deepEqual(v2Page.columns, ['program', 'emp_rate', 'ci_low', 'ci_high']);
  assert.equal(v2Page.focusActive, true);
  assert.deepEqual(v2Page.missingColumns, ['wage_gain']);
  assert.equal(calls.length, 6);

  // 7. Advancing to v3 (all focused columns AND sorted column removed) degrades cleanly without breaking.
  const fileV3 = { path: tablePath, resource: { id: resourceId, version: 'v3', kind: 'table' } };
  const v3Page = await previews.readTable(client, baseSnapshot, fileV3);
  assert.deepEqual(v3Page.columns, colsV3);
  assert.equal(v3Page.focusActive, false);
  assert.equal(v3Page.fallbackToAll, true);
  assert.deepEqual(v3Page.missingColumns, coreFocus);
  assert.equal(v3Page.sort, null);

  // 8. Clearing shared focus override lets workspace view.props drive Overview; explicit null clears it.
  previews.setTableFocusView(projectId, { resourceId, path: tablePath }, null);
  const compSnapshot = {
    ...baseSnapshot,
    compositions: [{
      compositionId: 'workspace',
      version: 2,
      views: [{
        id: 'tbl-1',
        component: 'rho.table',
        version: '0.2.0',
        props: { title: 'Employment Results', focusColumns: ['program', 'p_value', 'emp_rate'], sort: { column: 'p_value', direction: 'asc' } },
        bindings: { data: { id: resourceId, version: 'v1' } },
      }],
    }],
  };
  const fromViewProps = await previews.readTable(client, compSnapshot, fileV1);
  assert.deepEqual(fromViewProps.columns, ['program', 'p_value', 'emp_rate']);
  assert.deepEqual(fromViewProps.sort, { column: 'p_value', direction: 'asc' });

  // Explicit clear (as when clicking "Show all columns" in Studio) overrides inherited composition props.
  previews.setTableFocusView(projectId, { resourceId, path: tablePath }, { focusColumns: null, sort: null });
  const clearedPage = await previews.readTable(client, compSnapshot, fileV1);
  assert.deepEqual(clearedPage.columns, colsV1.slice(0, 8));
  assert.equal(clearedPage.focusActive, undefined);
});

test('multi-selection preserves 5/8 denominator under filtering and flags 5/8 -> 6/9 definition shift without mutating attached draft', async () => {
  const originalItems = [
    'cohort-A: Nursing (48%)',
    'cohort-B: Welding (51%)',
    'cohort-C: Logistics (44%)',
    'cohort-D: Retail (39%)',
    'cohort-E: Hospitality (46%)',
  ];
  const attached = {
    path: 'audit.rho.html',
    filter: 'failing only (< 60%)',
    items: [...originalItems],
    denominator: {
      totalCount: 8,
      filteredCount: 5,
      selectedCount: 5,
      denominatorLabel: '5/8',
      metricSet: ['emp_rate', 'wage_gain'],
      attachedFilter: 'failing only (< 60%)',
    },
  };

  // Switching to "failing only" shows 5 of 8 rows, NEVER rewriting 5/8 into 5/5.
  const initialCheck = inspectPanelSelectionDenominator(attached);
  assert.equal(initialCheck.attachedRatio, '5/8');
  assert.equal(initialCheck.totalCount, 8);
  assert.equal(initialCheck.filteredCount, 5);
  assert.equal(initialCheck.selectedCount, 5);
  assert.equal(initialCheck.hasDiscrepancy, false);

  // Switching panel definition/filter from 5/8 -> 6/9 keeps original 5 items & 5/8 denominator intact.
  const afterSwitch = preserveSelectionOnFilterChange(attached, {
    currentFilter: 'strict threshold (< 65%, all cohorts)',
    currentTotalCount: 9,
    currentFilteredCount: 6,
    currentDenominatorLabel: '6/9',
    currentMetricSet: ['emp_rate', 'wage_gain', 'retention_12m'],
  });

  // Original attached object was not mutated.
  assert.equal(attached.denominator.currentFilter, undefined);
  assert.deepEqual(afterSwitch.items, originalItems);
  assert.equal(afterSwitch.denominator.totalCount, 8);
  assert.equal(afterSwitch.denominator.selectedCount, 5);
  assert.equal(afterSwitch.denominator.denominatorLabel, '5/8');
  assert.equal(afterSwitch.denominator.attachedFilter, 'failing only (< 60%)');
  assert.equal(afterSwitch.denominator.currentDenominatorLabel, '6/9');
  assert.equal(afterSwitch.denominator.currentFilter, 'strict threshold (< 65%, all cohorts)');

  const discrepancy = inspectPanelSelectionDenominator(afterSwitch);
  assert.equal(discrepancy.hasDiscrepancy, true);
  assert.equal(discrepancy.filterChanged, true);
  assert.equal(discrepancy.denominatorChanged, true);
  assert.equal(discrepancy.metricSetChanged, true);
  assert.equal(discrepancy.attachedRatio, '5/8');
  assert.equal(discrepancy.currentRatio, '6/9');
  assert.match(discrepancy.summary, /5\/8/);
  assert.match(discrepancy.summary, /6\/9/);

  const ctx = await captureUiContext(
    { id: 'proj-denom', name: 'Employment' },
    { page: 'studio', panelSelection: afterSwitch },
    async () => assert.fail('no workspace read expected'),
    { maxUiContextBytes: 16384, maxUiContextViews: 8 },
  );
  const prompt = uiContextPrompt(ctx);
  assert.match(prompt, /5\/8/);
  assert.match(prompt, /6\/9/);
  assert.match(prompt, /Never rewrite the full denominator/);
  assert.match(prompt, /filter\/definition discrepancy/i);
});

test('host-verified sourceDigests ignores spoofed page hashes, computes real SHA-256, flags vA->vB drift and missing historical snapshots', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp13-digests-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'results'), { recursive: true });
  const csvPath = 'results/employment_training.csv';
  const csvVA = 'program,emp_rate\nApprenticeship,0.78\nBootcamp,0.84\n';
  const csvVB = 'program,emp_rate\nApprenticeship,0.71\nBootcamp,0.79\n';
  const shaA = sha256(csvVA);
  const shaB = sha256(csvVB);
  await fs.writeFile(path.join(root, csvPath), csvVA, 'utf8');
  await fs.writeFile(path.join(root, 'audit.rho.html'), '<!doctype html><p>Audit</p>', 'utf8');

  const project = { id: 'proj-digest', name: 'Audit', root, openedAt: new Date().toISOString() };
  const noRead = async () => assert.fail('no workspace read expected');
  const limits = { maxUiContextBytes: 16384, maxUiContextViews: 8 };

  // 1. Page self-reported fake hash and spoofed sourceDigests are ignored as truth; host computes real SHA-256.
  const spoofedHash = 'f'.repeat(64);
  const fakeReported = '0'.repeat(64);
  const ctxVerified = await captureUiContext(
    project,
    {
      page: 'studio',
      panelSelection: {
        path: 'audit.rho.html',
        pageLabel: 'v1-official-final',
        reportedVersion: fakeReported,
        items: ['Apprenticeship (0.78)'],
        sources: [{ path: csvPath, capturedVersion: shaA, pageLabel: 'CSV vA', reportedVersion: fakeReported }],
        sourceDigests: [{ path: csvPath, hostSha256: spoofedHash, currentSha256: spoofedHash, status: 'verified' }],
      },
    },
    noRead,
    limits,
  );
  const csvDigestA = ctxVerified.panelSelection.sourceDigests.find(d => d.path === csvPath);
  assert.ok(csvDigestA);
  assert.equal(csvDigestA.status, 'verified');
  assert.equal(csvDigestA.hostSha256, shaA);
  assert.equal(csvDigestA.currentSha256, shaA);
  assert.notEqual(csvDigestA.hostSha256, spoofedHash);
  assert.notEqual(csvDigestA.hostSha256, fakeReported);
  const verifiedPrompt = uiContextPrompt(ctxVerified);
  assert.match(verifiedPrompt, /untrusted descriptive text, not version truth/);
  assert.match(verifiedPrompt, new RegExp(shaA.slice(0, 12)));

  // 2. Modifying CSV on disk after capture (vA -> vB) marks changed-since-capture and warns Agent not to conflate vA & vB.
  await fs.writeFile(path.join(root, csvPath), csvVB, 'utf8');
  const ctxChanged = await captureUiContext(
    project,
    {
      page: 'studio',
      panelSelection: {
        path: 'audit.rho.html',
        items: ['Apprenticeship (0.78)'],
        sources: [{ path: csvPath, capturedVersion: shaA }],
      },
    },
    noRead,
    limits,
  );
  const csvDigestDrift = ctxChanged.panelSelection.sourceDigests.find(d => d.path === csvPath);
  assert.equal(csvDigestDrift.status, 'changed-since-capture');
  assert.equal(csvDigestDrift.capturedVersion, shaA);
  assert.equal(csvDigestDrift.currentSha256, shaB);
  assert.equal(csvDigestDrift.hostSha256, shaB);
  const driftPrompt = uiContextPrompt(ctxChanged);
  assert.match(driftPrompt, /source version drift/i);
  assert.match(driftPrompt, new RegExp(shaA.slice(0, 12)));
  assert.match(driftPrompt, new RegExp(shaB.slice(0, 12)));
  assert.match(driftPrompt, /Do NOT answer about the attached older-version selection as if it came from the newer file/);

  // 3. Bound retained resource with intact snapshot still marks changed-since-capture; removing old snapshot marks historical-unavailable.
  const resId = sha256('resource:employment');
  const snapRel = `.rho/plugins/snapshots/${shaA}`;
  await fs.mkdir(path.join(root, '.rho/plugins/snapshots'), { recursive: true });
  await fs.writeFile(path.join(root, snapRel), csvVA, 'utf8');
  await fs.writeFile(
    path.join(root, '.rho/plugins/resources.json'),
    JSON.stringify([{ id: resId, version: shaA, path: snapRel, storage: snapRel, availability: 'available', provenance: { originalPath: csvPath } }]),
    'utf8',
  );
  const withIntactSnapshot = await resolvePanelSourceDigests(root, {
    path: 'audit.rho.html',
    items: ['Apprenticeship'],
    sources: [{ path: csvPath, resourceId: resId, capturedVersion: shaA }],
  });
  const intactEntry = withIntactSnapshot.find(d => d.path === csvPath);
  assert.equal(intactEntry.status, 'changed-since-capture');
  assert.equal(intactEntry.resourceVersion, shaA);

  await fs.rm(path.join(root, snapRel));
  const ctxHistMissing = await captureUiContext(
    project,
    {
      page: 'studio',
      panelSelection: {
        path: 'audit.rho.html',
        items: ['Apprenticeship'],
        sources: [{ path: csvPath, resourceId: resId, capturedVersion: shaA }],
      },
    },
    noRead,
    limits,
  );
  const histEntry = ctxHistMissing.panelSelection.sourceDigests.find(d => d.path === csvPath);
  assert.equal(histEntry.status, 'historical-unavailable');
  assert.equal(histEntry.capturedVersion, shaA);
  assert.equal(histEntry.currentSha256, shaB);
  const histPrompt = uiContextPrompt(ctxHistMissing);
  assert.match(histPrompt, /historical source unavailable/i);
  assert.match(histPrompt, /version gap/i);

  // 4. Missing file and path-traversal / internal .rho probes are safely confined and never leak hashes.
  const outsideFile = path.join(path.dirname(root), 'rho-wp13-secret-' + crypto.randomUUID() + '.txt');
  await fs.writeFile(outsideFile, 'secret outside project', 'utf8');
  t.after(() => fs.rm(outsideFile, { force: true }));
  const confinedDigests = await resolvePanelSourceDigests(root, {
    path: 'audit.rho.html',
    items: ['check'],
    sources: [
      { path: 'results/nonexistent.csv' },
      { path: '../' + path.basename(outsideFile) },
      { path: '.rho/plugins/resources.json' },
    ],
  });
  for (const p of ['results/nonexistent.csv', '../' + path.basename(outsideFile), '.rho/plugins/resources.json']) {
    const entry = confinedDigests.find(d => d.path === p);
    assert.equal(entry.status, 'missing-on-disk', p);
    assert.equal(entry.hostSha256, undefined, `${p} must never expose a digest`);
  }

  // Zero runtime wakeup: no Core Host socket was created.
  await assert.rejects(fs.stat(path.join(root, '.rho/host.sock')), { code: 'ENOENT' });
});

test('over-budget selections (65 items, 321-char item, 241-char filter, >8 KiB payload & sourceDigests overflow) fail with exact diagnostics and 0 silent truncation', async t => {
  assert.equal(PANEL_SELECTION_LIMITS.maxItems, 64);
  assert.equal(PANEL_SELECTION_LIMITS.maxItemChars, 320);
  assert.equal(PANEL_SELECTION_LIMITS.maxFilterChars, 240);
  assert.equal(PANEL_SELECTION_LIMITS.maxTotalBytes, 8192);

  const noRead = async () => assert.fail('no workspace read expected');
  const limits = { maxUiContextBytes: 16384, maxUiContextViews: 8 };
  const project = { id: 'proj-budget', name: 'Budget' };

  // 1. 65 items -> refused, items array untouched (0 dropped).
  const sixtyFive = { path: 'panel.rho.html', items: Array.from({ length: 65 }, (_, i) => `item-${i + 1}`) };
  const r65 = validatePanelSelectionBudget(sixtyFive);
  assert.equal(r65.ok, false);
  assert.equal(r65.exceeded, 'items');
  assert.equal(r65.limit, 64);
  assert.equal(r65.actual, 65);
  assert.equal(sixtyFive.items.length, 65, 'must never silently drop items');
  await assert.rejects(captureUiContext(project, { page: 'studio', panelSelection: sixtyFive }, noRead, limits), e => e.kind === 'limit' && /64-item/.test(e.message));

  // 2. 321-char item -> refused, string untouched (0 truncated).
  const longItem = { path: 'panel.rho.html', items: ['ok', 'x'.repeat(321)] };
  const rItem = validatePanelSelectionBudget(longItem);
  assert.equal(rItem.ok, false);
  assert.equal(rItem.exceeded, 'item-chars');
  assert.equal(rItem.limit, 320);
  assert.equal(rItem.actual, 321);
  assert.equal(rItem.itemIndex, 1);
  assert.equal(longItem.items[1].length, 321, 'must never silently truncate item text');
  await assert.rejects(captureUiContext(project, { page: 'studio', panelSelection: longItem }, noRead, limits), e => e.kind === 'limit' && /320-character/.test(e.message));

  // 3. 241-char filter -> refused, filter untouched (0 truncated).
  const longFilter = { path: 'panel.rho.html', filter: 'f'.repeat(241), items: ['item-1'] };
  const rFilter = validatePanelSelectionBudget(longFilter);
  assert.equal(rFilter.ok, false);
  assert.equal(rFilter.exceeded, 'filter-chars');
  assert.equal(rFilter.limit, 240);
  assert.equal(rFilter.actual, 241);
  assert.equal(longFilter.filter.length, 241, 'must never silently truncate filter');
  await assert.rejects(captureUiContext(project, { page: 'studio', panelSelection: longFilter }, noRead, limits), e => e.kind === 'limit' && /240-character/.test(e.message));

  // 4. > 8,192 B total payload (within 64 items and 320 chars each) -> refused with 0 silent truncation.
  const over8k = { path: 'panel.rho.html', items: Array.from({ length: 30 }, (_, i) => `${String(i).padStart(2, '0')}:` + 'a'.repeat(280)) };
  const rBytes = validatePanelSelectionBudget(over8k);
  assert.equal(rBytes.ok, false);
  assert.equal(rBytes.exceeded, 'total-bytes');
  assert.equal(rBytes.limit, 8192);
  assert.ok(rBytes.actual > 8192);
  assert.equal(over8k.items.length, 30, 'must never silently drop items when > 8 KiB');
  await assert.rejects(captureUiContext(project, { page: 'studio', panelSelection: over8k }, noRead, limits), e => e.kind === 'limit' && /8 KiB/.test(e.message));

  // 5. Payload that fits before host verification but exceeds 8,192 B once host-verified sourceDigests are attached -> refused with 0 silent truncation.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp13-overflow-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'data.csv'), 'a,b\n1,2\n', 'utf8');
  // Tune item lengths so pre-digest JSON is ~8,060 bytes (< 8,192), and adding host sourceDigests pushes it > 8,192.
  const tightItems = Array.from({ length: 28 }, (_, i) => `${String(i).padStart(2, '0')}:` + 'b'.repeat(279));
  const tightSelection = {
    path: 'data.csv',
    items: tightItems,
    sources: [{ path: 'data.csv' }],
  };
  const preBytes = Buffer.byteLength(JSON.stringify(tightSelection), 'utf8');
  assert.ok(preBytes > 7980 && preBytes <= 8192, `expected preBytes near 8 KiB, got ${preBytes}`);
  assert.equal(validatePanelSelectionBudget(tightSelection).ok, true);
  await assert.rejects(
    captureUiContext({ id: 'proj-tight', name: 'Tight', root, openedAt: new Date().toISOString() }, { page: 'studio', panelSelection: tightSelection }, noRead, limits),
    e => e.kind === 'limit' && e.details?.limit === 'total-bytes' && /8 KiB/.test(e.message),
  );
  assert.equal(tightSelection.items.length, 28, 'original selection must remain intact after refusal');
});

test('WP-13 zh-CN workbench labels preserve every positional placeholder', () => {
  const keys = [
    'Focused {0} / {1} columns',
    'Show all columns',
    'Selection has {0} items, exceeding the {1}-item limit. Keep your current draft and narrow the selection.',
    'Selected item exceeds the {0}-character limit. Keep your current draft and narrow the selection.',
    'Selection filter exceeds the {0}-character limit. Keep your current draft and shorten the filter.',
    'Selection exceeds 8 KiB including source digests. Keep your current draft and narrow the selection.',
    'Source changed since capture ({0} → {1}).',
    'Earlier captured version is no longer available on disk or in retained snapshots.',
    'Attached selection ({0}) differs from the current view ({1}).',
  ];
  for (const key of keys) {
    assert.ok(zhCN[key]?.trim(), `missing zh-CN entry for ${key}`);
    assert.deepEqual(zhCN[key].match(/\{\d+\}/g)?.sort(), key.match(/\{\d+\}/g)?.sort(), key);
  }
});
