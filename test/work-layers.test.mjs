import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildWorkGraph, foldVersions, ranFiles } from '../dist/work-graph.js';
import { ancestors, buildWorkLayers, fileHistoryIndex, flows, lineCoordination, lineExploration, lineFiles, links, shownAs, support, trajectory, talksOf } from '../dist/work-layers.js';
import { layoutLayers } from '../dist/layers-layout.js';
import { notesMeaning } from '../dist/notes-meaning.js';

const root = '/work/project';
const kindOf = p => /\.(R|py)$/.test(p) ? 'code' : /\.(png|svg)$/.test(p) ? 'figures' : /^results\//.test(p) ? 'results' : /\.csv$/.test(p) ? 'data' : /\.md$/.test(p) ? 'notes' : null;
const at = s => new Date(Date.UTC(2026, 10, 11, 10, 0, s)).toISOString();
const tool = (id, name, s, detail, extra = {}) => ({ kind: 'tool', id, tool: name, at: at(s), detail, outcome: 'returned', ...extra });
const say = (s, text) => ({ kind: 'text', at: at(s), text });
const cell = (id, s) => tool(id, 'mcp__rho__rho_call', s, '', { operation: 'kernel.run' });
const turn = (id, text, sent, ended, steps, extra = {}) => ({ id, by: 'local', text, sentAt: at(sent), startedAt: at(sent), endedAt: at(ended), state: 'completed', steps, model: 'sonnet', ...extra });
const of = (conversationId, turns, title = conversationId) => turns.map(t => ({ conversationId, conversationTitle: title, agent: 'Claude Code', turn: t }));
function layers(turns, { files = [], notes = '', traces } = {}) {
  const graph = foldVersions(buildWorkGraph({ turns, files, project: { root }, kindOf, now: Date.parse(at(900)) }));
  const meanings = notesMeaning(notes);
  return { graph, meanings, layers: buildWorkLayers({ turns, graph, project: { root }, meanings, traces: traces?.(meanings), now: Date.parse(at(900)) }) };
}
const level = (l, name) => [...l.nodes.values()].filter(n => n.level === name);

test('looking up files across work lines visits each touch once per projection', () => {
  const turns = Array.from({ length: 16 }, (_, i) => of('c' + i, [
    turn('t', 'Task ' + i, 10 * i, 10 * i + 5, [
      tool('r', 'Read', 10 * i + 1, root + '/shared.csv'),
      tool('w', 'Write', 10 * i + 2, root + '/out-' + i + '.csv'),
    ]),
  ])).flat();
  const { layers: l } = layers(turns);
  const lines = l.nodes.get(l.root).children;
  assert.equal(lines.length, 16);
  let visits = 0;
  const touches = l.touches;
  l.touches = new Proxy(touches, { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
    return Reflect.get(target, key, receiver);
  } });
  for (const line of lines) {
    assert.equal(lineFiles(l, line).made.length, 1);
    assert.equal(lineFiles(l, line).used[0].path, 'shared.csv');
    assert.equal(lineExploration(l, line).readSteps, 1);
    assert.equal(lineExploration(l, line).editSteps, 1);
  }
  const history = fileHistoryIndex(l);
  assert.equal(history.lineForPath('shared.csv'), lines[0]);
  for (const line of lines) assert.equal(history.lineForPath(lineFiles(l, line).made[0].path), line);
  assert.equal(visits, touches.length);
  const next = { ...l, touches: [] };
  assert.deepEqual(lineFiles(next, lines[0]), { used: [], made: [] });
});

test('file history chooses the first maker in display order independently of the latest writer', () => {
  const lines = ['reader', 'maker', 'editor'];
  const nodes = new Map([['root', { children: lines }], ...lines.map(id => [id, { id, level: 'line' }])]);
  const touches = [
    { work: 'reader', path: 'input.csv', at: 1, makes: false },
    { work: 'editor', path: 'input.csv', at: 4, makes: true },
    { work: 'maker', path: 'input.csv', at: 2, makes: true },
    { work: 'maker', path: 'input.csv', at: 4, makes: true },
    { work: 'maker', path: 'other.csv', at: 5, makes: false, verb: 'concurrent_changed' },
  ];
  const claims = [
    { line: 'editor', paths: ['cited.csv', 'cited.csv'] },
    { line: 'maker', paths: ['cited.csv'] },
    { line: 'reader', paths: ['other.csv'] },
  ];
  const history = fileHistoryIndex({ root: 'root', nodes, touches, changes: new Map(), claims });
  assert.equal(history.lineForPath('input.csv'), 'maker');
  assert.equal(history.latestWrite.get('input.csv'), touches[1]);
  assert.equal(history.lineForPath('other.csv'), 'maker');
  assert.equal(history.latestWrite.get('other.csv'), touches[4]);
  assert.equal(history.lineForPath('cited.csv'), 'maker');
  assert.deepEqual(history.claims.get('cited.csv'), claims.slice(0, 2));
  assert.equal(history.lineForPath('unlinked.csv'), 'reader');
});

test('a command runs the script it gives to a program, and only names one it reads', () => {
  const project = { root };
  assert.deepEqual([...ranFiles('Rscript analysis.R 2>&1 | tail -20', project)], ['analysis.R']);
  assert.deepEqual([...ranFiles('cd /work/project && uv run python fit.py --out results/fit.csv', project)], ['fit.py', 'results/fit.csv']);
  assert.deepEqual([...ranFiles('rtk read analysis.R | head -80 && cat fit.py', project)], []);
  const t = turn('t1', 'Look', 0, 9, [tool('w', 'Write', 2, root + '/analysis.R'), tool('c', 'Bash', 4, 'cat analysis.R | head'), tool('r', 'Bash', 6, 'Rscript analysis.R')]);
  const graph = buildWorkGraph({ turns: of('c1', [t]), files: [], project, kindOf, now: Date.parse(at(60)) });
  assert.deepEqual(graph.edges.filter(e => e.label === 'runs' || e.label === 'named').map(e => e.label + ' ' + graph.nodes.find(n => n.id === e.to).command), ['named cat analysis.R | head', 'runs Rscript analysis.R']);
});

test('a message is its activities: looking, a script written and run until it worked, the notes, the answer', () => {
  const steps = [
    tool('a', 'Read', 1, root + '/data/x.csv'), tool('b', 'Bash', 2, 'ls -la'),
    say(3, 'I will write the analysis script now. Then run it.'),
    tool('c', 'Write', 4, root + '/analysis.R'), tool('d', 'Bash', 6, 'Rscript analysis.R'),
    tool('e', 'Edit', 7, root + '/project-notes.md'),
    cell('f', 8),
    tool('g', 'Edit', 9, root + '/analysis.R'), tool('h', 'Bash', 11, 'Rscript analysis.R', { exitCode: 1, output: { text: 'Error', bytes: 5, lines: 1, cut: false } }),
    tool('i', 'Edit', 12, root + '/project-notes.md'), tool('j', 'Edit', 13, root + '/project-notes.md'), tool('k', 'Edit', 14, root + '/project-notes.md'),
    say(15, 'Done. Ozone rises until August.'),
  ];
  const { layers: l } = layers(of('c1', [turn('t1', 'How does ozone change?', 0, 16, steps)]));
  const ask = level(l, 'ask')[0], parts = ask.children.map(id => l.nodes.get(id));
  assert.deepEqual(parts.map(p => p.kind), ['look', 'build', 'notes', 'answer']);
  assert.deepEqual(parts.map(p => p.steps), [2, 7, 3, 1]);
  // The Agent's words open what follows them; one note and one cell between two edits of the script are part of it.
  assert.equal(parts[1].title, 'Wrote analysis.R and ran it twice');
  assert.equal(parts[1].said, 'I will write the analysis script now.');
  assert.equal(parts[1].rounds, 2);
  assert.equal(parts[1].failed, 1);
  assert.equal(parts[2].title, 'Updated the project notes');
  // Nothing of the record is left out, and every step is under exactly one activity.
  assert.equal(ask.steps, steps.length);
  assert.deepEqual(trajectory(l, l.root).map(s => s.key.replace(/-\d+$/, '')).filter(k => !k.startsWith('t-')), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k']);
  assert.ok(level(l, 'step').every(s => l.nodes.get(s.parent).level === 'activity'));
});

test('a pasted passage is named by its words, not by the tags it arrives in', () => {
  const { layers: l, graph } = layers(of('c1', [turn('t1', '<pasted_content id="8ce4">\nThe margins are one cause, not several.\nMore follows.\n</pasted_content>', 0, 5, [tool('w', 'Write', 2, root + '/plan.md')])], '<pasted_content id="c32c"> What this project does'));
  assert.equal(level(l, 'ask')[0].title, 'The margins are one cause, not several.');
  assert.equal(level(l, 'line')[0].title, 'What this project does');
  assert.equal(graph.nodes.find(n => n.kind === 'question').title, 'The margins are one cause, not several.');
  // The message itself is kept as it was sent.
  assert.match(level(l, 'ask')[0].text, /^<pasted_content id="8ce4">/);
});

test('cells in a row are an activity; a long look without words stands alone', () => {
  const steps = [tool('n', 'Edit', 1, root + '/project-notes.md'), ...[2, 3, 4, 5, 6, 7].map(s => tool('l' + s, 'Bash', s, 'ls data')), cell('c1', 8), cell('c2', 9), cell('c3', 10), tool('w', 'Write', 12, root + '/plot.R')];
  const { layers: l } = layers(of('c1', [turn('t1', 'Explore', 0, 14, steps)]));
  const parts = level(l, 'ask')[0].children.map(id => l.nodes.get(id));
  assert.deepEqual(parts.map(p => p.kind + ':' + p.steps), ['notes:1', 'look:6', 'cells:3', 'build:1']);
  assert.equal(parts[0].title, 'Began the project notes');
  assert.equal(parts[2].title, 'Ran 3 cells in the live session');
});

const notes = `# Project notes

## Ozone over the summer
<!-- rho:session c1 -->

### Question

How does ozone change by month?

### Key results

- Ozone peaks in July and August. See [results/monthly.csv](results/monthly.csv).
- The trend is clear by eye.

### Choices

- Chose the mean over the median. See [results/monthly.csv](results/monthly.csv).
`;

test('lines of work: a section of the notes names one, shared files join conversations, and a line builds on another', () => {
  const notesStep = tool('n1', 'Edit', 8, root + '/project-notes.md');
  const c1 = of('c1', [turn('t1', 'How does ozone change by month?', 0, 10, [tool('r', 'Read', 1, root + '/data/air.csv'), tool('w', 'Write', 3, root + '/analysis.R'), tool('x', 'Bash', 5, 'Rscript analysis.R'), notesStep],
    { files: { changed: [{ path: 'results/monthly.csv', change: 'added', modifiedAt: at(5), bytes: 90 }], omitted: 0, partial: false },
      evidence: { records: [{ key: 'tool:n1:project-notes.md', path: 'project-notes.md', phase: 'tool:n1', requestedAt: at(8), state: 'captured', snapshots: [{ resource: { id: 'a'.repeat(64), version: 'b'.repeat(64) }, kind: 'file', bytes: 10, observedAt: at(8), source: { kind: 'disk' } }] }], omitted: 0, bytes: 10, snapshots: 1 } })], 'Ozone');
  const c2 = of('c2', [turn('t1', 'Plot the monthly means', 20, 30, [tool('r2', 'Read', 21, root + '/results/monthly.csv'), tool('w2', 'Write', 23, root + '/plot.R'), tool('x2', 'Bash', 25, 'Rscript plot.R')],
    { files: { changed: [{ path: 'results/plot.png', change: 'added', modifiedAt: at(25), bytes: 900 }], omitted: 0, partial: false } })], 'Plot');
  const c3 = of('c3', [turn('t1', 'Tidy the plot script', 40, 45, [tool('e3', 'Edit', 42, root + '/plot.R')])], 'Tidy');
  const c4 = of('c4', [turn('t1', 'What is this project?', 50, 52, [say(51, 'An ozone analysis.')])], 'Asked');
  const files = [{ path: 'results/monthly.csv', bytes: 90, modifiedAt: at(5), category: 'results' }, { path: 'results/plot.png', bytes: 900, modifiedAt: at(25), category: 'figures' }, { path: 'data/air.csv', bytes: 50, modifiedAt: at(-100), category: 'data' }];
  const { layers: l, graph } = layers([...c1, ...c2, ...c3, ...c4], { files, notes,
    traces: meanings => new Map(meanings[0].statements.map(s => [s, { written: { at: Date.parse(at(8)), turn: 'c1/t1', conversationId: 'c1', version: 1, of: 1 }, files: [] }])) });
  const lines = l.nodes.get(l.root).children.map(id => l.nodes.get(id));
  assert.deepEqual(lines.map(x => [x.title, x.children.length, !!x.quiet]), [['Ozone over the summer', 1, false], ['Plot', 2, false], ['Asked', 1, true]]);
  assert.equal(lines[0].said, 'How does ozone change by month?');
  // Between a line and its messages: its conversations, each made of its own messages. The line two
  // conversations share lists both; a line that is one conversation has one.
  assert.deepEqual(talksOf(l, lines[1].id).map(t => [t.id, t.title, t.asks.length, t.steps]), [['c2', 'Plot', 1, 3], ['c3', 'Tidy', 1, 1]]);
  assert.deepEqual(talksOf(l, lines[0].id).map(t => t.id), ['c1']);
  assert.equal(talksOf(l, lines[1].id).reduce((n, t) => n + t.steps, 0), lines[1].steps);
  // The plot line used what the ozone line made: one line builds on the other, through that file.
  assert.deepEqual(flows(l).map(f => [l.nodes.get(f.from).title, l.nodes.get(f.to).title, f.paths]), [['Ozone over the summer', 'Plot', ['results/monthly.csv']]]);
  assert.deepEqual(lineFiles(l, lines[0].id), { used: [{ path: 'data/air.csv', from: null, at: Date.parse(at(1)) }], made: [{ path: 'analysis.R', existing: false, from: null, at: Date.parse(at(3)) }, { path: 'results/monthly.csv', existing: false, from: null, at: Date.parse(at(5)) }] });
  // What the notes conclude stands on the record through the files it names.
  assert.deepEqual(l.claims.map(c => [c.kind, c.ground, c.paths]), [['finding', 'made', ['results/monthly.csv']], ['finding', 'none', []], ['choice', 'made', ['results/monthly.csv']]]);
  const wrote = l.nodes.get(l.claims[0].written);
  assert.equal(wrote.title, 'Edited project-notes.md');
  const behind = support(l, l.claims[0].paths);
  assert.deepEqual([...behind.paths].sort(), ['analysis.R', 'results/monthly.csv']);
  assert.deepEqual([...behind.work].map(id => l.nodes.get(id).title).sort(), ['Ran Rscript analysis.R', 'Wrote analysis.R']);
  assert.ok([...behind.work].every(id => ancestors(l, id).includes(lines[0].id)), 'the work behind a statement of one line stays in that line');
  // A link is carried up to the node on screen: closed, the line stands for all its steps.
  const closed = links(l, new Set());
  assert.deepEqual(closed.filter(k => k.work === lines[0].id).map(k => [k.path, k.makes, k.n]).sort(), [['analysis.R', true, 2], ['data/air.csv', false, 1], ['results/monthly.csv', true, 1]]);
  const step = [...l.nodes.values()].find(n => n.title === 'Ran Rscript analysis.R');
  assert.equal(shownAs(l, step.id, new Set()), lines[0].id);
  assert.equal(shownAs(l, step.id, new Set([lines[0].id])), step.parent && l.nodes.get(step.parent).parent);
  assert.equal(shownAs(l, step.id, new Set(ancestors(l, step.id))), step.id);
  assert.ok(graph.nodes.length > 0);

  // The page: closed, one card a line; open, a frame whose parts do not overlap and stay inside it.
  const top = layoutLayers(l, new Set());
  assert.deepEqual(top.items.filter(i => i.kind === 'line').map(i => l.nodes.get(i.ref).title), ['Ozone over the summer', 'Plot', 'Asked']);
  assert.deepEqual(top.wires.map(w => w.kind + ':' + w.label), ['flow:builds on 1 file']);
  const everything = new Set(l.nodes.keys()), scene = layoutLayers(l, everything, { figure: p => p.endsWith('.png') });
  const frames = scene.items.filter(i => i.kind === 'frame');
  assert.equal(frames.length, 3);
  for (const frame of frames) {
    const inside = scene.items.filter(i => i.line === frame.id && i.kind !== 'frame' && i.kind !== 'label');
    for (const i of inside) assert.ok(i.x >= frame.x && i.y >= frame.y && i.x + i.width <= frame.x + frame.width && i.y + i.height <= frame.y + frame.height, i.id + ' lies inside its frame');
    for (const a of inside) for (const b of inside) if (a !== b && a.column === b.column && a.kind !== 'ask' && b.kind !== 'ask') assert.ok(a.y + a.height <= b.y || b.y + b.height <= a.y || a.x + a.width <= b.x || b.x + b.width <= a.x, a.id + ' and ' + b.id + ' do not overlap');
  }
  const ids = new Set(scene.items.map(i => i.id));
  assert.ok(scene.wires.every(w => ids.has(w.from) && ids.has(w.to)), 'every line joins two things that are drawn');
  assert.ok(scene.items.filter(i => i.kind === 'step').length === level(l, 'step').length, 'opened all the way, every recorded step is drawn');
  assert.equal(scene.items.find(i => i.kind === 'file' && i.ref === 'results/plot.png').figure, true);
});

test('the shipped example: 3 lines of work over every recorded step, each finding tied to the steps that made its files', () => {
  const project = path.resolve('assets/example/bike-share-demand'), dir = path.join(project, '.rho/rho/conversations');
  const turns = [], files = [];
  (function walk(d, rel) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === '.rho' || e.name === '.git') continue; const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else files.push({ path: r, bytes: fs.statSync(path.join(d, e.name)).size, category: /^data\//.test(r) ? 'data' : kindOf(r) }); } })(project, '');
  let recorded = 0;
  for (const f of fs.readdirSync(dir).filter(f => /^c-/.test(f))) { const c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); for (const t of c.turns) { recorded += t.steps.length; turns.push({ conversationId: c.id, conversationTitle: c.agentTitle || c.title, agent: 'Claude Code', turn: t }); } }
  // The records name files by the folder the example was recorded in.
  const recordedRoot = turns.flatMap(t => t.turn.steps).map(s => /^(\/.*?)\/(?:analysis|results|data)\//.exec(s.detail ?? '')?.[1]).find(Boolean) ?? project;
  const graph = foldVersions(buildWorkGraph({ turns, files, project: { root: recordedRoot }, kindOf: p => /^data\//.test(p) ? 'data' : kindOf(p), now: Date.now() }));
  const l = buildWorkLayers({ turns, graph, project: { root: recordedRoot }, meanings: notesMeaning(fs.readFileSync(path.join(project, 'project-notes.md'), 'utf8')), now: Date.now() });
  const lines = l.nodes.get(l.root).children.map(id => l.nodes.get(id));
  assert.equal(lines.filter(x => !x.quiet).length, 3);
  assert.equal(trajectory(l, l.root).length, recorded, 'every recorded step is in the graph');
  assert.equal(l.nodes.get(l.root).steps, recorded);
  assert.ok(level(l, 'activity').length < recorded, 'consecutive steps fold into activities');
  assert.ok(Math.max(...level(l, 'activity').map(a => a.steps)) <= 10, 'no activity swallows a whole long message');
  const built = flows(l).map(f => l.nodes.get(f.from).title.split(/[ :]/)[0] + '>' + l.nodes.get(f.to).title.split(/[ :]/)[0]).sort();
  assert.deepEqual(built, ['When>Which', 'Who>Which']);
  const named = l.claims.filter(c => c.paths.length);
  assert.ok(named.length >= 1 && named.every(c => c.ground === 'made'), 'each statement that names a file names one a recorded step made');
  for (const c of named) { const behind = support(l, c.paths); assert.ok(behind.work.size > 0 && behind.work.size <= 40, c.text.slice(0, 40) + ': ' + behind.work.size + ' steps behind it'); assert.ok([...behind.work].every(id => ancestors(l, id).includes(c.line)), 'the work behind it is in its own line'); }
});

test('coordination receipts synthesize inter-line conflict/takeover flows and expose exploration breadth honestly', () => {
  const cA = of('cA', [turn('t1', 'Writer A', 1, 8, [tool('r1', 'Bash', 2, 'Rscript .rho/scratch/try_cutoffs.R', { outcome: 'failed' }), tool('r2', 'Bash', 4, 'rho file write handoff.md')])], 'Writer-A');
  const cB = of('cB', [turn('t1', 'Writer B', 5, 14, [tool('r3', 'Bash', 7, 'rho file write handoff.md')])], 'Writer-B');
  const cC = of('cC', [turn('t1', 'Takeover C', 15, 22, [tool('r4', 'Bash', 18, 'rho file write handoff.md')])], 'Takeover-C');
  const files = [{ path: 'handoff.md', bytes: 240, modifiedAt: at(20), category: 'notes' }];
  const coordinationEvents = [
    { kind: 'write-accepted', id: 'w1', at: at(4), path: 'handoff.md', principalId: 'agent:cA', sessionId: 'cA', agent: 'Codex', expectedDigest: null, actualDigest: null, newDigest: 'd1', reason: 'accepted' },
    { kind: 'write-conflict', id: 'w2', at: at(7), path: 'handoff.md', principalId: 'agent:cB', sessionId: 'cB', agent: 'Codex', expectedDigest: 'd0', actualDigest: 'd1', reason: 'stale_digest' },
    { kind: 'write-accepted', id: 'w3', at: at(10), path: 'handoff.md', principalId: 'agent:cB', sessionId: 'cB', agent: 'Codex', expectedDigest: 'd1', actualDigest: 'd1', newDigest: 'd2', reason: 'accepted' },
    { kind: 'handoff', id: 'h1', at: at(16), callerId: 'operator', sourceKind: 'sticky-note', sourceRef: 'ann-1', path: 'handoff.md', targetSessionId: 'cB', targetAgent: 'Codex', status: 'busy_held', heldBy: 'Codex Desktop', reroutedToSessionId: 'cC', reroutedToAgent: 'Codex' },
  ];
  const graph = foldVersions(buildWorkGraph({ turns: [...cA, ...cB, ...cC], files, project: { root }, kindOf, now: Date.parse(at(30)) }));
  const l = buildWorkLayers({ turns: [...cA, ...cB, ...cC], graph, project: { root }, coordinationEvents, now: Date.parse(at(30)) });
  const allLines = l.nodes.get(l.root).children.map(id => l.nodes.get(id));
  const byTitle = title => allLines.find(x => x.title === title);
  const lineA = byTitle('Writer-A'), lineB = byTitle('Writer-B'), lineC = byTitle('Takeover-C');
  assert.ok(lineA && lineB && lineC);
  // Write-accepted coordination receipts attribute handoff.md as a made file on Writer-A and Writer-B.
  assert.ok(lineFiles(l, lineA.id).made.some(f => f.path === 'handoff.md'));
  assert.ok(lineFiles(l, lineB.id).made.some(f => f.path === 'handoff.md'));
  assert.equal(fileHistoryIndex(l).lineForPath('handoff.md'), lineA.id);
  // Inter-line flows synthesize real conflict and takeover edges without cycles.
  const fl = flows(l);
  const conflictEdge = fl.find(f => f.from === lineA.id && f.to === lineB.id);
  const takeoverEdge = fl.find(f => f.from === lineB.id && f.to === lineC.id);
  assert.equal(conflictEdge?.kind, 'conflict');
  assert.equal(conflictEdge?.conflicts, 1);
  assert.equal(takeoverEdge?.kind, 'takeover');
  // Coordination stats track retries cleanly.
  assert.equal(lineCoordination(l, lineB.id).conflicts, 1);
  assert.equal(lineCoordination(l, lineB.id).retried, 1);
  assert.equal(lineCoordination(l, lineB.id).blockedHandoffs, 1);
  assert.equal(lineCoordination(l, lineC.id).takeovers, 1);
  // Anti-laundering exploration breadth exposes failed step + .rho/scratch path honestly.
  const expA = lineExploration(l, lineA.id);
  assert.equal(expA.failedSteps, 1);
  assert.ok(expA.scratchPaths.includes('.rho/scratch/try_cutoffs.R'));
  // Layout emits typed conflict + takeover wires and produces a multi-column DAG (not a flat disconnected grid).
  const scene = layoutLayers(l, new Set());
  assert.ok(scene.wires.some(w => w.flowKind === 'conflict'));
  assert.ok(scene.wires.some(w => w.flowKind === 'takeover'));
  const cardA = scene.items.find(i => i.id === lineA.id);
  const cardB = scene.items.find(i => i.id === lineB.id);
  const cardC = scene.items.find(i => i.id === lineC.id);
  assert.ok(cardA.x < cardB.x && cardB.x < cardC.x, 'DAG ranks flow left-to-right along conflict -> takeover chain');
});

test('lineExploration relativizes absolute paths under /tmp or /scratch project roots and excludes out-of-project /tmp files', () => {
  // 1. HPC container workspace rooted under /tmp (e.g. /dev/shm bound to /tmp)
  const tmpRoot = '/tmp/codar-trial/workspace';
  const turnsTmp = of('cTmp', [turn('t1', 'Analyze T18', 1, 10, [
    tool('s1', 'Read', 2, '/tmp/codar-trial/workspace/submission/figures/B1.png'),
    tool('s2', 'Bash', 3, 'python3 /tmp/codar-trial/workspace/.rho/scratch/sens.py --out=/tmp/codar-trial/workspace/submission/answer.json --cfg=/tmp/gateway-settings.json'),
    tool('s3', 'Bash', 4, 'python3 /tmp/codar-trial/workspace/tmp/debug.py'),
    tool('s4', 'Bash', 5, 'cat /tmp/outside-harness.log'),
  ])], 'HPC tmp root');
  const filesTmp = [
    { path: 'submission/figures/B1.png', bytes: 1024, modifiedAt: at(2), category: 'figures' },
    { path: 'submission/answer.json', bytes: 512, modifiedAt: at(3), category: 'results' },
  ];
  const gTmp = foldVersions(buildWorkGraph({ turns: turnsTmp, files: filesTmp, project: { root: tmpRoot }, kindOf, now: Date.parse(at(12)) }));
  const lTmp = buildWorkLayers({ turns: turnsTmp, graph: gTmp, project: { root: tmpRoot }, now: Date.parse(at(12)) });
  const lineTmp = lTmp.nodes.get(lTmp.root).children.map(id => lTmp.nodes.get(id))[0];
  const expTmp = lineExploration(lTmp, lineTmp.id);
  assert.deepEqual(expTmp.scratchPaths, ['.rho/scratch/sens.py', 'tmp/debug.py']);
  assert.ok(!expTmp.scratchPaths.some(p => p.includes('B1.png') || p.includes('answer.json') || p.includes('gateway-settings') || p.includes('outside-harness')));

  // 2. HPC Lustre workspace rooted under /scratch
  const scratchRoot = '/scratch/lab/study';
  const turnsScratch = of('cScr', [turn('t1', 'Analyze Omics', 1, 10, [
    tool('s1', 'Write', 2, '/scratch/lab/study/answers/lineage_regulators.json'),
    tool('s2', 'Bash', 3, 'python3 scratch/de.py'),
  ])], 'HPC scratch root');
  const filesScratch = [{ path: 'answers/lineage_regulators.json', bytes: 256, modifiedAt: at(2), category: 'results' }];
  const gScr = foldVersions(buildWorkGraph({ turns: turnsScratch, files: filesScratch, project: { root: scratchRoot }, kindOf, now: Date.parse(at(12)) }));
  const lScr = buildWorkLayers({ turns: turnsScratch, graph: gScr, project: { root: scratchRoot }, now: Date.parse(at(12)) });
  const lineScr = lScr.nodes.get(lScr.root).children.map(id => lScr.nodes.get(id))[0];
  assert.deepEqual(lineExploration(lScr, lineScr.id).scratchPaths, ['scratch/de.py']);

  // 3. macOS /private/tmp <-> /tmp root alias
  const macRoot = '/private/tmp/rho-mac-study';
  const turnsMac = of('cMac', [turn('t1', 'Check mac alias', 1, 10, [
    tool('s1', 'Read', 2, '/tmp/rho-mac-study/submission/report.md'),
    tool('s2', 'Bash', 3, 'Rscript /tmp/rho-mac-study/.rho/scratch/alt.R'),
  ])], 'macOS tmp alias');
  const gMac = foldVersions(buildWorkGraph({ turns: turnsMac, files: [], project: { root: macRoot }, kindOf, now: Date.parse(at(12)) }));
  const lMac = buildWorkLayers({ turns: turnsMac, graph: gMac, project: { root: macRoot }, now: Date.parse(at(12)) });
  const lineMac = lMac.nodes.get(lMac.root).children.map(id => lMac.nodes.get(id))[0];
  assert.deepEqual(lineExploration(lMac, lineMac.id).scratchPaths, ['.rho/scratch/alt.R']);
});
