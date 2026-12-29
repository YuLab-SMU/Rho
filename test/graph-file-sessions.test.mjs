import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adjacentToolCalls, fileSessions, groupMarkers, sessionTimeline } from '../dist/graph/file-sessions.js';

function sample() {
  const nodes = new Map();
  function ask(id, conversationId) {
    nodes.set(id, { id, conversationId, level: 'ask', said: 'Same title', agent: 'Codex', running: id === 'follow' });
  }
  function step(id, turn, outcome, tool = 'mcp.test.view') {
    nodes.set(id, { id, level: 'step', turn, conversationId: nodes.get(turn).conversationId, record: { tool }, outcome,
      failed: Number(outcome !== 'returned') });
  }
  ask('produce', 'a');
  ask('check', 'b');
  step('s1', 'check', 'rejected');
  step('s2', 'produce', 'returned');
  step('s3', 'check', 'unknown', 'mcp.test.open');
  step('s4', 'check', 'returned');
  ask('follow', 'b');
  step('s5', 'follow', 'returned');
  ask('other', 'c');
  step('s6', 'other', 'failed');
  const mention = { work: 's4', path: 'b/data.csv', verb: 'named', at: 3, basis: 'named', makes: false };
  const touches = [
    { ...mention, work: 's2', path: 'a/data.csv' },
    { ...mention, work: 'produce', at: 1, verb: 'changed', basis: 'observed', makes: true },
    mention, { ...mention }, { ...mention, work: 's5', at: 4 },
    { ...mention, work: 'missing', path: 'private.csv' },
  ];
  return { nodes, touches };
}

test('keep read-only sessions, group follow-ups by identity and retain distinct simultaneous receipts', () => {
  const layers = sample();
  const [shared, other, extra] = fileSessions(layers);
  assert.equal(extra, undefined);
  assert.equal(shared.path, 'b/data.csv');
  assert.deepEqual(shared.sessions.map(s => s.id), ['a', 'b']);
  assert.equal(shared.sessions[1].running, true);
  assert.deepEqual(shared.events.map(e => e.touch.verb), ['changed', 'named', 'named', 'named']);
  assert.equal(new Set(shared.events.map(e => e.key)).size, 4);
  assert.equal(other.path, 'a/data.csv');
  assert.equal(other.sessions.length, 1);
  const keys = shared.events.map(e => e.key);
  layers.touches.unshift({ ...layers.touches[2], work: 's2', at: 0 });
  assert.deepEqual(fileSessions(layers)[0].events.slice(1).map(e => e.key), keys);
});

test('unattributed failures are session context, never file events or issues of an unrelated session', () => {
  const layers = sample();
  const [shared, other] = fileSessions(layers);
  assert.deepEqual(shared.sessions.flatMap(s => s.issues.map(i => i.outcome)), ['rejected', 'unknown']);
  assert.deepEqual(shared.events.map(e => e.node.id), ['produce', 's4', 's4', 's5']);
  assert.deepEqual(other.sessions[0].issues, []);
  assert.deepEqual(fileSessions({ ...layers, touches: [] }), []);
});

test('step links stay within the same session, turn and tool, even with interleaved calls', () => {
  const layers = sample();
  const step = id => layers.nodes.get(id);
  assert.equal(adjacentToolCalls(layers, step('s1')).next, step('s4'));
  assert.equal(adjacentToolCalls(layers, step('s4')).previous, step('s1'));
  assert.equal(adjacentToolCalls(layers, step('s4')).next, undefined);
  assert.equal(adjacentToolCalls(layers, step('s5')).previous, undefined);
  assert.equal(adjacentToolCalls(layers, step('s3')).next, undefined);
  assert.deepEqual(adjacentToolCalls(layers, step('follow')), {});
});

test('five overlapping sessions share a time scale without merging observations or bridging a follow-up', () => {
  const nodes = new Map(), touches = [];
  function add(turn, conversationId, start, end, at, path = 'shared.md') {
    const ask = { level: 'ask', id: 'a:' + turn, turn, conversationId, start, end, title: 'Same title' };
    nodes.set(ask.id, ask);
    const id = 's:' + turn;
    nodes.set(id, { level: 'step', id, turn, conversationId, start: at, end: at + 1, outcome: 'returned' });
    touches.push({ path, work: id, verb: 'named', basis: 'named', at });
    if (start < 10) touches.push({ path: '.internal', work: ask.id, basis: 'observed', at: 12, verb: 'changed' });
  }
  for (let i = 0; i < 5; i++) add(String(i), 'c' + i, i + 1, 20, 15 - i);
  add('unlinked', 'c0', 21, 23, 22, 'different.md');
  add('again', 'c0', 24, 30, 28);
  const files = fileSessions({ nodes, touches });
  assert.equal(files[0].path, 'shared.md');
  assert.equal(files.find(f => f.path === '.internal').events.length, 5);
  const { rows, start, end } = sessionTimeline(files[0]);
  assert.deepEqual([start, end], [1, 30]);
  assert.deepEqual(rows.map(r => r.session.id), ['c0', 'c1', 'c2', 'c3', 'c4']);
  assert.deepEqual(rows[0].turns.map(t => [t.start, t.end]), [[1, 20], [24, 30]]);
  assert.deepEqual(rows[0].records.map(e => e.at), [16, 29]);
  assert.equal(files[0].events[0].session.id, 'c4');
});

test('a failed command is placed when its result was recorded, retaining the mention and selection key', () => {
  const layers = sample();
  const node = layers.nodes.get('s4');
  Object.assign(node, { running: true, end: 10, outcome: 'requested' });
  const before = fileSessions(layers)[0].events.filter(e => e.node === node);
  assert.deepEqual(before.map(e => e.at), [3, 3]);
  Object.assign(node, { running: false, failed: 1, outcome: 'failed' });
  const after = fileSessions(layers)[0].events.slice(-2);
  assert.deepEqual(after.map(e => e.key), before.map(e => e.key));
  assert.deepEqual(after.map(e => e.at), [10, 10]);
  assert.deepEqual(after.map(e => [e.touch.at, e.touch.verb, e.node.outcome]), [[3, 'named', 'failed'], [3, 'named', 'failed']]);
});

test('nearby marks keep their individual identities and do not move the next marker', () => {
  const records = [0, 0, 5, 8, 11, 20].map((at, key) => ({ at, key }));
  assert.deepEqual(groupMarkers(records, 8).map(g => g.map(r => r.key)), [[0, 1, 2], [3, 4], [5]]);
  assert.deepEqual(groupMarkers(records, 3).flat(), records);
});
