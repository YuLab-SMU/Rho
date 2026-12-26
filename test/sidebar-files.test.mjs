import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterSidebarFiles,
  groupSidebarFilesByFolder,
  planSidebarFiles,
  sidebarFileLimits,
} from '../dist/sidebar-files.js';

const order = ['data', 'code', 'workflows', 'results', 'reports', 'notes', 'references', 'environment'];

test('planSidebarFiles hides zero-count groups and flattens a single tiny group', () => {
  const plan = planSidebarFiles(order, { data: 0, code: 0, results: 0, notes: 1 });
  assert.deepEqual(plan.visibleGroups, ['notes']);
  assert.equal(plan.totalGrouped, 1);
  assert.equal(plan.flattenSingleGroup, 'notes');
  assert.equal(plan.autoExpandGroups, false);
});

test('planSidebarFiles auto-expands small multi-group projects up to tinyTotal', () => {
  const plan = planSidebarFiles(order, { data: 2, code: 3, results: 0, notes: 1 });
  assert.deepEqual(plan.visibleGroups, ['data', 'code', 'notes']);
  assert.equal(plan.totalGrouped, 6);
  assert.equal(plan.flattenSingleGroup, null);
  assert.equal(plan.autoExpandGroups, true);
});

test('planSidebarFiles keeps medium and large projects collapsed per group and hides empty groups', () => {
  const plan = planSidebarFiles(order, { data: 128, code: 64, results: 240, notes: 0 });
  assert.deepEqual(plan.visibleGroups, ['data', 'code', 'results']);
  assert.equal(plan.totalGrouped, 432);
  assert.equal(plan.flattenSingleGroup, null);
  assert.equal(plan.autoExpandGroups, false);
});

test('planSidebarFiles never auto-expands or flattens partial walks and preserves an explicitly active empty group', () => {
  const partialPlan = planSidebarFiles(order, { data: 3 }, { partial: true });
  assert.equal(partialPlan.flattenSingleGroup, null);
  assert.equal(partialPlan.autoExpandGroups, false);

  const activeEmpty = planSidebarFiles(order, { data: 0, notes: 1 }, { activeKind: 'data' });
  assert.deepEqual(activeEmpty.visibleGroups, ['data', 'notes']);
  assert.equal(activeEmpty.flattenSingleGroup, null);
});

test('groupSidebarFilesByFolder and filterSidebarFiles handle huge multi-folder collections cleanly', () => {
  const items = Array.from({ length: sidebarFileLimits.largeGroup + 20 }, (_, i) => ({
    key: `file:f${i}`,
    name: i % 2 === 0 ? `sample_${i}.csv` : `qc_${i}.tsv`,
    path: `${i < 16 ? 'raw' : 'processed'}/${i % 2 === 0 ? `sample_${i}.csv` : `qc_${i}.tsv`}`,
    folder: i < 16 ? 'raw' : 'processed',
  }));
  const buckets = groupSidebarFilesByFolder(items);
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].folder, 'raw');
  assert.equal(buckets[0].items.length, 16);
  assert.equal(buckets[1].folder, 'processed');
  assert.equal(buckets[1].items.length, 16);

  assert.equal(filterSidebarFiles(items, 'processed').length, 16);
  assert.equal(filterSidebarFiles(items, 'sample_10').length, 1);
  assert.equal(filterSidebarFiles(items, '').length, items.length);
});
