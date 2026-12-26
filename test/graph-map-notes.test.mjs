import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkGraph, foldVersions } from '../dist/work-graph.js';
import { buildWorkLayers } from '../dist/work-layers.js';
import { layoutLayers } from '../dist/layers-layout.js';
import { changeMapNote, mapNoteLimits, noteProblem, noteProposals, noteQuestion, noteScope, readMapNotes } from '../dist/graph/map-notes.js';

const at = '2026-12-26T10:00:00Z';
const message = (id, text, answer) => ({
  agent: 'Example', conversationId: id, conversationTitle: 'Hourly trips',
  turn: { id: 'turn', state: 'completed', sentAt: at, startedAt: at, endedAt: at, text,
    steps: [{ kind: 'text', at, text: answer }], model: 'test', omitted: 0 },
});
function record() {
  const project = { root: '/Bikes' };
  const turns = [message('hourly', 'When are bikes needed?', 'Weekdays peak twice.'), message('stations', 'What about stations?', 'Still open.')];
  const graph = foldVersions(buildWorkGraph({ turns, files: [], project, kindOf: () => null, now: Date.parse(at) }));
  const layers = buildWorkLayers({ graph, turns, project, meanings: [], now: Date.parse(at) });
  const node = layers.nodes.get('l:hourly'), scope = noteScope(layers, node);
  const source = [...scope.ids].find(id => id.startsWith('s:'));
  const question = noteQuestion(node.id, scope.version);
  const answer = '## 工作日出现两个高峰\n\n早晚通勤都需要车辆。\n\n> 各车站是否一致？\n\nSources: `' + source + '`';
  const draft = message('other', question, answer);
  const proposal = t => noteProposals([t]).get(node.id);
  return { layers, node, scope, source, draft, proposal };
}

test('a note belongs to its requested branch and reply, separate from claims and recorded actions', () => {
  const { layers, node, scope, draft, proposal, source } = record();
  const before = structuredClone(layers);
  assert.ok(!draft.turn.text.includes('Weekdays peak twice.'));
  const { note } = proposal(draft);
  assert.equal(noteProblem(note, scope), '');
  assert.equal(note.conversation, 'other');
  assert.equal(note.title, '工作日出现两个高峰');
  assert.deepEqual(note.sources, [source]);
  const file = changeMapNote(null, node.id, note);
  assert.deepEqual(readMapNotes(file), [note]);
  const next = { ...note, title: '通勤时间' };
  assert.deepEqual(readMapNotes(changeMapNote(file, node.id, next)), [next]);
  assert.throws(() => changeMapNote(file, source, next));
  assert.deepEqual(readMapNotes(changeMapNote(file, node.id, null)), []);
  assert.deepEqual(layers, before);
  layers.nodes.get('a:stations/turn').title = 'Elsewhere';
  assert.equal(noteProblem(note, noteScope(layers, node)), '');
  layers.nodes.get(source).record.text = 'An amended result';
  assert.match(noteProblem(note, noteScope(layers, node)), /changed/);
});

test('unrelated conversations, partial output, invalid citations and malformed files cannot become current notes', () => {
  const { scope, draft, proposal, node, layers } = record();
  assert.equal(proposal({ ...draft, external: true }), undefined);
  assert.equal(proposal({ ...draft, turn: { ...draft.turn, text: 'Ordinary request' } }), undefined);
  for (const state of ['running', 'failed', 'stopped', 'unknown']) assert.ok(proposal({ ...draft, turn: { ...draft.turn, state } }).problem);
  const { note } = proposal(draft);
  assert.match(noteProblem({ ...note, sources: ['a:stations/turn'] }, scope), /outside/);
  assert.match(noteProblem({ ...note, sources: ['s:made-up'] }, scope), /outside/);
  draft.turn.steps[0].cut = true;
  assert.ok(proposal(draft).problem);
  draft.turn.steps[0] = { kind: 'text', text: 'Missing evidence' };
  assert.ok(proposal(draft).problem);
  for (const text of ['', 'invalid', '{}', 'null', '{"format":1,"notes":[]}', '{"format":2,"notes":[]}', ' '.repeat(mapNoteLimits.chars + 1)]) {
    assert.throws(() => changeMapNote(text, node.id, note));
  }
  assert.equal(noteScope(layers, { ...node, running: true }), null);
  assert.equal(noteScope(layers, { ...node, title: 'x'.repeat(mapNoteLimits.chars) }), null);
});

test('turning notes off restores the raw map and adding notes leaves edge endpoints attached to work', () => {
  const { layers, node, scope } = record();
  for (const open of [new Set(), scope.ids]) {
    const raw = layoutLayers(layers, open);
    const decorated = layoutLayers(layers, open, { annotated: scope.ids });
    assert.deepEqual(decorated.wires, raw.wires);
    assert.deepEqual(decorated.items.map(i => i.id), raw.items.map(i => i.id));
    assert.ok(decorated.height > raw.height);
    assert.ok(decorated.items.some(i => i.id === node.id));
    assert.deepEqual(layoutLayers(layers, open, { annotated: new Set() }), raw);
  }
});
