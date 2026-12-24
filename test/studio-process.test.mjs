import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkGraph } from '../dist/work-graph.js';
import { turnAt, turnsAt } from '../dist/replay.js';
import { chapters, studioMessages } from '../dist/studio-chapters.js';
import { fileStacks } from '../dist/shell-layout.js';
import { studioAt, studioCodeRows, studioFiles, studioIds, studioMaterials, studioMerge, studioPlotRows, studioRows, studioTree } from '../dist/studio-layout.js';

test('material previews require file evidence and keep the original file identity across repeated use', () => {
  const at = '2026-01-03T14:15:00Z', later = '2026-01-03T14:15:03Z';
  const step = (tool, detail, failed = false) => ({ kind: 'tool', at, tool, detail, outcome: 'returned', failed });
  const turns = [{ external: true, turn: { by: 'workbuddy', steps: [
    step('Read', '/project/input.csv'), step('Write', 'code/分析.py'), step('Edit', 'code/分析.py'),
    step('Bash', 'not-a-read.csv'), step('Read', 'missing.csv', true), step('Read', '/other/input.csv'),
  ] } }];
  const cell = { cellId: 'a', code: 'print(1)', startedAt: at, endedAt: later, files: [{ path: 'static.csv', how: 'wrote' }],
    observedFiles: [{ path: 'input.csv', how: 'read' }, { path: 'out.tsv', how: 'wrote' }, { path: '.workbuddy/memory.py', how: 'read' }] };
  const version = { at: Date.parse(later), resource: { id: 'ref', version: 'ver' } };
  const files = studioMaterials([{ path: 'input.csv', first: version.at, role: 'input', versions: [version] }], turns,
    [cell, { ...cell, placeId: 'remote', observedFiles: [{ path: 'remote.csv', how: 'read' }] }], { root: '/project' });
  assert.deepEqual(files.map(f => [f.path, f.role, f.access]), [
    ['input.csv', 'input', 'Read'], ['code/分析.py', 'code', 'Written'], ['out.tsv', 'result', 'Written']]);
  assert.deepEqual(files[0].versions, [version]);
  assert.equal(files[0].first, Date.parse(at));
  assert.equal(files[2].first, Date.parse(later));
  const rows = studioCodeRows([cell, { ...cell, code: ' ' }]);
  assert.deepEqual(rows.map(r => [r.key, r.first]), [['code:a', Date.parse(at)]]);
});

test('plot cards use the recorded cell and plot numbers, including multiple outputs at the same time', () => {
  const cell = { cellId: 'first', purpose: '比较两组', notebook: 'test', endedAt: '2026-01-03T14:15:00Z',
    outputs: [{ kind: 'stdout', text: 'report' }, { kind: 'plot', plot: 1 }, { kind: 'plot', plot: 3 }] };
  const cells = [cell, { ...cell, cellId: 'another' }, { ...cell, cellId: 'text', outputs: [{ kind: 'stdout', text: 'plot' }] }];
  assert.deepEqual(studioPlotRows(cells, new Set()), []);
  const plots = studioPlotRows(cells, new Set(['first', 'text', 'missing']));
  assert.deepEqual(plots.map(row => row.key), ['plot:first:1', 'plot:first:3']);
  assert.equal(plots[1].plot.label, '比较两组 · Plot 3');
  assert.equal(plots[1].plot.notebook, 'test');
  assert.equal(plots[1].first, Date.parse(cell.endedAt));
});

test('file stacks keep folder, extension and view identity, including separated siblings', () => {
  const files = ['a/1.csv', 'b/1.csv', 'a/tab.tsv', 'a/2.CSV', 'a/1.csv', 'a/a.rho.html', 'a/b.rho.html', 'Notebook', 'Files'];
  const groups = fileStacks(files.map((_, i) => i), i => files[i]);
  assert.deepEqual(groups.map(g => g.items), [[0, 3, 4], [1], [2], [5], [6], [7], [8]]);
  assert.equal(groups[0].suffix, 'csv');
});

const root = '/work/project';
const kindOf = path => /\.py$/.test(path) ? 'code' : /\.png$/.test(path) ? 'figures' : /^results\//.test(path) ? 'results' : /\.csv$/.test(path) ? 'data' : /\.md$/.test(path) ? 'notes' : null;
const ms = s => Date.UTC(2026, 9, 30, 6, 0, s);
const at = s => new Date(ms(s)).toISOString();
const tool = (id, tool, s, detail, extra = {}) => ({ kind: 'tool', id, tool, at: at(s), detail, outcome: 'returned', ...extra });
const text = (s, words) => ({ kind: 'text', at: at(s), text: words });
const captured = (path, id, s) => ({ resource: { id, version: id.repeat(64).slice(0, 64) }, kind: 'file', bytes: 9, observedAt: at(s), source: { kind: 'disk', path } });
const record = (key, path, snapshots) => ({ key, path, phase: 'tool', state: 'captured', requestedAt: snapshots[0].observedAt, snapshots });
const files = [
  { path: 'data/swarm.csv', bytes: 90, modifiedAt: at(-500), category: 'data' },
  { path: 'analysis.py', bytes: 60, modifiedAt: at(40), category: 'code' },
  { path: 'results/figure.png', bytes: 900, modifiedAt: at(46), category: 'figures' },
  { path: 'results/dunnett.csv', bytes: 40, modifiedAt: at(46), category: 'results' },
];
// One message: read the data, look around with two commands, say what comes next, write and run
// the script twice with an edit between, then answer.
function work() {
  const turn = {
    id: 't1', by: 'local', text: 'Answer the questions from the data.', sentAt: at(0), startedAt: at(0), endedAt: at(60), state: 'completed', model: 'sonnet',
    steps: [
      tool('a', 'Read', 2, root + '/data/swarm.csv'),
      tool('b', 'Bash', 6, 'head -5 data/swarm.csv', { startedAt: at(4), exitCode: 0 }),
      tool('c', 'Bash', 9, 'wc -l data/swarm.csv', { startedAt: at(7), exitCode: 0 }),
      text(10, 'API Error: Server error mid-response.'),
      text(12, "Now I'll write the analysis script. It answers each question."),
      tool('d', 'Write', 14, root + '/analysis.py'),
      tool('e', 'Bash', 24, 'python3 analysis.py', { startedAt: at(16), exitCode: 0, output: { text: 'done', lines: 1, cut: false } }),
      tool('f', 'Edit', 30, root + '/analysis.py'),
      tool('g', 'Bash', 46, 'python3 analysis.py', { startedAt: at(40), exitCode: 0 }),
      text(55, 'Four ratios differ; see results/figure.png.'),
    ],
    evidence: { records: [
      record('d', 'analysis.py', [captured('analysis.py', 'a', 14)]),
      record('f', 'analysis.py', [captured('analysis.py', 'b', 30)]),
      record('fig1', 'results/figure.png', [captured('results/figure.png', 'c', 25)]),
      record('fig2', 'results/figure.png', [captured('results/figure.png', 'd', 47)]),
    ], omitted: 0, bytes: 36, snapshots: 4 },
    files: { changed: [{ path: 'results/figure.png', change: 'modified', modifiedAt: at(46) }, { path: 'results/dunnett.csv', change: 'modified', modifiedAt: at(46) }], partial: false, omitted: 0 },
  };
  return turn;
}
const graphOf = turns => buildWorkGraph({ turns: turns.map(turn => ({ conversationId: 'c1', conversationTitle: 'Swarming', agent: 'Claude Code', turn })), files, project: { root }, kindOf, now: ms(90) });

test('messages between windows use the words known at that time, without command output or provider notices', () => {
  const turn = work();
  turn.uiContext = { panelSelection: { path: 'options.rho.html', items: ['first', 'third'] } };
  const turns = [{ conversationId: 'c1', agent: 'Codex', turn }];
  const messages = studioMessages(turnsAt(turns, ms(20)));
  assert.deepEqual(messages[0].selection, turn.uiContext.panelSelection);
  assert.equal(messages[1].selection, undefined);
  assert.deepEqual(messages.map(m => [m.author, m.at, m.text]), [
    ['You', ms(0), turn.text], ['Codex', ms(12), turn.steps[4].text],
  ]);
  assert.equal(studioMessages(turns).at(-1).text, turn.steps.at(-1).text);
  assert.equal(studioMessages(turnsAt(turns, ms(2))).length, 1);
  assert.deepEqual(studioMessages([{ ...turns[0], terminal: true }]), []);
});

test('a replay cuts the record at one moment: later steps, versions and changes are absent and a step still going has no result', () => {
  const turn = work();
  assert.equal(turnAt(turn, ms(-1)), null, 'a message not yet sent is absent');
  assert.equal(turnAt(turn, ms(61)), turn, 'a message that ended by then is as recorded');
  const then = turnAt(turn, ms(20));
  assert.equal(then.state, 'running'); assert.equal(then.endedAt, null);
  assert.deepEqual(then.steps.map(s => s.id ?? s.text.slice(0, 3)), ['a', 'b', 'c', 'API', 'Now', 'd', 'e']);
  const finishes = item => graphOf([item]).nodes.filter(n => n.kind === 'run' && n.at === ms(16)).map(n => n.finishedAt);
  assert.deepEqual(finishes(then), [undefined], 'a pending action has no invented end');
  assert.deepEqual(finishes(turn), [ms(24)], 'a command can finish between two other actions');
  const running = then.steps.at(-1);
  assert.equal(running.outcome, 'requested'); assert.equal(running.exitCode, undefined); assert.equal(running.output, undefined);
  assert.deepEqual(then.evidence.records.map(r => r.key), ['d'], 'only versions kept by then');
  assert.deepEqual(then.files.changed, [], 'only changes made by then');
  assert.deepEqual(turnsAt([{ turn }], null)[0].turn, turn, 'null is now');
});

test('the parts of a message are named by the Agent\'s words, or by what the steps did, and folded into rounds', () => {
  const parts = chapters(work(), 't1', root);
  assert.deepEqual(parts.map(p => [p.kind, p.title]), [
    ['look', 'Read swarm.csv'],
    ['explore', 'Explored with 2 commands'],
    ['build', "Now I'll write the analysis script."],
    ['answer', 'Answered'],
  ]);
  assert.deepEqual(parts[1].notes, ['1 provider error'], 'the provider notice opens no part');
  assert.equal(parts[2].said, true); assert.equal(parts[2].start, ms(12));
  assert.deepEqual(parts[2].rounds.map(r => [r.edits, r.runs]), [[1, 1], [1, 1]], 'write and run, then edit and run again');
  const live = chapters(turnAt(work(), ms(20)), 't1', root);
  assert.equal(live.at(-1).running, true); assert.ok(!live.some(p => p.kind === 'answer'));
});

test('files take their role from the whole record and join a replay when the work first had them', () => {
  const every = studioFiles(graphOf([work()]));
  const role = Object.fromEntries(every.map(f => [f.path, f.role]));
  assert.equal(role['analysis.py'], 'code'); assert.equal(role['results/figure.png'], 'result'); assert.equal(role['data/swarm.csv'], 'input');
  assert.deepEqual(every.find(f => f.path === 'analysis.py').versions.map(v => v.at), [ms(14), ms(30)]);
  // The result the answer led with first, then the others as the work first had them.
  assert.deepEqual(every.filter(f => f.role === 'result').map(f => [f.path, f.lead]), [['results/figure.png', true], ['results/dunnett.csv', false]]);
  const early = studioAt(every, ms(20));
  assert.deepEqual(early.map(f => f.path).sort(), ['analysis.py', 'data/swarm.csv']);
  assert.equal(early.find(f => f.path === 'analysis.py').versions.length, 1, 'the version kept by then');
  const later = studioAt(every, ms(28));
  assert.equal(later.find(f => f.path === 'results/figure.png').role, 'result', 'a result read back mid-way is still a result');
});

test('the project notes a session keeps take no place in its Studio', () => {
  const turn = work();
  turn.steps.splice(-1, 0, tool('n', 'Write', 52, root + '/project-notes.md'));
  turn.evidence.records.push(record('n', 'project-notes.md', [captured('project-notes.md', 'e', 52)]));
  turn.files.changed.push({ path: 'project-notes.md', change: 'created', modifiedAt: at(52) });
  turn.steps.at(-1).text = 'Four ratios differ; see results/figure.png and project-notes.md.';
  const graph = buildWorkGraph({ turns: [{ conversationId: 'c1', conversationTitle: 'Swarming', agent: 'Claude Code', turn }], files: [...files, { path: 'project-notes.md', bytes: 400, modifiedAt: at(52), category: 'notes' }], project: { root }, kindOf, now: ms(90) });
  assert.ok(graph.nodes.some(n => n.path === 'project-notes.md'), 'the record has the notes');
  assert.ok(!studioFiles(graph).some(f => f.path === 'project-notes.md'));
});

const view = id => ({ id, kind: 'view', component: 'rho.editor', version: '1', props: { title: id }, bindings: {} });
test('the layout places inputs, code and commands down one side and figures above tables on the other', () => {
  const tree = studioTree([
    { role: 'input', node: view('in') }, { role: 'code', node: view('code') },
    { role: 'result', node: view('fig'), figure: true }, { role: 'result', node: view('table') }, { role: 'report', node: view('report') },
  ], view(studioIds.console));
  const node = id => tree.nodes.find(n => n.id === id);
  assert.equal(tree.rootId, studioIds.root);
  assert.deepEqual(node(studioIds.root).children, [studioIds.left, studioIds.right]);
  assert.deepEqual(node(studioIds.left).children, [studioIds.input, studioIds.code, studioIds.commands]);
  assert.equal(node(studioIds.left).presentation.axis, 'vertical');
  assert.deepEqual(node(studioIds.right).children, [studioIds.figures, studioIds.result]);
  assert.deepEqual(node(studioIds.result).children, ['table', 'report']);
  // Before any result, one side is the whole layout; a role with nothing has no place.
  const early = studioTree([{ role: 'input', node: view('in') }], view(studioIds.console));
  assert.equal(early.rootId, studioIds.left); assert.equal(early.nodes.some(n => n.id === studioIds.code), false);
  assert.equal(studioTree([], null), null);
});

test('a stage without room for two columns keeps two places: what was made above how it was made', () => {
  const views = [
    { role: 'input', node: view('in') }, { role: 'code', node: view('code') },
    { role: 'result', node: view('table') }, { role: 'result', node: view('fig'), figure: true }, { role: 'report', node: view('report') },
  ];
  const tree = studioTree(views, view(studioIds.console), view(studioIds.session), 'rows');
  const node = id => tree.nodes.find(n => n.id === id);
  assert.equal(tree.rootId, studioIds.root);
  assert.equal(node(studioIds.root).presentation.axis, 'vertical');
  assert.deepEqual(node(studioIds.root).children, [studioIds.made, studioIds.work]);
  assert.deepEqual(node(studioIds.made).children, ['fig', 'table', 'report'], 'figures lead what was made');
  assert.deepEqual(node(studioIds.work).children, ['code', studioIds.session, studioIds.console, 'in'], 'the script leads how it was made');
  // Every view of the columns form is there, each once.
  const ids = t => t.nodes.filter(n => n.kind === 'view').map(n => n.id).sort();
  assert.deepEqual(ids(tree), ids(studioTree(views, view(studioIds.console), view(studioIds.session))));
  // Before any result, the one place is the whole layout.
  assert.equal(studioTree([{ role: 'code', node: view('code') }], null, null, 'rows').rootId, studioIds.work);
  assert.equal(studioTree([], null, null, 'rows'), null);
});

test('a saved arrangement keeps what the person closed and takes later files into their role\'s place', () => {
  const derived = studioTree([{ role: 'input', node: view('in') }, { role: 'code', node: view('code') }, { role: 'result', node: view('table') }, { role: 'result', node: view('late') }], null);
  // The person closed the results and kept the rest; 'table' was there when they did, 'late' was not.
  const saved = { rootId: studioIds.left, nodes: structuredClone(derived.nodes.filter(n => ![studioIds.root, studioIds.right, studioIds.result, 'table', 'late'].includes(n.id))) };
  saved.nodes.find(n => n.id === 'code').props = { title: 'old' };
  const merged = studioMerge(saved, derived, id => id !== 'late');
  const ids = merged.nodes.map(n => n.id);
  assert.ok(!ids.includes('table'), 'a closed view stays closed');
  assert.ok(ids.includes('late'), 'a later file joins');
  assert.equal(merged.nodes.find(n => n.id === 'code').props.title, 'code', 'a kept view shows what the work has now');
  const root = merged.nodes.find(n => n.id === merged.rootId);
  assert.equal(root.presentation.axis, 'horizontal'); assert.deepEqual(root.children, [studioIds.left, studioIds.result]);
});

test('a live trailing update appears before the next tool, and new results can join without a new pane', () => {
  const live = work();
  live.state = 'running'; live.endedAt = null;
  live.steps = [text(1, 'Reading the exports'), tool('a','Read',2,'one.txt'),text(3,'Checking totals')];
  const parts = chapters(live,'c1/t1',root);
  assert.equal(parts.at(-1).title,'Checking totals');
  assert.equal(parts.at(-1).running,true);
  assert.equal(parts.at(-1).end,ms(3));
  const start = studioTree([{role:'code',node:view('code')}],view(studioIds.console),null,'tabs');
  const later = studioTree([{role:'code',node:view('code')},{role:'result',node:view('table')}],view(studioIds.console),null,'columns');
  const merged = studioMerge(start,later,() => false,true);
  assert.equal(merged.rootId,start.rootId);
  assert.deepEqual(merged.nodes.find(n => n.id === merged.rootId).children,['code',studioIds.console,'table']);
  assert.ok(!merged.nodes.some(n => n.presentation?.mode === 'split'));
  const again = studioMerge(start,later,id => id === 'table',true);
  assert.ok(!again.nodes.some(n => n.id === 'table'));
});

test('time windows use first appearance, not role, answer order or the most recent version', () => {
  const graph = graphOf([work()]);
  const files = studioFiles(graph);
  const rows = studioRows(files, graph, ms(4), ms(11));
  assert.deepEqual(rows.slice(0, 4).map(r => r.key), ['data/swarm.csv', studioIds.console, studioIds.session, 'analysis.py']);
  assert.equal(rows.find(r => r.key === 'analysis.py').first, ms(14));
  assert.equal(rows.filter(r => r.key === 'analysis.py').length, 1);
  assert.deepEqual(studioRows(studioAt(files, ms(8)), graph, ms(4), Infinity).map(r => r.key),
    ['data/swarm.csv', studioIds.console]);
});

test('a batch beyond the role limits stays reachable, distinct runs and intervening windows stay distinct', () => {
  const turn = work();
  const changes = Array.from({ length: 80 }, (_, i) => ({ path: 'results/part-' + i + '.csv', change: 'created', modifiedAt: at(22) }));
  changes.push({ path: 'results/later.CSV', change: 'created', modifiedAt: at(45) });
  turn.files.changed = changes;
  const graph = graphOf([turn]);
  const files = studioFiles(graph).filter(f => f.path.startsWith('results/') && /\.csv$/i.test(f.path));
  const rows = studioRows(files, graph, Infinity, Infinity);
  assert.deepEqual(rows.map(r => r.files.length), [80, 1]);
  assert.equal(rows[0].files[9].title, 'part-9.csv');
  assert.equal(rows[0].files[79].title, 'part-79.csv');
  const batch = rows[0].files.slice(0, 6).map((f, i) => ({ ...f, first: ms(i) }));
  batch[2].path = 'other/part-2.csv';
  batch[3].role = 'input';
  assert.deepEqual(studioRows(batch, graph, ms(5), Infinity).map(r => r.files.length), [2, 1, 1, 1, 0, 1]);
});

test('command notifications inside a burst leave source records and distinct runs intact', () => {
  const files = [0, 1, 2, 3].map(i => ({ path: 'data/' + i + '.csv', first: ms(4) + i, role: 'result' }));
  const nodes = files.map(file => ({ id: 'f:' + file.path, path: file.path }));
  const edges = nodes.map((node, i) => ({ from: ['q', 'a', 'a', 'b'][i], to: node.id, turn: 'one',
    label: i === 0 ? 'changed meanwhile' : 'changed while it ran', at: files[i].first }));
  const rows = studioRows(files, { nodes, edges }, ms(4) + 1, Infinity);
  assert.deepEqual(rows.map(r => r.files.length), [3, 0, 1]);
  assert.equal(edges[0].from, 'q');
  const mixed = [...files, { path: 'another/info.md', first: files[1].first, role: 'report' }];
  assert.deepEqual(studioRows(mixed, { nodes, edges }, Infinity, Infinity).map(r => r.files.length), [3, 1, 1]);
  edges[2].turn = 'two';
  assert.deepEqual(studioRows(files, { nodes, edges }, Infinity, Infinity).map(r => r.files.length), [2, 1, 1]);
});
