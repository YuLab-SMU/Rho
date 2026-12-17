import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationTree, conversationAncestors } from '../web/conversation-tree.ts';

const row = (id, parentId = null, when = '2026-12-16T09:00:00Z', createdAt = when) => ({ id, parentId, when, createdAt, title: 'Same title' });
const flatten = roots => roots.flatMap(n => [n.item.id, ...flatten(n.children)]);

test('navigation retains child and grandchild ancestry without grouping identical titles', () => {
  const entries = [row('grandchild', 'child'), row('separate'), row('child', 'root'), row('root')];
  const roots = conversationTree(entries), root = roots.find(n => n.item.id === 'root');
  assert.equal(roots.length, 2);
  assert.equal(root.children[0].item.id, 'child');
  assert.equal(root.children[0].children[0].item.id, 'grandchild');
  assert.equal(root.size, 3);
  assert.deepEqual([...conversationAncestors(entries, ['grandchild'])], ['child', 'root']);
  assert.deepEqual(new Set(flatten(roots)), new Set(entries.map(n => n.id)));
});

test('recent descendant activity raises its whole group, while sibling creation order stays stable', () => {
  const roots = conversationTree([row('old'), row('newer-root', null, '2026-12-17T08:00:00Z'),
    row('second', 'old', '2026-12-17T10:00:00Z', '2026-12-16T11:00:00Z'),
    row('first', 'old', '2026-12-16T12:00:00Z', '2026-12-16T10:00:00Z')]);
  assert.equal(roots[0].item.id, 'old');
  assert.deepEqual(roots[0].children.map(n => n.item.id), ['first', 'second']);
});

test('missing parents and cyclic imported records remain visible and terminate', () => {
  const entries = [row('orphan', 'missing'), row('a', 'b'), row('b', 'a'), row('self', 'self')];
  const roots = conversationTree(entries);
  assert.equal(roots.length, entries.length);
  assert.ok(roots.every(n => n.parentUnavailable));
  assert.deepEqual(new Set(flatten(roots)), new Set(entries.map(n => n.id)));
  assert.equal(conversationAncestors(entries, ['a', 'self', 'orphan']).size, 1);
});

test('all 32 branch levels remain attached and reveal the full ancestor path', () => {
  const entries = Array.from({length: 33}, (_, i) => row('c' + i, i ? 'c' + (i - 1) : null));
  const roots = conversationTree(entries.reverse());
  assert.equal(roots.length, 1);
  assert.equal(roots[0].size, 33);
  assert.equal(flatten(roots).length, 33);
  assert.equal(conversationAncestors(entries, ['c32']).size, 32);
});
