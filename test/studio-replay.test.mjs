import test from 'node:test';
import assert from 'node:assert/strict';
import { studioMessages } from '../dist/studio-chapters.js';
import { buildWorkGraph } from '../dist/work-graph.js';
import { rejectedMoments, replayParts, visitSummary } from '../dist/studio-replay.js';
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

test('a folded group keeps the operation, its objects and counts as parallel calls return', () => {
  const read = { kind: 'command', code: 'cd project && rtk read README.md counts.tsv', status: 'Exit 0', title: 'cd project…' };
  const lookup = { kind: 'command', title: 'mcp.example.resolve-library-id', status: 'running' };
  for (let i = 0; i <= 3; i++) {
    const uses = [read, ...Array.from({ length: 3 }, (_, j) => j < i ? { ...lookup, status: 'Finished' } : lookup)];
    const { totals, lines } = visitSummary(uses);
    assert.equal(totals.finished, 1 + i);
    assert.equal(totals.running, 3 - i);
    assert.deepEqual(lines.map(l => [l.title, l.count]), [['Read README.md, counts.tsv', 1], ['Example · Resolve library ID', 3]]);
    assert.equal(lines[1].outcome, i === 3 ? 'finished' : 'running');
  }
});

test('a failure stays visible through later successes and a missing result never counts as finished', () => {
  const uses = ['Exit 2', 'Exit 0', 'Finished', 'running'].map((status, i) => ({ kind: 'command', title: 'task ' + i, status }));
  const { lines, totals } = visitSummary(uses);
  assert.deepEqual(lines.map(l => l.title), ['task 0', 'task 3']);
  assert.equal(totals.failed, 1);
  const failure = { ...uses[0], output: 'unknown option --short' };
  assert.equal(visitSummary([failure]).lines[0].title, 'Output · unknown option --short');
  assert.equal(visitSummary([{ ...failure, cut: true }]).lines[0].title, 'task 0');
  assert.equal(visitSummary([{ kind: 'command', title: 'Unobserved' }]).totals.unknown, 1);
  const cell = { kind: 'cell', title: '复核样本', number: 4, status: 'done' };
  assert.equal(visitSummary([cell]).lines[0].title, '[4] 复核样本');
});

test('a folded command names the wrapped invocation and keeps its recorded outcome', () => {
  const code = "/bin/zsh -lc 'export TMPDIR=$PWD/temp\npandoc README.md -o book.html\nls book.html'";
  const { lines, totals } = visitSummary([{ kind: 'command', code, title: 'export TMPDIR…', status: 'Exit 1' }]);
  assert.match(lines[0].title, /^pandoc · README.md, book.html/);
  assert.equal(totals.failed, 1);
});

test('a command and its following narration can share a millisecond without moving Previous use', () => {
  const stamp = ms => new Date(ms).toISOString();
  const say = (at, text) => ({ kind: 'text', text, at: stamp(at) });
  const command = (at, name) => ({ kind: 'tool', tool: 'Bash', id: name, detail: 'node ' + name + '.js',
    startedAt: stamp(at), at: stamp(at), outcome: 'returned' });
  const turn = { id: 't', text: 'Build', sentAt: stamp(1), startedAt: stamp(2), endedAt: stamp(50),
    state: 'completed', steps: [say(3, 'Starting'), command(4, 'export'), say(12, 'Exported'), say(12, ' '),
      command(20, 'report'), say(20, 'Reported'), command(30, 'panel'), say(40, 'Done')] };
  const turns = [{ conversationId: 'c', agent: 'Agent', conversationTitle: 'Build', turn }];
  const graph = buildWorkGraph({ project: { root: '/project' }, kindOf: () => null, turns, files: [], now: 50 });
  const parts = replayParts(studioMessages(turns), graph, [], [], [], null);
  const latest = parts.find(p => p.uses.some(u => u.title.includes('panel.js')));
  assert.equal(latest.previousCommand.code, 'node report.js');
  assert.equal(latest.uses.length, 1);
  assert.equal(latest.uses[0].at, 30);
  turn.steps[5].at = stamp(30);
  const before = replayParts(studioMessages(turns), graph, [], [], [], null);
  assert.equal(before.find(p => p.message?.text === 'Reported').uses[0].code, 'node panel.js');
});

test('rejected steps are replay stops at receipt time, never successful reads or duplicate command failures', () => {
  const step = { kind: 'tool', tool: 'Read', detail: 'results/may.csv', outcome: 'rejected',
    at: new Date(123).toISOString(), outcomeAt: new Date(456).toISOString() };
  const turn = { id: 't', steps: [step, { ...step, outcome: 'returned' }, { ...step, outcome: 'unknown' },
    { ...step, tool: 'Bash', exitCode: 1 }, { ...step, outcomeAt: 'invalid' }] };
  const stops = rejectedMoments([{ conversationId: 'a', turn }, { conversationId: 'b', turn }]);
  assert.deepEqual(stops.map(s => [s.at, s.file]), [[456, 'may.csv'], [456, 'may.csv']]);
  assert.notEqual(stops[0].key, stops[1].key);
});
