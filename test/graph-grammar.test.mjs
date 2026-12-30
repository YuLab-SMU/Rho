import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { compileAtomicGraph, computeBlastRadius, recommendTopologyFromProfile } from '../dist/graph/grammar.js';
import { layoutTopology } from '../dist/graph/topology-layout.js';

const execFileAsync = promisify(execFile);

function emptyLayers(extra = {}) {
  const root = {
    id: 'w:root', level: 'workspace', parent: null, children: [],
    title: 'Workspace', start: 0, end: 0, running: false, steps: 0, failed: 0,
  };
  return {
    root: 'w:root',
    nodes: new Map([['w:root', root]]),
    touches: [],
    artifacts: new Map(),
    claims: [],
    changes: new Map(),
    coordinationEvents: [],
    ...extra,
  };
}

test('compileAtomicGraph cold-starts from static scriptAst and separates distinct node silhouettes', () => {
  const layers = emptyLayers();
  const scriptAst = new Map([
    ['scripts/run_dge.R', { staticReads: ['data/counts.csv'], staticWrites: ['results/dge.csv', 'results/pca.png'] }],
  ]);
  const graph = compileAtomicGraph(layers, { scriptAst });
  assert.equal(graph.nodes.length, 4);
  assert.equal(graph.edges.length, 3);
  assert.equal(graph.nodeById.get('file:data/counts.csv')?.primitive, 'scaled-data');
  assert.equal(graph.nodeById.get('file:scripts/run_dge.R')?.primitive, 'transform-code');
  assert.equal(graph.nodeById.get('file:results/dge.csv')?.primitive, 'artifact-output');
  assert.equal(graph.nodeById.get('file:results/pca.png')?.primitive, 'artifact-figure');
  assert.equal(graph.profile.recommendedTopology, 'catchment');
});

test('compileAtomicGraph exposes scratch exploration thicket and recommends ramification topology', () => {
  const layers = emptyLayers({
    coordinationEvents: [
      { kind: 'write-accepted', id: 'w1', at: '2026-12-29T10:00:00Z', path: '.rho/scratch/try1.R', principalId: 'agent:codex', sessionId: 'codex-1', agent: 'Codex', expectedDigest: null, actualDigest: null, newDigest: 'a', reason: 'accepted' },
      { kind: 'write-accepted', id: 'w2', at: '2026-12-29T10:00:05Z', path: '.rho/scratch/try2.R', principalId: 'agent:codex', sessionId: 'codex-1', agent: 'Codex', expectedDigest: null, actualDigest: null, newDigest: 'b', reason: 'accepted' },
      { kind: 'write-accepted', id: 'w3', at: '2026-12-29T10:00:10Z', path: '.rho/scratch/try3.rds', principalId: 'agent:codex', sessionId: 'codex-1', agent: 'Codex', expectedDigest: null, actualDigest: null, newDigest: 'c', reason: 'accepted' },
      { kind: 'write-accepted', id: 'w4', at: '2026-12-29T10:00:15Z', path: 'results/final.csv', principalId: 'agent:codex', sessionId: 'codex-1', agent: 'Codex', expectedDigest: null, actualDigest: null, newDigest: 'd', reason: 'accepted' },
    ],
  });
  const graph = compileAtomicGraph(layers);
  assert.equal(graph.profile.scratchCount, 3);
  assert.equal(graph.profile.recommendedTopology, 'ramification');
  const scene = layoutTopology(graph, 'ramification');
  assert.ok(scene.regions.some(r => r.labelKey === 'scratch-thicket'));
});

test('compileAtomicGraph merges coordination sessions into matching work lines and detects shared bridge hubs', () => {
  const root = { id: 'w:root', level: 'workspace', parent: null, children: ['l:a', 'l:b', 'l:c'], title: 'Workspace', start: 0, end: 0, running: false, steps: 0, failed: 0 };
  const mkLine = (id, title) => ({ id, level: 'line', parent: 'w:root', children: [], title, start: 1, end: 2, running: false, steps: 2, failed: 0 });
  const layers = emptyLayers({
    nodes: new Map([
      ['w:root', root],
      ['l:a', mkLine('l:a', 'Team Alpha')],
      ['l:b', mkLine('l:b', 'Team Beta')],
      ['l:c', mkLine('l:c', 'Team Gamma')],
    ]),
    coordinationEvents: [
      { kind: 'write-accepted', id: 'e1', at: '2026-12-29T10:00:00Z', path: 'scripts/a.R', principalId: 'agent:a', sessionId: 'a', agent: 'Team Alpha', expectedDigest: null, actualDigest: null, newDigest: '1', reason: 'accepted' },
      { kind: 'write-accepted', id: 'e2', at: '2026-12-29T10:00:01Z', path: 'scripts/b.R', principalId: 'agent:b', sessionId: 'b', agent: 'Team Beta', expectedDigest: null, actualDigest: null, newDigest: '2', reason: 'accepted' },
      { kind: 'write-accepted', id: 'e3', at: '2026-12-29T10:00:02Z', path: 'scripts/c.R', principalId: 'agent:c', sessionId: 'c', agent: 'Team Gamma', expectedDigest: null, actualDigest: null, newDigest: '3', reason: 'accepted' },
    ],
  });
  const scriptAst = new Map([
    ['scripts/a.R', { staticReads: ['data/shared.csv'], staticWrites: ['results/a1.csv', 'results/a2.csv', 'results/a3.png'] }],
    ['scripts/b.R', { staticReads: ['data/shared.csv'], staticWrites: ['results/b1.csv', 'results/b2.csv', 'results/b3.png'] }],
    ['scripts/c.R', { staticReads: ['data/shared.csv'], staticWrites: ['results/c1.csv', 'results/c2.csv', 'results/c3.png'] }],
  ]);
  const graph = compileAtomicGraph(layers, { scriptAst });
  // Must NOT create duplicate agent nodes for Team Alpha/Beta/Gamma!
  assert.equal(graph.nodes.filter(n => n.entityKind === 'agent').length, 3);
  assert.equal(graph.nodeById.get('file:data/shared.csv')?.isBridgeHub, true);
  assert.equal(graph.profile.recommendedTopology, 'communities');

  // Verify 2-hop blast radius from shared dataset reaches all 3 scripts and all 9 outputs!
  const blast = computeBlastRadius(graph, 'file:data/shared.csv');
  assert.ok(blast);
  assert.equal(blast.downstream1.length, 3);
  assert.equal(blast.downstream2.length, 9);

  // Verify zero label collisions in all 4 spatial layouts
  for (const topo of ['catchment', 'ramification', 'communities', 'radial']) {
    const scene = layoutTopology(graph, topo, { focalId: 'file:data/shared.csv' });
    const vis = [...scene.annotations.values()].filter(a => a.visibleAtMeso && !a.dropped);
    for (let i = 0; i < vis.length; i++) {
      for (let j = i + 1; j < vis.length; j++) {
        const a = vis[i], b = vis[j];
        const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        assert.ok(!(ox > 0 && oy > 0), `Overlap in ${topo}: ${a.nodeId} vs ${b.nodeId}`);
      }
    }
  }
});

test('recommendTopologyFromProfile selects arcs for concurrent contention and radial for star hubs', () => {
  const base = {
    nodeCount: 12, edgeCount: 14, agentCount: 3, fileCount: 9, claimCount: 0,
    scratchCount: 0, failedSteps: 0, supersededCount: 0, conflictedClaims: 0, updatedLaterClaims: 0,
    writeConflicts: 2, blockedHandoffs: 1, reroutedHandoffs: 1, overlapRatio: 0.4,
    communityCount: 2, hubConcentration: 0.3, branchingRatio: 0, topHub: null, communities: [],
  };
  assert.equal(recommendTopologyFromProfile(base).topology, 'arcs');
  assert.equal(recommendTopologyFromProfile({
    ...base, writeConflicts: 0, blockedHandoffs: 0, reroutedHandoffs: 0, overlapRatio: 0,
    hubConcentration: 0.72, communityCount: 1,
    topHub: { nodeId: 'file:data/hub.csv', label: 'hub.csv', entityKind: 'data', degree: 10, weight: 12, conflicts: 0, path: 'data/hub.csv' },
  }).topology, 'radial');
});

test('rho graph topology and impact CLI commands expose symmetric grammar and blast radius', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-grammar-cli-'));
  try {
    await fs.mkdir(path.join(dir, 'data'), { recursive: true });
    await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(dir, 'results'), { recursive: true });
    await fs.writeFile(path.join(dir, 'data/cohort.csv'), 'id,val\n1,10\n');
    await fs.writeFile(path.join(dir, 'scripts/model.R'), 'df <- read.csv("data/cohort.csv")\nwrite.csv(df, "results/pred.csv")\n');
    await fs.writeFile(path.join(dir, 'results/pred.csv'), 'id,pred\n1,0.9\n');

    const cli = path.resolve('dist/cli.js');
    const topoRes = await execFileAsync(process.execPath, [cli, 'graph', 'topology', dir, '--json']);
    const topo = JSON.parse(topoRes.stdout);
    assert.equal(topo.profile.nodeCount, 3);
    assert.equal(topo.profile.recommendedTopology, 'catchment');

    const impRes = await execFileAsync(process.execPath, [cli, 'graph', 'impact', dir, '--path', 'data/cohort.csv', '--json']);
    const imp = JSON.parse(impRes.stdout);
    assert.equal(imp.focal.path, 'data/cohort.csv');
    assert.equal(imp.downstream1.length, 1);
    assert.equal(imp.downstream2.length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
