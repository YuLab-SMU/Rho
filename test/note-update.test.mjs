import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeNoteUpdate, noteUpdateRows } from '../dist/note-update.js';

const table = rows => ({
  rows, columns: Object.keys(rows[0]).map(name => ({ name })), total: rows.length, offset: 0, more: false, entityKey: null,
});
const before = table([{ key: 'A', n: '24', mean: '24.125' }, { key: 'B', n: '23', mean: '60' }]);
const after = table([{ key: 'B', n: '26', mean: '59.961538' }, { key: 'A', n: '26', mean: '23.615385' }]);

test('proposals preserve Markdown and UTF-16 ranges, even for reordered rows and decimal padding', () => {
  const quote = '- 🌱 A 24 and 24.125, B 23 and 60.000. [source 24](reports/23.csv)';
  const text = '## 复核\n\n' + quote + '\n\n## Other\n\n24.125\n';
  const { key, changes, preview } = proposeNoteUpdate(text, quote, before, after);
  assert.equal(key, 'key');
  assert.deepEqual(changes.map(c => [c.row, c.column, text.slice(c.from, c.to), c.insert]), [
    ['A', 'n', '24', '26'], ['A', 'mean', '24.125', '23.615385'],
    ['B', 'n', '23', '26'], ['B', 'mean', '60.000', '59.961538'],
  ]);
  assert.equal(preview, '- 🌱 A 26 and 23.615385, B 26 and 59.961538. [source 24](reports/23.csv)');
});

test('only complete and unambiguous values can enter a finding', () => {
  const quote = 'Value 24.';
  const update = (l, r = after) => proposeNoteUpdate(quote, quote, l, r);
  for (const bad of [{ more: true }, { total: 8 }, { offset: 1 }, { entityKey: 'n' }, { columns: [] }]) {
    assert.throws(() => update({ ...before, ...bad }));
    assert.throws(() => update(before, { ...after, ...bad }));
  }
  const large = table(Array.from({ length: noteUpdateRows + 1 }, (_, i) => ({ key: String(i), n: i })));
  assert.throws(() => update(large, large), /complete tables/);
  assert.throws(() => update(before, table([after.rows[0], after.rows[0]])), /stable row key/);
  assert.throws(() => update(table([before.rows[0], { ...before.rows[1], n: '24.00' }])), /matched uniquely/);
  assert.throws(() => update(before, table([after.rows[0], { ...after.rows[1], n: null }])), /matched uniquely/);
  assert.throws(() => update(before, before), /stable row key/);
  assert.throws(() => proposeNoteUpdate(quote + quote, quote, before, after), /exact finding/);
  for (const unsafe of ['24 and 24.00', 'A24', '24%', '24/25', '24.5', '1,024', '24e3', '024', '2026-01-24', 'https://host/24', '\x6024\x60', '24 to 500']) {
    assert.throws(() => proposeNoteUpdate(unsafe, unsafe, before, after), /matched uniquely/);
  }
});

test('matching never conflates distinct large decimals or invents precision', () => {
  const left = table([{ id: 'A', n: '9007199254740992' }, { id: 'B', n: '9007199254740993' }]);
  const right = table([{ id: 'A', n: '9007199254740992' }, { id: 'B', n: '9007199254740994' }]);
  const quote = 'Value 9007199254740993.';
  assert.equal(proposeNoteUpdate(quote, quote, left, right).preview, 'Value 9007199254740994.');
});

test('an explicit comparison key resolves only key ambiguity and is revalidated on both snapshots', () => {
  const quote = 'May 24 and 24.125, August 23 and 60.';
  const withMonths = page => table(page.rows.map(r => ({ ...r, month: r.key === 'A' ? 'May' : 'Aug' })));
  const a = withMonths(before), b = withMonths(after);
  const review = (key, left = a, right = b) => proposeNoteUpdate(quote, quote, left, right, key);
  assert.throws(() => review(undefined), /stable row key/);
  assert.deepEqual(review('month').changes.map(m => m.row), ['May', 'May', 'Aug', 'Aug']);
  assert.deepEqual(review('key').changes.map(m => m.row), ['A', 'A', 'B', 'B']);
  for (const key of ['absent', 'n', '', 'mean']) assert.throws(() => review(key), /stable row key/);
  const declared = p => ({ ...p, entityKey: 'key' });
  assert.throws(() => review('month', declared(a), declared(b)), /stable row key/);
  for (const month of ['Aug', 'June', null, ' ']) {
    const invalid = table([b.rows[0], { ...b.rows[1], month }]);
    assert.throws(() => review('month', a, invalid), /stable row key/);
    assert.throws(() => review('month', invalid, a), /stable row key/);
  }
  assert.throws(() => review('key', a, { ...b, more: true }), /complete tables/);
  assert.throws(() => review('month', table([a.rows[0], { ...a.rows[1], n: '24' }])), /matched uniquely/);
});
