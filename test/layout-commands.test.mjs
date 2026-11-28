import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addAtEdge, addBeside, addInto, addWithRoom, closeView, dockView, groupNode, moveGroup, moveTab, moveToEdge, moveView, paneShare, placeView, regions, resizeSplit, splitView } from '../dist/shell-layout.js';

// Layout commands change the owner tree only, and the shell draws the result through the
// same reading as any other composition. Each case states what the person sees afterwards.
const view = id => ({ id, kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: id }, bindings: {} });
const tabs = (...ids) => ({ rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: ids }, ...ids.map(view)] });
const drawn = tree => regions({ compositionId: 'w', version: 1, rootId: tree.rootId, nodes: tree.nodes, views: tree.nodes.filter(n => n.kind === 'view') });
let n = 0; const id = kind => `${kind}-${++n}`;

test('split takes a view out of shared tabs and shows it beside them', () => {
  const right = splitView(tabs('a', 'b', 'c'), 'b', 'horizontal', id);
  assert.deepEqual(drawn(right), { kind: 'split', id: right.rootId, axis: 'horizontal', weights: [1, 1], children: [{ kind: 'tabs', id: 'root', views: ['a', 'c'] }, { kind: 'tabs', id: right.nodes.find(x => x.children?.[0] === 'b').id, views: ['b'] }] });
  // Splitting again along the same axis adds a pane instead of nesting a split.
  const third = splitView(right, 'c', 'horizontal', id);
  const top = drawn(third);
  assert.equal(top.kind, 'split'); assert.deepEqual(top.children.map(c => c.views), [['a'], ['c'], ['b']]); assert.deepEqual(top.weights, [0.5, 0.5, 1]);
  // A view alone in its pane has nothing to split from.
  assert.equal(splitView(right, 'b', 'vertical', id), null);
  assert.equal(splitView(tabs('a'), 'a', 'horizontal', id), null);
});

test('move puts a view in the next or previous tab group; an emptied pane closes', () => {
  const split = splitView(tabs('a', 'b'), 'b', 'vertical', id);
  const back = moveView(split, 'b', -1, id);
  assert.deepEqual(drawn(back), { kind: 'tabs', id: 'root', views: ['a', 'b'] });
  assert.equal(moveView(split, 'b', 1, id), null);
  assert.equal(moveView(tabs('a', 'b'), 'a', 1, id), null);
});

test('close removes only the view; a split left with one pane becomes it', () => {
  const split = splitView(tabs('a', 'b'), 'b', 'horizontal', id);
  assert.deepEqual(drawn(closeView(split, 'b')), { kind: 'tabs', id: 'root', views: ['a'] });
  assert.deepEqual(drawn(closeView(tabs('a', 'b'), 'a')), { kind: 'tabs', id: 'root', views: ['b'] });
  assert.equal(closeView(tabs('a'), 'missing'), null);
  // Closing a middle content pane in a fractional split normalizes weights >= 1 and keeps a browser column's share.
  const threeWithBrowser = {
    rootId: 'split',
    nodes: [
      { id: 'split', kind: 'group', children: ['g-data', 'g-table', 'g-nb'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.24, 0.38, 0.38] } },
      { id: 'g-data', kind: 'group', children: ['kind-data'] },
      { id: 'kind-data', kind: 'view', component: 'rho.sources', version: '1', props: { title: 'Data', kind: 'data' }, bindings: {} },
      { id: 'g-table', kind: 'group', children: ['tbl'] },
      { ...view('tbl'), component: 'rho.table' },
      { id: 'g-nb', kind: 'group', children: ['nb'] },
      { ...view('nb'), component: 'rho.notebook' },
    ],
  };
  const afterClose = drawn(closeView(threeWithBrowser, 'tbl'));
  assert.deepEqual(afterClose.children.map(c => c.views), [['kind-data'], ['nb']]);
  assert.deepEqual(afterClose.weights, [0.24, 0.76]);
  // Closing one of three fractional non-browser panes normalizes weights so their sum is never < 1.
  const threePlain = {
    rootId: 'split',
    nodes: [
      { id: 'split', kind: 'group', children: ['ga', 'gb', 'gc'], presentation: { mode: 'split', axis: 'horizontal', weights: [0.24, 0.38, 0.38] } },
      { id: 'ga', kind: 'group', children: ['a'] }, view('a'),
      { id: 'gb', kind: 'group', children: ['b'] }, view('b'),
      { id: 'gc', kind: 'group', children: ['c'] }, view('c'),
    ],
  };
  const plainClosed = drawn(closeView(threePlain, 'b'));
  assert.ok(plainClosed.weights.reduce((s, w) => s + w, 0) >= 0.999);
});

test('resize keeps a divider where the person left it', () => {
  const split = splitView(tabs('a', 'b'), 'b', 'horizontal', id);
  assert.deepEqual(drawn(resizeSplit(split, split.rootId, [0.25, 0.75])).weights, [0.25, 0.75]);
  assert.equal(resizeSplit(split, split.rootId, [1]), null);
  assert.equal(resizeSplit(split, 'root', [1, 1]), null);
});

test('arranging a linked result retains both exact versions in the saved split', () => {
  const original = { ...view('old'), component: 'rho.table', bindings: { data: { id: 'table', version: 'old' } } };
  const result = { ...original, id: 'result', bindings: { data: { id: 'table', version: 'new' } } };
  const tree = { rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: ['old'] }, original] };
  const before = structuredClone(tree);
  const saved = splitView(placeView(tree, result, id), result.id, 'horizontal', id);
  assert.deepEqual(drawn(saved).children.map(c => c.views), [['old'], ['result']]);
  assert.deepEqual(saved.nodes.find(n => n.id === 'old').bindings, original.bindings);
  assert.deepEqual(saved.nodes.find(n => n.id === 'result').bindings, result.bindings);
  assert.deepEqual(tree, before);
  assert.equal(placeView(saved, result, id), saved); // Repeat never duplicates a view.
  assert.equal(placeView(tree, { ...result, id: 'old' }, id), null); // A retained version cannot overwrite a newer same-id node.
});

test('a linked result joins a lone last pane without changing its sibling weights or bindings', () => {
  const tree = { rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: ['a','b'], presentation: { mode: 'split', axis: 'horizontal', weights: [2, 1] } }, view('a'), view('b')] };
  const next = placeView(tree, view('linked'), id);
  assert.deepEqual(drawn(next).children.map(c => c.views), [['a'], ['b','linked']]);
  assert.deepEqual(drawn(next).weights, [2, 1]);
  const closed = closeView(next, 'linked');
  assert.deepEqual(drawn(closed).children.map(c => c.views), [['a'], ['b']]);
  assert.deepEqual(drawn(closed).weights, [2, 1]);
  assert.deepEqual(closed.nodes.filter(n => n.kind === 'view'), tree.nodes.filter(n => n.kind === 'view'));
});

test('dragging a tab reorders it, moves it into another group, and leaves nothing behind', () => {
  assert.deepEqual(drawn(moveTab(tabs('a', 'b', 'c'), 'c', 'root', 'a', id)).views, ['c', 'a', 'b']);
  assert.deepEqual(drawn(moveTab(tabs('a', 'b', 'c'), 'a', 'root', null, id)).views, ['b', 'c', 'a']);
  // Dropped where it already is: nothing to write.
  assert.equal(moveTab(tabs('a', 'b', 'c'), 'b', 'root', 'c', id), null);
  assert.equal(moveTab(tabs('a', 'b', 'c'), 'c', 'root', null, id), null);
  const split = splitView(tabs('a', 'b', 'c'), 'c', 'horizontal', id), pane = drawn(split).children[1].id;
  const joined = moveTab(split, 'a', pane, 'c', id);
  assert.deepEqual(drawn(joined).children.map(c => c.views), [['b'], ['a', 'c']]);
  // The last tab of a pane leaves it, and the split collapses into the other pane.
  assert.deepEqual(drawn(moveTab(splitView(tabs('a', 'b'), 'b', 'horizontal', id), 'b', 'root', 'a', id)), { kind: 'tabs', id: 'root', views: ['b', 'a'] });
  // A pane that is one bare view becomes a tab group when another tab joins it.
  const bare = { rootId: 's', nodes: [{ id: 's', kind: 'group', children: ['a', 'b'], presentation: { mode: 'split', axis: 'horizontal', weights: [1, 1] } }, view('a'), view('b'), { id: 'g', kind: 'group', children: [] }] };
  bare.nodes[0].children = ['g', 'b']; bare.nodes[3].children = ['a', 'x']; bare.nodes.push(view('x'));
  const into = moveTab(bare, 'x', 'b', 'b', id);
  assert.deepEqual(drawn(into).children.map(c => c.views), [['a'], ['x', 'b']]);
  assert.equal(moveTab(tabs('a', 'b'), 'a', 'missing', null, id), null);
  assert.equal(groupNode('tabs:b'), 'b'); assert.equal(groupNode('group-1'), 'group-1');
});

test('dropping a tab on a side of a group gives it a pane there', () => {
  const left = dockView(tabs('a', 'b'), 'b', 'root', 'left', id);
  assert.deepEqual(drawn(left).children.map(c => c.views), [['b'], ['a']]);
  assert.equal(drawn(left).axis, 'horizontal');
  const below = dockView(tabs('a', 'b'), 'a', 'root', 'bottom', id);
  assert.deepEqual([drawn(below).axis, drawn(below).children.map(c => c.views)], ['vertical', [['b'], ['a']]]);
  // Beside a pane of a split along the same axis: the split gains a pane, halving that one's share.
  const three = tabs('a', 'b', 'c'), right = splitView(three, 'c', 'horizontal', id), pane = drawn(right).children[1].id;
  const middle = dockView(right, 'b', pane, 'left', id);
  assert.deepEqual(drawn(middle).children.map(c => c.views), [['a'], ['b'], ['c']]);
  assert.deepEqual(drawn(middle).weights, [1, 0.5, 0.5]);
  // Across the axis it nests a split in that pane only.
  const under = dockView(right, 'b', pane, 'bottom', id), drawnUnder = drawn(under);
  assert.deepEqual(drawnUnder.children[0].views, ['a']);
  assert.deepEqual([drawnUnder.children[1].axis, drawnUnder.children[1].children.map(c => c.views)], ['vertical', [['c'], ['b']]]);
  // A view alone in its group has no side of its own to go to.
  assert.equal(dockView(tabs('a'), 'a', 'root', 'right', id), null);
  // Moving the last view of one pane beside another closes the emptied pane.
  const moved = dockView(right, 'c', 'root', 'left', id);
  assert.deepEqual(drawn(moved).children.map(c => c.views), [['c'], ['a', 'b']]);
});

test('a view added beside another gets its own pane next to that view\'s group', () => {
  const notebook = { id: 'nb', component: 'rho.notebook', version: '1', props: { title: 'Notebook' }, bindings: {} };
  // An empty page takes it as its one tab.
  const empty = { rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: [] }] };
  assert.deepEqual(drawn(addBeside(empty, notebook, null, 'right', id)), { kind: 'tabs', id: 'root', views: ['nb'] });
  // Beside a table that shares its tabs: the table's group keeps its views, the Notebook sits right of it.
  const right = addBeside(tabs('a', 'table'), notebook, 'table', 'right', id);
  const top = drawn(right);
  assert.equal(top.kind, 'split'); assert.deepEqual(top.children.map(c => c.views), [['a', 'table'], ['nb']]);
  // In a split, it joins beside the named view's pane without nesting another split.
  const three = addBeside(splitView(tabs('a', 'b'), 'b', 'horizontal', id), notebook, 'a', 'right', id);
  assert.deepEqual(drawn(three).children.map(c => c.views), [['a'], ['nb'], ['b']]);
  // Without a named view it goes beside the last group; a view already there is not added twice.
  assert.deepEqual(drawn(addBeside(splitView(tabs('a', 'b'), 'b', 'horizontal', id), notebook, null, 'right', id)).children.map(c => c.views), [['a'], ['b'], ['nb']]);
  assert.equal(addBeside(right, notebook, 'a', 'right', id), null);
});

test('a view added beside another keeps room for both, or joins the pane next to it', () => {
  // Three panes side by side, weighted 0.5, 0.5 and 1: the middle one has a quarter of the stage.
  const three = splitView(splitView(tabs('a', 'b', 'c'), 'b', 'horizontal', id), 'c', 'horizontal', id);
  const panes = () => drawn(three).children.map(c => c.views);
  assert.deepEqual(panes(), [['a'], ['c'], ['b']]);
  assert.equal(paneShare(three, 'c'), 0.25);
  assert.equal(paneShare(tabs('a'), 'a'), 1);
  // On a stage 1200 px wide, the 300 px pane of c cannot give two views 360 px each: the new
  // view becomes the last tab of the pane after it, and the panes stay three.
  const joined = drawn(addWithRoom(three, view('v'), 'c', 1200, 360, id));
  assert.deepEqual(joined.children.map(c => c.views), [['a'], ['c'], ['b', 'v']]);
  // The last pane has none after it, so the new view joins the one before.
  assert.deepEqual(drawn(addWithRoom(three, view('v'), 'b', 1200, 360, id)).children.map(c => c.views), [['a'], ['c', 'v'], ['b']]);
  // On a stage wide enough, or without a width, it opens in a pane of its own to the right.
  assert.deepEqual(drawn(addWithRoom(three, view('v'), 'c', 3200, 360, id)).children.map(c => c.views), [['a'], ['c'], ['v'], ['b']]);
  assert.deepEqual(drawn(addWithRoom(three, view('v'), 'c', undefined, 360, id)).children.map(c => c.views), [['a'], ['c'], ['v'], ['b']]);
  // A view alone on the page has no pane to join: it splits the page whatever its width.
  assert.deepEqual(drawn(addWithRoom(tabs('a'), view('v'), 'a', 500, 360, id)).children.map(c => c.views), [['a'], ['v']]);
});

test('a script, its console under it, and the sessions\' variables and plots in a column on the right', () => {
  // A script line run with no Notebook on the page puts the Notebook under the script.
  const console = addBeside(tabs('script'), view('notebook'), 'script', 'bottom', id);
  // The variables take the page's whole right side, not a pane beside the last group.
  const variables = addAtEdge(console, view('variables'), 'right', id);
  const four = addBeside(variables, view('plots'), 'variables', 'bottom', id);
  const top = drawn(four);
  assert.equal(top.kind, 'split'); assert.equal(top.axis, 'horizontal'); assert.deepEqual(top.weights, [0.6, 0.4]);
  assert.deepEqual(top.children.map(c => [c.axis, c.children.map(g => g.views)]), [['vertical', [['script'], ['notebook']]], ['vertical', [['variables'], ['plots']]]]);
  // Beside panes already side by side it joins them, keeping its share of the page.
  const row = drawn(addAtEdge(splitView(tabs('a', 'b'), 'b', 'horizontal', id), view('v'), 'right', id));
  assert.deepEqual(row.children.map(c => c.views), [['a'], ['b'], ['v']]);
  assert.ok(Math.abs(row.weights[2] / row.weights.reduce((x, y) => x + y, 0) - 0.4) < 1e-9);
  // An empty page takes it as its one tab; a view already there is not added twice.
  assert.deepEqual(drawn(addAtEdge({ rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: [] }] }, view('v'), 'right', id)), { kind: 'tabs', id: 'root', views: ['v'] });
  assert.equal(addAtEdge(four, view('plots'), 'right', id), null);
});

test('a whole tab group moves beside another group, or its tabs join it', () => {
  // Three groups side by side: [a b] [c] [d e].
  const three = splitView(splitView(tabs('a', 'b', 'c', 'd', 'e'), 'c', 'horizontal', id), 'd', 'horizontal', id);
  const start = moveTab(three, 'e', groupNode(drawn(three).children[1].id), null, id), panes = () => drawn(start).children;
  assert.deepEqual(panes().map(c => c.views), [['a', 'b'], ['d', 'e'], ['c']]);
  const pair = groupNode(panes()[1].id), first = groupNode(panes()[0].id), lone = groupNode(panes()[2].id);
  // Under the first group: a vertical split there, the group keeping its tabs and their order.
  const under = drawn(moveGroup(start, pair, first, 'bottom', null, id));
  assert.deepEqual(under.children.map(c => c.kind === 'split' ? [c.axis, c.children.map(g => g.views)] : c.views), [['vertical', [['a', 'b'], ['d', 'e']]], ['c']]);
  // Its tabs join another group, last or before one of its tabs; the emptied pane closes.
  assert.deepEqual(drawn(moveGroup(start, pair, first, 'center', null, id)).children.map(c => c.views), [['a', 'b', 'd', 'e'], ['c']]);
  assert.deepEqual(drawn(moveGroup(start, pair, first, 'center', 'b', id)).children.map(c => c.views), [['a', 'd', 'e', 'b'], ['c']]);
  // Into a pane that is one bare view, which becomes a tab group.
  assert.deepEqual(drawn(moveGroup(start, pair, lone, 'center', null, id)).children.map(c => c.views), [['a', 'b'], ['c', 'd', 'e']]);
  // Left of the first group: the order of panes changes, no split is nested.
  const left = drawn(moveGroup(start, lone, first, 'left', null, id));
  assert.equal(left.axis, 'horizontal'); assert.deepEqual(left.children.map(c => c.views), [['c'], ['a', 'b'], ['d', 'e']]);
  // Where it already is, onto itself, or the page's only group: nothing to write.
  assert.equal(moveGroup(start, pair, first, 'right', null, id), null);
  assert.equal(moveGroup(start, pair, pair, 'left', null, id), null);
  assert.equal(moveGroup(tabs('a', 'b'), 'root', 'root', 'left', null, id), null);
  assert.equal(moveGroup(start, 'missing', first, 'left', null, id), null);
});

test('a view or a whole group moves to a side of the whole page', () => {
  // [a] beside [b over c]: c to the bottom edge runs under both.
  const pair = dockView(tabs('a', 'b', 'c'), 'b', 'root', 'right', id), start = dockView(pair, 'c', groupNode(drawn(pair).children[1].id), 'bottom', id);
  const before = drawn(start);
  assert.deepEqual([before.axis, before.children[0].views, before.children[1].children.map(g => g.views)], ['horizontal', ['a'], [['b'], ['c']]]);
  const bottom = drawn(moveToEdge(start, 'c', 'bottom', id));
  assert.equal(bottom.axis, 'vertical'); assert.deepEqual(bottom.children[1].views, ['c']);
  assert.deepEqual(bottom.children[0].children.map(c => c.views), [['a'], ['b']]);
  assert.ok(Math.abs(bottom.weights[1] / bottom.weights.reduce((x, y) => x + y, 0) - 1 / 3) < 1e-9);
  // A view leaves its tabs for a column of its own; a group keeps its tabs.
  const column = drawn(moveToEdge(tabs('a', 'b', 'c'), 'b', 'left', id));
  assert.deepEqual(column.children.map(c => c.views), [['b'], ['a', 'c']]);
  const group = groupNode(drawn(splitView(tabs('a', 'b', 'c'), 'c', 'horizontal', id)).children[0].id);
  assert.deepEqual(drawn(moveToEdge(splitView(tabs('a', 'b', 'c'), 'c', 'horizontal', id), group, 'right', id)).children.map(c => c.views), [['c'], ['a', 'b']]);
  // Already along that side, or alone on the page: nothing to write.
  assert.equal(moveToEdge(splitView(tabs('a', 'b'), 'b', 'horizontal', id), 'b', 'right', id), null);
  assert.equal(moveToEdge(tabs('a'), 'a', 'left', id), null);
});

test('a view the person adds goes into the group they chose', () => {
  const split = splitView(tabs('a', 'b'), 'b', 'horizontal', id);
  assert.deepEqual(drawn(addInto(split, view('v'), 'root', id)).children.map(c => c.views), [['a', 'v'], ['b']]);
  // A group that is gone: where any linked view goes, the last group.
  assert.deepEqual(drawn(addInto(split, view('v'), 'missing', id)).children.map(c => c.views), [['a'], ['b', 'v']]);
  assert.equal(addInto(split, view('a'), 'root', id), null);
});
