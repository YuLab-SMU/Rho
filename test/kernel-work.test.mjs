import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notebookWork } from '../dist/kernel-work.js';
import { consoleCommandWork } from '../dist/terminal-work.js';
import { buildWorkGraph, foldVersions } from '../dist/work-graph.js';
import { buildWorkLayers, trajectory } from '../dist/work-layers.js';

const root = '/work/project';
const at = s => new Date(Date.UTC(2026, 10, 11, 10, 0, s)).toISOString();
const cell = (id, s, code, extra = {}) => ({ cellId: id, changeId: id, by: 'browser:local', sessionId: 'session-1', language: 'python', code, purpose: null,
  queuedAt: at(s), startedAt: at(s), endedAt: at(s + 1), state: 'done', number: s, outputs: [], bytes: 0, kept: 0, cut: false, interrupt: null, problem: null, ...extra });
const kindOf = path => path.startsWith('results/') ? 'results' : path.startsWith('data/') ? 'data' : path.endsWith('.py') ? 'code' : null;

test('human Notebook cells become one person work line without duplicating the timeline answer', () => {
  const cells = [
    cell('k-1', 1, 'import pandas as pd\ndf = pd.read_csv("data/input.csv")', { files: [{ path: 'data/input.csv', how: 'read' }] }),
    cell('k-2', 3, 'df.to_csv("results/out.csv", index=False)', { files: [{ path: 'results/out.csv', how: 'wrote' }] }),
    { ...cell('k-agent', 5, 'print("Agent")'), by: 'agent:one' },
  ];
  const turns = notebookWork(cells);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].person, true);
  assert.deepEqual(turns[0].kernelCells, ['k-1', 'k-2']);
  assert.equal(turns[0].turn.steps.length, 2);
  assert.deepEqual(turns[0].turn.files.changed.map(file => file.path), ['results/out.csv']);

  const named = notebookWork(cells.map(item => ({ ...item, notebook: 'nb-growth' })), { 'nb-growth': 'Growth analysis' });
  assert.equal(named[0].conversationTitle, 'Growth analysis');

  const files = [
    { path: 'data/input.csv', bytes: 30, modifiedAt: at(0), category: 'data' },
    { path: 'results/out.csv', bytes: 40, modifiedAt: at(4), category: 'results' },
  ];
  const graph = foldVersions(buildWorkGraph({ turns, files, project: { root }, kindOf, now: Date.parse(at(20)) }));
  assert.ok(graph.turns[0].person);
  assert.equal(graph.events.filter(event => event.action === 'ask').length, 0);
  assert.equal(graph.events.filter(event => event.action === 'answer').length, 0);
  assert.equal(graph.nodes.filter(node => node.kind === 'run').length, 2);

  const layers = buildWorkLayers({ turns, graph, project: { root }, now: Date.parse(at(20)) });
  const lines = layers.nodes.get(layers.root).children.map(id => layers.nodes.get(id));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].person, true);
  assert.equal(layers.nodes.get(layers.root).steps, 2);
  assert.equal(trajectory(layers, layers.root).length, 2);
});

test('includeExternal surfaces unclaimed operator and external Agent cells without double-counting claimed conversation cells', () => {
  const cells = [
    cell('k-op', 1, 'df = pd.read_csv("data/co2.csv")', { by: 'operator', files: [{ path: 'data/co2.csv', how: 'read' }] }),
    cell('k-ext', 4, 'df.to_csv("results/summary.csv")', { by: 'agent:cdea9be8', files: [{ path: 'results/summary.csv', how: 'wrote' }] }),
    cell('k-claimed-id', 8, 'print("inside native session")', { by: 'agent:native1' }),
    cell('k-claimed-win', 12, 'print("inside owned ACP")', { by: 'agent:acp1' }),
  ];
  const existingTurns = [
    {
      conversationId: 'c-native',
      conversationTitle: 'Claude session',
      agent: 'Claude Code',
      turn: {
        id: 't1', by: 'person', text: 'Run it', sentAt: at(7), startedAt: at(7), endedAt: at(10), state: 'completed',
        steps: [{ kind: 'tool', id: 's1', at: at(9), tool: 'rho_call', operation: 'kernel.run', detail: 'kernel.run', output: { text: 'cellId: k-claimed-id' }, outcome: 'returned' }],
      },
    },
    {
      conversationId: 'c-acp',
      conversationTitle: 'ACP session',
      agent: 'Claude Code',
      turn: {
        id: 't1', by: 'person', text: 'Run ACP', sentAt: at(11), startedAt: at(11), endedAt: at(14), state: 'completed',
        steps: [{ kind: 'tool', id: 's2', at: at(12), tool: 'run', operation: 'kernel.run', detail: 'print("inside owned ACP")', outcome: 'returned' }],
      },
    },
  ];
  const turns = notebookWork(cells, {}, {
    includeExternal: true,
    existingTurns,
    owners: [{ conversationId: 'c-acp', principal: 'agent:acp1' }],
    principalName: p => p === 'agent:cdea9be8' ? 'promo-agent' : p,
  });
  assert.equal(turns.length, 2);
  const opTurn = turns.find(t => t.turn.by === 'operator');
  const extTurn = turns.find(t => t.turn.by === 'agent:cdea9be8');
  assert.ok(opTurn && opTurn.person === true && opTurn.agent === 'Operator');
  assert.ok(extTurn && !extTurn.person && extTurn.agent === 'promo-agent' && extTurn.conversationTitle === 'promo-agent · Notebook');
  assert.deepEqual(extTurn.kernelCells, ['k-ext']);
  assert.deepEqual(extTurn.turn.files.changed.map(f => f.path), ['results/summary.csv']);

  // Non-interactive console.run records also surface symmetrically when unclaimed.
  const withConsole = consoleCommandWork(turns, [
    { commandId: 'cmd-1', command: 'Rscript analysis.R', cwd: root, by: 'operator', startedAt: at(20), endedAt: at(21), state: 'exited', exit: { code: 0, signal: null }, problem: null },
  ], [], p => p, Date.parse(at(30)));
  assert.equal(withConsole.length, 3);
  assert.equal(withConsole[2].agent, 'Operator');
  assert.equal(withConsole[2].turn.steps[0].outcome, 'returned');
  assert.equal(withConsole[2].turn.steps[0].operation, 'console.run');
});
