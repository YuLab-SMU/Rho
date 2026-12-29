import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adjacentToolCalls, fileSessions } from '../dist/graph/file-sessions.js';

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
