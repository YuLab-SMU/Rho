import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const distBase = process.env.RHO_TEST_DIST_DIR
  ? pathToFileURL(path.resolve(process.env.RHO_TEST_DIST_DIR) + path.sep)
  : new URL('../dist/', import.meta.url);

const {
  TABLE_PROFILE_LIMITS,
  computeTableTransitionSummary,
  profileTabularFile,
  tableDigest,
  verifiedKeySubset,
} = await import(new URL('graph/table-profile.js', distBase));

const {
  buildClaimTableTransitionsCold,
  readRetainedSnapshotBytesCold,
} = await import(new URL('graph/cold-records.js', distBase));

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function snapshotDirTree(root) {
  const entries = [];
  let totalBytes = 0;
  async function walk(dir, prefix) {
    const items = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const full = path.join(dir, item.name);
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      const st = await fs.lstat(full);
      if (st.isSymbolicLink()) {
        entries.push({ rel, kind: 'symlink', target: await fs.readlink(full) });
      } else if (st.isDirectory()) {
        entries.push({ rel, kind: 'dir' });
        await walk(full, rel);
      } else if (st.isFile()) {
        const bytes = await fs.readFile(full);
        totalBytes += bytes.byteLength;
        entries.push({ rel, kind: 'file', size: bytes.byteLength, mtimeMs: st.mtimeMs, sha256: sha256(bytes) });
      }
    }
  }
  await walk(root, '');
  return { entries, totalBytes };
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
    const age = 40 + (i % 45);
    lines.push(`${id},classical,0,0,0,${age}`);
  }
  return lines.join('\n') + '\n';
}

test('zero side-effects cold read on PDAC two-version project with NO [check] assertions', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp10-pdac-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const v1Text = buildPdacV1Csv();
  const v2Text = buildPdacV2Csv();
  const v1Sha = sha256(v1Text);
  const v2Sha = sha256(v2Text);
  const resId = sha256('pdac-resource-v1');

  await fs.mkdir(path.join(root, '.rho/plugins/snapshots'), { recursive: true });
  await fs.mkdir(path.join(root, 'results'), { recursive: true });
  await fs.writeFile(path.join(root, '.rho/plugins/snapshots', v1Sha), v1Text, 'utf8');
  await fs.writeFile(path.join(root, 'results/pdac_scores.csv'), v2Text, 'utf8');

  const before = await snapshotDirTree(root);

  // 1. Enriched cold table profiling on v2 file.
  const prof = await profileTabularFile(path.join(root, 'results/pdac_scores.csv'), 'results/pdac_scores.csv');
  assert.ok(prof);
  assert.equal(prof.rowCount, 48);
  assert.equal(prof.colCount, 6);
  assert.equal(prof.exact, true);
  assert.equal(prof.delimiter, ',');
  assert.equal(prof.keyColumn, 'sample_id');
  assert.equal(prof.distinctKeys, 48);
  assert.deepEqual(prof.candidateKeys, ['sample_id']);
  assert.equal(prof.columnStats?.exocrine_score?.zeroCount, 48);
  assert.equal(prof.columnStats?.exocrine_score?.posCount, 0);
  assert.equal(prof.columnStats?.neg_zero_col?.zeroCount, 48);
  assert.equal(prof.columnStats?.neg_zero_col?.negCount, 0);

  // 2. Two stale claims citing the same table — neither wrote ANY `[check]`!
  const claims = [
    {
      id: 'claim-pdac-unchecked-1',
      citedPaths: ['results/pdac_scores.csv'],
      checkedTargets: [],
      boundResources: {
        'results/pdac_scores.csv': { kept: { resource: { id: resId, version: v1Sha } }, sha256: v1Sha },
      },
    },
    {
      id: 'claim-pdac-unchecked-2',
      citedPaths: ['results/pdac_scores.csv'],
      trace: {
        files: [{
          path: 'results/pdac_scores.csv',
          kept: { resource: { id: resId, version: v1Sha } },
          boundSha256: v1Sha,
          currentSha256: v2Sha,
          later: 'written',
        }],
      },
    },
  ];

  const transitions = await buildClaimTableTransitionsCold({ projectRoot: root, claims });
  const after = await snapshotDirTree(root);

  // Strict zero side-effects invariant: 0 files created, 0 bytes modified anywhere in project or `.rho/`.
  assert.deepEqual(after, before);

  const list1 = transitions.get('claim-pdac-unchecked-1');
  const list2 = transitions.get('claim-pdac-unchecked-2');
  assert.equal(list1?.length, 1);
  assert.equal(list2?.length, 1);

  const tr = list1[0];
  assert.equal(tr.path, 'results/pdac_scores.csv');
  assert.equal(tr.status, 'computed');
  assert.equal(tr.exact, true);
  assert.equal(tr.boundSha256, v1Sha);
  assert.equal(tr.currentSha256, v2Sha);
  assert.equal(tr.keyBasis, 'inferred-unique');
  assert.equal(tr.keyColumn, 'sample_id');
  assert.equal(tr.rowsOld, 140);
  assert.equal(tr.rowsNew, 48);
  assert.equal(tr.retainedKeys, 48);
  assert.equal(tr.removedKeys, 92);
  assert.equal(tr.addedKeys, 0);
  assert.equal(tr.changedRows, 48);
  assert.deepEqual(tr.addedColumns, []);
  assert.deepEqual(tr.removedColumns, []);

  // Only `exocrine_score` should be highlighted — zero false alerts on `zero_baseline`, `-0.0`, or unchanged `age`.
  assert.equal(tr.columnChanges.length, 1);
  const exo = tr.columnChanges[0];
  assert.equal(exo.column, 'exocrine_score');
  assert.equal(exo.allNonZeroCollapsedToZero, true);
  assert.equal(exo.nonZeroToZero, 48);
  assert.equal(exo.pairedCount, 48);
  assert.equal(tr.columnChanges.some(c => c.column === 'zero_baseline'), false);
  assert.equal(tr.columnChanges.some(c => c.column === 'neg_zero_col'), false);
  assert.equal(tr.columnChanges.some(c => c.column === 'age'), false);

  assert.match(tr.summaryLine, /140 -> 48 rows/);
  assert.match(tr.summaryLine, /exocrine_score: 48\/48 paired values non-zero -> 0/);
  assert.doesNotMatch(tr.summaryLine, /hardcoded|washed out|bug|corrupted/i);

  // Deduplicated second claim gets matching objective summary without leaking mutable references.
  assert.deepEqual(list2[0], tr);
  assert.notEqual(list2[0], tr);
});

test('keyed claim with targeted row keys extracts exact oldValue -> newValue capsules and skips -0.0', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp10-keyed-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const v1Text = buildPdacV1Csv();
  const v2Text = buildPdacV2Csv();
  const v1Sha = sha256(v1Text);
  const resId = sha256('pdac-restored-id');

  await fs.mkdir(path.join(root, '.rho/plugins/restored', resId), { recursive: true });
  await fs.mkdir(path.join(root, 'results'), { recursive: true });
  await fs.writeFile(path.join(root, '.rho/plugins/restored', resId, v1Sha), v1Text, 'utf8');
  await fs.writeFile(path.join(root, 'results/pdac_scores.csv'), v2Text, 'utf8');

  const claims = [
    {
      id: 'claim-keyed',
      citedPaths: ['results/pdac_scores.csv'],
      checkedTargets: [
        { path: 'results/pdac_scores.csv', keyColumn: 'sample_id', keyValue: 'PDAC-003', fields: ['exocrine_score', 'neg_zero_col'] },
        { path: 'results/pdac_scores.csv', keyColumn: 'sample_id', keyValue: 'PDAC-100', fields: ['exocrine_score'] },
      ],
      staleFiles: [{
        path: 'results/pdac_scores.csv',
        reason: 'written',
        boundResourceUri: `rho://resources/${resId}/versions/${v1Sha}`,
      }],
    },
    {
      id: 'claim-untargeted-same-table',
      citedPaths: ['results/pdac_scores.csv'],
      staleFiles: [{
        path: 'results/pdac_scores.csv',
        reason: 'written',
        boundResourceUri: `rho://resources/${resId}/versions/${v1Sha}`,
      }],
    },
  ];

  const transitions = await buildClaimTableTransitionsCold({ projectRoot: root, claims });
  const keyedTr = transitions.get('claim-keyed')?.[0];
  assert.ok(keyedTr);
  assert.equal(keyedTr.status, 'computed');
  assert.deepEqual(keyedTr.targetedRowChanges, [
    { rowKey: 'PDAC-003', column: 'exocrine_score', oldValue: '1.4', newValue: '0', changeKind: 'non-zero-to-zero' },
    { rowKey: 'PDAC-100', column: 'exocrine_score', oldValue: '6.25', newValue: '', changeKind: 'removed-row' },
  ]);

  // Claim sharing the cached base diff without targets must NOT inherit targetedRowChanges.
  const plainTr = transitions.get('claim-untargeted-same-table')?.[0];
  assert.ok(plainTr);
  assert.equal(plainTr.targetedRowChanges, undefined);
});

test('evicted or missing historical snapshots report historical-snapshot-unavailable honestly', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp10-evicted-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const v2Text = 'sample_id,score\nS1,0\nS2,0\n';
  const missingSha = sha256('evicted-v1-snapshot');
  await fs.writeFile(path.join(root, 'scores.csv'), v2Text, 'utf8');

  const transitions = await buildClaimTableTransitionsCold({
    projectRoot: root,
    claims: [
      {
        id: 'claim-evicted',
        citedPaths: ['scores.csv'],
        boundResources: { 'scores.csv': { sha256: missingSha } },
      },
      {
        id: 'claim-mtime-only-stale',
        citedPaths: ['scores.csv'],
        trace: { files: [{ path: 'scores.csv', kept: null, boundSha256: null, currentSha256: sha256(v2Text), later: 'written' }] },
      },
    ],
  });

  const evicted = transitions.get('claim-evicted')?.[0];
  assert.ok(evicted);
  assert.equal(evicted.status, 'historical-snapshot-unavailable');
  assert.equal(evicted.historicalSnapshotUnavailable, true);
  assert.match(evicted.unavailableReason ?? '', /missing|evicted/i);
  assert.equal(evicted.exact, false);
  assert.notEqual(evicted.status, 'unchanged');

  const mtimeOnly = transitions.get('claim-mtime-only-stale')?.[0];
  assert.ok(mtimeOnly);
  assert.equal(mtimeOnly.status, 'historical-snapshot-unavailable');
  assert.equal(mtimeOnly.historicalSnapshotUnavailable, true);
});

test('readRetainedSnapshotBytesCold enforces .rho confinement, rejects symlinks/traversal, and resolves catalogs', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp10-security-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const payload = 'id,v\nA,1\n';
  const payloadSha = sha256(payload);
  const resId = sha256('catalog-res');
  await fs.mkdir(path.join(root, '.rho/plugins/restored', resId), { recursive: true });
  await fs.mkdir(path.join(root, '.rho/plugins/snapshots'), { recursive: true });
  await fs.writeFile(path.join(root, '.rho/plugins/restored', resId, payloadSha), payload, 'utf8');
  await fs.writeFile(path.join(root, '.rho/plugins/resources.json'), JSON.stringify([
    { id: resId, version: payloadSha, storage: `.rho/plugins/restored/${resId}/${payloadSha}` },
  ]), 'utf8');
  await fs.writeFile(path.join(root, 'outside.csv'), 'secret,1\n', 'utf8');

  // Resolves cleanly via bare sha256 (through resources.json / restored scan) & via URI.
  const bySha = await readRetainedSnapshotBytesCold(root, payloadSha);
  assert.equal(bySha.ok, true);
  assert.equal(Buffer.from(bySha.bytes).toString('utf8'), payload);
  assert.equal(bySha.truncated, false);
  assert.equal(bySha.resourceId, resId);

  const byUri = await readRetainedSnapshotBytesCold(root, `rho://resources/${resId}/versions/${payloadSha}`);
  assert.equal(byUri.ok, true);
  assert.equal(byUri.sha256, payloadSha);

  // Rejects escaping paths and paths outside `.rho/`.
  for (const bad of ['../outside.csv', '/etc/passwd', '.rho/plugins/../../outside.csv', 'outside.csv', { storage: 'outside.csv' }]) {
    const res = await readRetainedSnapshotBytesCold(root, bad);
    assert.deepEqual(res, { ok: false, reason: 'unsafe-path' });
  }

  // Rejects symlinks placed inside `.rho/plugins/snapshots/`.
  const symlinkSha = sha256('secret,1\n');
  await fs.symlink(path.join(root, 'outside.csv'), path.join(root, '.rho/plugins/snapshots', symlinkSha));
  const symRes = await readRetainedSnapshotBytesCold(root, symlinkSha);
  assert.deepEqual(symRes, { ok: false, reason: 'unsafe-path' });

  // Detects corrupted blob bytes whose digest disagrees with the requested sha256.
  const corruptSha = sha256('expected-bytes');
  await fs.writeFile(path.join(root, '.rho/plugins/snapshots', corruptSha), 'tampered-bytes', 'utf8');
  const corruptRes = await readRetainedSnapshotBytesCold(root, corruptSha);
  assert.deepEqual(corruptRes, { ok: false, reason: 'unreadable' });

  // Respects `allowTruncatedPrefix: false` with `exceeds-budget`.
  const overRes = await readRetainedSnapshotBytesCold(root, payloadSha, { maxBytes: 4, allowTruncatedPrefix: false });
  assert.deepEqual(overRes, { ok: false, reason: 'exceeds-budget' });
});

test('unchanged files, all-zero baselines, sign flips, missingness, TSV, and unsupported formats', () => {
  const baseline = 'id,zero_col,neg_zero,beta,marker\nS1,0,-0.0,2.5,10\nS2,0,-0.0,1.5,20\n';

  // Exact unchanged file -> status: 'unchanged'.
  const unchanged = computeTableTransitionSummary(baseline, baseline, { path: 'table.csv' });
  assert.equal(unchanged.status, 'unchanged');
  assert.equal(unchanged.exact, true);
  assert.deepEqual(unchanged.columnChanges, []);

  // Only `-0.0` -> `0` formatting difference -> 0 column highlights, 0 false alerts.
  const onlyNegZero = 'id,zero_col,neg_zero,beta,marker\nS1,0,0,2.5,10\nS2,0,0,1.5,20\n';
  const negZeroDiff = computeTableTransitionSummary(baseline, onlyNegZero, { path: 'table.csv' });
  assert.equal(negZeroDiff.status, 'computed');
  assert.equal(negZeroDiff.changedRows, 0);
  assert.deepEqual(negZeroDiff.columnChanges, []);
  assert.match(negZeroDiff.summaryLine, /No semantic value changes/);

  // Sign flip + valid->missing + valid->non-finite + schema column add/remove in TSV.
  const oldTsv = 'id\tbeta\tmarker\tremoved_col\nS1\t2.5\t10\t1\nS2\t1.5\t20\t2\n';
  const newTsv = 'id\tbeta\tmarker\tadded_col\nS1\t-2.5\tNA\t9\nS2\t-1.5\tNaN\t8\n';
  const tsvDiff = computeTableTransitionSummary(oldTsv, newTsv, { path: 'metrics.tsv' });
  assert.equal(tsvDiff.status, 'computed');
  assert.deepEqual(tsvDiff.addedColumns, ['added_col']);
  assert.deepEqual(tsvDiff.removedColumns, ['removed_col']);
  const betaHl = tsvDiff.columnChanges.find(c => c.column === 'beta');
  const markerHl = tsvDiff.columnChanges.find(c => c.column === 'marker');
  assert.equal(betaHl?.strictSignFlip, 2);
  assert.equal(markerHl?.validToMissing, 1);
  assert.equal(markerHl?.validToNonFinite, 1);
  assert.match(tsvDiff.summaryLine, /\+1 col \(added_col\)/);
  assert.match(tsvDiff.summaryLine, /-1 col \(removed_col\)/);

  // Unsupported format.
  const unsup = computeTableTransitionSummary('a,b\n1,2\n', 'a,b\n1,3\n', { path: 'workbook.xlsx' });
  assert.equal(unsup.status, 'unsupported-format');
  assert.equal(unsup.exact, false);
});

test('over-4 MiB tables truncate cleanly with exact:false, unkeyed-distribution, and zero side-effects', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp10-4mb-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  // Build > 4 MiB CSVs (~4.6 MiB each) to verify the real default 4 MiB cold budget.
  const pad = 'x'.repeat(95);
  const v1Lines = ['sample_id,exocrine_score,zero_baseline,payload'];
  const v2Lines = ['sample_id,exocrine_score,zero_baseline,payload'];
  for (let i = 1; i <= 44_000; i++) {
    const id = `S-${String(i).padStart(6, '0')}`;
    v1Lines.push(`${id},${(1 + (i % 9) * 0.5).toFixed(1)},0,${pad}`);
    v2Lines.push(`${id},0,0,${pad}`);
  }
  const v1Text = v1Lines.join('\n') + '\n';
  const v2Text = v2Lines.join('\n') + '\n';
  assert.ok(Buffer.byteLength(v1Text) > TABLE_PROFILE_LIMITS.maxCsvScanBytes);
  assert.ok(Buffer.byteLength(v2Text) > TABLE_PROFILE_LIMITS.maxCsvScanBytes);

  const v1Sha = sha256(v1Text);
  await fs.mkdir(path.join(root, '.rho/plugins/snapshots'), { recursive: true });
  await fs.writeFile(path.join(root, '.rho/plugins/snapshots', v1Sha), v1Text, 'utf8');
  await fs.writeFile(path.join(root, 'huge.csv'), v2Text, 'utf8');

  const before = await snapshotDirTree(root);

  const prof = await profileTabularFile(path.join(root, 'huge.csv'), 'huge.csv');
  assert.ok(prof);
  assert.equal(prof.exact, false);
  assert.equal(prof.truncatedReason, 'bytes');
  assert.deepEqual(prof.candidateKeys, []);
  assert.equal(prof.columnStats?.exocrine_score?.exact, false);

  const snap = await readRetainedSnapshotBytesCold(root, v1Sha);
  assert.equal(snap.ok, true);
  assert.equal(snap.truncated, true);
  assert.equal(snap.bytes.byteLength, TABLE_PROFILE_LIMITS.maxCsvScanBytes);
  assert.ok(snap.byteLength > TABLE_PROFILE_LIMITS.maxCsvScanBytes);

  const transitions = await buildClaimTableTransitionsCold({
    projectRoot: root,
    claims: [{
      id: 'claim-huge',
      citedPaths: ['huge.csv'],
      boundResources: { 'huge.csv': { sha256: v1Sha } },
    }],
  });

  const after = await snapshotDirTree(root);
  assert.deepEqual(after, before);

  const tr = transitions.get('claim-huge')?.[0];
  assert.ok(tr);
  assert.equal(tr.status, 'computed');
  assert.equal(tr.exact, false);
  assert.equal(tr.oldTruncated, true);
  assert.equal(tr.newTruncated, true);
  assert.equal(tr.oldTruncatedReason, 'bytes');
  assert.equal(tr.newTruncatedReason, 'bytes');
  assert.equal(tr.keyBasis, 'unkeyed-distribution');
  assert.equal(tr.keyFallbackReason, 'truncated');
  assert.equal(tr.retainedKeys, null);
  assert.equal(tr.columnChanges.some(c => c.column === 'exocrine_score' && c.allNonZeroCollapsedToZero), true);
  assert.equal(tr.columnChanges.some(c => c.column === 'zero_baseline'), false);
});

test('column highlights and targeted row changes enforce bounded caps and priority ordering', () => {
  const cols = ['id', ...Array.from({ length: 18 }, (_, i) => `c${i + 1}`), 'collapse_col', 'flip_col'];
  const oldRows = [cols.join(',')];
  const newRows = [cols.join(',')];
  for (let r = 1; r <= 30; r++) {
    const oldCells = [`R${r}`, ...Array.from({ length: 18 }, (_, i) => String(r + i)), '5.5', '3.0'];
    const newCells = [`R${r}`, ...Array.from({ length: 18 }, (_, i) => String(r + i + 10)), '0', '-3.0'];
    oldRows.push(oldCells.join(','));
    newRows.push(newCells.join(','));
  }

  const tr = computeTableTransitionSummary(oldRows.join('\n') + '\n', newRows.join('\n') + '\n', {
    path: 'wide.csv',
    targets: [{
      keyColumn: 'id',
      rowKeys: Array.from({ length: 25 }, (_, i) => `R${i + 1}`),
      columns: ['collapse_col', 'flip_col'],
    }],
  });

  assert.equal(tr.status, 'computed');
  assert.equal(tr.columnChanges.length, TABLE_PROFILE_LIMITS.maxColumnHighlights);
  assert.equal(tr.columnChangesTruncated, true);
  assert.equal(tr.columnChanges[0].column, 'collapse_col');
  assert.equal(tr.columnChanges[1].column, 'flip_col');
  assert.equal(tr.targetedRowChanges?.length, TABLE_PROFILE_LIMITS.maxTargetedRowChanges);
  assert.equal(tr.targetedRowChangesTruncated, true);
});

test('deduplicates current reads across claims, reports current-unavailable, respects includeUnchanged, and preserves tableDigest/verifiedKeySubset', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp10-cache-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const v1 = 'USUBJID,score\nSUBJ-1,10\nSUBJ-2,20\nSUBJ-3,30\n';
  const v2 = 'USUBJID,score\nSUBJ-1,0\nSUBJ-2,0\n';
  const v1Sha = sha256(v1);
  const v2Sha = sha256(v2);

  await fs.mkdir(path.join(root, '.rho/plugins/snapshots'), { recursive: true });
  await fs.writeFile(path.join(root, '.rho/plugins/snapshots', v1Sha), v1, 'utf8');
  await fs.writeFile(path.join(root, 'parent.csv'), v1, 'utf8');
  await fs.writeFile(path.join(root, 'subset.csv'), v2, 'utf8');

  // Backward-compatible `tableDigest` + `verifiedKeySubset` on upgraded `profileTabularFile`.
  const parentProf = await profileTabularFile(path.join(root, 'parent.csv'), 'parent.csv');
  const subsetProf = await profileTabularFile(path.join(root, 'subset.csv'), 'subset.csv');
  assert.equal(tableDigest(parentProf), v1Sha);
  assert.equal(tableDigest(subsetProf), v2Sha);
  assert.equal(verifiedKeySubset(subsetProf, parentProf), true);

  let resolveCalls = 0;
  const resolveCurrentPath = async (rel) => {
    resolveCalls++;
    return rel === 'subset.csv' || rel === 'parent.csv' ? path.join(root, rel) : null;
  };

  // 4 stale claims on `subset.csv`, 1 unchanged claim on `parent.csv`, 1 missing current file `gone.csv`.
  const claims = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `stale-${i}`,
      citedPaths: ['subset.csv'],
      boundResources: { 'subset.csv': { sha256: v1Sha } },
    })),
    {
      id: 'clean-parent',
      citedPaths: ['parent.csv'],
      boundResources: { 'parent.csv': { sha256: v1Sha } },
    },
    {
      id: 'missing-current',
      citedPaths: ['gone.csv'],
      boundResources: { 'gone.csv': { sha256: v1Sha } },
    },
  ];

  const outDefault = await buildClaimTableTransitionsCold({ projectRoot: root, claims, resolveCurrentPath });
  // Only 3 distinct paths resolved (`subset.csv`, `parent.csv`, `gone.csv`) despite 6 claims!
  assert.equal(resolveCalls, 3);
  assert.equal(outDefault.has('clean-parent'), false);
  assert.equal(outDefault.get('missing-current')?.[0]?.status, 'current-unavailable');
  for (let i = 0; i < 4; i++) {
    const s = outDefault.get(`stale-${i}`)?.[0];
    assert.equal(s?.status, 'computed');
    assert.equal(s?.rowsOld, 3);
    assert.equal(s?.rowsNew, 2);
  }

  const outWithUnchanged = await buildClaimTableTransitionsCold({
    projectRoot: root,
    claims: [claims[4]],
    includeUnchanged: true,
  });
  assert.equal(outWithUnchanged.get('clean-parent')?.[0]?.status, 'unchanged');
});

