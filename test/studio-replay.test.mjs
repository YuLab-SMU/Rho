import test from 'node:test';
import assert from 'node:assert/strict';
import { replayParts } from '../dist/studio-replay.js';
import { conversationMarks } from '../dist/timeline-events.js';

const graph = { nodes: [], events: [] };
const messages = [{ key: 'request', at: 1 }, { key: 'check', at: 20 }];
const mark = (id, at, lane = 'here') => ({
  key: 'kernel.events:' + id, at, end: at + 5, lane, who: 'conversation',
  source: 'kernel.events', label: 'Notebook', outcome: 'done',
});
const cell = (id, number, end) => ({
  cellId: id, number, purpose: 'Step ' + number, code: 'run(' + number + ')',
  endedAt: new Date(end).toISOString(), state: 'done', outputs: [{ kind: 'text', text: 'result ' + number }],
});

test('the same Notebook appears under each update, with only its own cells and the previous visit', () => {
  const marks = conversationMarks([mark('a', 6), mark('other', 7, 'elsewhere'), mark('b', 21), mark('c', 27)], 'here', 1);
  const cells = [cell('other', 99, 12), cell('b', 2, 26), cell('a', 1, 11), cell('c', 3, 32)];
  const parts = at => replayParts(messages, graph, [], marks, cells, at);
  const [before, during] = parts(23);
  assert.deepEqual(before.uses.map(u => u.number), [1]);
  assert.equal(during.previousCell, before.uses[0]);
  assert.equal(during.previousCell.output, 'result 1');
  assert.deepEqual(during.uses.map(u => u.number), [2]);
  assert.equal(during.uses[0].status, 'running');
  assert.equal(during.uses[0].code, 'run(2)');
  assert.equal(during.uses[0].output, undefined);
  assert.equal(parts(26)[1].uses[0].output, 'result 2');
  assert.deepEqual(parts(null)[1].uses.map(u => u.number), [2, 3]);
});

test('a plugin cell is counted once, missing receipts cannot borrow code from another cell', () => {
  const kernel = { id: 'run', kind: 'run', operation: 'kernel.run', at: 5, title: 'Notebook' };
  const runs = { nodes: [kernel], events: [] };
  const [first] = replayParts(messages, runs, [], [mark('a', 6)], [cell('b', 2, 11)], 15);
  assert.equal(first.uses.length, 1);
  assert.equal(first.uses[0].code, undefined);
  assert.equal(first.uses[0].output, undefined);
  const [fallback] = replayParts(messages, runs, [], [], [], 15);
  assert.equal(fallback.uses[0].kind, 'cell');
  assert.equal(fallback.uses[0].key, 'run');
});

test('revisiting a path keeps its earlier capture in place and never borrows a later revision', () => {
  const path = 'figure.py';
  const file = { path, first: 5, versions: [{ at: 10 }, { at: 30 }] };
  const changes = { nodes: [{ id: 'a', path }], events: [6, 22, 28].map(at => ({ node: 'a', action: 'edit', at })) };
  const parts = at => replayParts(messages, changes, [file], [], [], at);
  assert.equal(parts(7)[0].files[0].version, undefined);
  assert.equal(parts(25)[1].files[0].version.at, 10);
  assert.deepEqual(parts(null).map(p => p.files.map(f => [f.at, f.version.at])), [[[5, 10]], [[22, 30]]]);
});
