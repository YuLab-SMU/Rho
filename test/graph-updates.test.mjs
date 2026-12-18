import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graphUpdates, withActiveTurn } from '../dist/graph-updates.js';
import { buildWorkGraph, foldVersions } from '../dist/work-graph.js';
import { buildWorkLayers } from '../dist/work-layers.js';
import { layoutLayers, readingPositions } from '../dist/layers-layout.js';

const at = sec => new Date(1700000000000 + sec * 1000).toISOString();
const say = (sec, text) => ({ at: at(sec), kind: 'text', text, id: 'stream' });
const run = (start, end, detail) => ({ at: at(end), startedAt: at(start), kind: 'tool', id: 'run-'+start, tool: 'Bash', detail, outcome: 'returned', exitCode: 0 });
const message = (steps, state = 'completed', id = 'shop') => ({
  conversationId: id, conversationTitle: 'Orders', agent: 'Agent',
  turn: { id: 'one', by: 'local', text: 'Check regional totals.', state, sentAt: at(0), startedAt: at(0), endedAt: state === 'running' ? null : at(30), steps },
});
const file = (path, sec) => ({ path, category: 'results', bytes: 12, modifiedAt: at(sec) });
function build(turns, files = []) {
  const input = { project: { root: '/work' }, turns, files, kindOf: () => 'results', now: Date.parse(at(50)) };
  const graph = foldVersions(buildWorkGraph(input));
  return buildWorkLayers({ ...input, graph, projectFiles: files, meanings: [], traces: new Map() });
}

test('a running read-only question is visible and a streamed extension wins without resetting richer records', () => {
  const a = message([say(1, 'Check')], 'running'), b = message([say(1, 'Checking orders')], 'running');
  a.kernelCells = ['kept'];
  const turns = withActiveTurn([a], b);
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].kernelCells, ['kept']);
  assert.equal(withActiveTurn(turns, a), turns);
  const layers = build(turns);
  const line = layers.nodes.get(layers.root).children[0];
  assert.ok(layers.nodes.get(line).quiet, 'does not fabricate prior work or a file change');
  const scene = layoutLayers(layers, new Set([line]), { quiet: false });
  assert.ok(scene.items.some(i => i.kind === 'ask'));
  assert.deepEqual(graphUpdates(layers).map(u => u.text), ['Check regional totals.', 'Checking orders']);
  const done = [message([say(2, 'Done')])];
  assert.equal(withActiveTurn(done, b), done);
  assert.equal(withActiveTurn(done, { ...b, conversationId: 'another' }).length, 2);
  assert.ok(layoutLayers(build(done), new Set(), { quiet: false }).items.length, 'read-only project cannot disappear');
});

test('a progress message separates work on the same command and names only unambiguous references', () => {
  const steps = [say(1,'Preparing'),run(2,4,'node totals.js'),say(6,'Compare east/part.tsv with part.tsv and data.csv.'),
    run(10,13,'node totals.js'),say(15,'See `report.md`')];
  const files = [file('east/part.tsv',3),file('west/part.tsv',3),file('a.csv',3), file('report.md',12)];
  const layers = build([message(steps)], files);
  const updates = graphUpdates(layers);
  assert.deepEqual(updates.map(u => u.kind), ['Question','Update','Update','Reply']);
  assert.deepEqual(updates[2].mentioned, ['east/part.tsv']);
  assert.deepEqual(updates[2].changed.sort(), ['a.csv','west/part.tsv']);
  assert.deepEqual(updates[3].mentioned, ['report.md']);
  assert.equal(new Set(updates.map(u => u.id)).size, 4);
  assert.equal([...layers.nodes.values()].filter(n => n.level === 'activity' && n.said).length, 3);
});

test('a later read cannot own a prior change and stacks expand without losing per-file links', () => {
  const steps = [say(1,'Start'),run(2,6,'node audit.js'),run(8,12,'head -3 out/1.tsv'),say(16,'Check summary')];
  const files = [1,2,3,4].map(i => file('out/'+i+'.tsv', 5));
  files.push(file('out/a.json',5),file('elsewhere/a.tsv',5),file('out/another.tsv',10));
  const layers = build([message(steps)], files);
  for (const t of layers.touches.filter(t => t.makes)) assert.ok(layers.nodes.get(t.work).start <= t.at);
  const open = new Set([...layers.nodes.values()].filter(n => n.level !== 'step').map(n => n.id));
  const compact = layoutLayers(layers,open);
  const bundles = compact.items.filter(i => i.column === 'made' && i.kind === 'bundle');
  assert.equal(bundles.length,1);
  assert.equal(bundles[0].paths.length,4);
  assert.ok(compact.wires.some(w => w.to === bundles[0].id && w.kind === 'makes'));
  const expanded = layoutLayers(layers,new Set([...open,bundles[0].id]));
  assert.equal(expanded.items.filter(i => i.kind === 'file' && i.column === 'made').length,7);
  for (const s of [compact,expanded]) {
    const ids = new Set(s.items.map(i => i.id));
    assert.equal(s.items.length,ids.size);
    assert.ok(s.wires.every(w => ids.has(w.from) && ids.has(w.to)));
  }
  assert.ok(expanded.height > compact.height);
});

test('a refusal is a stop, concurrent messages do not inherit files, and unassigned changes stay on their message', () => {
  const first = message([say(1,'Prepare'),{...run(2,4,'node totals.js'),exitCode:undefined,outcome:'rejected'},say(7,'Stopped')]);
  first.turn.files = { partial:false, omitted:0, changed:[1,2,3].map(i => ({change:'created',path:'part-'+i+'.csv',modifiedAt:at(5)})) };
  const second=message([say(8,'Another task')],'completed','other');
  second.turn.files = { partial:false, omitted:0, changed:[] };
  const layers = build([first,second]);
  const updates = graphUpdates(layers);
  assert.ok(updates.some(u => u.kind === 'Refused'));
  assert.deepEqual(updates.at(-1).changed,[]);
  const scene = layoutLayers(layers, new Set(layers.nodes.get(layers.root).children));
  assert.ok(scene.items.some(i => i.kind === 'bundle' && i.paths.length === 3));
});

test('beside the Agent panel, one open line frames work with outputs and jumps to the cited results', () => {
  const scene = { width: 1460, items: [
    { kind: 'frame', id: 'task', x: 0, y: 0, width: 1460 },
    ...[['used', 20, 220, 240], ['work', 332, 392, 82], ['made', 816, 220, 400], ['said', 1128, 312, 960]]
      .map(([column, x, width, y]) => ({ line: 'task', column, x, width, y })),
  ] };
  const visible = (pos, item, width) => item.x * pos.k + pos.x >= 0 && (item.x + item.width) * pos.k + pos.x <= width;
  const [, input, work, output, claim] = scene.items;
  const views = readingPositions(scene, 653);
  assert.deepEqual([...views.keys()], ['Inputs', 'Work', 'Outputs', 'Conclusions']);
  for (const [label, items] of [['Inputs', [input, work]], ['Work', [work, output]], ['Outputs', [work, output]], ['Conclusions', [output, claim]]]) {
    const pos = views.get(label);
    for (const item of items) assert.ok(visible(pos, item, 653), label);
  }
  const end = views.get('Conclusions');
  assert.ok(claim.y * end.k + end.y < 200);
  const small = readingPositions(scene, 390);
  assert.ok(visible(small.get('Work'), work, 390));
  assert.ok(visible(small.get('Outputs'), output, 390));
  assert.equal(readingPositions(scene, 1500).size, 0);
  assert.equal(readingPositions({ ...scene, items: [...scene.items, { kind: 'line' }] }, 653).size, 0);
});
