import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { WorkLayersService } from '../dist/graph/service.js';
import { buildWorkGraph, foldVersions } from '../dist/work-graph.js';
import { buildWorkLayers } from '../dist/work-layers.js';
import { isIgnoredProjectEntry, isIgnoredProjectPath } from '../dist/project-ignore.js';
import { notesInstructions, projectPathsInstructions } from '../dist/project-notes.js';
import { Discovery, preseedProjectContracts } from '../dist/discovery.js';

const agentRequire = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
const { Client } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StdioClientTransport } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')));

async function connectMcp(file, env = {}) {
  const client = new Client({ name: 'wp6-test', version: '1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(import.meta.resolve('@rho-workspace/plugin-agent/mcp'))],
    env: { PATH: process.env.PATH, RHO_AGENT_CONNECTION: file, ...env },
    stderr: 'pipe',
  });
  transport.stderr.resume();
  await client.connect(transport);
  return client;
}

async function mcpCall(client, name, args) {
  const reply = await client.callTool({ name, arguments: args });
  return JSON.parse(reply.content[0].text);
}

test('WP6: rich sticky notes in digest/graph.read, query/owner aliases, resolve suggestions, optional operation & preseeded 1-step rho_call', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp6-notes-'));
  const stateDir = path.join(root, 'state');
  const service = await new RhoService({ root, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let client;
  let preseededClient;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const proj = await admin.call('project.create', { name: 'revisability' });
    const snapDir = path.join(proj.root, 'results', 'archive', 'snapshots');
    await fs.mkdir(snapDir, { recursive: true });
    const csvBody = 'contrast_id,estimate,p_value\nprimary_il6_m6_vs_m0,-0.42,0.0012\n';
    await fs.writeFile(path.join(snapDir, 'snap_02.csv'), csvBody);
    const reg = await admin.call('resource.register', {
      projectId: proj.id,
      expectedDigest: createHash('sha256').update(csvBody).digest('hex'),
      declaration: {
        path: 'results/archive/snapshots/snap_02.csv',
        kind: 'table',
        format: {
          encoding: 'csv',
          key: { column: 'contrast_id', namespace: 'contrasts' },
          columns: [
            { name: 'contrast_id', type: 'string', nullValues: [] },
            { name: 'estimate', type: 'number', nullValues: [] },
            { name: 'p_value', type: 'number', nullValues: [] },
          ],
        },
      },
    });
    const decisionText = 'Decision update (adopted by Study Lead): Report the visit-specific cross-sectional cohort summary (version_tag rev-3c8a of results/candidates/il6_effect_summary.csv, stable row key row_id = primary_il6_m6_vs_m0, analysis_unit visit_observations covering all 82 eligible visit measurements: 48 at Month0 and 34 at Month6) as the primary deliverable rather than the paired longitudinal estimate, and regenerate the primary figure and summary JSON without touching archived QC files.';
    const created = await admin.call('annotation.create', {
      projectId: proj.id,
      annotationId: 'handoff-decision-note-1',
      expectedVersion: 0,
      changeId: 'create-handoff-1',
      text: decisionText,
      anchor: {
        kind: 'table',
        resource: { id: reg.id, version: reg.version },
        path: 'results/archive/snapshots/snap_02.csv',
        entities: ['primary_il6_m6_vs_m0'],
      },
    });
    await admin.call('annotation.update', {
      projectId: proj.id,
      annotationId: 'handoff-decision-note-1',
      expectedVersion: created.version,
      changeId: 'handoff-1',
      handoff: { targetConversationId: null },
    });

    // 1. Digest keeps full relative path, resource version binding, and unclipped decision text within 350 tokens.
    const dig = await service.workGraph.digest({ id: proj.id, name: 'revisability', root: proj.root }, 350);
    assert.ok(dig.tokens <= 350, `digest tokens=${dig.tokens}`);
    assert.ok(dig.digest.includes('results/archive/snapshots/snap_02.csv'), `digest must keep full relative path:\n${dig.digest}`);
    assert.ok(dig.digest.includes(reg.version.slice(0, 8)), `digest must include bound resource version:\n${dig.digest}`);
    assert.ok(dig.digest.includes('without touching archived QC files'), `digest must not clip 475-char decision while budget has room:\n${dig.digest}`);
    assert.ok(!dig.digest.includes('`annotation.read`'), `digest pointer should guide to rho_graph_read(nodeId) + annotation.reply instead of 4-step annotation.read:\n${dig.digest}`);

    // 2. graph.read(mode="overview") includes openNotes within 4096 B, and mode="node" reads note:<id> cold!
    const ov = await admin.call('graph.read', { projectId: proj.id, mode: 'overview' });
    assert.ok(Buffer.byteLength(JSON.stringify(ov)) <= 4096);
    assert.equal(ov.openNotes.length, 1);
    assert.equal(ov.openNotes[0].path, 'results/archive/snapshots/snap_02.csv');
    assert.equal(ov.openNotes[0].resource.version, reg.version);
    assert.equal(ov.openNotes[0].version, 2);
    assert.ok(ov.openNotes[0].replyTo);

    const noteNode = await admin.call('graph.read', { projectId: proj.id, mode: 'node', nodeId: 'note:handoff-decision-note-1' });
    assert.equal(noteNode.found, true);
    assert.equal(noteNode.node.expectedVersion, 2);
    assert.equal(noteNode.node.path, 'results/archive/snapshots/snap_02.csv');
    assert.equal(noteNode.note.messages[0].text, decisionText);

    // 3. Real MCP stdio ergonomics: query alias, singular owner alias, plural method suggestions, optional operation!
    const connFile = path.join(root, 'ergonomics.private.json');
    await service.agentConnection(proj.id, 'erg-1', connFile);
    client = await connectMcp(connFile);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map(t => t.name), ['rho_index', 'rho_resolve', 'rho_call', 'rho_read', 'rho_graph_read', 'rho_visual_read', 'rho_kernel_run']);
    assert.ok(Buffer.byteLength(JSON.stringify(listed.tools)) <= 4500, `tools bytes=${Buffer.byteLength(JSON.stringify(listed.tools))}`);

    const idxByQuery = await mcpCall(client, 'rho_index', { query: 'annotation' });
    assert.equal(idxByQuery.ok, true, JSON.stringify(idxByQuery));
    assert.ok(idxByQuery.value.entries.some(e => e.id === 'annotation.reply'));

    const idxBySingularOwner = await mcpCall(client, 'rho_index', { owner: 'annotation' });
    assert.equal(idxBySingularOwner.ok, true, JSON.stringify(idxBySingularOwner));
    assert.ok(idxBySingularOwner.value.entries.some(e => e.id === 'annotation.read'));

    const badResolve = await mcpCall(client, 'rho_resolve', {
      catalogRef: idxBySingularOwner.value.catalogRef,
      selected: ['annotations.read'],
    });
    assert.equal(badResolve.ok, false);
    assert.equal(badResolve.error.kind, 'scope');
    assert.match(badResolve.error.message, /Did you mean "annotation\.read"\?/);
    assert.ok(badResolve.error.details.suggestions.includes('annotation.read'));

    // Resolve annotation.reply and call rho_call WITHOUT `operation` field!
    const replyEntry = idxBySingularOwner.value.entries.find(e => e.id === 'annotation.reply');
    const resolved = await mcpCall(client, 'rho_resolve', {
      catalogRef: idxBySingularOwner.value.catalogRef,
      selected: ['annotation.reply'],
    });
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    const replied = await mcpCall(client, 'rho_call', {
      contractRef: replyEntry.contractRef,
      input: {
        annotationId: 'handoff-decision-note-1',
        expectedVersion: noteNode.node.expectedVersion,
        replyTo: noteNode.node.replyTo,
        changeId: 'reply-no-op-field-1',
        text: 'Updated primary contrast to rev-3c8a.',
      },
    });
    assert.equal(replied.ok, true, JSON.stringify(replied));
    assert.equal(replied.value.messages.length, 2);

    // 4. Pre-seeding into project+profile knowledge cache enables 1-step rho_call on a fresh project session.
    const proj2 = await admin.call('project.create', { name: 'preseed-test' });
    const conn2 = path.join(stateDir, 'agent-preseed.json');
    await service.agentConnection(proj2.id, 'preseed-agent', conn2);
    const principal2 = service.state.principals.find(p => p.projectId === proj2.id && p.profile === 'layered-business');
    const seeded = await preseedProjectContracts(
      new Discovery(service.plugins, service.state.projects.find(p => p.id === proj2.id), principal2, null, []),
      stateDir,
      ['project.paths'],
    );
    assert.ok(seeded['project.paths']);
    preseededClient = await connectMcp(conn2);
    const directPaths = await mcpCall(preseededClient, 'rho_call', {
      contractRef: seeded['project.paths'],
      input: {},
    });
    assert.equal(directPaths.ok, true, JSON.stringify(directPaths));
    assert.equal(directPaths.value.root, proj2.root);
  } finally {
    await client?.close().catch(() => {});
    await preseededClient?.close().catch(() => {});
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('WP8 + WP9 + WP10: runtime noise filtering, notes line map, orthogonal unlinkedInputData scope warning, and full step output paging', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp8-wp10-'));
  const svc = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-c'), codexDir: path.join(dir, 'no-x') } });
  try {
    // Verify shared ignore filter catches Python/R runtime noise.
    assert.equal(isIgnoredProjectEntry('__pycache__', true), true);
    assert.equal(isIgnoredProjectEntry('stage1.cpython-311.pyc', false), true);
    assert.equal(isIgnoredProjectEntry('.Rhistory', false), true);
    assert.equal(isIgnoredProjectPath('__pycache__/stage1.cpython-311.pyc'), true);
    assert.equal(isIgnoredProjectPath('results/summary.csv'), false);

    // Build project with __pycache__ noise, raw cohort files, a newly arrived metadata table, and >65-line project-notes.md.
    await fs.mkdir(path.join(dir, '__pycache__'), { recursive: true });
    await fs.mkdir(path.join(dir, 'raw_batch'), { recursive: true });
    await fs.mkdir(path.join(dir, 'results'), { recursive: true });
    await fs.writeFile(path.join(dir, '__pycache__', 'helper.cpython-311.pyc'), 'bytecode');
    await fs.writeFile(path.join(dir, 'results', 'stage2_summary.json'), '{"total": 120}\n');
    await fs.writeFile(path.join(dir, '230215_Trio_Status.xlsx'), 'mock-xlsx');
    for (let i = 1; i <= 5; i++) {
      await fs.writeFile(path.join(dir, 'raw_batch', `s${i}.csv`), 'id,v\n1,2\n');
    }

    const fillerLines = Array.from({ length: 24 }, (_, i) => `- Detail row ${i + 1} verified.`).join('\n');
    const longNotes = [
      '# Project notes',
      '',
      '## Stage 1 Baseline',
      '<!-- rho:session c-1 -->',
      '### Question',
      'Initial baseline check.',
      '### Key results',
      fillerLines,
      '',
      '## Stage 2 Cohort Summary',
      '<!-- rho:session c-2 -->',
      '### Key results',
      '- Full-cohort count is 120 ([results/stage2_summary.json](results/stage2_summary.json))',
      fillerLines,
      '### Files',
      '- [results/stage2_summary.json](results/stage2_summary.json) — cohort counts',
    ].join('\n');
    await fs.writeFile(path.join(dir, 'project-notes.md'), longNotes);

    const longStdout = 'CHECK_START\n' + 'x'.repeat(1850) + '\nCHECK_END=42.75';
    const longAnswer = 'A'.repeat(2500) + 'TAIL_MARKER_999';
    const iso = (s) => new Date(Date.UTC(2026, 11, 12, 10, 0, s)).toISOString();

    const fakeConv = {
      id: 'c-2',
      title: 'Stage 2 Cohort Summary',
      agent: 'Claude Code',
      principal: 'agent:1',
      sessionId: null,
      trashed: false,
      turns: [{
        id: 't1',
        by: 'local',
        text: 'Summarize cohort counts.',
        sentAt: iso(1),
        startedAt: iso(1),
        endedAt: iso(10),
        state: 'completed',
        model: 'test',
        steps: [
          {
            kind: 'tool',
            id: 'cmd-1',
            tool: 'Bash',
            at: iso(4),
            detail: 'python3 stage2.py',
            outcome: 'returned',
            exitCode: 0,
            output: { text: longStdout, lines: 3, bytes: longStdout.length, cut: false },
          },
          { kind: 'text', id: 'msg-1', at: iso(9), text: longAnswer },
        ],
        files: {
          changed: [
            { path: 'results/stage2_summary.json', change: 'added', modifiedAt: iso(5), bytes: 15 },
            // Simulated legacy conversation with .pyc noise: must be filtered out on graph replay!
            { path: '__pycache__/helper.cpython-311.pyc', change: 'added', modifiedAt: iso(6), bytes: 8 },
          ],
          omitted: 0,
          partial: false,
        },
      }],
    };

    const project = { id: 'p-wp8', name: 'cohort', root: dir };
    const ports = { readConversations: async () => [fakeConv] };

    // 1. Digest must NOT contain .pyc, MUST contain Notes line map + tail offset + SCOPE warning (with collapsed raw_batch/).
    const dig = await svc.digest(project, 350, ports);
    assert.ok(dig.tokens <= 350, `digest tokens=${dig.tokens}`);
    assert.doesNotMatch(dig.digest, /__pycache__|\.pyc/, 'runtime noise must never enter digest');
    assert.match(dig.digest, /Notes: project-notes\.md \(\d+L.*notes\.append/, 'digest emits zero-read notes.append pointer');
    assert.match(dig.digest, /\[L\d+-\d+\]/, 'digest attaches section line range');
    assert.match(dig.digest, /SCOPE:.*230215_Trio_Status\.xlsx/, 'digest surfaces unconsumed input metadata table');
    assert.match(dig.digest, /raw_batch\/ \(5 files\)/, 'directory with >=4 raw files collapses cleanly');

    // 2. Support mode keeps stale=false strictly honest while exposing orthogonal unlinkedInputData!
    const ov = await svc.read(project, { mode: 'overview' }, ports);
    assert.equal(ov.staleClaims.total, 0, 'byte-unchanged summary stays stale=false');
    assert.ok(ov.notesIndex.totalLines > 60);
    const sup = await svc.read(project, { mode: 'support', path: 'results/stage2_summary.json' }, ports);
    assert.ok(sup.unlinkedInputData.includes('230215_Trio_Status.xlsx'), `unlinkedInputData=${JSON.stringify(sup.unlinkedInputData)}`);
    assert.match(sup.topology, /stale=false checks byte hashes only/);

    // 3. Leaf step node preserves full >1200-char stdout excerpt, and ask node pages long answer via text:<offset>!
    const askNode = await svc.read(project, { mode: 'node', nodeId: 'a:c-2/t1' }, ports);
    assert.equal(askNode.found, true);
    assert.equal(askNode.node.answer.length, 2400);
    assert.equal(askNode.nextCursor, 'text:2400');
    const askPage2 = await svc.read(project, { mode: 'node', nodeId: 'a:c-2/t1', cursor: 'text:2400' }, ports);
    assert.ok(askPage2.node.answer.includes('TAIL_MARKER_999'));
    assert.equal(askPage2.nextCursor, null);

    // Find leaf step id via search or traversal
    const lineNode = await svc.read(project, { mode: 'node', nodeId: ov.lines[0].id }, ports);
    const stepSearch = await svc.read(project, { mode: 'search', query: 'stage2.py' }, ports);
    const stepHit = stepSearch.hits.find(h => h.kind === 'step');
    assert.ok(stepHit, `expected step hit in ${JSON.stringify(stepSearch.hits)}`);
    const stepNode = await svc.read(project, { mode: 'node', nodeId: stepHit.id }, ports);
    assert.ok(stepNode.node.stepDetail.outputExcerpt.includes('CHECK_END=42.75'), 'leaf step keeps full <=2048 B stdout without 1200-char truncation');

    // Also confirm buildWorkGraph directly filters .pyc from historical turn.files.changed.
    const wg = foldVersions(buildWorkGraph({
      turns: [{ conversationId: 'c-2', conversationTitle: 'S2', agent: 'Claude Code', turn: fakeConv.turns[0] }],
      files: [],
      project: { root: dir },
      kindOf: () => null,
      now: Date.now(),
    }));
    const layers = buildWorkLayers({ turns: [], graph: wg, project: { root: dir }, now: Date.now() });
    assert.equal(layers.artifacts.has('__pycache__/helper.cpython-311.pyc'), false);
  } finally {
    svc.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('WP7 + WP10: session-profile instructions slimming, bare-mode isolation & preseeded contract hints', () => {
  // Bare B0 plain-folder project gets zero path prompt overhead and zero rho_graph_read leakage.
  assert.equal(projectPathsInstructions({ root: '/data/projA', sources: [] }, { bare: true, workGraph: false }), '');

  // Plain single-folder project stays 1 compact line and does not mention rho_graph_read.
  const single = projectPathsInstructions({ root: '/data/projA', sources: [] }, { workGraph: false });
  assert.equal(single.split('\n').length, 1);
  assert.doesNotMatch(single, /rho_graph_read/);

  // Multi-source managed workspace respects workGraph: false.
  const wsNoGraph = projectPathsInstructions({ root: '/ws/1', workspace: true, sources: [] }, { workGraph: false });
  assert.doesNotMatch(wsNoGraph, /rho_graph_read/);

  // notesInstructions stays compact (<= 2.6 KB), carries zero-read notes.append, [N=..., filter=...], .rho/ exclusion, and NEVER leaks 64-hex contractRefs.
  const instr = notesInstructions('c-99', {
    notebook: true,
    workGraph: true,
    preseededContracts: { 'kernel.run': 'a'.repeat(64), 'annotation.reply': 'b'.repeat(64) },
  });
  assert.ok(Buffer.byteLength(instr) <= 2600, `notesInstructions too large: ${Buffer.byteLength(instr)}B`);
  assert.match(instr, /notes\.append/);
  assert.match(instr, /rho_kernel_run/);
  assert.match(instr, /\[N=\.\.\., filter=\.\.\.\]/);
  assert.match(instr, /Never parse `\.rho\/rho\/\*`/);
  assert.ok(!instr.includes('a'.repeat(64)), 'never prints raw 64-hex kernel.run contractRef in prose');
  assert.ok(!instr.includes('b'.repeat(64)), 'never prints raw 64-hex annotation.reply contractRef in prose');
});
