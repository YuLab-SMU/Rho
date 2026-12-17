import assert from 'node:assert/strict';
import test from 'node:test';
import { changedFields, literalAssignment } from '../dist/graph-findings.js';
import { observations } from '../dist/recorded-files.js';

test('compare distinct recorded versions by capture time and full original path', () => {
  const item = (id, version, observedAt, originalPath = 'results/week.json') => ({
    id, version, coverage: { observedAt }, availability: 'available',
    path: 'snapshots/' + id, provenance: { originalPath }
  });
  const first = item('a', 'old', '2026-01-02T00:01:00Z');
  const last = item('b', 'new', '2026-01-02T00:05:00Z');
  const groups = observations([
    last, item('c', 'new', '2026-01-02T00:02:00Z'), first,
    item('register', 'extra'), item('other', 'old', '2026-01-03T01:09:00Z', 'raw/week.json'),
    { ...item('lost', 'missing', '2026-03-01T00:00:00Z'), availability: 'missing' }
  ]);
  assert.deepEqual(groups.get('results/week.json'), [last, first]);
  assert.equal(groups.get('raw/week.json').length, 1);
});

test('a file comparison includes changed shared scalar fields, preserving zero and false', () => {
  const earlier = '{"n":31,"done":false,"only":1,"key":"01","nested":{"count":4}}';
  const later = '{"n":0,"done":true,"key":"01","extra":1,"nested":{"count":2}}';
  assert.deepEqual(changedFields(earlier, later), [
    { field: 'n', earlier: '31', later: '0' }, { field: 'done', earlier: 'false', later: 'true' }
  ]);
  assert.deepEqual(changedFields('{"id":990000000000000000}', '{"id":1}'), []);
  assert.deepEqual(changedFields('[1]', '[2]'), []);
  assert.throws(() => changedFields('{"n":', later));
});

test('only a simple literal assignment suggests a column check', () => {
  assert.deepEqual(literalAssignment('Every record shows source_type = revised-v2.'), {
    field: 'source_type', value: 'revised-v2'
  });
  for (const text of ['status != ready', 'status==ready', 'status>ready', 'status=f(x)', 'status=old/new', 'All records are ready.'])
    assert.equal(literalAssignment(text), null);
});
