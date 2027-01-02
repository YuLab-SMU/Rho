import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkGraph, foldVersions, GraphAnalysis, lineage, projectPath } from '../dist/work-graph.js';

const root = '/work/project';
const kindOf = path => /\.R$/.test(path) ? 'code' : /\.svg$/.test(path) ? 'figures' : /^results\//.test(path) ? 'results' : /\.csv$/.test(path) ? 'data' : /\.md$/.test(path) ? 'notes' : null;
const at = s => new Date(Date.UTC(2026, 9, 27, 10, 0, s)).toISOString();
const tool = (id, tool, s, detail, outcome = 'returned') => ({ kind: 'tool', id, tool, at: at(s), detail, outcome });
const turn = (id, text, sent, ended, steps, state = 'completed') => ({ id, by: 'local', text, sentAt: at(sent), startedAt: at(sent), endedAt: ended === null ? null : at(ended), state, steps, model: 'sonnet' });
const input = (turns, files) => ({ turns: turns.map(t => ({ conversationId: 'c1', conversationTitle: 'Ozone', agent: 'Claude Code', turn: t })), files, project: { root }, kindOf, now: Date.parse(at(200)) });

test('disk change windows read each file timestamp once and preserve walk order', () => {
  let reads = 0;
  const files = ['b.csv', 'a.csv', 'old.csv'].map((path, i) => ({
    path, get modifiedAt() { reads++; return at(i === 2 ? -100 : 2); },
  }));
  const graph = buildWorkGraph(input(Array.from({ length: 40 }, (_, i) =>
    turn('t' + i, 'check', i * 10, i * 10 + 5, [])), files));
  assert.deepEqual(graph.events.filter(e => e.action === 'changed').map(e => e.node), ['f:b.csv', 'f:a.csv']);
  // A file included in the graph also exposes its original timestamp on its node.
  assert.ok(reads <= files.length + 2, `read ${reads} timestamps`);
});

test('command analysis follows source roots and replaced steps with unchanged IDs', () => {
  const analysis = new GraphAnalysis();
  const build = (source, step) => {
    const data = input([turn('t', 'run', 0, 10, [step])], [
      { path: '@code/fit.R', category: 'code' }, { path: 'fresh.R', category: 'code' },
    ]);
    data.project.sources = [{ id: 'code', root: source }];
    const graph = buildWorkGraph({ ...data, analysis });
    assert.deepEqual(graph, buildWorkGraph(data));
    return graph.edges.filter(e => e.label === 'runs').map(e => e.from);
  };
  const first = tool('id', 'Bash', 1, 'Rscript /shared/fit.R');
  assert.deepEqual(build('/shared', first), ['f:@code/fit.R']);
  assert.deepEqual(build('/other', first), []);
  assert.deepEqual(build('/other', { ...first, detail: 'Rscript fresh.R' }), ['f:fresh.R']);
});

test('a Windows path the Agent reports names the project file, in either case and as Git Bash writes it', () => {
  const project = { root: 'C:\\Users\\Ana\\Ozone Study', sources: [{ id: 'raw', root: 'D:\\Data\\raw' }] };
  assert.equal(projectPath('C:\\Users\\Ana\\Ozone Study\\data\\air.csv', project), 'data/air.csv');
  assert.equal(projectPath('c:/users/ana/ozone study/results/fit.R', project), 'results/fit.R');
  assert.equal(projectPath('/c/Users/Ana/Ozone Study/notes.md', project), 'notes.md');
  assert.equal(projectPath('D:\\Data\\raw\\counts.tsv', project), '@raw/counts.tsv');
  assert.equal(projectPath('data\\air.csv', project), 'data/air.csv');
  assert.equal(projectPath('C:\\Users\\Ana\\other\\x.csv', project), null);
  assert.equal(projectPath('C:\\Users\\Ana\\Ozone Study\\.rho\\rho\\events.json', project), null);
  // A Unix root keeps its exact comparison: a one-letter folder at the top is not a drive.
  assert.equal(projectPath('/c/proj/data.csv', { root: '/c/proj' }), 'data.csv');
});

test('a question links what its turn read, changed and ran, and what changed on disk while it ran', () => {
  const graph = buildWorkGraph(input([
    turn('t1', 'How does ozone change by month?\nUse the airquality data.', 0, 30, [
      tool('a', 'Read', 2, root + '/data/airquality.csv'),
      tool('b', 'Read', 4, root + '/analysis.R'),
      tool('c', 'Edit', 6, root + '/analysis.R'),
      // A step's time is when it returned: the command ran from 6 until 16.
      tool('d', 'Bash', 16, 'Rscript analysis.R'),
      tool('e', 'Read', 20, root + '/results/monthly.csv'),
      { kind: 'text', at: at(25), text: 'Ozone peaks in July.' }])
  ], [
    { path: 'data/airquality.csv', bytes: 90, modifiedAt: at(-500), category: 'data' },
    { path: 'analysis.R', bytes: 60, modifiedAt: at(6), category: 'code' },
    { path: 'results/monthly.csv', bytes: 40, modifiedAt: at(14), category: 'results' },
    { path: 'results/ozone.svg', bytes: 900, modifiedAt: at(15), category: 'figures' },
    { path: 'notes.md', bytes: 10, modifiedAt: at(-900), category: 'notes' }]));
  const ids = graph.nodes.map(n => n.id);
  assert.deepEqual(ids.filter(id => id.startsWith('f:')).sort(), ['f:analysis.R', 'f:data/airquality.csv', 'f:results/monthly.csv', 'f:results/ozone.svg']);
  const q = graph.nodes.find(n => n.kind === 'question');
  assert.equal(q.title, 'How does ozone change by month?');
  assert.equal(q.answer, 'Ozone peaks in July.');
  const edges = Object.fromEntries(graph.edges.map(e => [e.from + ' > ' + e.to, e.label + ' · ' + e.basis]));
  assert.deepEqual(edges, {
    'f:data/airquality.csv > q:c1/t1': 'read · reported',
    'q:c1/t1 > f:analysis.R': 'edited · reported',
    'q:c1/t1 > r:c1/t1:3': 'ran · reported',
    'f:analysis.R > r:c1/t1:3': 'runs · named',
    'r:c1/t1:3 > f:results/monthly.csv': 'changed while it ran · observed',
    'r:c1/t1:3 > f:results/ozone.svg': 'changed while it ran · observed',
  }, 'a file read after it changed in the same turn is not drawn as its input; analysis.R is edited, not read');
  assert.equal(graph.nodes.find(n => n.id === 'r:c1/t1:3').title, 'Rscript analysis.R');
  assert.deepEqual(graph.events.map(e => e.action), ['ask', 'read', 'read', 'edit', 'run', 'changed', 'changed', 'read', 'answer']);
  assert.equal(graph.nodes.find(n => n.kind === 'run').at, Date.parse(at(6)), 'a finished command starts where the step before it returned');
  assert.equal(graph.live, null);
  const path = lineage(graph, 'f:results/ozone.svg');
  assert.deepEqual([...path.nodes].sort(), ['f:analysis.R', 'f:data/airquality.csv', 'f:results/ozone.svg', 'q:c1/t1', 'r:c1/t1:3']);
  assert.ok(!path.nodes.has('f:results/monthly.csv'), 'a sibling output is not on the path');
});

test('later questions build on earlier outputs, refused steps and files outside the project are left out, and the live step is named', () => {
  const graph = buildWorkGraph(input([
    turn('t1', 'Summarise', 0, 10, [tool('w', 'Write', 3, root + '/results/summary.csv')]),
    turn('t2', 'Plot the summary', 50, null, [
      tool('r', 'Read', 52, root + '/results/summary.csv'),
      tool('x', 'Read', 53, '/etc/hosts'),
      tool('y', 'Edit', 54, root + '/plot.R', 'rejected'),
      tool('z', 'Bash', 56, 'Rscript plot.R', 'requested')], 'running')
  ], [{ path: 'results/summary.csv', bytes: 12, modifiedAt: at(3), category: 'results' }, { path: 'plot.R', bytes: 30, modifiedAt: at(-60), category: 'code' }]));
  const edges = graph.edges.map(e => e.from + ' > ' + e.to + ' ' + e.label).sort();
  assert.deepEqual(edges, ['f:plot.R > r:c1/t2:3 runs', 'f:results/summary.csv > q:c1/t2 read', 'q:c1/t1 > f:results/summary.csv wrote', 'q:c1/t2 > r:c1/t2:3 ran']);
  assert.deepEqual(graph.live, { node: 'r:c1/t2:3', label: 'Running' });
  // The same command waiting for the person's choice says so on its node.
  const waiting = buildWorkGraph(input([turn('t3', 'Run it', 0, null, [tool('z', 'Bash', 2, 'Rscript plot.R', 'requested')], 'running')].map(t => ({ ...t, permissions: [{ id: 'p1', title: 'Rscript plot.R', toolCallId: 'z', state: 'pending', options: [{ id: 'yes', name: 'Yes', kind: 'allow_once' }] }] })), []));
  assert.deepEqual(waiting.live, { node: 'r:c1/t3:0', label: 'Needs your choice', waiting: true });
  assert.deepEqual(waiting.nodes.find(n => n.id === 'r:c1/t3:0').waiting, { conversationId: 'c1', turn: 't3', permission: 'p1', title: 'Rscript plot.R', options: [{ id: 'yes', name: 'Yes', kind: 'allow_once' }] });
  assert.equal(graph.turns.at(-1).running, true);
  assert.ok(!graph.nodes.some(n => n.path === 'plot.R' && n.events.some(e => e.action === 'edit')), 'a refused edit is not drawn');
});

test('a change on disk after the next message was sent belongs to that message, and messages of two conversations stay apart', () => {
  const two = input([turn('t1', 'First', 0, 10, []), turn('t2', 'Second', 11, 20, [tool('w', 'Write', 14, root + '/plot.R')])], [{ path: 'plot.R', bytes: 5, modifiedAt: at(12), category: 'code' }]);
  two.turns[1].conversationId = 'c2';
  const graph = buildWorkGraph(two);
  assert.deepEqual(graph.nodes.filter(n => n.kind === 'question').map(n => n.id), ['q:c1/t1', 'q:c2/t1'.replace('t1', 't2')]);
  assert.deepEqual(graph.edges.map(e => e.from + ' > ' + e.to + ' ' + e.label), ['q:c2/t2 > f:plot.R wrote'], 'not credited to the first message');
});

test('what the service recorded as changing during a message stays with it after a later message rewrites the file', () => {
  const recorded = input([
    turn('t1', 'Make a figure', 0, 20, [tool('b', 'Bash', 12, 'Rscript analysis.R')]),
    turn('t2', 'Fit a model', 30, 50, [tool('b', 'Bash', 42, 'Rscript analysis.R')]),
  ], [{ path: 'analysis.R', bytes: 9, modifiedAt: at(1), category: 'code' }, { path: 'results/figure.png', bytes: 900, modifiedAt: at(40), category: 'figures' }]);
  recorded.turns[0].turn.files = { changed: [{ path: 'results/figure.png', change: 'added', modifiedAt: at(10), bytes: 800 }, { path: 'old.csv', change: 'removed', modifiedAt: null, bytes: null }], omitted: 0, partial: false };
  recorded.turns[1].turn.files = { changed: [{ path: 'results/figure.png', change: 'modified', modifiedAt: at(40), bytes: 900 }], omitted: 0, partial: false };
  const graph = buildWorkGraph(recorded);
  assert.deepEqual(graph.edges.filter(e => e.basis === 'observed').map(e => e.from + ' > ' + e.to + ' ' + e.label), [
    'r:c1/t1:0 > f:results/figure.png changed while it ran', 'q:c1/t1 > f:old.csv removed meanwhile', 'r:c1/t2:0 > f:results/figure.png changed while it ran']);
});

test('a command that ran and failed stays on the graph with how it ended, how long it ran and what it printed', () => {
  const graph = buildWorkGraph(input([turn('t1', 'Fit the model', 0, 20, [
    { ...tool('m', 'Bash', 9, 'rtk Rscript model.R', 'rejected'), startedAt: at(6), exitCode: 1, output: { text: 'Error in lm()\nExecution halted', lines: 2, bytes: 29, cut: false } },
    { ...tool('n', 'Bash', 12, 'rm -rf results', 'rejected') }])], [{ path: 'model.R', bytes: 30, modifiedAt: at(-60), category: 'code' }]));
  const runs = graph.nodes.filter(n => n.kind === 'run');
  assert.equal(runs.length, 1, 'the refused command did nothing and is left out');
  assert.deepEqual({ title: runs[0].title, command: runs[0].command, ran: runs[0].ran, end: runs[0].end, durationMs: runs[0].durationMs, output: runs[0].output },
    { title: 'Rscript model.R', command: 'Rscript model.R', ran: 'rtk Rscript model.R', end: 'Exit 1', durationMs: 3000, output: { text: 'Error in lm()\nExecution halted', lines: 2, cut: false } });
  assert.ok(graph.edges.some(e => e.from === 'f:model.R' && e.to === runs[0].id && e.label === 'runs'));
  assert.equal(runs[0].outcome, 'failed'); assert.equal(graph.events.find(e => e.node === runs[0].id).outcome, 'failed');
});

test('same path keeps distinct captured versions and old events do not acquire a later snapshot time',()=>{
 const captured=(id,s)=>({resource:{id,version:id.repeat(64)},kind:'file',bytes:9,observedAt:at(s),source:{kind:'disk',path:'analysis.R'}});
 const a=turn('t1','First',0,10,[tool('read','Read',2,root+'/analysis.R')]);
 const b=turn('t2','Second',20,30,[tool('edit','Edit',22,root+'/analysis.R')]);
 a.evidence={records:[{key:'a',path:'analysis.R',phase:'tool',state:'captured',snapshots:[captured('a',3)]}],omitted:0,bytes:9,snapshots:1};
 b.evidence={records:[{key:'b',path:'analysis.R',phase:'tool',state:'captured',snapshots:[captured('b',23)]}],omitted:0,bytes:9,snapshots:1};
 const graph=buildWorkGraph(input([a,b],[])),versions=graph.nodes.filter(n=>n.path==='analysis.R'&&n.resource);
 assert.deepEqual(versions.map(n=>n.resource.id),['a','b']);assert.ok(versions.every(n=>n.exists===false),'retained bytes do not assert the current file still exists');assert.ok(graph.nodes.some(n=>n.path==='analysis.R'&&!n.resource&&n.gap),'a later snapshot cannot bind an earlier path observation');
 assert.equal(versions[0].capturedAt,Date.parse(at(3)));assert.equal(versions[1].capturedAt,Date.parse(at(23)));
 assert.ok(graph.edges.filter(e=>e.label==='captured observation').every(e=>e.basis==='observed'));
 assert.ok(!graph.edges.some(e=>/produced/.test(e.label)));
});

test('a turn with many outputs keeps every one of them, and all links reference kept nodes',()=>{
 const t=turn('t','Many outputs',0,20,Array.from({length:220},(_,i)=>tool('w'+i,'Write',3,root+'/results/'+i+'.csv')));
 const graph=buildWorkGraph(input([t],[]));assert.equal(graph.nodes.length,221);
 const ids=new Set(graph.nodes.map(n=>n.id));assert.ok(graph.edges.every(e=>ids.has(e.from)&&ids.has(e.to)));assert.ok(ids.has('q:c1/t'));
});

test('folding many quiet commands inspects each relation a bounded number of times', () => {
  const steps = Array.from({ length: 180 }, (_, i) => tool('c' + i, 'Bash', i + 1, 'echo ' + i));
  steps.push(tool('writes', 'Bash', 182, 'Rscript analysis.R'));
  const raw = buildWorkGraph(input([turn('t1', 'Check history', 0, 190, steps)], [{ path: 'analysis.R', category: 'code', modifiedAt: at(-1), bytes: 42 }]));
  let reads = 0;
  const edges = raw.edges.map(e => ({ ...e, get from() { reads++; return e.from; } }));
  const graph = foldVersions({ ...raw, edges });
  assert.equal(graph.nodes.find(n => n.commands)?.commands.length, 180);
  assert.ok(graph.nodes.some(n => n.command === 'Rscript analysis.R'));
  assert.equal(graph.events.length, raw.events.length);
  assert.ok(reads < edges.length * 12, reads + ' inspections of ' + edges.length + ' edges');
});

test('one message draws one card per file with every captured version, and folds commands that touched no project file', () => {
  const captured = (id, s) => ({ resource: { id, version: id.repeat(64) }, kind: 'file', bytes: 9, observedAt: at(s), source: { kind: 'disk', path: 'analysis.R' } });
  const t = turn('t1', 'Compare the ratios', 0, 60, [
    tool('w', 'Write', 2, root + '/analysis.R'),
    tool('c1', 'Bash', 4, 'python3 -c "import scipy"'),
    tool('c2', 'Bash', 6, 'ls -la'),
    tool('e1', 'Edit', 8, root + '/analysis.R'),
    tool('c3', 'Bash', 10, "Rscript - <<'RS'"),
    tool('e2', 'Edit', 12, root + '/analysis.R'),
    tool('r', 'Bash', 20, 'Rscript analysis.R')]);
  t.evidence = { records: [{ key: 'a', path: 'analysis.R', phase: 'tool', state: 'captured', snapshots: [captured('a', 3), captured('b', 9), captured('c', 13)] }], omitted: 0, bytes: 27, snapshots: 3 };
  const raw = buildWorkGraph(input([t], [{ path: 'analysis.R', bytes: 9, modifiedAt: at(12), category: 'code' }]));
  // Three captured versions, and the write before the first capture, which has none.
  assert.equal(raw.nodes.filter(n => n.path === 'analysis.R').length, 4);
  const graph = foldVersions(raw);
  const scripts = graph.nodes.filter(n => n.path === 'analysis.R');
  assert.equal(scripts.length, 1);
  assert.deepEqual(scripts[0].versions.map(v => v.resource.id), ['a', 'b', 'c'], 'every exact version stays, oldest first');
  assert.equal(scripts[0].resource.id, 'c', 'the card shows the newest');
  assert.equal(scripts[0].events.length, raw.nodes.filter(n => n.path === 'analysis.R').reduce((sum, n) => sum + n.events.length, 0));
  const others = graph.nodes.find(n => n.id === 'r:c1/t1:others');
  assert.deepEqual(others.commands.map(n => n.command), ['python3 -c "import scipy"', 'ls -la', "Rscript - <<'RS'"]);
  assert.ok(graph.nodes.some(n => n.kind === 'run' && n.command === 'Rscript analysis.R'), 'the command that ran the script stays its own card');
  const ids = new Set(graph.nodes.map(n => n.id));
  assert.ok(graph.edges.every(e => ids.has(e.from) && ids.has(e.to) && e.from !== e.to));
  assert.ok(graph.events.every(e => ids.has(e.node)));
  assert.equal(graph.events.length, raw.events.length, 'the timeline keeps every step');
  assert.ok(!graph.edges.some(e => e.label === 'captured observation' && graph.edges.some(o => o !== e && o.from === e.from && o.to === e.to)));
  // A file the message read, wrote or ran is reached by that line; its kept version needs no second one.
  for (const e of graph.edges.filter(e => e.label === 'captured observation'))
    assert.ok(!graph.edges.some(o => o.label !== 'captured observation' && o.turn === e.turn && (o.from === e.to || o.to === e.to)), 'a capture line repeats ' + e.to);
});

test('new run keys survive a missing middle and old activity keys remain addressable',()=>{
  const text={kind:'text',text:'progress',at:at(1)};
  const cmd=tool('x','Bash',5,'Rscript a.R');
  const modern={...turn('t2','modern',0,7,[{...text,seq:0},{...cmd,seq:31}]),answerStatus:'missing',nextStepSeq:32};
  const old=turn('t1','old',0,7,[text,cmd]);
  const graph=buildWorkGraph(input([old,modern],[]));
  assert.ok(graph.nodes.find(n=>n.id==='r:c1/t1:0'));
  assert.ok(graph.nodes.find(n=>n.id==='r:c1/t2:31'));
  assert.equal(graph.nodes.find(n=>n.id==='q:c1/t2').answer,undefined);
});
test('answer selection agrees across graph, continuation and Studio when the final message is lost',async()=>{
  const {studioMessages,chapters}=await import('../dist/studio-chapters.js');
  const {earlierQuestions}=await import('../dist/conversation-context.js');
  const {conversationLimits}=await import('../dist/conversation-types.js');
  const t={...turn('t3','question',0,7,[{kind:'text',seq:1,at:at(2),text:'old progress'}]),answerSeq:1,answerStatus:'missing',nextStepSeq:2};
  const group=input([t],[]);
  assert.equal(studioMessages(group.turns).some(m=>m.answer),false);
  assert.ok(!chapters(t,t.id).some(c=>c.kind==='answer'));
  assert.doesNotMatch(earlierQuestions([t],conversationLimits,12000),/old progress/);
  const partial={...t,answerStatus:'partial',steps:[{...t.steps[0],cut:true,text:'beginning'}]};
  const graph=buildWorkGraph(input([partial],[]));
  assert.match(graph.nodes.find(n=>n.id==='q:c1/t3').answer,/partial|excerpt/i);
});
